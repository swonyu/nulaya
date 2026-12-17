import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Exercise the real fixed-origin Worker reader with the candidate source dependencies.
// Vendor files and their release binding stay untouched until the release owner packages them.
const workerUrl = new URL('../worker/fixed-aya-inspector.mjs', import.meta.url);
let workerSource = readFileSync(workerUrl, 'utf8');
for (const name of ['network.ts', 'robots.ts', 'provider-cooldown.ts', 'inspect.ts', 'extract.ts']) {
  const original = "'../vendor/nulaya/services/search/src/" + name + "'";
  const replacement = JSON.stringify(new URL('../../../services/search/src/' + name, import.meta.url).href);
  assert.equal(workerSource.split(original).length, 2, 'Expected one source dependency: ' + name);
  workerSource = workerSource.replace(original, replacement);
}
assert.equal(workerSource.includes("'../vendor/"), false, 'Review new dependencies before extending this candidate fixture.');
const { FixedAyaInspector } = await import('data:text/javascript;base64,' + Buffer.from(workerSource).toString('base64'));
const firstProduct = 'https://www.aya.app/products/fixture-first';

for (const status of [401, 403, 429]) {
  test(`candidate Worker keeps robots HTTP ${status} fail-closed without claiming a Disallow rule`, async () => {
    const requests = [];
    const inspector = new FixedAyaInspector({
      minHostIntervalMs: 0,
      transport: async request => {
        requests.push(request.url);
        assert.equal(request.method, 'GET');
        assert.equal(request.redirect, 'manual');
        assert.equal(request.headers.get('user-agent'), 'DitharBot/0.1 (product comparison; respects robots.txt)');
        assert.equal(request.url, 'https://www.aya.app/robots.txt', 'No product request is allowed.');
        return new Response('', { status });
      },
    });
    for (const url of [firstProduct, 'https://www.aya.app/products/fixture-second']) {
      const response = await inspector.inspect(url);
      assert.equal(response.status, 'unavailable');
      assert.deepEqual(response.warnings, ['robots-unavailable']);
      assert.deepEqual(response.products, []);
      assert.match(response.message, /access policy could not be checked/);
    }
    assert.deepEqual(requests, ['https://www.aya.app/robots.txt'], 'Negative caching must avoid a second policy request.');
  });
}

test('candidate Worker retains a genuine declared robots refusal', async () => {
  const requests = [];
  const inspector = new FixedAyaInspector({
    minHostIntervalMs: 0,
    transport: async request => {
      requests.push(request.url);
      assert.equal(request.url, 'https://www.aya.app/robots.txt');
      return new Response('User-agent: *\nDisallow: /products/\n', { headers: { 'content-type': 'text/plain' } });
    },
  });
  const response = await inspector.inspect(firstProduct);
  assert.equal(response.status, 'blocked');
  assert.deepEqual(response.warnings, ['robots-blocked']);
  assert.deepEqual(response.products, []);
  assert.deepEqual(requests, ['https://www.aya.app/robots.txt']);
});

test('candidate Worker still inspects a permitted fixed-origin fixture product', async () => {
  const requests = [];
  const inspector = new FixedAyaInspector({
    minHostIntervalMs: 0,
    transport: async request => {
      requests.push(request.url);
      if (request.url === 'https://www.aya.app/robots.txt') {
        return new Response('User-agent: *\nAllow: /\nDisallow: /checkout\n', { headers: { 'content-type': 'text/plain' } });
      }
      assert.equal(request.url, firstProduct);
      const product = { '@type': 'Product', name: 'Fixture abaya', sku: 'FIXTURE-1',
        offers: { '@type': 'Offer', price: '250.00', priceCurrency: 'SAR' } };
      return new Response('<script type="application/ld+json">' + JSON.stringify(product) + '</script>',
        { headers: { 'content-type': 'text/html' } });
    },
  });
  const response = await inspector.inspect(firstProduct);
  assert.equal(response.status, 'ok');
  assert.equal(response.products.length, 1);
  assert.deepEqual(requests, ['https://www.aya.app/robots.txt', firstProduct]);
});
