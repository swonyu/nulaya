import test from 'node:test';
import assert from 'node:assert/strict';
import {ProductInspector} from '../src/inspect.ts';
import {SafeHttpClient, type HttpResult} from '../src/network.ts';

const start = Date.UTC(2026, 10, 19, 10);
const page = 'https://shop.sa/products/cache-fixture';
function fixture(headers: Record<string, string>) {
  let productCalls = 0;
  const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}],
    transport: async (url): Promise<HttpResult> => {
      if (url.pathname === '/robots.txt') return {status: 200, headers: {}, body: 'User-agent: *\nAllow: /', url: url.href};
      productCalls++;
      const data = {'@context': 'https://schema.org', '@type': 'Product', name: 'Fixture abaya', sku: 'CACHE-FIXTURE',
        offers: {'@type': 'Offer', price: String(284 + productCalls), priceCurrency: 'SAR',
          availability: 'https://schema.org/InStock', url: page}};
      return {status: 200, headers: {'content-type': 'text/html', ...headers},
        body: '<script type="application/ld+json">' + JSON.stringify(data) + '</script>', url: url.href};
    }});
  return {inspector: new ProductInspector({client, minHostIntervalMs: 0}), calls: () => productCalls};
}
const noReuse: Array<[string, Record<string, string>]> = [
  ['no-store', {'cache-control': 'no-store'}],
  ['private', {'cache-control': 'private'}],
  ['no-cache', {'cache-control': 'no-cache'}],
  ['legacy no-cache', {pragma: 'no-cache'}],
  ['zero max-age', {'cache-control': 'max-age=0'}],
  ['invalid max-age', {'cache-control': 'max-age=tomorrow'}],
  ['ambiguous max-age', {'cache-control': 'max-age=60, max-age=600'}],
  ['wildcard Vary', {'cache-control': 'max-age=60', vary: '*'}],
  ['unsupported Vary key', {'cache-control': 'max-age=60', vary: 'Accept-Language'}],
  ['invalid Age', {'cache-control': 'max-age=60', age: '999999999999999999999999'}],
];
for (const [name, headers] of noReuse) {
  test('Node inspection delivers but does not retain a successful ' + name + ' response', async t => {
    let now = start; t.mock.timers.enable({apis: ['Date'], now});
    const {inspector, calls} = fixture(headers);
    const first = await inspector.inspect(page); assert.equal(first.status, 'ok'); assert.equal(first.products.length, 1);
    now++; t.mock.timers.setTime(now);
    const second = await inspector.inspect(page); assert.equal(second.status, 'ok');
    assert.equal(calls(), 2, 'a later caller must request fresh product data');
    assert.notEqual(second.observedAt, first.observedAt);
  });
}
const bounded: Array<[string, Record<string, string>, number]> = [
  ['max-age', {'cache-control': 'max-age=60'}, 60_000],
  ['Age', {'cache-control': 'max-age=60', age: '20', date: new Date(start - 10_000).toUTCString()}, 40_000],
  ['shared max-age', {'cache-control': 'max-age=600, s-maxage=30'}, 30_000],
  ['Expires', {date: new Date(start).toUTCString(), expires: new Date(start + 90_000).toUTCString()}, 90_000],
  ['default local ceiling', {}, 600_000],
  ['long source lifetime ceiling', {'cache-control': 'max-age=86400'}, 600_000],
];
for (const [name, headers, lifetime] of bounded) {
  test('Node inspection reuses only through the exact ' + name + ' boundary', async t => {
    let now = start; t.mock.timers.enable({apis: ['Date'], now});
    const {inspector, calls} = fixture(headers);
    const first = await inspector.inspect(page); assert.equal(first.status, 'ok');
    now = start + lifetime - 1; t.mock.timers.setTime(now);
    assert.deepEqual(await inspector.inspect(page), first); assert.equal(calls(), 1);
    now++; t.mock.timers.setTime(now);
    await inspector.inspect(page); assert.equal(calls(), 2, 'the expired response must not be reused');
  });
}
