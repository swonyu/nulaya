import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setImmediate as settle} from 'node:timers/promises';
import {AccessError} from '../../../services/search/src/network.ts';

// Candidate-source proof only: retain the real adapter, policy and Worker route.
// The sole platform stub is the DurableObject base class. Do not update vendor
// files or mistake this Node fixture for an exact-workerd/released-bundle test.
const originalFetch = globalThis.fetch;
const forbiddenFetches = [];
const swallowedTransportAssertions = [];
globalThis.fetch = async input => {
  forbiddenFetches.push(String(input));
  throw new Error('Unexpected real outbound request in diagnostic regression.');
};
after(() => {
  globalThis.fetch = originalFetch;
  assert.deepEqual(forbiddenFetches, [], 'Every transport must be injected.');
  assert.deepEqual(swallowedTransportAssertions, [], 'Fail-closed production catches must not hide fixture assertions.');
});

const inspectorURL = new URL('../worker/fixed-aya-inspector.mjs', import.meta.url);
let inspectorSource = readFileSync(inspectorURL, 'utf8');
for (const name of ['network.ts', 'robots.ts', 'provider-cooldown.ts', 'inspect.ts', 'extract.ts']) {
  const literal = "'../vendor/nulaya/services/search/src/" + name + "'";
  assert.equal(inspectorSource.split(literal).length, 2, 'Expected one source import: ' + name);
  inspectorSource = inspectorSource.replace(literal,
    JSON.stringify(new URL('../../../services/search/src/' + name, import.meta.url).href));
}
assert.equal(inspectorSource.includes("'../vendor/"), false);
const inspectorModule = 'data:text/javascript;base64,' + Buffer.from(inspectorSource).toString('base64');
const {FixedMerchantInspector} = await import(inspectorModule);

const entryURL = new URL('../worker/index.mjs', import.meta.url);
let entry = readFileSync(entryURL, 'utf8');
const platformImport = "import {DurableObject} from 'cloudflare:workers';";
assert.equal(entry.split(platformImport).length, 2);
entry = entry.replace(platformImport,
  'class DurableObject {constructor(ctx, env) {this.ctx = ctx; this.env = env;}}');
entry = entry.replace(/from (['"])(\.\.?\/[^'"]+)\1/g, (_match, _quote, path) => {
  const target = path === './fixed-aya-inspector.mjs' ? inspectorModule
    : path.startsWith('../vendor/nulaya/')
      ? new URL('../../../' + path.slice('../vendor/nulaya/'.length), import.meta.url).href
      : new URL(path, entryURL).href;
  return 'from ' + JSON.stringify(target);
});
const {createWorkerModule} = await import('data:text/javascript;base64,' + Buffer.from(entry).toString('base64'));

const ORIGINS = {aya: 'https://www.aya.app', seera: 'https://seerashop.com'};
const PRIVATE = 'private-shopper-diagnostic-sentinel';
const PUBLIC_MESSAGE = 'The store access policy could not be checked. Open the original page to check the details.';
const page = (merchant = 'seera', suffix = 'first') => ORIGINS[merchant] + '/products/' + PRIVATE + '-' + suffix;
const robotsURL = merchant => ORIGINS[merchant] + '/robots.txt';
const allow = () => new Response('User-agent: DitharBot\nAllow: /products/\n',
  {headers: {'content-type': 'text/plain'}});
function product(url) {
  return new Response('<script type="application/ld+json">' + JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Product', name: 'Controlled diagnostic fixture',
    sku: 'DIAGNOSTIC-FIXTURE', offers: {'@type': 'Offer', price: '157.00',
      priceCurrency: 'SAR', availability: 'https://schema.org/InStock', url},
  }) + '</script>', {headers: {'content-type': 'text/html'}});
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
}
function inspectionShape(value) {
  assert.equal(Number.isFinite(Date.parse(value.observedAt)), true);
  const {observedAt, ...shape} = value;
  return shape;
}
function assertUnavailable(value, url) {
  assert.deepEqual(inspectionShape(value), {
    status: 'unavailable', sourceUrl: url, products: [],
    warnings: ['robots-unavailable'], message: PUBLIC_MESSAGE,
  });
}
function assertDiagnostic(event, expected) {
  assert.deepEqual(event, expected, 'Only fixed merchant, allowlisted reason and optional status are emitted.');
  assert.equal(Object.isFrozen(event), true);
  assert.deepEqual(Reflect.ownKeys(event).sort(), Object.keys(expected).sort());
  assert.doesNotMatch(JSON.stringify(event), /private-shopper|https?:|cookie|authorization|raw-error|customer/i);
}
function assertNegativePolicy(inspector, merchant) {
  const policy = inspector.robotsCache.get(ORIGINS[merchant]);
  assert.ok(policy);
  assert.deepEqual(Object.keys(policy).sort(), ['allow', 'expires', 'reason', 'text']);
  assert.equal(policy.text, null);
  assert.equal(policy.allow, false);
  assert.equal(policy.reason, 'robots-unavailable');
  assert.equal(inspector.cache.size, 0);
  assert.equal(inspector.cacheBytes, 0);
  assert.doesNotMatch(JSON.stringify(policy), /private-shopper|httpStatus|merchant/);
}
function requestContract(request) {
  assert.equal(request.method, 'GET');
  assert.equal(request.redirect, 'manual');
  assert.equal(request.cache, 'no-store');
  assert.equal(request.headers.get('user-agent'), 'DitharBot/0.1 (product comparison; respects robots.txt)');
  assert.equal(request.headers.get('accept-encoding'), 'identity');
  assert.equal(request.headers.has('cookie'), false);
  assert.equal(request.headers.has('authorization'), false);
}
async function checkedTransport(transport, request) {
  try {requestContract(request); return await transport(request);}
  catch (error) {
    if (error?.code === 'ERR_ASSERTION') swallowedTransportAssertions.push(error.message);
    throw error;
  }
}
function makeInspector(transport, onPolicyUnavailable, options = {}) {
  return new FixedMerchantInspector({minHostIntervalMs: 0,
    transport: request => checkedTransport(transport, request), onPolicyUnavailable, ...options});
}
function makeWorker(transport, {diagnostic = () => {}, useDefaultSink = false, flags = {NULAYA_SEERA_INSPECTION_ENABLED: 'true'}} = {}) {
  const counts = {provider: 0, storage: 0};
  const implementation = createWorkerModule({
    merchantTransport: request => checkedTransport(transport, request),
    providerTransport: () => {counts.provider++; throw new Error('Provider must not run.');},
    ...(!useDefaultSink ? {inspectionPolicyDiagnostic: diagnostic} : {}),
  });
  const storage = new Proxy({}, {get() {counts.storage++; throw new Error('Inspection must not access storage.');}});
  const env = {NULAYA_PUBLIC_ORIGIN: 'https://nulaya-fixture.example', NULAYA_WORKER_ENABLED: 'true',
    NULAYA_CONTAINER_ENABLED: 'false', SEARCH_PROVIDER: 'disabled', NULAYA_CORS_ORIGINS: '', ...flags};
  const instance = new implementation.NulayaSearchContainer({storage}, env);
  return {instance, counts, post: (url, {signal} = {}) => instance.fetch(new Request(env.NULAYA_PUBLIC_ORIGIN + '/v1/inspect', {
    method: 'POST', headers: {'content-type': 'application/json', 'x-dithar-client-ip': '192.0.2.17'},
    body: JSON.stringify({url}), signal,
  }))};
}
function assertReleased(worker) {
  assert.deepEqual(worker.counts, {provider: 0, storage: 0});
  assert.equal(worker.instance.activeRequests, 0);
  assert.equal(worker.instance.activeInspections, 0);
}

for (const merchant of ['aya', 'seera']) for (const status of [401, 403, 429]) {
  test(`${merchant} robots ${status}: one frozen private event per fresh negative policy, none on cache hits`, async t => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const calls = [], events = [];
    const inspector = makeInspector(async request => {
      calls.push(request.url);
      assert.equal(request.url, robotsURL(merchant), 'A refused policy must not dispatch a product request.');
      return new Response(PRIVATE, {status, headers: {'x-customer': PRIVATE, 'set-cookie': PRIVATE}});
    }, event => {events.push(event);});
    for (const suffix of ['first', 'second']) assertUnavailable(await inspector.inspect(page(merchant, suffix)), page(merchant, suffix));
    assert.deepEqual(calls, [robotsURL(merchant)]);
    assert.equal(events.length, 1);
    assertDiagnostic(events[0], {merchant, reason: 'http-status', httpStatus: status});
    assert.throws(() => {events[0].reason = PRIVATE;}, TypeError);
    assertNegativePolicy(inspector, merchant);
    // Advance to the real policy/backoff boundary; mutating only the policy
    // cache cannot erase a separately observed merchant retry floor.
    now += 60_000;
    assertUnavailable(await inspector.inspect(page(merchant, 'third')), page(merchant, 'third'));
    assert.deepEqual(calls, [robotsURL(merchant), robotsURL(merchant)]);
    assert.equal(events.length, 2);
    assertDiagnostic(events[1], {merchant, reason: 'http-status', httpStatus: status});
  });
}

test('one shared inspector keeps fixed merchant labels and negative policy caches origin-scoped', async () => {
  const events = [], calls = [];
  const inspector = makeInspector(async request => {calls.push(request.url); return new Response('', {status: 503});},
    event => {events.push(event);});
  for (const merchant of ['aya', 'seera', 'aya', 'seera']) assertUnavailable(await inspector.inspect(page(merchant)), page(merchant));
  assert.deepEqual(calls, [robotsURL('aya'), robotsURL('seera')]);
  assert.equal(inspector.robotsCache.size, 2);
  assert.deepEqual(events, [{merchant: 'aya', reason: 'http-status', httpStatus: 503},
    {merchant: 'seera', reason: 'http-status', httpStatus: 503}]);
});

for (const [name, policy, expectedStatus, warning] of [
  ['allowed robots', allow, 'ok'],
  ['missing robots404', () => new Response('', {status: 404}), 'ok'],
  ['missing robots410', () => new Response('', {status: 410}), 'ok'],
  ['parsed Disallow', () => new Response('User-agent: *\nDisallow: /products/\n', {headers: {'content-type': 'text/plain'}}), 'blocked', 'robots-blocked'],
]) {
  test(`${name} never emits an unavailable diagnostic`, async () => {
    const calls = [], events = [];
    const inspector = makeInspector(async request => {
      calls.push(request.url);
      return request.url === robotsURL('seera') ? policy() : product(request.url);
    }, event => {events.push(event);});
    const first = await inspector.inspect(page()), second = await inspector.inspect(page());
    assert.equal(first.status, expectedStatus);
    if (warning) assert.deepEqual(first.warnings, [warning]);
    else {assert.equal(first.products.length, 1); assert.deepEqual(first, second);}
    assert.deepEqual(events, []);
    assert.deepEqual(calls, expectedStatus === 'ok' ? [robotsURL('seera'), page()] : [robotsURL('seera')]);
  });
}

const refusalFixtures = [
  ['HTML content type', () => new Response(PRIVATE, {headers: {'content-type': 'text/html'}}), 'html-content-type', 200],
  ['HTML challenge body', () => new Response('<!doctype html><html>' + PRIVATE, {headers: {'content-type': 'text/plain'}}), 'html-body', 200],
  ['unsupported encoding', () => new Response(PRIVATE, {headers: {'content-encoding': 'gzip'}}), 'unsupported-content-encoding'],
  ['redirect', () => new Response(PRIVATE, {status: 302, headers: {location: 'https://private.invalid/' + PRIVATE}}), 'source-redirect-not-supported'],
  ['oversized headers', () => new Response(PRIVATE, {headers: {'x-customer': PRIVATE + 'x'.repeat(17_000)}}), 'source-headers-too-large'],
  ['oversized declared body', () => new Response(PRIVATE, {headers: {'content-length': '512001'}}), 'response-too-large'],
  ['oversized streamed body', () => new Response('x'.repeat(512_001)), 'response-too-large'],
  ['invalid response object', () => ({status: 200, body: PRIVATE}), 'source-invalid-response'],
  ['network exception', () => {throw new Error('raw-error https://private.invalid/' + PRIVATE);}, 'fetch-failed'],
  ['unknown access code', () => {throw new AccessError(PRIVATE, 'raw-error ' + PRIVATE);}, 'fetch-failed'],
];
for (const [name, response, reason, httpStatus] of refusalFixtures) {
  test(`private diagnostic distinguishes ${name} while the public refusal and cache stay unchanged`, async () => {
    const calls = [], events = [];
    const inspector = makeInspector(async request => {
      calls.push(request.url); assert.equal(request.url, robotsURL('seera')); return response();
    }, event => {events.push(event);});
    assertUnavailable(await inspector.inspect(page()), page());
    assertUnavailable(await inspector.inspect(page('seera', 'second')), page('seera', 'second'));
    assert.deepEqual(calls, [robotsURL('seera')]);
    assert.equal(events.length, 1);
    assertDiagnostic(events[0], {merchant: 'seera', reason, ...(httpStatus === undefined ? {} : {httpStatus})});
    assertNegativePolicy(inspector, 'seera');
  });
}

test('the actual robots-reader deadline emits one timeout event and negative-caches, without cancelling the whole inspection', {timeout: 2000}, async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const started = deferred(), late = deferred(), events = [], calls = [];
  const inspector = makeInspector(request => {calls.push(request.url); started.resolve(); return late.promise;},
    event => {events.push(event);});
  const pending = inspector.inspect(page());
  await started.promise;
  t.mock.timers.tick(5001); // Robots reader5000; the enclosing inspection remains within15000.
  assertUnavailable(await pending, page());
  assertUnavailable(await inspector.inspect(page('seera', 'second')), page('seera', 'second'));
  assert.deepEqual(calls, [robotsURL('seera')]);
  assert.equal(events.length, 1);
  assertDiagnostic(events[0], {merchant: 'seera', reason: 'timeout'});
  assertNegativePolicy(inspector, 'seera');
  late.reject(new Error('late raw-error ' + PRIVATE));
  await settle(); // Rejected late work is consumed, not an unhandled rejection or second event.
  assert.equal(events.length, 1);
});

test('an already-aborted caller dispatches nothing and emits or caches nothing', async () => {
  const controller = new AbortController(); controller.abort(new Error(PRIVATE));
  const events = []; let calls = 0;
  const inspector = makeInspector(() => {calls++; return allow();}, event => {events.push(event);});
  await assert.rejects(inspector.inspect(page(), {signal: controller.signal}), error => error.code === 'request-cancelled');
  assert.equal(calls, 0); assert.deepEqual(events, []);
  assert.equal(inspector.robotsCache.size, 0); assert.equal(inspector.cache.size, 0);
});

test('caller cancellation consumes a late body without a diagnostic/negative cache, and a later fresh inspection can succeed', {timeout: 2000}, async () => {
  const controller = new AbortController(), started = deferred(), late = deferred();
  const events = [], calls = []; let first = true, bodyCancelled = 0;
  const inspector = makeInspector(request => {
    calls.push(request.url);
    if (first) {first = false; started.resolve(); return late.promise;}
    return request.url.endsWith('/robots.txt') ? allow() : product(request.url);
  }, event => {events.push(event);});
  const pending = inspector.inspect(page(), {signal: controller.signal});
  await started.promise; controller.abort(new Error(PRIVATE));
  assert.deepEqual((await pending).warnings, ['request-cancelled']);
  assert.deepEqual(events, []); assert.equal(inspector.robotsCache.size, 0); assert.equal(inspector.cache.size, 0);
  assert.equal(inspector.active, false);
  late.resolve(new Response(new ReadableStream({cancel() {bodyCancelled++;}}), {status: 403}));
  await settle();
  assert.equal(bodyCancelled, 1); assert.deepEqual(events, []); assert.equal(inspector.robotsCache.size, 0);
  assert.equal((await inspector.inspect(page())).status, 'ok');
  assert.deepEqual(calls, [robotsURL('seera'), robotsURL('seera'), page()]);
  assert.deepEqual(events, []);
});

test('an expired whole-inspection deadline suppresses the private sink and negative cache, including a late rejection', {timeout: 2000}, async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const started = deferred(), late = deferred(), events = [];
  const inspector = makeInspector(() => {started.resolve(); return late.promise;}, event => {events.push(event);}, {timeoutMs: 50});
  const pending = inspector.inspect(page());
  await started.promise; t.mock.timers.tick(51);
  const result = await pending;
  assert.equal(result.status, 'unavailable'); assert.deepEqual(result.warnings, ['timeout']);
  assert.deepEqual(events, []); assert.equal(inspector.robotsCache.size, 0); assert.equal(inspector.cache.size, 0);
  assert.equal(inspector.active, false);
  late.reject(new Error('late raw-error ' + PRIVATE)); await settle();
  assert.deepEqual(events, []); assert.equal(inspector.robotsCache.size, 0);
});

const failedObservers = {
  throws: () => {throw new Error(PRIVATE);},
  rejects: () => Promise.reject(new Error(PRIVATE)),
  pending: () => new Promise(() => {}),
};
for (const [kind, fail] of Object.entries(failedObservers)) {
  test(`an observer that ${kind} cannot alter the public refusal, cache or inspector admission`, {timeout: 2000}, async () => {
    const events = []; let calls = 0;
    const inspector = makeInspector(() => {calls++; return new Response(PRIVATE, {status: 403});},
      event => {events.push(event); return fail();});
    assertUnavailable(await inspector.inspect(page()), page());
    assertUnavailable(await inspector.inspect(page('seera', 'second')), page('seera', 'second'));
    await settle();
    assert.equal(calls, 1); assert.equal(events.length, 1); assertNegativePolicy(inspector, 'seera');
    assert.equal(inspector.active, false);
  });
}

for (const merchant of ['aya', 'seera']) {
  test(`actual Worker ${merchant} /v1/inspect sends the reason only to its injected private sink`, async () => {
    const events = [], calls = [];
    const worker = makeWorker(request => {
      calls.push(request.url); assert.equal(request.url, robotsURL(merchant));
      return new Response(PRIVATE, {status: 429, headers: {'x-customer': PRIVATE, 'set-cookie': PRIVATE}});
    }, {flags: {[`NULAYA_${merchant.toUpperCase()}_INSPECTION_ENABLED`]: 'true'}, diagnostic: event => {events.push(event);}});
    const response = await worker.post(page(merchant));
    assert.equal(response.status, 200); assertUnavailable(await response.json(), page(merchant));
    assert.deepEqual(calls, [robotsURL(merchant)]); assert.equal(events.length, 1);
    assertDiagnostic(events[0], {merchant, reason: 'http-status', httpStatus: 429});
    assertReleased(worker);
  });
}

test('the production-default console sink uses only its fixed label and sanitized frozen event', async () => {
  const warning = console.warn, logged = [];
  console.warn = (...args) => {logged.push(args);};
  try {
    const worker = makeWorker(() => {throw new Error('raw-error https://private.invalid/' + PRIVATE);}, {useDefaultSink: true});
    const response = await worker.post(page());
    assert.equal(response.status, 200); assertUnavailable(await response.json(), page());
    assert.equal(logged.length, 1); assert.equal(logged[0].length, 2);
    assert.equal(logged[0][0], 'nulaya-inspection-policy-unavailable');
    assertDiagnostic(logged[0][1], {merchant: 'seera', reason: 'fetch-failed'});
    assert.doesNotMatch(JSON.stringify(logged), /private-shopper|https?:|cookie|authorization|raw-error|customer/i);
    assertReleased(worker);
  } finally {console.warn = warning;}
});

for (const [kind, fail] of Object.entries(failedObservers)) {
  test(`actual Worker sink that ${kind} preserves HTTP200/public refusal and releases all admission`, {timeout: 2000}, async () => {
    const worker = makeWorker(() => new Response(PRIVATE, {status: 403}), {diagnostic: fail});
    const response = await worker.post(page());
    assert.equal(response.status, 200); assertUnavailable(await response.json(), page());
    await settle(); assertReleased(worker); assertNegativePolicy(worker.instance.inspector, 'seera');
  });
}

test('actual Worker cancellation suppresses its sink/cache and returns499 after releasing admission, even with late work', {timeout: 2000}, async () => {
  const controller = new AbortController(), started = deferred(), late = deferred(), events = [];
  const worker = makeWorker(() => {started.resolve(); return late.promise;}, {diagnostic: event => {events.push(event);}});
  const pending = worker.post(page(), {signal: controller.signal});
  await started.promise; controller.abort(new Error(PRIVATE));
  const response = await pending;
  assert.equal(response.status, 499); assert.deepEqual(await response.json(), {error: 'request-cancelled'});
  assertReleased(worker); assert.deepEqual(events, []);
  assert.equal(worker.instance.inspector.robotsCache.size, 0); assert.equal(worker.instance.inspector.cache.size, 0);
  late.reject(new Error('late raw-error ' + PRIVATE)); await settle();
  assert.deepEqual(events, []); assert.equal(worker.instance.inspector.robotsCache.size, 0);
});

test('disabled and unsupported inspection routes emit no policy diagnostic and touch no outbound/storage seam', async () => {
  for (const [url, flags] of [[page(), {}], ['https://other-merchant.example.org/products/item', {NULAYA_SEERA_INSPECTION_ENABLED: 'true'}]]) {
    const events = []; let calls = 0;
    const worker = makeWorker(() => {calls++; throw new Error('No policy fetch expected.');}, {flags, diagnostic: event => {events.push(event);}});
    const response = await worker.post(url), value = await response.json();
    assert.equal(response.status, 200); assert.equal(value.status, 'unavailable');
    assert.deepEqual(value.products, []); assert.equal(calls, 0); assert.deepEqual(events, []);
    assertReleased(worker);
  }
});
