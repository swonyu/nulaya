import test from 'node:test';
import assert from 'node:assert/strict';
import {FixedMerchantInspector} from '../worker/fixed-aya-inspector.mjs';
import {errorResponse} from '../worker/http-api.mjs';

const start = Date.UTC(2026, 10, 19, 10);

for (const status of [429, 503]) {
  for (const location of ['robots', 'product']) {
    test(`fixed merchant ${location} ${status} preserves a long Retry-After without touching the other origin`, async t => {
      let now = start;
      t.mock.method(Date, 'now', () => now);
      const requests = [];
      const inspector = new FixedMerchantInspector({minHostIntervalMs: 0, transport: async request => {
        requests.push(request.url);
        const url = new URL(request.url);
        if (url.origin === 'https://www.aya.app' && (location === 'robots' ? url.pathname === '/robots.txt' : url.pathname !== '/robots.txt'))
          return new Response('', {status, headers: {'retry-after': '600'}});
        return url.pathname === '/robots.txt'
          ? new Response('User-agent: *\nAllow: /', {headers: {'content-type': 'text/plain'}})
          : new Response('', {status: 404});
      }});
      const first = await inspector.inspect('https://www.aya.app/products/one');
      assert.equal(first.status, location === 'product' && status === 429 ? 'blocked' : 'unavailable');
      now = start + 60_000;
      if (location === 'robots') {
        const second = await inspector.inspect('https://www.aya.app/products/two');
        assert.deepEqual(second.warnings, ['robots-unavailable']);
      } else {
        await assert.rejects(inspector.inspect('https://www.aya.app/products/two'), {code: 'source-throttled'});
      }
      await inspector.inspect('https://seerashop.com/products/one');
      assert.equal(requests.filter(url => url.startsWith('https://seerashop.com/')).length, 2);
      const ayaInitial = location === 'robots' ? 1 : 2;
      assert.equal(requests.filter(url => url.startsWith('https://www.aya.app/')).length, ayaInitial);
      now = start + 599_999;
      if (location === 'robots') await inspector.inspect('https://www.aya.app/products/one');
      else await assert.rejects(inspector.inspect('https://www.aya.app/products/one'), {code: 'source-throttled'});
      assert.equal(requests.filter(url => url.startsWith('https://www.aya.app/')).length, ayaInitial);
      now++;
      await inspector.inspect('https://www.aya.app/products/one');
      assert.equal(requests.filter(url => url.startsWith('https://www.aya.app/')).length, ayaInitial + 1);
    });
  }
}

test('fixed product rate limits without a valid hint receive a bounded one-minute backoff', async t => {
  let now = start;
  t.mock.method(Date, 'now', () => now);
  let productRequests = 0;
  const inspector = new FixedMerchantInspector({minHostIntervalMs: 0, transport: async request => {
    if (request.url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /', {headers: {'content-type': 'text/plain'}});
    productRequests++;
    return new Response('', {status: 429, headers: {'retry-after': 'not-a-date'}});
  }});
  await inspector.inspect('https://www.aya.app/products/one');
  now += 59_999;
  await assert.rejects(inspector.inspect('https://www.aya.app/products/two'), {code: 'source-throttled'});
  assert.equal(productRequests, 1);
  now++;
  await inspector.inspect('https://www.aya.app/products/one');
  assert.equal(productRequests, 2);
});


for (const location of ['robots', 'product']) {
  test(`fixed ${location} keeps an observed wait when unsupported error encoding prevents normal reading`, async t => {
    let now = start, calls = 0;
    t.mock.method(Date, 'now', () => now);
    const inspector = new FixedMerchantInspector({minHostIntervalMs: 0, transport: async request => {
      calls++;
      if (location === 'product' && request.url.endsWith('/robots.txt'))
        return new Response('User-agent: *\nAllow: /', {headers: {'content-type': 'text/plain'}});
      return new Response('', {status: 429, headers: {'retry-after': '600', 'content-encoding': 'gzip'}});
    }});
    await inspector.inspect('https://www.aya.app/products/one');
    const firstCalls = calls;
    now += 60_000;
    if (location === 'robots') {
      const next = await inspector.inspect('https://www.aya.app/products/two');
      assert.deepEqual(next.warnings, ['robots-unavailable']);
    } else await assert.rejects(inspector.inspect('https://www.aya.app/products/two'), {code: 'source-throttled'});
    assert.equal(calls, firstCalls);
  });
}

test('a known late product refusal retains its wait after caller cancellation without replaying transport', async t => {
  let now = start, calls = 0, releaseResponse;
  t.mock.method(Date, 'now', () => now);
  let productStarted;
  const ready = new Promise(resolve => {productStarted = resolve;});
  const inspector = new FixedMerchantInspector({minHostIntervalMs: 0, transport: request => {
    calls++;
    if (request.url.endsWith('/robots.txt'))
      return Promise.resolve(new Response('User-agent: *\nAllow: /', {headers: {'content-type': 'text/plain'}}));
    productStarted();
    return new Promise(resolve => {releaseResponse = resolve;});
  }});
  const controller = new AbortController();
  const pending = inspector.inspect('https://www.aya.app/products/one', {signal: controller.signal});
  await ready;
  controller.abort();
  const cancelled = await pending;
  assert.deepEqual(cancelled.warnings, ['request-cancelled']);
  releaseResponse(new Response('', {status: 429, headers: {'retry-after': '600'}}));
  await new Promise(resolve => setImmediate(resolve));
  now += 1001;
  await assert.rejects(inspector.inspect('https://www.aya.app/products/two'), {code: 'source-throttled'});
  assert.equal(calls, 2);
});


test('an actual fixed-inspector cooldown is an HTTP429 response rather than a bad request', async t => {
  t.mock.method(Date, 'now', () => start);
  const inspector = new FixedMerchantInspector({minHostIntervalMs: 0, transport: async request =>
    request.url.endsWith('/robots.txt')
      ? new Response('User-agent: *\nAllow: /', {headers: {'content-type': 'text/plain'}})
      : new Response('', {status: 429, headers: {'retry-after': '600'}})});
  await inspector.inspect('https://www.aya.app/products/one');
  let refusal;
  try {await inspector.inspect('https://www.aya.app/products/two');} catch (error) {refusal = error;}
  assert.ok(refusal);
  const response = errorResponse(refusal);
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error, 'source-throttled');
  assert.equal(response.headers.get('retry-after'), null, 'No numeric promise is invented.');
});


function deferred() {
  let resolve;
  const promise = new Promise(done => {resolve = done;});
  return {promise, resolve};
}

for (const location of ['robots', 'product']) {
  test(`a late cancelled ${location} refusal stops a new inspection already awaiting robots`, async t => {
    let now = start, robotsCalls = 0;
    t.mock.method(Date, 'now', () => now);
    const firstResponse = deferred(), nextRobots = deferred(), firstStarted = deferred(), nextRobotsStarted = deferred();
    const requests = [];
    const inspector = new FixedMerchantInspector({transport: request => {
      requests.push(request.url);
      if (request.url.endsWith('/robots.txt')) {
        if (++robotsCalls === 1) {
          if (location === 'robots') {firstStarted.resolve(); return firstResponse.promise;}
          return Promise.resolve(new Response('User-agent: *\nAllow: /', {headers: {'content-type': 'text/plain'}}));
        }
        nextRobotsStarted.resolve(); return nextRobots.promise;
      }
      if (request.url.endsWith('/products/one')) {firstStarted.resolve(); return firstResponse.promise;}
      return Promise.resolve(new Response('', {status: 404}));
    }});
    const controller = new AbortController();
    const first = inspector.inspect('https://www.aya.app/products/one', {signal: controller.signal});
    await firstStarted.promise;
    controller.abort();
    assert.deepEqual((await first).warnings, ['request-cancelled']);
    // Expire a previously successful policy naturally; no cache fields are edited.
    now += location === 'product' ? 900_001 : 1001;
    const second = inspector.inspect('https://www.aya.app/products/two');
    await nextRobotsStarted.promise;
    firstResponse.resolve(new Response('', {status: 429, headers: {'retry-after': '600'}}));
    await new Promise(resolve => setImmediate(resolve));
    const cooldown = location === 'robots' ? inspector.robotsCooldowns : inspector.cooldowns;
    assert.equal(cooldown.waiting('https://www.aya.app'), true);
    nextRobots.resolve(new Response('User-agent: *\nAllow: /', {headers: {'content-type': 'text/plain'}}));
    assert.deepEqual((await second).warnings, [location === 'robots' ? 'robots-unavailable' : 'source-throttled']);
    assert.equal(requests.includes('https://www.aya.app/products/two'), false);
  });
}
