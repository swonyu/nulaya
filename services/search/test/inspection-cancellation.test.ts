import test from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners, once} from 'node:events';
import {request} from 'node:http';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {ProductInspector} from '../src/inspect.ts';
import {SafeHttpClient} from '../src/network.ts';
import type {HttpResult} from '../src/network.ts';
import {SearchService} from '../src/search.ts';
import {createDitharServer} from '../src/server.ts';

const PAGE = 'https://shop.example.org/products/cancellation-fixture';
function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {resolve = done;});
  return {promise, resolve};
}
const document = '<script type="application/ld+json">' + JSON.stringify({
  '@context': 'https://schema.org', '@type': 'Product', name: 'Synthetic black abaya', sku: 'CANCEL-FIXTURE',
  offers: {'@type': 'Offer', url: PAGE, price: '100', priceCurrency: 'SAR'},
}) + '</script>';

function fixture({holdProduct = false, policyStatus = 200}: {holdProduct?: boolean; policyStatus?: number} = {}) {
  const policyStarted = gate<void>(), policyRelease = gate<void>();
  const productStarted = gate<void>(), productRelease = gate<void>();
  const calls: string[] = [];
  const client = new SafeHttpClient({
    resolve: async () => [{address: '93.184.216.34', family: 4}],
    transport: async url => {
      calls.push(url.pathname);
      if (url.pathname === '/robots.txt') {
        policyStarted.resolve(); await policyRelease.promise;
        return {status: policyStatus, headers: {'content-type': 'text/plain', ...(policyStatus === 429 ? {'retry-after': '120'} : {})},
          body: 'User-agent: *\nAllow: /', url: url.href} as HttpResult;
      }
      productStarted.resolve();
      if (holdProduct) await productRelease.promise;
      return {status: 200, headers: {'content-type': 'text/html'}, body: document, url: url.href};
    },
  });
  return {inspector: new ProductInspector({client, minHostIntervalMs: 0}), calls,
    policyStarted, policyRelease, productStarted, productRelease};
}

test('last caller cancellation during policy work prevents a new product dispatch or retained result', async () => {
  const f = fixture(), controller = new AbortController();
  const work = f.inspector.inspect(PAGE, {signal: controller.signal});
  const outcome = work.then(value => ({value}), error => ({error}));
  await f.policyStarted.promise;
  controller.abort();
  await nextTurn();
  assert.equal(f.inspector.inFlight.size, 1, 'producer cleanup still owns its entry');
  f.policyRelease.resolve();
  const result = await outcome;
  assert.ok('error' in result && result.error.code === 'request-cancelled');
  assert.deepEqual(f.calls, ['/robots.txt']);
  assert.equal(f.inspector.cache.size, 0);
  assert.equal(f.inspector.robots.cache.size, 0, 'cancelled-only policy work must not install a cached refusal');
  assert.equal(f.inspector.inFlight.size, 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('one cancelled caller cannot abort another caller sharing the same inspection', async () => {
  const f = fixture(), first = new AbortController(), second = new AbortController();
  const a = f.inspector.inspect(PAGE, {signal: first.signal}).then(value => ({value}), error => ({error}));
  const b = f.inspector.inspect(PAGE, {signal: second.signal});
  await f.policyStarted.promise; first.abort(); f.policyRelease.resolve();
  const [cancelled, kept] = await Promise.all([a, b]);
  assert.ok('error' in cancelled && cancelled.error.code === 'request-cancelled');
  assert.equal(kept.status, 'ok'); assert.equal(kept.products.length, 1);
  assert.deepEqual(f.calls, ['/robots.txt', '/products/cancellation-fixture']);
  assert.equal(f.inspector.cache.size, 1); assert.equal(f.inspector.inFlight.size, 0);
  assert.equal(second.signal.aborted, false);
  assert.equal(getEventListeners(first.signal, 'abort').length, 0);
  assert.equal(getEventListeners(second.signal, 'abort').length, 0);
  const cached = await f.inspector.inspect(PAGE);
  assert.deepEqual(cached, kept); assert.equal(f.calls.length, 2);
});

test('an uncontrolled interested caller also survives a cancelled co-waiter', async () => {
  const f = fixture(), controller = new AbortController();
  const kept = f.inspector.inspect(PAGE);
  const cancelled = f.inspector.inspect(PAGE, {signal: controller.signal}).then(value => ({value}), error => ({error}));
  await f.policyStarted.promise; controller.abort(); f.policyRelease.resolve();
  assert.equal((await kept).status, 'ok');
  const result = await cancelled; assert.ok('error' in result && result.error.code === 'request-cancelled');
  assert.equal(f.inspector.cache.size, 1); assert.equal(f.calls.length, 2);
});

test('cancellation during a product read waits for cleanup and cannot warm the cache', async () => {
  const f = fixture({holdProduct: true}), controller = new AbortController();
  f.policyRelease.resolve();
  const outcome = f.inspector.inspect(PAGE, {signal: controller.signal}).then(value => ({value}), error => ({error}));
  await f.productStarted.promise; controller.abort(); await nextTurn();
  assert.equal(f.inspector.inFlight.size, 1);
  f.productRelease.resolve();
  const result = await outcome; assert.ok('error' in result && result.error.code === 'request-cancelled');
  assert.equal(f.inspector.cache.size, 0); assert.equal(f.inspector.inFlight.size, 0);
  assert.equal((await f.inspector.inspect(PAGE)).status, 'ok');
  assert.equal(f.calls.filter(path => path !== '/robots.txt').length, 2, 'retry must inspect instead of reading a cancelled cache entry');
});

test('already cancelled callers cannot read even a valid cache entry', async () => {
  const f = fixture(); f.policyRelease.resolve();
  assert.equal((await f.inspector.inspect(PAGE)).status, 'ok');
  await assert.rejects(f.inspector.inspect(PAGE, {signal: AbortSignal.abort()}), {code: 'request-cancelled'});
  assert.equal(f.calls.length, 2);
});

test('a received merchant retry floor survives cancellation without installing cancelled policy data', async () => {
  const f = fixture({policyStatus: 429}), controller = new AbortController();
  const outcome = f.inspector.inspect(PAGE, {signal: controller.signal}).then(value => ({value}), error => ({error}));
  await f.policyStarted.promise; controller.abort(); f.policyRelease.resolve();
  const result = await outcome; assert.ok('error' in result && result.error.code === 'request-cancelled');
  assert.equal(f.inspector.robots.cooldowns.waiting(new URL(PAGE).origin), true);
  assert.equal(f.inspector.robots.cache.size, 0); assert.equal(f.inspector.cache.size, 0);
  const later = await f.inspector.inspect(PAGE);
  assert.equal(later.status, 'unavailable'); assert.deepEqual(f.calls, ['/robots.txt']);
});

test('HTTP client disconnect reaches the real inspector before the next merchant dispatch', {timeout: 5000}, async () => {
  const f = fixture(), closed = gate<void>(), finished = gate<void>();
  const original = f.inspector.inspect.bind(f.inspector);
  f.inspector.inspect = async (...args) => {try {return await original(...args);} finally {finished.resolve();}};
  const server = createDitharServer({search: new SearchService(), inspector: f.inspector, corsOrigins: [], trustedProxyIPs: []});
  server.on('request', (_req, res) => res.once('close', () => closed.resolve()));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const body = JSON.stringify({url: PAGE});
  const req = request({hostname: '127.0.0.1', port: address.port, method: 'POST', path: '/v1/inspect',
    headers: {'content-type': 'application/json', 'content-length': Buffer.byteLength(body)}});
  req.on('error', () => {});
  try {
    req.end(body); await f.policyStarted.promise; req.destroy(); await closed.promise;
    f.policyRelease.resolve(); await finished.promise;
    assert.deepEqual(f.calls, ['/robots.txt']);
    assert.equal(f.inspector.cache.size, 0); assert.equal(f.inspector.inFlight.size, 0);
  } finally {
    f.policyRelease.resolve(); f.productRelease.resolve(); req.destroy();
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('a new caller cannot join a producer abandoned before its bounded cleanup completes', async () => {
  const f = fixture(), controller = new AbortController();
  const abandoned = f.inspector.inspect(PAGE, {signal: controller.signal}).then(value => ({value}), error => ({error}));
  await f.policyStarted.promise; controller.abort();
  await assert.rejects(f.inspector.inspect(PAGE), {code: 'inspection-busy'});
  assert.deepEqual(f.calls, ['/robots.txt']);
  f.policyRelease.resolve();
  const cancelled = await abandoned; assert.ok('error' in cancelled && cancelled.error.code === 'request-cancelled');
  assert.equal(f.inspector.inFlight.size, 0);
  assert.equal((await f.inspector.inspect(PAGE)).status, 'ok');
  assert.equal(f.inspector.cache.size, 1);
});

test('cancelling a different product cannot overwrite healthy shared-origin robots policy', async () => {
  const started = [gate<void>(), gate<void>()], releases = [gate<void>(), gate<void>()];
  const first = new AbortController(), second = new AbortController();
  const alternate = 'https://shop.example.org/products/healthy-sibling';
  const calls: string[] = []; let policyCalls = 0;
  const client = new SafeHttpClient({resolve: async () => [{address: '93.184.216.34', family: 4}], transport: async url => {
    calls.push(url.pathname);
    if (url.pathname === '/robots.txt') {
      const index = policyCalls++; started[index].resolve(); await releases[index].promise;
      if (index === 0) throw new Error('Synthetic cancelled caller transport failure');
      return {status: 200, headers: {'content-type': 'text/plain'}, body: 'User-agent: *\nAllow: /', url: url.href};
    }
    return {status: 200, headers: {'content-type': 'text/html'}, body: document.replaceAll(PAGE, alternate), url: url.href};
  }});
  const inspector = new ProductInspector({client, minHostIntervalMs: 0});
  const abandoned = inspector.inspect(PAGE, {signal: first.signal}).then(value => ({value}), error => ({error}));
  await started[0].promise;
  const healthy = inspector.inspect(alternate, {signal: second.signal});
  await started[1].promise; first.abort(); releases[1].resolve();
  const kept = await healthy; assert.equal(kept.status, 'ok');
  const policy = structuredClone(inspector.robots.cache.get(new URL(PAGE).origin));
  releases[0].resolve();
  const cancelled = await abandoned; assert.ok('error' in cancelled && cancelled.error.code === 'request-cancelled');
  assert.deepEqual(inspector.robots.cache.get(new URL(PAGE).origin), policy);
  assert.ok(policy?.allow);
  assert.deepEqual(calls, ['/robots.txt', '/robots.txt', '/products/healthy-sibling']);
  assert.equal(inspector.cache.size, 1); assert.equal(inspector.inFlight.size, 0);
  assert.equal(getEventListeners(first.signal, 'abort').length, 0);
  assert.equal(getEventListeners(second.signal, 'abort').length, 0);
});
