import test from 'node:test';
import assert from 'node:assert/strict';
import {RobotsPolicy, type RobotsUnavailableDiagnostic} from '../src/robots.ts';
import {AccessError, type HttpResult} from '../src/network.ts';

const privateValue = 'https://private-shop.invalid/account?token=private-sentinel';
const product = new URL('https://shop.sa/products/one?private=private-sentinel');
const unavailable = {
  name: 'AccessError', code: 'robots-unavailable',
  message: 'The store access policy could not be checked. Open the original page to check the details.',
};

function response(status = 200, headers: Record<string, string> = {}, body = 'User-agent: *\nAllow: /'): HttpResult {
  return {status, headers, body, url: privateValue};
}

async function denied(policy: RobotsPolicy, url = product) {
  await assert.rejects(policy.requireAllowed(url), (error: unknown) => {
    assert.ok(error instanceof AccessError);
    assert.equal(error.name, unavailable.name);
    assert.equal(error.code, unavailable.code);
    assert.equal(error.message, unavailable.message);
    assert.deepEqual(Object.keys(error).sort(), ['code', 'name']);
    return true;
  });
}

test('unavailable HTTP policies emit only a fixed reason and bounded status', async () => {
  for (const status of [204, 301, 401, 403, 429, 500, 599]) {
    const events: RobotsUnavailableDiagnostic[] = [];
    const policy = new RobotsPolicy({get: async () => response(status, {'x-private': privateValue}, privateValue)},
      {onUnavailable: event => {events.push(event);}});
    await denied(policy);
    assert.deepEqual(events, [{reason: 'http-status', httpStatus: status}]);
    assert.equal(JSON.stringify(events).includes('private'), false);
  }
});

test('HTML and encoding failures report the original rejection branch without copying content', async () => {
  const cases = [
    {reply: response(200, {'content-type': 'text/html; private=' + privateValue}, privateValue), reason: 'html-content-type'},
    {reply: response(200, {'content-type': 'text/plain'}, '<!DOCTYPE html>' + privateValue), reason: 'html-body'},
    {reply: response(200, {}, '<HTML>' + privateValue), reason: 'html-body'},
    {reply: response(200, {'content-encoding': 'gzip'}, privateValue), reason: 'unsupported-content-encoding'},
    // Preserve the original exact encoding comparison; do not normalize it in this diagnostic change.
    {reply: response(200, {'content-encoding': 'Identity'}, privateValue), reason: 'unsupported-content-encoding'},
  ];
  for (const {reply, reason} of cases) {
    const events: RobotsUnavailableDiagnostic[] = [];
    await denied(new RobotsPolicy({get: async () => reply}, {onUnavailable: event => {events.push(event);}}));
    assert.deepEqual(events, [{reason, httpStatus: 200}]);
    assert.equal(JSON.stringify(events).includes('private'), false);
  }
});

test('missing policy, allowed policy and parsed Disallow never emit unavailable diagnostics', async () => {
  for (const reply of [response(404), response(410), response(200), response(200, {'content-encoding': 'identity'})]) {
    const events: RobotsUnavailableDiagnostic[] = [];
    await new RobotsPolicy({get: async () => reply}, {onUnavailable: event => {events.push(event);}}).requireAllowed(product);
    assert.deepEqual(events, []);
  }
  const events: RobotsUnavailableDiagnostic[] = [];
  const policy = new RobotsPolicy({get: async () => response(200, {}, 'User-agent: *\nDisallow: /')},
    {onUnavailable: event => {events.push(event);}});
  await assert.rejects(policy.requireAllowed(product), {
    code: 'robots-blocked',
    message: 'This store does not allow automated inspection of this page. Open the original page to check it.',
  });
  assert.deepEqual(events, []);
});

test('known transport guard errors retain only their allowlisted codes', async () => {
  const reasons = [
    'timeout', 'request-cancelled', 'source-redirect-not-supported', 'source-headers-too-large',
    'response-too-large', 'source-invalid-response', 'unsupported-content-encoding',
    'blocked-address', 'blocked-url', 'invalid-url', 'bad-redirect', 'too-many-redirects',
  ] as const;
  for (const reason of reasons) {
    const events: RobotsUnavailableDiagnostic[] = [];
    await denied(new RobotsPolicy({get: async () => {throw new AccessError(reason, privateValue);}},
      {onUnavailable: event => {events.push(event);}}));
    assert.deepEqual(events, [{reason}]);
    assert.equal(JSON.stringify(events).includes('private'), false);
  }
});

test('unknown errors and spoofed codes disclose no error text, properties or stack', async () => {
  for (const failure of [
    new Error(privateValue), new AccessError(privateValue, privateValue), privateValue,
    {code: 'timeout', message: privateValue, url: privateValue, stack: privateValue},
  ]) {
    const events: RobotsUnavailableDiagnostic[] = [];
    await denied(new RobotsPolicy({get: async () => {throw failure;}},
      {onUnavailable: event => {events.push(event);}}));
    assert.deepEqual(events, [{reason: 'fetch-failed'}]);
  }
});

test('out-of-range or non-integer upstream statuses are never copied into diagnostics', async () => {
  for (const status of [0, 99, 600, 200.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const events: RobotsUnavailableDiagnostic[] = [];
    await denied(new RobotsPolicy({get: async () => response(status)},
      {onUnavailable: event => {events.push(event);}}));
    assert.deepEqual(events, [{reason: 'http-status'}]);
  }
});

test('a changing AccessError code cannot substitute private text after allowlist validation', async () => {
  let reads = 0;
  const failure = new AccessError('timeout', privateValue);
  Object.defineProperty(failure, 'code', {get: () => ++reads <= 2 ? 'timeout' : privateValue});
  const events: RobotsUnavailableDiagnostic[] = [];
  await denied(new RobotsPolicy({get: async () => {throw failure;}},
    {onUnavailable: event => {events.push(event);}}));
  assert.deepEqual(events, [{reason: 'timeout'}]);
  assert.equal(JSON.stringify(events).includes('private'), false);
});

test('an error accessor that fails during diagnostic classification cannot change the public failure', async () => {
  let reads = 0;
  const failure = new AccessError('unknown', privateValue);
  Object.defineProperty(failure, 'code', {get: () => {
    if (++reads === 1) return 'unknown';
    throw new Error(privateValue);
  }});
  const events: RobotsUnavailableDiagnostic[] = [];
  await denied(new RobotsPolicy({get: async () => {throw failure;}},
    {onUnavailable: event => {events.push(event);}}));
  assert.deepEqual(events, [{reason: 'fetch-failed'}]);
});

test('a changing status cannot substitute private text after numeric bounds validation', async () => {
  let reads = 0;
  const reply = response(403);
  // It stays valid through the policy and bounds checks, then supplies a private value on a reread.
  Object.defineProperty(reply, 'status', {get: () => ++reads <= 6 ? 403 : privateValue});
  const events: RobotsUnavailableDiagnostic[] = [];
  await denied(new RobotsPolicy({get: async () => reply}, {onUnavailable: event => {events.push(event);}}));
  assert.deepEqual(events, [{reason: 'http-status', httpStatus: 403}]);
  assert.equal(JSON.stringify(events).includes('private'), false);
});

test('a fresh failed policy emits after cache installation; repeats stay quiet until the existing expiry', async t => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const requests: string[] = [];
  const events: RobotsUnavailableDiagnostic[] = [];
  const policy: RobotsPolicy = new RobotsPolicy({get: async (url, options) => {
    requests.push(url);
    const {beforeDispatch, ...limits} = options ?? {};
    assert.deepEqual(limits, {maxBytes: 512_000, timeoutMs: 5000});
    assert.equal(typeof beforeDispatch, 'function');
    assert.doesNotThrow(() => beforeDispatch!(new URL(url)));
    return response(403);
  }}, {onUnavailable: event => {
    assert.equal(Object.isFrozen(event), true);
    assert.deepEqual(policy.cache.get(product.origin), {
      expires: now + 60_000, text: null, allow: false, reason: 'robots-unavailable',
    });
    events.push(event);
  }});
  await denied(policy);
  await denied(policy, new URL('https://shop.sa/products/two'));
  now += 59_999;
  await denied(policy, new URL('https://shop.sa/products/three'));
  assert.deepEqual(requests, ['https://shop.sa/robots.txt']);
  assert.deepEqual(events, [{reason: 'http-status', httpStatus: 403}]);
  now++;
  await denied(policy, new URL('https://shop.sa/products/four'));
  assert.deepEqual(requests, ['https://shop.sa/robots.txt', 'https://shop.sa/robots.txt']);
  assert.equal(events.length, 2);
});

test('the observer sees a detached frozen record and cannot rewrite the cached policy', async () => {
  let reported: RobotsUnavailableDiagnostic | undefined;
  let mutationRejected = false;
  const policy = new RobotsPolicy({get: async () => response(403)}, {onUnavailable: event => {
    reported = event;
    try {Object.assign(event, {reason: 'timeout', url: privateValue});}
    catch (error) {mutationRejected = error instanceof TypeError;}
  }});
  await denied(policy);
  assert.deepEqual(reported, {reason: 'http-status', httpStatus: 403});
  assert.equal(Object.isFrozen(reported), true);
  assert.equal(mutationRejected, true);
  assert.equal(policy.cache.get(product.origin)?.reason, 'robots-unavailable');
});

for (const kind of ['synchronous throw', 'rejected promise'] as const) {
  test(`an observer ${kind} cannot replace the public failure or invalidate its negative cache`, async () => {
    let gets = 0, reports = 0;
    const policy = new RobotsPolicy({get: async () => {gets++; return response(429);}}, {onUnavailable: () => {
      reports++;
      if (kind === 'synchronous throw') throw new Error(privateValue);
      return Promise.reject(new Error(privateValue));
    }});
    await denied(policy);
    await denied(policy, new URL('https://shop.sa/products/two'));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(gets, 1);
    assert.equal(reports, 1);
  });
}

test('a pending observer is not awaited by policy checks', {timeout: 1000}, async () => {
  let calls = 0;
  const policy = new RobotsPolicy({get: async () => response(403)}, {onUnavailable: () => {
    calls++;
    return new Promise<void>(() => {});
  }});
  await denied(policy);
  assert.equal(calls, 1);
});

test('social-link-only remains the original exception and installs no policy or diagnostic', async () => {
  const failure = new AccessError('social-link-only', privateValue);
  const events: RobotsUnavailableDiagnostic[] = [];
  const policy = new RobotsPolicy({get: async () => {throw failure;}}, {onUnavailable: event => {events.push(event);}});
  await assert.rejects(policy.requireAllowed(product), error => error === failure);
  assert.equal(policy.cache.size, 0);
  assert.deepEqual(events, []);
});

test('without an observer, existing cache shape, TTLs and public decisions remain unchanged', async t => {
  const now = 2_000_000;
  t.mock.method(Date, 'now', () => now);
  const allowed = new RobotsPolicy({get: async () => response(200)});
  await allowed.requireAllowed(product);
  assert.deepEqual(allowed.cache.get(product.origin), {
    expires: now + 900_000, text: 'User-agent: *\nAllow: /', allow: true,
  });
  const failed = new RobotsPolicy({get: async () => response(403)});
  await denied(failed);
  assert.deepEqual(failed.cache.get(product.origin), {
    expires: now + 60_000, text: null, allow: false, reason: 'robots-unavailable',
  });
});
