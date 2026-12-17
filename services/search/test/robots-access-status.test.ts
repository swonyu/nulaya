import test from 'node:test';
import assert from 'node:assert/strict';
import { ProductInspector } from '../src/inspect.ts';
import { SafeHttpClient } from '../src/network.ts';

for (const status of [401, 403, 429]) {
  test(`robots HTTP ${status} is unverifiable policy, blocks product requests, and retains its negative cache`, async () => {
    const requests: string[] = [];
    const client = new SafeHttpClient({
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      transport: async url => {
        requests.push(url.href);
        assert.equal(url.pathname, '/robots.txt', 'An unreadable policy must prevent the product request.');
        return { status, body: '', headers: {}, url: url.href };
      },
    });
    const inspector = new ProductInspector({ client, minHostIntervalMs: 0 });
    for (const path of ['/products/first', '/products/second']) {
      const response = await inspector.inspect('https://shop.sa' + path);
      assert.equal(response.status, 'unavailable');
      assert.deepEqual(response.warnings, ['robots-unavailable']);
      assert.deepEqual(response.products, []);
      assert.match(response.message ?? '', /access policy could not be checked/);
    }
    assert.deepEqual(requests, ['https://shop.sa/robots.txt'], 'No retry or product fetch occurs while the negative policy is cached.');
  });
}

test('a declared robots Disallow remains blocked without fetching the product', async () => {
  const requests: string[] = [];
  const client = new SafeHttpClient({
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    transport: async url => {
      requests.push(url.href);
      assert.equal(url.pathname, '/robots.txt');
      return { status: 200, body: 'User-agent: *\nDisallow: /products/\n', headers: { 'content-type': 'text/plain' }, url: url.href };
    },
  });
  const response = await new ProductInspector({ client, minHostIntervalMs: 0 }).inspect('https://shop.sa/products/first');
  assert.equal(response.status, 'blocked');
  assert.deepEqual(response.warnings, ['robots-blocked']);
  assert.deepEqual(response.products, []);
  assert.deepEqual(requests, ['https://shop.sa/robots.txt']);
});
