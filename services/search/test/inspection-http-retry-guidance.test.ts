import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createDitharServer } from '../src/server.ts';
import { SearchService } from '../src/search.ts';
import { ProductInspector } from '../src/inspect.ts';
import { AccessError } from '../src/network.ts';

async function fixture(t: TestContext, maxInspections?: number) {
  let inspections = 0;
  const inspector = new ProductInspector();
  // Exercise HTTP serialization only: no merchant, robots or provider traffic.
  inspector.inspect = async () => {
    inspections++;
    throw new AccessError('source-throttled', 'The merchant is temporarily unavailable.');
  };
  const server = createDitharServer({search: new SearchService(), inspector,
    corsOrigins: [], trustedProxyIPs: [], maxPerMinute: 100, maxInspections});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  const inspect = () => fetch(`http://127.0.0.1:${address.port}/v1/inspect`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({url: 'https://merchant.example.org/products/abaya'}),
  });
  return {inspect, inspections: () => inspections};
}

test('source throttling without a known deadline does not invent a two-second retry', {timeout: 5000}, async t => {
  const f = await fixture(t);
  const response = await f.inspect();
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {error: 'source-throttled', message: 'The merchant is temporarily unavailable.'});
  assert.equal(f.inspections(), 1);
});

test('local admission busy retains its separate short retry hint', {timeout: 5000}, async t => {
  const f = await fixture(t, 0);
  const response = await f.inspect();
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('retry-after'), '2');
  assert.deepEqual(await response.json(), {error: 'busy'});
  assert.equal(f.inspections(), 0);
});
