import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {WeeklyPopularity} from '../worker/popularity.mjs';
import {readPopularityPage, POPULARITY_USER_AGENT, popularityRetryFloor, laterPopularityFloor, popularityCachePolicy} from '../worker/popularity-access-policy.mjs';
import {POPULARITY_SOURCES} from '../vendor/nulaya/packages/core/popularity.ts';

const KEY = 'nulaya-popularity-v1';
const WEEK = 7 * 24 * 3600_000;
const START = Date.parse('2026-11-19T12:00:00.000Z');
let forbiddenNetworkCalls = 0;
test.before(() => test.mock.method(globalThis, 'fetch', () => {forbiddenNetworkCalls++; throw new Error('Real network forbidden.');}));
test.after(() => assert.equal(forbiddenNetworkCalls, 0));

function storage(initial) {
  let value = initial === undefined ? undefined : structuredClone(initial);
  let writes = 0, fail;
  let queue = Promise.resolve();
  const api = {
    async get(key) {assert.equal(key, KEY); return value === undefined ? undefined : structuredClone(value);},
    async put(key, next) {
      assert.equal(key, KEY);
      if (fail?.(next)) throw new Error('Injected storage failure.');
      value = structuredClone(next); writes++;
    },
    transaction(work) {
      const result = queue.then(() => work(api)); queue = result.catch(() => {}); return result;
    },
    snapshot: () => value === undefined ? undefined : structuredClone(value),
    writes: () => writes,
    failWhen: callback => {fail = callback;},
  };
  return api;
}

function initialState(v = 1) {
  return {v, feed: JSON.parse(readFileSync(new URL('../test/fixtures/popularity-synthetic.json', import.meta.url), 'utf8')),
    attempts: {}, ...(v === 2 ? {pending: {}, cooldowns: {}} : {})};
}
function pageCount(calls) {return calls.filter(url => !url.endsWith('/robots.txt')).length;}
function access(transport, source = POPULARITY_SOURCES[0], options = {}) {
  const observations = [], controller = new AbortController();
  return {controller, observations, run: () => readPopularityPage(source, {transport, signal: controller.signal,
    beforeRequest() {}, onResponse: async (status, retryAfter) => {observations.push({status, retryAfter});}, ...options})};
}

test('a shop title truncated at a word boundary stays readable after refresh and restart', async t => {
  const prefix = 'عباية ' + 'x'.repeat(233);
  assert.equal(prefix.length, 239);
  const previous = globalThis.HTMLRewriter;
  globalThis.HTMLRewriter = class {
    handlers = new Map();
    on(selector, handler) {this.handlers.set(selector, handler); return this;}
    transform(response) {
      return {arrayBuffer: async () => {
        const title = await response.text();
        const endTags = [];
        const open = (selector, attrs = {}) => this.handlers.get(selector).element({
          onEndTag: callback => endTags.push(callback), getAttribute: name => attrs[name] ?? null,
        });
        const heading = '.shopify-section h1, .shopify-section h2';
        const anchor = '.shopify-section product-card a[href]';
        open('.shopify-section');
        open(heading); this.handlers.get(heading).text({text: 'Best sellers'}); endTags.pop()();
        open('.shopify-section product-card');
        open(anchor, {href: '/products/long-abaya', class: 'product-card__link'});
        this.handlers.get(anchor).text({text: title});
        while (endTags.length) endTags.pop()();
      }};
    }
  };
  t.after(() => {
    if (previous === undefined) delete globalThis.HTMLRewriter;
    else globalThis.HTMLRewriter = previous;
  });
  const db = storage(), transport = async request => request.url.endsWith('/robots.txt')
    ? new Response(null, {status: 404})
    : new Response(prefix + ' تفاصيل إضافية', {headers: {'content-type': 'text/html'}});
  const refreshed = await new WeeklyPopularity(db, transport, () => START).refresh();
  assert.equal(refreshed.sources.length, 2);
  for (const source of refreshed.sources) {
    assert.equal(source.status, 'current');
    assert.equal(source.items[0].title, prefix);
  }
  assert.deepEqual(db.snapshot().pending, {});
  const restarted = new WeeklyPopularity(db, () => {throw new Error('Public read cannot fetch.');}, () => START);
  assert.deepEqual(await restarted.read(), refreshed);
});

test('an old clipped title is readable without writing state or replaying its pending attempt', async () => {
  const state = initialState(2);
  const source = state.feed.sources[0];
  const title = 'عباية ' + 'x'.repeat(233);
  source.items[0].title = title + ' ';
  state.attempts = {seera: START, aya: START};
  state.pending = {seera: START};
  const db = storage(state);
  let requests = 0;
  const feed = new WeeklyPopularity(db, () => {requests++; throw new Error('The pending refresh cannot be replayed.');}, () => START);
  const recovered = await feed.read();
  assert.equal(recovered.sources[0].items[0].title, title);
  assert.equal(recovered.sources[0].items[0].url, source.items[0].url);
  assert.equal(recovered.sources[0].checkedAt, source.checkedAt);
  assert.deepEqual(await feed.refresh(), recovered);
  assert.equal(requests, 0);
  assert.equal(db.writes(), 0);
  assert.deepEqual(db.snapshot(), state);
});

test('an older title does not make other malformed stored product data readable', async () => {
  const state = initialState(2);
  const items = state.feed.sources[0].items;
  items[0].title = 'عباية ' + 'x'.repeat(233) + ' ';
  items[1].url = 'https://other.example.org/products/unrelated';
  const db = storage(state);
  const feed = new WeeklyPopularity(db, () => {throw new Error('Invalid stored data cannot dispatch requests.');}, () => START);
  await assert.rejects(feed.read(), /INVALID_POPULARITY_ITEM/);
  assert.equal(db.writes(), 0);
  assert.deepEqual(db.snapshot(), state);
});

test('robots disallow prevents every popularity page request', async () => {
  const db = storage(), calls = [];
  const feed = new WeeklyPopularity(db, async request => {
    calls.push(request.url);
    if (new URL(request.url).pathname === '/robots.txt')
      return new Response('User-agent: *\nDisallow: /\n', {headers: {'content-type': 'text/plain'}});
    return new Response('Unavailable', {status: 429});
  }, () => START);
  await feed.refresh();
  assert.equal(pageCount(calls), 0);
  assert.equal(calls.filter(url => url.endsWith('/robots.txt')).length, 2);
});

test('merchant Retry-After survives a weekly boundary and object replacement', async () => {
  const db = storage(), calls = [];
  let clock = START;
  const transport = async request => {
    calls.push(request.url);
    if (request.url.endsWith('/robots.txt')) return new Response(null, {status: 404});
    return new Response('Unavailable', {status: 429, headers: {'retry-after': String(14 * 86400)}});
  };
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  const pagesBefore = pageCount(calls);
  assert.equal(pagesBefore, 2);
  clock += WEEK;
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.equal(pageCount(calls), pagesBefore);
});

test('the actual request identity selects its robots group; an allowed policy admits one exact page', async () => {
  for (const denied of [true, false]) {
    const calls = [];
    const h = access(async request => {
      assert.equal(request.method, 'GET'); assert.equal(request.redirect, 'manual');
      assert.equal(request.headers.get('user-agent'), POPULARITY_USER_AGENT);
      calls.push(request.url);
      if (request.url.endsWith('/robots.txt')) return new Response(denied
        ? 'User-agent: *\nAllow: /\nUser-agent: NulayaWeeklyDiscovery\nDisallow: /\n'
        : 'User-agent: *\nDisallow: /\nUser-agent: NulayaWeeklyDiscovery\nAllow: /\n',
      {headers: {'content-type': 'text/plain'}});
      return new Response('<html>permitted page</html>', {headers: {'content-type': 'text/html'}});
    });
    if (denied) {await assert.rejects(h.run(), /robots disallow/); assert.equal(pageCount(calls), 0);}
    else {assert.equal((await h.run()).html, '<html>permitted page</html>'); assert.equal(pageCount(calls), 1);}
  }
});

test('only a confirmed missing robots file permits the page without policy text', async () => {
  for (const status of [404, 410, 401, 403, 429, 500, 503, 302]) {
    let pages = 0;
    const h = access(async request => {
      if (request.url.endsWith('/robots.txt')) return new Response(null, {status, headers: status === 302 ? {location: 'https://other.example/robots.txt'} : {}});
      pages++; return new Response('<html>permitted page</html>', {headers: {'content-type': 'text/html'}});
    });
    if (status === 404 || status === 410) {await h.run(); assert.equal(pages, 1);}
    else {await assert.rejects(h.run()); assert.equal(pages, 0);}
  }
});

test('robots and page 429/503 numeric or date floors survive restart and expire without early retry', async () => {
  for (const stage of ['robots', 'page']) for (const status of [429, 503]) for (const date of [false, true]) {
    const db = storage(), calls = [];
    let clock = START;
    const floor = START + 2 * WEEK;
    const transport = async request => {
      calls.push(request.url);
      if (request.url.endsWith('/robots.txt') && stage === 'page') return new Response(null, {status: 404});
      return new Response(null, {status, headers: {'retry-after': date ? new Date(floor).toUTCString() : String(2 * WEEK / 1000)}});
    };
    await new WeeklyPopularity(db, transport, () => clock).refresh();
    const first = calls.length;
    assert.equal(first, stage === 'robots' ? 2 : 4);
    assert.deepEqual(db.snapshot().cooldowns, {seera: floor, aya: floor});
    clock = floor - 1;
    await new WeeklyPopularity(db, transport, () => clock).refresh();
    assert.equal(calls.length, first);
    clock = floor;
    await new WeeklyPopularity(db, transport, () => clock).refresh();
    assert.equal(calls.length, first * 2);
  }
});

test('malformed waits retain local backoff and valid oversized waits never become a shorter floor', () => {
  assert.equal(popularityRetryFloor(429, 'garbage', START), START + 60_000);
  assert.equal(popularityRetryFloor(503, '0', START), START + 60_000);
  assert.equal(popularityRetryFloor(200, '3600', START), undefined);
  assert.equal(popularityRetryFloor(429, '9999999999999999999999999', START), 'indefinite');
  assert.equal(laterPopularityFloor(START + WEEK, START + 1000), START + WEEK);
  assert.equal(laterPopularityFloor('indefinite', START + WEEK), 'indefinite');
});

test('one merchant cooldown never suppresses another merchant whose floor expired', async () => {
  const db = storage(), calls = [];
  let clock = START;
  const transport = async request => {
    calls.push(request.url);
    return new Response(null, {status: 429, headers: {'retry-after': request.url.includes('aya.app') ? String(2 * WEEK / 1000) : '60'}});
  };
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  clock += WEEK;
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.equal(calls.filter(url => url.includes('aya.app')).length, 1);
  assert.equal(calls.filter(url => url.includes('seerashop.com')).length, 2);
});

test('legacy reads do not write or fetch; failed refresh upgrades safely and preserves original evidence', async () => {
  const original = initialState(), db = storage(original), calls = [];
  const feed = new WeeklyPopularity(db, async request => {calls.push(request.url); return new Response(null, {status: 429, headers: {'retry-after': '3600'}});}, () => START);
  const before = await feed.read();
  assert.equal(db.writes(), 0); assert.equal(calls.length, 0); assert.equal(db.snapshot().v, 1);
  const after = await feed.refresh();
  assert.equal(db.snapshot().v, 2); assert.deepEqual(db.snapshot().pending, {});
  assert.equal(after.sources[0].checkedAt, before.sources[0].checkedAt);
  assert.deepEqual(after.sources[0].items, before.sources[0].items);
  assert.equal(after.sources[0].status, 'stale');
  assert.equal(after.nationalRanking, false); assert.equal(after.basis, 'merchant-bestseller-lists');
  const count = calls.length, writes = db.writes();
  await feed.read();
  assert.equal(calls.length, count); assert.equal(db.writes(), writes);
  await new WeeklyPopularity(db, async () => {throw new Error('Same-week dispatch forbidden.');}, () => START + 3600_001).refresh();
});

test('malformed persisted access state fails closed before read, admission or any outbound request', async () => {
  const invalid = [
    {cooldowns: {seera: -1}}, {cooldowns: {seera: Infinity}}, {cooldowns: {unknown: START}},
    {cooldowns: []}, {pending: {seera: START}}, {pending: []}, {pending: {unknown: START}},
    {v: 3}, {unexpected: true},
  ];
  for (const changes of invalid) {
    const db = storage({...initialState(2), ...changes});
    let calls = 0;
    const feed = new WeeklyPopularity(db, async () => {calls++; throw new Error('Outbound forbidden.');}, () => START);
    await assert.rejects(feed.read()); await assert.rejects(feed.refresh());
    assert.equal(calls, 0); assert.equal(db.writes(), 0);
  }
});

test('each dispatch has a durable claim; a transient rejection recovers in a later week after restart', async () => {
  const db = storage(), calls = [];
  let clock = START;
  const transport = async request => {
    calls.push(request.url);
    const id = request.url.includes('aya.app') ? 'aya' : 'seera';
    assert.equal(db.snapshot().pending[id], clock);
    assert.equal(db.snapshot().attempts[id], clock);
    throw new Error('Unknown remote outcome.');
  };
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.equal(calls.length, 2);
  clock += 30_000;
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.equal(calls.length, 2);
  clock = START + WEEK;
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.equal(calls.length, 4);
});

test('one failed metadata transaction is retried without a merchant replay and retains the full wait across restart', async () => {
  const db = storage(); let calls = 0, failOnce = true, clock = START;
  db.failWhen(state => {
    if (failOnce && state.cooldowns.seera) {failOnce = false; return true;}
    return false;
  });
  const transport = async () => {calls++; return new Response(null, {status: 429, headers: {'retry-after': String(2 * WEEK / 1000)}});};
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.deepEqual(db.snapshot().pending, {});
  assert.equal(db.snapshot().cooldowns.seera, START + 2 * WEEK);
  clock += WEEK;
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.equal(calls, 2);
});

test('repeated known-wait persistence loss remains closed across restart instead of expiring into an early retry', async () => {
  const db = storage(); let calls = 0, clock = START;
  db.failWhen(state => Object.keys(state.cooldowns).length > 0);
  const transport = async () => {calls++; return new Response(null, {status: 429, headers: {'retry-after': String(2 * WEEK / 1000)}});};
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.deepEqual(db.snapshot().pending, {seera: START, aya: START});
  clock += WEEK; db.failWhen(() => false);
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.equal(calls, 2);
});

test('HTML disguised as robots, overlarge bodies and changed destinations never admit a page', async () => {
  const cases = [
    () => new Response('<html>blocked</html>', {headers: {'content-type': 'text/plain'}}),
    () => new Response('User-agent: *\nAllow: /', {headers: {'content-type': 'text/html'}}),
    () => new Response('{\"error\":\"not-a-policy\"}', {headers: {'content-type': 'application/json'}}),
    () => new Response('x'.repeat(512_001), {headers: {'content-type': 'text/plain'}}),
    () => {const r = new Response('User-agent: *\nAllow: /'); Object.defineProperty(r, 'url', {value: 'https://other.example/robots.txt'}); return r;},
  ];
  for (const make of cases) {
    let pages = 0;
    const h = access(async request => {
      if (request.url.endsWith('/robots.txt')) return make();
      pages++; return new Response('<html>permitted</html>', {headers: {'content-type': 'text/html'}});
    });
    await assert.rejects(h.run()); assert.equal(pages, 0);
  }
});

test('page response headers and generic or actual-agent meta opt-outs are respected', async () => {
  for (const content of [
    {html: '<html>private</html>', headers: {'x-robots-tag': 'noindex'}},
    {html: '<meta name="robots" content="none">', headers: {}},
    {html: '<meta name="NulayaWeeklyDiscovery" content="nosnippet">', headers: {}},
  ]) {
    const h = access(async request => request.url.endsWith('/robots.txt') ? new Response(null, {status: 404})
      : new Response(content.html, {headers: {'content-type': 'text/html', ...content.headers}}));
    await assert.rejects(h.run());
  }
});

test('an uncooperative body is cancelled promptly by the owned deadline signal', async () => {
  let cancelled = false;
  const h = access(async () => new Response(new ReadableStream({
    pull() {queueMicrotask(() => h.controller.abort(new Error('Owned deadline.'))); return new Promise(() => {});},
    cancel() {cancelled = true;},
  }), {headers: {'content-type': 'text/plain'}}));
  await assert.rejects(h.run(), /Owned deadline/);
  assert.equal(cancelled, true);
});

test('late 429 headers remain observable after request cancellation without another dispatch', async () => {
  let deliver, calls = 0;
  const h = access(async () => {calls++; return new Promise(resolve => {deliver = resolve;});});
  const work = h.run();
  await new Promise(resolve => setImmediate(resolve));
  h.controller.abort(new Error('Owned deadline.'));
  await assert.rejects(work, /Owned deadline/);
  deliver(new Response(null, {status: 429, headers: {'retry-after': '1209600'}}));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.observations, [{status: 429, retryAfter: '1209600'}]);
  assert.equal(calls, 1);
});


test('cancellation before the transport microtask never dispatches or marks a remote request unknown', async () => {
  let calls = 0, dispatches = 0;
  const h = access(async () => {calls++; return new Response(null, {status: 404});}, POPULARITY_SOURCES[0],
    {beforeRequest: () => {dispatches++;}});
  const work = h.run(); h.controller.abort(new Error('Cancelled before dispatch.'));
  await assert.rejects(work, /Cancelled before dispatch/);
  assert.equal(calls, 0); assert.equal(dispatches, 0);
});


test('restrictive page cache directives preserve old dated feed without storing a new observation', async () => {
  for (const headers of [
    {'cache-control': 'no-store'}, {'cache-control': 'public, private="Set-Cookie"'},
    {'cache-control': 'max-age=60', vary: '*'}, {'cache-control': 'max-age=60', vary: 'Accept-Language'},
    {'cache-control': 'max-age=0, no-cache'}, {'pragma': 'no-cache'},
  ]) {
    const db = storage(initialState()), before = db.snapshot().feed.sources[0];
    const feed = new WeeklyPopularity(db, async request => request.url.endsWith('/robots.txt') ? new Response(null, {status: 404})
      : new Response('<html>SECRET_NEW_UNREUSABLE_MARKER</html>', {headers: {'content-type': 'text/html', ...headers}}), () => START);
    const after = await feed.refresh();
    assert.equal(after.sources[0].status, 'stale');
    assert.equal(after.sources[0].checkedAt, before.checkedAt);
    assert.deepEqual(after.sources[0].items, before.items);
    assert.deepEqual(db.snapshot().pending, {});
    assert.equal(JSON.stringify(db.snapshot()).includes('SECRET_NEW_UNREUSABLE_MARKER'), false);
    assert.equal(JSON.stringify(after).includes('SECRET_NEW_UNREUSABLE_MARKER'), false);
    const h = access(async request => request.url.endsWith('/robots.txt') ? new Response(null, {status: 404})
      : new Response('<html>SECRET_NEW_UNREUSABLE_MARKER</html>', {headers: {'content-type': 'text/html', ...headers}}));
    await assert.rejects(h.run(), /storage forbidden/);
  }
});

test('an indefinite advertised wait remains closed across object replacement and later weeks', async () => {
  const db = storage(); let clock = START, calls = 0;
  const transport = async () => {calls++; return new Response(null, {status: 429, headers: {'retry-after': '99999999999999999999999'}});};
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  clock += 100 * WEEK;
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.equal(calls, 2); assert.deepEqual(db.snapshot().cooldowns, {seera: 'indefinite', aya: 'indefinite'});
});


test('finite server freshness accounts for age and transit without renewing the seven-day ceiling', () => {
  const policy = popularityCachePolicy(new Headers({'cache-control': 'public, max-age=60', age: '10',
    date: new Date(START - 5000).toUTCString()}), START, START - 2000);
  assert.deepEqual(policy, {freshUntil: START + 48_000, staleAllowed: true});
  assert.deepEqual(popularityCachePolicy(new Headers({'cache-control': 'max-age=3600, s-maxage=120'}), START),
    {freshUntil: START + 120_000, staleAllowed: false});
  assert.equal(popularityCachePolicy(new Headers({'cache-control': 'max-age=9999999'}), START).freshUntil, START + WEEK);
  assert.equal(popularityCachePolicy(new Headers({date: new Date(START).toUTCString(), expires: new Date(START + 30_000).toUTCString()}), START).freshUntil, START + 30_000);
  for (const headers of [
    {'cache-control': 'max-age=0'}, {'cache-control': 'max-age=60', age: '61'},
    {'cache-control': 'max-age=-1'}, {'cache-control': 'max-age=60, max-age=600'},
    {age: 'bad'}, {date: 'invalid'}, {expires: new Date(START - 1000).toUTCString()},
  ]) assert.throws(() => popularityCachePolicy(new Headers(headers), START));
});

test('server-expired evidence is dated stale or suppressed according to its persisted revalidation rule', async () => {
  for (const staleAllowed of [true, false]) {
    const original = initialState(2), db = storage({...original,
      cachePolicies: {seera: {freshUntil: START + 1000, staleAllowed}}});
    let clock = START, calls = 0;
    const feed = new WeeklyPopularity(db, async () => {calls++; throw new Error('Public read never fetches.');}, () => clock);
    const first = await feed.read(); assert.equal(first.sources[0].status, 'current');
    clock += 1000;
    const next = await new WeeklyPopularity(db, async () => {calls++; throw new Error('No fetch.');}, () => clock).read();
    if (staleAllowed) {
      assert.equal(next.sources[0].status, 'stale');
      assert.equal(next.sources[0].checkedAt, original.feed.sources[0].checkedAt);
      assert.deepEqual(next.sources[0].items, original.feed.sources[0].items);
    } else {
      assert.equal(next.sources[0].status, 'unavailable'); assert.equal(next.sources[0].checkedAt, null);
      assert.deepEqual(next.sources[0].items, []);
    }
    assert.equal(calls, 0); assert.equal(db.writes(), 0);
    assert.deepEqual(db.snapshot().feed, original.feed); // Reading does not destroy the recorded observation.
  }
});

test('malformed persisted source freshness cannot become current data', async () => {
  for (const cachePolicies of [[], {unknown: {freshUntil: START, staleAllowed: true}},
    {seera: {freshUntil: Infinity, staleAllowed: true}}, {seera: {freshUntil: START, staleAllowed: 'yes'}},
    {seera: {freshUntil: START, staleAllowed: true, extra: true}}]) {
    const db = storage({...initialState(2), cachePolicies}); let calls = 0;
    const feed = new WeeklyPopularity(db, async () => {calls++; throw new Error('No outbound.');}, () => START);
    await assert.rejects(feed.read()); await assert.rejects(feed.refresh());
    assert.equal(calls, 0);
  }
});

test('late merchant headers strengthen the floor without clearing a newer claim', async t => {
  const db = storage(), deliveries = [];
  let clock = START, phase = 'initial', lastController;
  t.mock.method(AbortSignal, 'timeout', () => {lastController = new AbortController(); return lastController.signal;});
  const transport = async () => {
    if (phase === 'initial') {
      const controller = lastController;
      queueMicrotask(() => controller.abort(new Error('Owned deadline.')));
      return new Promise(resolve => deliveries.push(resolve));
    }
    const controller = lastController;
    queueMicrotask(() => controller.abort(new Error('Later owned deadline.')));
    return new Promise(() => {});
  };
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.equal(deliveries.length, 2);
  // Test fixture only: model a separately reviewed reconciliation before the
  // newer claim. Production intentionally has no automatic pending replay.
  const reconciled = db.snapshot(); reconciled.pending = {}; await db.put(KEY, reconciled);
  phase = 'replacement'; clock += WEEK;
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.equal(db.snapshot().pending.seera, clock);
  deliveries[0](new Response(null, {status: 429, headers: {'retry-after': String(2 * WEEK / 1000)}}));
  deliveries[1](new Response(null, {status: 503, headers: {'retry-after': String(WEEK / 1000)}}));
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(db.snapshot().pending.seera, clock); assert.equal(db.snapshot().pending.aya, clock);
  assert.equal(db.snapshot().cooldowns.seera, clock + 2 * WEEK);
  assert.equal(db.snapshot().cooldowns.aya, clock + WEEK);
});


test('an interrupted unresolved dispatch stays closed after restart; a terminal abort rejection can settle', async t => {
  const db = storage(), rejectors = []; let calls = 0, clock = START, controller;
  t.mock.method(AbortSignal, 'timeout', () => {controller = new AbortController(); return controller.signal;});
  const transport = async () => {
    calls++; const own = controller; queueMicrotask(() => own.abort(new Error('Owned deadline.')));
    return new Promise((_resolve, reject) => rejectors.push(reject));
  };
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  clock += WEEK;
  await new WeeklyPopularity(db, transport, () => clock).refresh();
  assert.equal(calls, 2); assert.deepEqual(db.snapshot().pending, {seera: START, aya: START});
  // A real fetch that honors AbortSignal rejects its transport promise. Settle
  // those terminal outcomes without creating another network request.
  rejectors.forEach(reject => reject(new Error('Transport cancellation completed.')));
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(db.snapshot().pending, {});
  await new WeeklyPopularity(db, async () => {calls++; throw new Error('Later terminal network failure.');}, () => clock).refresh();
  assert.equal(calls, 4);
});
