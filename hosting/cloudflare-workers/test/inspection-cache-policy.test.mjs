import test from 'node:test';
import assert from 'node:assert/strict';
import {FixedMerchantInspector} from '../worker/fixed-aya-inspector.mjs';

const start = Date.UTC(2026, 10, 19, 10);
const page = 'https://www.aya.app/products/cache-fixture';
function fixture(headers) {
  let productCalls = 0;
  const inspector = new FixedMerchantInspector({minHostIntervalMs: 0, transport: async request => {
    if (request.url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /', {headers: {'content-type': 'text/plain'}});
    productCalls++;
    const data = {'@context': 'https://schema.org', '@type': 'Product', name: 'Fixture abaya', sku: 'CACHE-FIXTURE',
      offers: {'@type': 'Offer', price: String(284 + productCalls), priceCurrency: 'SAR',
        availability: 'https://schema.org/InStock', url: page}};
    return new Response('<script type="application/ld+json">' + JSON.stringify(data) + '</script>',
      {headers: {'content-type': 'text/html', ...headers}});
  }});
  return {inspector, calls: () => productCalls};
}
for (const [name, headers] of [
  ['no-store', {'cache-control': 'no-store'}], ['private', {'cache-control': 'private'}],
  ['no-cache', {'cache-control': 'no-cache'}], ['legacy no-cache', {pragma: 'no-cache'}],
  ['zero max-age', {'cache-control': 'max-age=0'}], ['invalid max-age', {'cache-control': 'max-age=tomorrow'}],
  ['ambiguous max-age', {'cache-control': 'max-age=60, max-age=600'}],
  ['wildcard Vary', {'cache-control': 'max-age=60', vary: '*'}],
  ['unsupported Vary key', {'cache-control': 'max-age=60', vary: 'Accept-Language'}],
]) {
  test('Worker inspection delivers but does not retain a successful ' + name + ' response', async t => {
    let now = start; t.mock.timers.enable({apis: ['Date'], now});
    const {inspector, calls} = fixture(headers);
    const first = await inspector.inspect(page); assert.equal(first.status, 'ok'); assert.equal(first.products.length, 1);
    now++; t.mock.timers.setTime(now);
    const second = await inspector.inspect(page); assert.equal(second.status, 'ok');
    assert.equal(calls(), 2, 'a later caller must request fresh product data');
    assert.equal(inspector.cache.size, 0); assert.equal(inspector.cacheBytes, 0);
    assert.notEqual(second.observedAt, first.observedAt);
  });
}
for (const [name, headers, lifetime] of [
  ['max-age', {'cache-control': 'max-age=60'}, 60_000],
  ['Age', {'cache-control': 'max-age=60', age: '20', date: new Date(start - 10_000).toUTCString()}, 40_000],
  ['shared max-age', {'cache-control': 'max-age=600, s-maxage=30'}, 30_000],
  ['Expires', {date: new Date(start).toUTCString(), expires: new Date(start + 90_000).toUTCString()}, 90_000],
  ['default local ceiling', {}, 600_000],
]) {
  test('Worker inspection reuses only through the exact ' + name + ' boundary', async t => {
    let now = start; t.mock.timers.enable({apis: ['Date'], now});
    const {inspector, calls} = fixture(headers);
    const first = await inspector.inspect(page); assert.equal(first.status, 'ok');
    now = start + lifetime - 1; t.mock.timers.setTime(now);
    assert.deepEqual(await inspector.inspect(page), first); assert.equal(calls(), 1);
    now++; t.mock.timers.setTime(now);
    await inspector.inspect(page); assert.equal(calls(), 2);
    assert.ok(inspector.cache.size <= 1 && inspector.cacheBytes <= 1_048_576);
  });
}
