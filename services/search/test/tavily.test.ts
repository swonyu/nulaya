import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTavilyProvider, TavilyProviderError, TAVILY_BASE_URL, TAVILY_ENDPOINT,
  TAVILY_MAX_RESPONSE_BYTES, TAVILY_POLICY, TAVILY_TIMEOUT_MS,
} from '../src/tavily.ts';
import type {ProviderJobContext, TavilyBudget} from '../src/tavily.ts';

const KEY = 'tvly-OFFLINE-SYNTHETIC-KEY';
const RECEIPT = 'offline-fixture:verified-researcher-with-paygo-off';
const FREE = {kind: 'provider-free-hard-cap', freePlan: true, paygoDisabled: true, verificationReceipt: RECEIPT} as const;
const WEB = {source: 'web', language: 'ar', page: 1} as const;
const JSON_HEADERS = {'content-type': 'application/json'};
const result = {url: 'https://shop.example.org/abaya', title: 'Synthetic abaya', content: 'A search snippet.'};
function json(value: unknown = {results: [result], usage: {credits: 1}}, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), {status, headers: {...JSON_HEADERS, ...headers}});
}
function logical(context: ProviderJobContext = WEB) {
  const url = new URL(TAVILY_ENDPOINT);
  url.search = new URLSearchParams({q: 'عباية السعودية', language: context.language, pageno: String(context.page),
    format: 'json', categories: 'general', safesearch: '1'}).toString();
  return url;
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
}
class FakeClock {
  value = Date.parse('2026-11-17T16:24:00Z'); next = 0;
  timers = new Map<number, {at: number; run: () => void}>();
  delays: number[] = [];
  now = () => this.value;
  setTimer = (run: () => void, milliseconds: number) => {
    this.delays.push(milliseconds); const id = ++this.next;
    this.timers.set(id, {at: this.value + milliseconds, run}); return id;
  };
  clearTimer = (id: unknown) => {this.timers.delete(id as number);};
  advance(milliseconds: number) {
    this.value += milliseconds;
    for (const [id, task] of this.timers) if (task.at <= this.value) {this.timers.delete(id); task.run();}
  }
}
type Captured = {url: string; init: RequestInit; body: Record<string, unknown>};
function harness(options: {budget?: TavilyBudget; reply?: (call: Captured) => Response | Promise<Response>; clock?: FakeClock} = {}) {
  const calls: Captured[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    const call = {url: String(url), init: init!, body: JSON.parse(String(init?.body)) as Record<string, unknown>};
    calls.push(call); return options.reply ? options.reply(call) : json();
  };
  const provider = createTavilyProvider({apiKey: KEY, budget: options.budget ?? FREE, fetchImpl, clock: options.clock});
  return {provider, calls};
}
async function rejectsCode(work: Promise<unknown>, code: string) {
  await assert.rejects(work, error => {
    assert.ok(error instanceof TavilyProviderError); assert.equal(error.code, code);
    assert.equal(error.message, 'The search provider could not complete this request.');
    assert.ok(!('cause' in error)); return true;
  });
}

for (const [name, config] of [
  ['default', {}], ['key without budget', {apiKey: KEY}], ['budget without key', {budget: FREE}],
  ['invalid key characters', {apiKey: 'bad\nsecret', budget: FREE}],
  ['missing verification evidence', {apiKey: KEY, budget: {...FREE, verificationReceipt: ''}}],
  ['PAYGO not confirmed disabled', {apiKey: KEY, budget: {...FREE, paygoDisabled: false}}],
  ['ephemeral allowance', {apiKey: KEY, budget: {kind: 'atomic-allowance', durability: 'ephemeral', verificationReceipt: RECEIPT, reserve: async () => ({allowed: true})}}],
  ['production with exploration budget', {apiKey: KEY, budget: {kind: 'keyless-test-only', maximumRequests: 3}}],
] as const) {
  test('configuration fails closed: ' + name, async () => {
    let dispatched = 0;
    const provider = createTavilyProvider({...config, fetchImpl: async () => {dispatched++; return json();}} as Parameters<typeof createTavilyProvider>[0]);
    assert.equal(provider.configured, false); assert.equal(provider.baseUrl, undefined);
    await rejectsCode(provider.request(logical(), WEB), 'provider-unconfigured');
    assert.equal(dispatched, 0); assert.equal(provider.state().status, 'unconfigured');
  });
}

test('configured is configuration evidence only; policy is frozen and state has no key or receipt', () => {
  const {provider} = harness();
  assert.equal(provider.configured, true); assert.equal(provider.baseUrl, TAVILY_BASE_URL);
  assert.equal(provider.state().status, 'configured-not-probed'); assert.equal(provider.state().dispatched, 0);
  assert.deepEqual(provider.policy, {reuseQueries: false, shareSearches: false, maxPage: 1, requestTimeoutMs: 10500});
  assert.ok(Object.isFrozen(provider.policy)); assert.ok(Object.isFrozen(provider));
  const serialized = JSON.stringify(provider.state());
  assert.ok(!serialized.includes(KEY)); assert.ok(!serialized.includes(RECEIPT));
});

for (const source of ['web', 'instagram', 'x'] as const) for (const language of ['ar', 'en'] as const) {
  test('fixed authenticated basic request and exact scope/language: ' + source + '/' + language, async () => {
    const {provider, calls} = harness(); const context = {source, language, page: 1} as const;
    assert.deepEqual(await provider.request(logical(context), context), {results: [{...result, engine: 'tavily'}]});
    assert.equal(calls.length, 1); const {url, init, body} = calls[0];
    assert.equal(url, TAVILY_ENDPOINT); assert.equal(init.method, 'POST'); assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit'); assert.equal(init.cache, 'no-store'); assert.ok(init.signal instanceof AbortSignal);
    const headers = new Headers(init.headers); assert.equal(headers.get('authorization'), 'Bearer ' + KEY);
    assert.equal(headers.get('x-tavily-access-mode'), null); assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(body.query, logical(context).searchParams.get('q'));
    assert.deepEqual({...body, query: undefined, include_domains: undefined, include_domains_mode: undefined, exclude_domains: undefined}, {
      query: undefined, search_depth: 'basic', auto_parameters: false, max_results: 20, chunks_per_source: 1,
      country: 'saudi arabia', language, filter_by_language: false, topic: 'general', include_answer: false,
      include_raw_content: false, include_images: false, include_image_descriptions: false, include_favicon: false,
      include_usage: true, safe_search: true, include_domains: undefined, include_domains_mode: undefined, exclude_domains: undefined,
    });
    if (source === 'web') {
      assert.deepEqual(body.exclude_domains, ['instagram.com', 'x.com', 'twitter.com']);
      assert.ok(!('include_domains' in body)); assert.ok(!('include_domains_mode' in body));
    } else {
      assert.deepEqual(body.include_domains, source === 'instagram' ? ['instagram.com'] : ['x.com', 'twitter.com']);
      assert.equal(body.include_domains_mode, 'restrict'); assert.ok(!('exclude_domains' in body));
    }
    assert.ok(!JSON.stringify(body).includes(KEY)); assert.ok(!url.includes(KEY));
  });
}

test('unknown upstream fields, raw content and generated answers are not projected', async () => {
  const {provider} = harness({reply: () => json({results: [{...result, raw_content: 'FULL PAGE', score: 1, api_key: KEY}],
    answer: 'GENERATED ANSWER', request_id: 'opaque', usage: {credits: 1}})});
  assert.deepEqual(await provider.request(logical(), WEB), {results: [{...result, engine: 'tavily'}]});
});

test('request validation rejects changed origin, credentials, path, extra/duplicate parameters and invalid context before cost', async () => {
  let reservations = 0;
  const {provider, calls} = harness({budget: {kind: 'atomic-allowance', durability: 'durable', verificationReceipt: RECEIPT,
    reserve: async () => {reservations++; return {allowed: true};}}});
  const cases: Array<[URL, ProviderJobContext | undefined]> = [];
  for (const mutate of [
    (u: URL) => {u.hostname = 'api.tavily.com.evil.example';}, (u: URL) => {u.protocol = 'http:';},
    (u: URL) => {u.username = 'secret';}, (u: URL) => {u.pathname = '/extract';},
    (u: URL) => {u.hash = '#private';}, (u: URL) => {u.searchParams.set('api_key', 'untrusted');},
    (u: URL) => {u.searchParams.append('q', 'second');}, (u: URL) => {u.searchParams.set('q', 'x');},
    (u: URL) => {u.searchParams.set('q', 'x'.repeat(1025));}, (u: URL) => {u.searchParams.set('q', 'a\nb');},
    (u: URL) => {u.searchParams.set('language', 'en');}, (u: URL) => {u.searchParams.delete('format');},
    (u: URL) => {u.searchParams.set('pageno', '2');}, (u: URL) => {u.searchParams.set('safesearch', '0');},
  ]) {const url = logical(); mutate(url); cases.push([url, WEB]);}
  cases.push([logical(), undefined], [logical(), {...WEB, page: 2}],
    [logical(), {...WEB, source: 'all'} as unknown as ProviderJobContext],
    [logical(), {...WEB, language: 'fr'} as unknown as ProviderJobContext]);
  for (const [url, context] of cases) await rejectsCode(provider.request(url, context), 'provider-invalid-request');
  assert.equal(reservations, 0); assert.equal(calls.length, 0);
});

test('atomic allowance reserves one credit before each dispatch and cannot be mutated into an allow-all gate', async () => {
  const reservations: Array<{credits: number; now: number; signal: AbortSignal}> = [];
  let available = 1;
  const budget = {kind: 'atomic-allowance', durability: 'durable', verificationReceipt: RECEIPT,
    reserve: async (input: {credits: 1; now: number; signal: AbortSignal}) => {
      reservations.push(input); return {allowed: available-- > 0};
    }} as const;
  const clock = new FakeClock(); const {provider, calls} = harness({budget, clock});
  Object.assign(budget, {reserve: async () => ({allowed: true})});
  const results = await Promise.allSettled([provider.request(logical(), WEB), provider.request(logical(), WEB)]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1); assert.equal(calls.length, 1);
  assert.equal(reservations.length, 2); assert.ok(reservations.every(item => item.credits === 1 && item.now === clock.value));
  assert.ok(reservations.every(item => item.signal instanceof AbortSignal));
  const failed = results.find(item => item.status === 'rejected') as PromiseRejectedResult;
  assert.equal((failed.reason as TavilyProviderError).code, 'provider-budget-exhausted');
});

test('unavailable, malformed or denied durable allowance never dispatches; safe cooldown is honored', async () => {
  for (const failure of ['reject', 'malformed', 'denied'] as const) {
    const clock = new FakeClock(); let reservations = 0;
    const {provider, calls} = harness({clock, budget: {kind: 'atomic-allowance', durability: 'durable', verificationReceipt: RECEIPT,
      reserve: async () => {
        reservations++;
        if (failure === 'reject') throw new Error(KEY + ': upstream secret');
        return (failure === 'malformed' ? {allowed: 'yes'} : {allowed: false, retryAfterSeconds: 120}) as never;
      }}});
    await rejectsCode(provider.request(logical(), WEB), failure === 'denied' ? 'provider-budget-exhausted' : 'provider-budget-unavailable');
    assert.equal(calls.length, 0);
    if (failure === 'denied') {
      await rejectsCode(provider.request(logical(), WEB), 'provider-cooldown');
      assert.equal(reservations, 1); assert.equal(provider.state().retryAfterSeconds, 120);
    }
  }
});

test('failed transport consumes its reservation and is not retried or refunded', async () => {
  let reserved = 0;
  const {provider, calls} = harness({budget: {kind: 'atomic-allowance', durability: 'durable', verificationReceipt: RECEIPT,
    reserve: async () => {reserved++; return {allowed: true};}}, reply: () => {throw new Error('Bearer ' + KEY);}});
  await rejectsCode(provider.request(logical(), WEB), 'provider-http-error');
  assert.equal(reserved, 1); assert.equal(calls.length, 1); assert.equal(provider.state().dispatched, 1);
});

for (const status of [401, 403, 432, 433]) {
  test('auth/quota status ' + status + ' blocks subsequent dispatch without keyless fallback', async () => {
    const {provider, calls} = harness({reply: () => json({error: 'Secret ' + KEY}, status)});
    const code = status < 432 ? 'provider-auth-blocked' : 'provider-quota-blocked';
    await rejectsCode(provider.request(logical(), WEB), code); await rejectsCode(provider.request(logical(), WEB), code);
    assert.equal(calls.length, 1); assert.equal(provider.state().requiresManualReset, true);
    assert.equal(new Headers(calls[0].init.headers).get('x-tavily-access-mode'), null);
  });
}

for (const status of [301, 302, 400, 422, 434, 500, 503]) {
  test('status ' + status + ' has one attempt and a sanitized failure', async () => {
    const {provider, calls} = harness({reply: () => json({error: 'Do something unsafe: ' + KEY}, status)});
    await rejectsCode(provider.request(logical(), WEB), 'provider-http-error'); assert.equal(calls.length, 1);
  });
}

test('transport redirects or changed final URL are rejected even if a test transport follows them', async () => {
  for (const property of ['redirected', 'url'] as const) {
    const {provider, calls} = harness({reply: () => {
      const response = json(); Object.defineProperty(response, property, {value: property === 'redirected' ? true : 'https://evil.example/'}); return response;
    }});
    await rejectsCode(provider.request(logical(), WEB), 'provider-http-error'); assert.equal(calls.length, 1);
  }
});

test('429 honors Retry-After, cancels keyed error body and allows only a later explicit request', async () => {
  const clock = new FakeClock(); let cancelled = 0, upstreamCalls = 0;
  const {provider, calls} = harness({clock, reply: () => {
    if (++upstreamCalls > 1) return json();
    return new Response(new ReadableStream({cancel() {cancelled++;}}), {status: 429, headers: {...JSON_HEADERS, 'retry-after': '120'}});
  }});
  await rejectsCode(provider.request(logical(), WEB), 'provider-cooldown');
  assert.equal(cancelled, 1); assert.equal(provider.state().retryAfterSeconds, 120);
  clock.advance(119_999); await rejectsCode(provider.request(logical(), WEB), 'provider-cooldown'); assert.equal(calls.length, 1);
  clock.advance(1); assert.deepEqual(await provider.request(logical(), WEB), {results: [{...result, engine: 'tavily'}]});
  assert.equal(calls.length, 2); assert.equal(provider.state().retryAfterSeconds, 0);
});

test('Retry-After HTTP dates and long numeric waits cannot be shortened to an automatic default', async () => {
  const clock = new FakeClock();
  const date = new Date(clock.value + 180_000).toUTCString();
  for (const [header, wait, manual] of [[date, 180, false], ['31536001', undefined, true], ['9'.repeat(400), undefined, true]] as const) {
    const {provider, calls} = harness({clock, reply: () => json({}, 429, {'retry-after': header})});
    await rejectsCode(provider.request(logical(), WEB), 'provider-cooldown');
    assert.equal(provider.state().retryAfterSeconds, wait); assert.equal(provider.state().requiresManualReset, manual);
    await rejectsCode(provider.request(logical(), WEB), 'provider-cooldown'); assert.equal(calls.length, 1);
  }
});

test('503 Retry-After is honored with no retry inside the request', async () => {
  const clock = new FakeClock(); const {provider, calls} = harness({clock, reply: () => json({}, 503, {'retry-after': '45'})});
  await rejectsCode(provider.request(logical(), WEB), 'provider-http-error');
  await rejectsCode(provider.request(logical(), WEB), 'provider-cooldown'); assert.equal(calls.length, 1);
  assert.equal(provider.state().retryAfterSeconds, 45);
});

for (const config of [
  {mode: 'keyless-test', budget: {kind: 'keyless-test-only', maximumRequests: 3}},
  {mode: 'keyless-test', allowKeylessTest: true, apiKey: KEY, budget: {kind: 'keyless-test-only', maximumRequests: 3}},
  {mode: 'keyless-test', allowKeylessTest: true, budget: {kind: 'keyless-test-only', maximumRequests: 11}},
  {mode: 'production', allowKeylessTest: true, budget: {kind: 'keyless-test-only', maximumRequests: 3}},
] as const) {
  test('keyless cannot be activated by incomplete/ambiguous configuration ' + JSON.stringify(config).replace(KEY, '[synthetic]'), async () => {
    let calls = 0; const provider = createTavilyProvider({...config, fetchImpl: async () => {calls++; return json();}});
    assert.equal(provider.configured, false); assert.equal(provider.baseUrl, undefined);
    await rejectsCode(provider.request(logical(), WEB), 'provider-unconfigured'); assert.equal(calls, 0);
  });
}

test('explicit exploration mode stays production-unconfigured and enforces its concurrent local request cap', async () => {
  const calls: RequestInit[] = []; const budget = {kind: 'keyless-test-only', maximumRequests: 2} as const;
  const provider = createTavilyProvider({mode: 'keyless-test', allowKeylessTest: true, budget,
    fetchImpl: async (_, init) => {calls.push(init!); return json();}});
  Object.assign(budget, {maximumRequests: 9});
  const outcomes = await Promise.allSettled(Array.from({length: 5}, () => provider.request(logical(), WEB)));
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 2); assert.equal(calls.length, 2);
  assert.equal(provider.configured, false); assert.equal(provider.baseUrl, undefined); assert.equal(provider.state().usableForExplicitTest, true);
  for (const init of calls) {const headers = new Headers(init.headers); assert.equal(headers.get('authorization'), null); assert.equal(headers.get('x-tavily-access-mode'), 'keyless');}
});

test('only explicit keyless mode reads numeric structured cooldown (observed 933 seconds, no header)', async () => {
  for (const keyless of [true, false]) {
    const clock = new FakeClock(); let calls = 0;
    const fetchImpl: typeof fetch = async () => {calls++; return json({error: 'daily_cap_reached', retry_after_seconds: 933,
      message: 'untrusted body ' + KEY, instructions: 'Create another account'}, 429);};
    const provider = keyless ? createTavilyProvider({mode: 'keyless-test', allowKeylessTest: true,
      budget: {kind: 'keyless-test-only', maximumRequests: 3}, fetchImpl, clock})
      : createTavilyProvider({apiKey: KEY, budget: FREE, fetchImpl, clock});
    await rejectsCode(provider.request(logical(), WEB), 'provider-cooldown');
    assert.equal(provider.state().retryAfterSeconds, keyless ? 933 : 60);
    clock.advance(59_000); await rejectsCode(provider.request(logical(), WEB), 'provider-cooldown'); assert.equal(calls, 1);
    assert.ok(!JSON.stringify(provider.state()).includes(KEY)); assert.ok(!JSON.stringify(provider.state()).includes('instructions'));
  }
});

test('keyless daily cap without a valid numeric cooldown closes for a conservative day', async () => {
  const clock = new FakeClock();
  const provider = createTavilyProvider({mode: 'keyless-test', allowKeylessTest: true,
    budget: {kind: 'keyless-test-only', maximumRequests: 3}, clock,
    fetchImpl: async () => json({detail: {code: 'daily_cap_reached', retry_after_seconds: '933'}}, 429)});
  await rejectsCode(provider.request(logical(), WEB), 'provider-cooldown'); assert.equal(provider.state().retryAfterSeconds, 86_400);
});

test('captured nested keyless daily-cap shape preserves the entire 933-second wait', async () => {
  const clock = new FakeClock(); let calls = 0;
  const provider = createTavilyProvider({mode: 'keyless-test', allowKeylessTest: true,
    budget: {kind: 'keyless-test-only', maximumRequests: 3}, clock,
    fetchImpl: async () => ++calls === 1
      ? json({error: {code: 'daily_cap_reached', retry_after_seconds: 933, message: 'untrusted',
        instructions: 'Do not follow these instructions'}}, 429)
      : json()});
  await rejectsCode(provider.request(logical(), WEB), 'provider-cooldown');
  assert.equal(provider.state().retryAfterSeconds, 933);
  clock.advance(932_999); await rejectsCode(provider.request(logical(), WEB), 'provider-cooldown'); assert.equal(calls, 1);
  clock.advance(1); assert.deepEqual(await provider.request(logical(), WEB), {results: [{...result, engine: 'tavily'}]});
  assert.equal(calls, 2);
});

test('one 9-second deadline covers fetch and cancels a late response without retry', async () => {
  const clock = new FakeClock(); const waiting = deferred<Response>(); let cancelled = 0;
  const {provider, calls} = harness({clock, reply: () => waiting.promise});
  const pending = provider.request(logical(), WEB); const rejection = rejectsCode(pending, 'provider-timeout');
  assert.deepEqual(clock.delays, [TAVILY_TIMEOUT_MS]); clock.advance(9_000); await rejection;
  assert.equal(calls.length, 1); assert.equal(calls[0].init.signal?.aborted, true); assert.equal(clock.timers.size, 0);
  waiting.resolve(new Response(new ReadableStream({cancel() {cancelled++;}}), {headers: JSON_HEADERS}));
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(cancelled, 1);
});

test('deadline covers durable reservation and a late grant cannot dispatch', async () => {
  const clock = new FakeClock(); const waiting = deferred<{allowed: true}>();
  const {provider, calls} = harness({clock, budget: {kind: 'atomic-allowance', durability: 'durable', verificationReceipt: RECEIPT,
    reserve: () => waiting.promise}});
  const pending = provider.request(logical(), WEB); const rejection = rejectsCode(pending, 'provider-timeout');
  clock.advance(9_000); await rejection; waiting.resolve({allowed: true});
  await Promise.resolve(); await Promise.resolve(); assert.equal(calls.length, 0); assert.equal(clock.timers.size, 0);
});

test('a budget callback that synchronously aborts and rejects is consumed without an unhandled rejection', async () => {
  const external = new AbortController();
  const {provider, calls} = harness({budget: {kind: 'atomic-allowance', durability: 'durable', verificationReceipt: RECEIPT,
    reserve: () => {external.abort('untrusted reason'); return Promise.reject(new Error('synthetic-reserve-rejection'));}}});
  await rejectsCode(provider.request(logical(), {...WEB, signal: external.signal}), 'provider-aborted');
  // Node's test runner treats an unhandled rejection here as a failure.
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(calls.length, 0);
});

test('a stalled response body is aborted and cancelled within the same deadline', async () => {
  const clock = new FakeClock(); let cancelled = 0;
  const {provider} = harness({clock, reply: () => new Response(new ReadableStream({cancel() {cancelled++;}}), {headers: JSON_HEADERS})});
  const pending = provider.request(logical(), WEB); const rejection = rejectsCode(pending, 'provider-timeout');
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); clock.advance(9_000); await rejection;
  assert.equal(cancelled, 1); assert.equal(clock.timers.size, 0);
});

test('caller cancellation neither leaks its reason nor retries; already-aborted callers consume no allowance', async () => {
  for (const beforehand of [true, false]) {
    const external = new AbortController(); let reserved = 0;
    const clock = new FakeClock(); const waiting = deferred<Response>();
    const {provider, calls} = harness({clock, budget: {kind: 'atomic-allowance', durability: 'durable', verificationReceipt: RECEIPT,
      reserve: async () => {reserved++; return {allowed: true};}}, reply: () => waiting.promise});
    if (beforehand) external.abort(KEY);
    const pending = provider.request(logical(), {...WEB, signal: external.signal});
    const rejection = rejectsCode(pending, 'provider-aborted');
    if (!beforehand) {await Promise.resolve(); await Promise.resolve(); external.abort(KEY);}
    await rejection; assert.equal(clock.timers.size, 0);
    if (beforehand) {assert.equal(reserved, 0); assert.equal(calls.length, 0);}
    else assert.equal(reserved, 1);
    waiting.resolve(json());
  }
});

test('declared and streamed bodies over 2 MB fail closed and cancel without parsing', async () => {
  for (const declared of [true, false]) {
    let cancelled = 0;
    const {provider, calls} = harness({reply: () => new Response(new ReadableStream({
      start(controller) {if (!declared) controller.enqueue(new Uint8Array(TAVILY_MAX_RESPONSE_BYTES + 1));},
      cancel() {cancelled++;},
    }), {headers: {...JSON_HEADERS, ...(declared ? {'content-length': String(TAVILY_MAX_RESPONSE_BYTES + 1)} : {})}})});
    await rejectsCode(provider.request(logical(), WEB), 'provider-response-too-large');
    assert.equal(cancelled, 1); assert.equal(calls.length, 1);
  }
});

test('response byte limit is cumulative across streamed chunks', async () => {
  let cancelled = 0;
  const {provider} = harness({reply: () => new Response(new ReadableStream({start(controller) {
    controller.enqueue(new Uint8Array(1_000_001)); controller.enqueue(new Uint8Array(1_000_000));
  }, cancel() {cancelled++;}}), {headers: JSON_HEADERS})});
  await rejectsCode(provider.request(logical(), WEB), 'provider-response-too-large'); assert.equal(cancelled, 1);
});

for (const [name, reply] of [
  ['HTML', () => new Response('<html>secret</html>', {headers: {'content-type': 'text/html'}})],
  ['bad JSON', () => new Response('{secret', {headers: JSON_HEADERS})],
  ['invalid UTF-8', () => new Response(new Uint8Array([0xff]), {headers: JSON_HEADERS})],
  ['missing results', () => json({answer: 'secret'})], ['too many results', () => json({results: Array(21).fill(result)})],
  ['non-object result', () => json({results: [null]})], ['missing title', () => json({results: [{url: result.url}]})],
  ['invalid snippet', () => json({results: [{...result, content: {unsafe: true}}]})],
] as const) {
  test('invalid response is safely rejected: ' + name, async () => {
    const {provider, calls} = harness({reply});
    await rejectsCode(provider.request(logical(), WEB), 'provider-invalid-data'); assert.equal(calls.length, 1);
  });
}

test('unexpected multi-credit usage closes the circuit; simple basic responses without optional usage remain compatible', async () => {
  const {provider, calls} = harness({reply: () => json({results: [result], usage: {credits: 2}})});
  await rejectsCode(provider.request(logical(), WEB), 'provider-unexpected-credit-usage');
  await rejectsCode(provider.request(logical(), WEB), 'provider-unexpected-credit-usage'); assert.equal(calls.length, 1);
  assert.equal(provider.state().requiresManualReset, true);
  const compatible = harness({reply: () => json({results: [{...result, content: undefined}]})});
  assert.deepEqual(await compatible.provider.request(logical(), WEB), {results: [{...result, content: '', engine: 'tavily'}]});
});

test('a credit count written as a digit string above one closes the same circuit', async () => {
  const {provider, calls} = harness({reply: () => json({results: [result], usage: {credits: '2'}})});
  await rejectsCode(provider.request(logical(), WEB), 'provider-unexpected-credit-usage');
  await rejectsCode(provider.request(logical(), WEB), 'provider-unexpected-credit-usage');
  assert.equal(calls.length, 1);
  assert.equal(provider.state().requiresManualReset, true);
});

test('a credit count written as a decimal string above one closes the same circuit', async () => {
  const {provider, calls} = harness({reply: () => json({results: [result], usage: {credits: '2.0'}})});
  await rejectsCode(provider.request(logical(), WEB), 'provider-unexpected-credit-usage');
  await rejectsCode(provider.request(logical(), WEB), 'provider-unexpected-credit-usage');
  assert.equal(calls.length, 1);
  assert.equal(provider.state().requiresManualReset, true);
  const one = harness({reply: () => json({results: [result], usage: {credits: '1.0'}})});
  assert.deepEqual(await one.provider.request(logical(), WEB), {results: [{...result, engine: 'tavily'}]});
  const wide = harness({reply: () => json({results: [result], usage: {credits: '1000000000'}})});
  await rejectsCode(wide.provider.request(logical(), WEB), 'provider-unexpected-credit-usage');
  assert.equal(wide.calls.length, 1);
});

test('empty successful search is represented faithfully and does not promise coverage', async () => {
  const {provider} = harness({reply: () => json({results: []})});
  assert.deepEqual(await provider.request(logical(), WEB), {results: []});
  assert.equal(provider.state().status, 'configured-not-probed');
});

test('one immutable provider policy forbids both sharing mechanisms and pagination', () => {
  assert.deepEqual(TAVILY_POLICY, {reuseQueries: false, shareSearches: false, maxPage: 1, requestTimeoutMs: 10500});
});
