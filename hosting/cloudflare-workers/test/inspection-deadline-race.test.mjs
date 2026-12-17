import test from 'node:test';
import assert from 'node:assert/strict';
import {FixedMerchantInspector} from '../worker/fixed-aya-inspector.mjs';
import {AccessError} from '../vendor/nulaya/services/search/src/network.ts';

for (const elapsed of [4, 5, 6]) {
  test(`policy failure after ${elapsed}ms respects the whole 5ms inspection deadline`, async t => {
    const started = Date.parse('2026-11-20T10:00:00.000Z');
    let now = started;
    t.mock.method(Date, 'now', () => now);
    const diagnostics = [], calls = [];
    const inspector = new FixedMerchantInspector({timeoutMs: 5, minHostIntervalMs: 0,
      onPolicyUnavailable: value => diagnostics.push(value),
      transport: async request => {
        calls.push(request.url);
        // The inner policy operation settles after time advances, before the
        // outer timer callback gets an event-loop turn. This ordering can occur
        // when both deadlines expire together under load.
        now = started + elapsed;
        throw new AccessError('timeout', 'Local fixture policy request expired.');
      },
    });
    const result = await inspector.inspect('https://seerashop.com/products/fixture');
    assert.equal(result.status, 'unavailable');
    assert.deepEqual(result.products, []);
    assert.deepEqual(calls, ['https://seerashop.com/robots.txt']);
    assert.equal(inspector.active, false);
    if (elapsed >= 5) {
      assert.deepEqual(result.warnings, ['timeout']);
      assert.equal(inspector.robotsCache.size, 0, 'A whole-request deadline must not become a cached policy refusal.');
      assert.deepEqual(diagnostics, []);
    } else {
      assert.deepEqual(result.warnings, ['robots-unavailable']);
      assert.equal(inspector.robotsCache.size, 1);
      assert.deepEqual(diagnostics, [{merchant: 'seera', reason: 'timeout'}]);
    }
  });
}

test('an expired product response cannot replace the whole-request timeout', async t => {
  const started = Date.parse('2026-11-20T10:00:00.000Z');
  let now = started;
  t.mock.method(Date, 'now', () => now);
  const calls = [];
  const inspector = new FixedMerchantInspector({timeoutMs: 5, minHostIntervalMs: 0,
    transport: async request => {
      calls.push(request.url);
      if (request.url.endsWith('/robots.txt'))
        return new Response('User-agent: *\nAllow: /', {headers: {'content-type': 'text/plain'}});
      now = started + 5;
      return new Response('', {status: 404});
    },
  });
  const result = await inspector.inspect('https://seerashop.com/products/fixture');
  assert.equal(result.status, 'unavailable');
  assert.deepEqual(result.warnings, ['timeout']);
  assert.deepEqual(result.products, []);
  assert.equal(calls.length, 2);
  assert.equal(inspector.active, false);
});
