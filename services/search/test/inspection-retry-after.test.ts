import test from 'node:test';
import assert from 'node:assert/strict';
import {RobotsPolicy} from '../src/robots.ts';
import {ProductInspector} from '../src/inspect.ts';
import {SafeHttpClient, nodeTransport, type HttpResult} from '../src/network.ts';
import {createServer} from 'node:http';

const start = Date.UTC(2026, 10, 19, 10);
const denied = (policy: RobotsPolicy, url = 'https://shop.sa/products/one') =>
  assert.rejects(policy.requireAllowed(new URL(url)), {code: 'robots-unavailable'});

for (const status of [429, 503]) {
  for (const kind of ['seconds', 'http-date'] as const) {
    test(`robots ${status} respects ${kind} Retry-After across products until its exact boundary`, async t => {
      let now = start, calls = 0;
      t.mock.method(Date, 'now', () => now);
      const header = kind === 'seconds' ? '600' : new Date(start + 600_000).toUTCString();
      const policy = new RobotsPolicy({get: async (url): Promise<HttpResult> => {
        calls++;
        return {status: calls === 1 ? status : 200, headers: {'retry-after': header},
          body: 'User-agent: *\nAllow: /', url};
      }});
      await denied(policy);
      now += 60_000;
      await denied(policy, 'https://shop.sa/products/two');
      now = start + 599_999;
      await denied(policy);
      assert.equal(calls, 1, 'the merchant wait must not turn into a new robots fetch after 60 seconds');
      now++;
      await policy.requireAllowed(new URL('https://shop.sa/products/one'));
      assert.equal(calls, 2);
    });
  }

  test(`product ${status} applies the merchant wait to the origin, with independent other origins`, async t => {
    let now = start;
    t.mock.method(Date, 'now', () => now);
    const requests: string[] = [];
    const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}],
      transport: async (url): Promise<HttpResult> => {
        requests.push(url.href);
        if (url.pathname === '/robots.txt') return {status: 200, headers: {}, body: 'User-agent: *\nAllow: /', url: url.href};
        return {status: url.origin === 'https://shop.sa' ? status : 404, headers: {'retry-after': '600'}, body: '', url: url.href};
      }});
    const inspector = new ProductInspector({client, minHostIntervalMs: 0});
    const first = await inspector.inspect('https://shop.sa/products/one');
    assert.equal(first.status, status === 429 ? 'blocked' : 'unavailable');
    now = start + 1001;
    await assert.rejects(inspector.inspect('https://shop.sa/products/two'), {code: 'source-throttled'});
    const other = await inspector.inspect('https://other.sa/products/one');
    assert.equal(other.status, 'unavailable');
    assert.equal(requests.filter(url => url.startsWith('https://other.sa/')).length, 2);
    now = start + 599_999;
    await assert.rejects(inspector.inspect('https://shop.sa/products/one'), {code: 'source-throttled'});
    assert.equal(requests.filter(url => url.startsWith('https://shop.sa/')).length, 2);
    now++;
    await inspector.inspect('https://shop.sa/products/one');
    assert.equal(requests.filter(url => url.startsWith('https://shop.sa/')).length, 3);
  });
}

test('unrepresentable robots Retry-After never becomes a short or immediately expired wait', async t => {
  let now = start, calls = 0;
  t.mock.method(Date, 'now', () => now);
  const policy = new RobotsPolicy({get: async (url): Promise<HttpResult> => {
    calls++;
    return {status: 429, headers: {'retry-after': '9'.repeat(128)}, body: '', url};
  }});
  await denied(policy);
  now += 366 * 86_400_000;
  await denied(policy);
  assert.equal(calls, 1);
});

test('malformed and missing robots hints retain the existing one-minute fallback', async t => {
  let now = start;
  t.mock.method(Date, 'now', () => now);
  for (const hint of [undefined, '', '-1', '1e3', 'Infinity', 'Mon, 32 Nov 2026 10:00:00 GMT']) {
    now = start;
    let calls = 0;
    const policy = new RobotsPolicy({get: async (url): Promise<HttpResult> => {
      calls++;
      return {status: 429, headers: hint === undefined ? {} : {'retry-after': hint}, body: '', url};
    }});
    await denied(policy);
    now += 59_999;
    await denied(policy);
    assert.equal(calls, 1);
    now++;
    await denied(policy);
    assert.equal(calls, 2);
  }
});


test('policy cache churn cannot discard an active robots wait', async t => {
  let now = start, protectedCalls = 0;
  t.mock.method(Date, 'now', () => now);
  const policy = new RobotsPolicy({get: async (url): Promise<HttpResult> => {
    const protectedOrigin = url.startsWith('https://limited.sa/');
    if (protectedOrigin) protectedCalls++;
    return {status: protectedOrigin ? 429 : 200, headers: {'retry-after': '600'},
      body: 'User-agent: *\nAllow: /', url};
  }});
  await denied(policy, 'https://limited.sa/products/one');
  for (let index = 0; index < 205; index++)
    await policy.requireAllowed(new URL(`https://other${index}.sa/products/one`));
  now += 60_000;
  await denied(policy, 'https://limited.sa/products/two');
  assert.equal(protectedCalls, 1);
});

test('a redirect cannot make another request to an origin that already supplied a wait', async t => {
  t.mock.method(Date, 'now', () => start);
  const requests: string[] = [];
  const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}], transport: async (url): Promise<HttpResult> => {
    requests.push(url.href);
    if (url.pathname === '/robots.txt') return {status: 200, headers: {}, body: 'User-agent: *\nAllow: /', url: url.href};
    if (url.origin === 'https://entry.sa') return {status: 302, headers: {location: 'https://limited.sa/products/one'}, body: '', url: url.href};
    return {status: 429, headers: {'retry-after': '600'}, body: '', url: url.href};
  }});
  const inspector = new ProductInspector({client, minHostIntervalMs: 0});
  await inspector.inspect('https://entry.sa/products/one');
  const initialLimited = requests.filter(url => url.startsWith('https://limited.sa/')).length;
  const repeated = await inspector.inspect('https://entry.sa/products/two');
  assert.deepEqual(repeated.warnings, ['source-throttled']);
  assert.equal(requests.filter(url => url.startsWith('https://limited.sa/')).length, initialLimited);
});

test('a bounded 429 header is retained without reading its oversized stalled error body', {timeout: 2000}, async t => {
  const server = createServer((_req, res) => {
    res.writeHead(429, {'retry-after': '600', 'content-length': '1000000000'});
    res.flushHeaders();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const result = await nodeTransport(new URL(`http://127.0.0.1:${address.port}/rate-fixture`), {maxBytes: 1024, timeoutMs: 1000});
  assert.equal(result.status, 429);
  assert.equal(result.headers['retry-after'], '600');
  assert.equal(result.body, '');
});


function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {resolve = done;});
  return {promise, resolve};
}

for (const status of [429, 503]) {
  test(`a known product ${status} stops a concurrent request after its robots wait`, async t => {
    let now = start;
    t.mock.method(Date, 'now', () => now);
    const firstRobots = deferred<HttpResult>(), secondRobots = deferred<HttpResult>(), firstProduct = deferred<HttpResult>();
    const firstRobotsStarted = deferred<void>(), secondRobotsStarted = deferred<void>(), firstProductStarted = deferred<void>();
    let robotsCalls = 0;
    const requests: string[] = [];
    const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}], transport: async (url): Promise<HttpResult> => {
      requests.push(url.href);
      if (url.pathname === '/robots.txt') {
        if (++robotsCalls === 1) {firstRobotsStarted.resolve(); return firstRobots.promise;}
        secondRobotsStarted.resolve(); return secondRobots.promise;
      }
      if (url.pathname === '/products/one') {firstProductStarted.resolve(); return firstProduct.promise;}
      return {status: 404, headers: {}, body: '', url: url.href};
    }});
    const inspector = new ProductInspector({client});
    const first = inspector.inspect('https://shop.sa/products/one');
    await firstRobotsStarted.promise;
    now += 1001;
    const second = inspector.inspect('https://shop.sa/products/two');
    await secondRobotsStarted.promise;
    const allowed = {status: 200, headers: {}, body: 'User-agent: *\nAllow: /', url: 'https://shop.sa/robots.txt'};
    firstRobots.resolve(allowed);
    await firstProductStarted.promise;
    firstProduct.resolve({status, headers: {'retry-after': '600'}, body: '', url: 'https://shop.sa/products/one'});
    await first;
    assert.equal(inspector.cooldowns.waiting('https://shop.sa'), true);
    secondRobots.resolve(allowed);
    assert.deepEqual((await second).warnings, ['source-throttled']);
    assert.equal(requests.includes('https://shop.sa/products/two'), false, 'a prior robots admission cannot outlive a newly observed product wait');
  });
}

test('a concurrent robots Allow response cannot override an already observed refusal', async t => {
  t.mock.method(Date, 'now', () => start);
  const firstResponse = deferred<HttpResult>(), secondResponse = deferred<HttpResult>();
  let calls = 0;
  const policy = new RobotsPolicy({get: async () => ++calls === 1 ? firstResponse.promise : secondResponse.promise});
  const first = denied(policy, 'https://shop.sa/products/one');
  const second = denied(policy, 'https://shop.sa/products/two');
  firstResponse.resolve({status: 429, headers: {'retry-after': '600'}, body: '', url: 'https://shop.sa/robots.txt'});
  await first;
  secondResponse.resolve({status: 200, headers: {}, body: 'User-agent: *\nAllow: /', url: 'https://shop.sa/robots.txt'});
  await second;
});

test('a redirected robots refusal protects the response origin across requesting merchants', async t => {
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const requests: string[] = [];
  const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}], transport: async (url): Promise<HttpResult> => {
    requests.push(url.href);
    return url.origin === 'https://policy.sa'
      ? {status: 429, headers: {'retry-after': '600'}, body: '', url: url.href}
      : {status: 302, headers: {location: 'https://policy.sa/robots.txt'}, body: '', url: url.href};
  }});
  const policy = new RobotsPolicy(client);
  await denied(policy, 'https://first.sa/products/one');
  assert.equal(policy.cooldowns.waiting('https://first.sa'), true, 'the original access policy remains unavailable');
  await denied(policy, 'https://second.sa/products/one');
  assert.equal(policy.cooldowns.waiting('https://policy.sa'), true, 'the actual refusing origin keeps its advertised wait');
  assert.equal(requests.filter(url => url.startsWith('https://policy.sa/')).length, 1);
  now += 600_000;
  await denied(policy, 'https://second.sa/products/one');
  assert.equal(requests.filter(url => url.startsWith('https://policy.sa/')).length, 2);
});

test('robots redirects cannot contact an origin with an active product wait', async t => {
  t.mock.method(Date, 'now', () => start);
  const requests: string[] = [];
  const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}], transport: async (url): Promise<HttpResult> => {
    requests.push(url.href);
    if (url.origin === 'https://entry.sa') return {status: 302, headers: {location: 'https://limited.sa/robots.txt'}, body: '', url: url.href};
    if (url.pathname === '/robots.txt') return {status: 200, headers: {}, body: 'User-agent: *\nAllow: /', url: url.href};
    return {status: 429, headers: {'retry-after': '600'}, body: '', url: url.href};
  }});
  const inspector = new ProductInspector({client, minHostIntervalMs: 0});
  await inspector.inspect('https://limited.sa/products/one');
  const before = requests.filter(url => url.startsWith('https://limited.sa/')).length;
  assert.deepEqual((await inspector.inspect('https://entry.sa/products/one')).warnings, ['robots-unavailable']);
  assert.equal(requests.filter(url => url.startsWith('https://limited.sa/')).length, before);
});
