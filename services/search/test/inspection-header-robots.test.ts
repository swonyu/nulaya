import test from 'node:test';
import assert from 'node:assert/strict';
import { ProductInspector } from '../src/inspect.ts';
import { SafeHttpClient } from '../src/network.ts';

const productHTML = '<script type="application/ld+json">' + JSON.stringify({
  '@type': 'Product', name: 'Synthetic abaya', offers: {'@type': 'Offer', price: 120, priceCurrency: 'SAR'},
}) + '</script>';

function inspector(header?: string, meta = '') {
  let productRequests = 0;
  const client = new SafeHttpClient({
    resolve: async () => [{address: '8.8.8.8', family: 4}],
    transport: async url => {
      if (url.pathname === '/robots.txt') return {status: 404, headers: {}, body: '', url: url.href};
      productRequests++;
      return {status: 200, headers: {'content-type': 'text/html', ...(header === undefined ? {} : {'x-robots-tag': header})},
        body: meta + productHTML, url: url.href};
    },
  });
  return {value: new ProductInspector({client, minHostIntervalMs: 0}), requests: () => productRequests};
}

test('HTTP robots none blocks product extraction just like page metadata and is not cached', async () => {
  for (const header of ['none', ' NoNe ', 'DitharBot: none', 'googlebot: NONE, all', 'all, none', '*: none']) {
    const probe = inspector(header);
    for (let repeat = 0; repeat < 2; repeat++) {
      const result = await probe.value.inspect('https://boutique.sa/products/fixture');
      assert.equal(result.status, 'blocked', header);
      assert.deepEqual(result.products, [], header);
      assert.deepEqual(result.warnings, ['source-robots-directive'], header);
    }
    assert.equal(probe.requests(), 2, 'A blocked snapshot never enters the successful product cache.');
    assert.equal(probe.value.cache.size, 0);
  }
  const page = await inspector(undefined, '<meta name="robots" content="none">').value.inspect('https://boutique.sa/products/fixture');
  assert.equal(page.status, 'blocked');
  assert.deepEqual(page.products, []);
});

test('none lookalikes and preview parameter values are not whole-page restrictions', async () => {
  for (const header of ['none-extra', 'nonetheless', 'max-image-preview: none', 'MAX-IMAGE-PREVIEW: NONE', 'all']) {
    const probe = inspector(header);
    const result = await probe.value.inspect('https://boutique.sa/products/fixture');
    assert.equal(result.status, 'ok', header);
    assert.equal(result.products.length, 1, header);
  }
});

test('existing header restrictions and combined none directives remain conservative', async () => {
  for (const header of ['noindex', 'nofollow', 'noarchive', 'nosnippet', 'otherbot: noindex', 'max-image-preview: none, none']) {
    const result = await inspector(header).value.inspect('https://boutique.sa/products/fixture');
    assert.equal(result.status, 'blocked', header);
    assert.deepEqual(result.products, []);
  }
});
