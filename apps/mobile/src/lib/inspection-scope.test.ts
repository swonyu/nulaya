import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ayaCatalogDetailTarget, projectAyaCatalogDetail } from '../../../../services/search/src/aya-catalog-detail.ts';
import { inspectProduct, parseInspectResponse } from './api.ts';

const PAGE = 'https://www.aya.app/products/mwt5284';
const SIZE52 = PAGE + '?variant=67896256463068';
const SIZE60 = PAGE + '?variant=67896256594140';
const OBSERVED = '2026-11-18T03:44:31.669Z';
const source = JSON.parse(readFileSync(new URL('../../../../services/search/test/fixtures/aya-catalog-synthetic.json', import.meta.url), 'utf8'));

function wire(url = SIZE52, declared = true): any {
  const target = ayaCatalogDetailTarget(url);
  assert.ok(target);
  const projected = projectAyaCatalogDetail(structuredClone(source.result.structuredContent.products), target, OBSERVED);
  assert.equal(projected.status, 'ok');
  if (projected.status !== 'ok') throw new Error('Recorded fixture must project.');
  const result: any = {
    status: 'ok', sourceUrl: url, observedAt: OBSERVED, products: projected.products,
    provenance: structuredClone(projected.provenance), warnings: ['merchant-reported-snapshot'],
  };
  if (declared) result.provenance.offerObservation = {
    version: 1, scope: target.variantId ? 'selected-variant' : 'product',
    offerIds: result.products[0].offers.map((offer: any) => offer.id),
  };
  else delete result.provenance.offerObservation;
  return result;
}

for (const declared of [true, false]) {
  test('validated exact Aya scope binds the projected product reference: ' + (declared ? 'declared' : 'deployed legacy'), () => {
    const parsed = parseInspectResponse(wire(SIZE52, declared), SIZE52);
    assert.equal(parsed.products.length, 1);
    assert.equal(parsed.products[0].offers.length, 1);
    assert.equal(parsed.products[0].offers[0].variant.size, '52');
    assert.equal(parsed.offerObservations?.length, 1);
    const observation = parsed.offerObservations![0];
    assert.equal(observation.product, parsed.products[0], 'Scope must bind the exact projected input object.');
    assert.equal(observation.scope, 'selected-variant');
    assert.equal(observation.basis, declared ? 'producer-declared' : 'validated-legacy-aya-selector');
    assert.equal(JSON.stringify(parsed.products).includes('offerObservation'), false, 'Scope is transient response metadata.');
  });
}

test('an explicit base-product observation retains full replacement semantics', () => {
  const parsed = parseInspectResponse(wire(PAGE), PAGE);
  assert.equal(parsed.products[0].offers.length, 6);
  assert.equal(parsed.offerObservations?.[0].scope, 'product');
  assert.equal(parsed.offerObservations?.[0].product, parsed.products[0]);
});

test('unknown or malformed declarations never downgrade to ordinary full replacement', () => {
  const cases: [string, (row: any) => void][] = [
    ['unknown version', row => { row.provenance.offerObservation.version = 2; }],
    ['unknown scope', row => { row.provenance.offerObservation.scope = 'all'; }],
    ['null declaration', row => { row.provenance.offerObservation = null; }],
    ['missing version', row => { delete row.provenance.offerObservation.version; }],
    ['missing offer IDs', row => { delete row.provenance.offerObservation.offerIds; }],
    ['empty offer IDs', row => { row.provenance.offerObservation.offerIds = []; }],
    ['duplicate offer IDs', row => { row.provenance.offerObservation.offerIds.push(row.provenance.offerObservation.offerIds[0]); }],
    ['wrong offer ID', row => { row.provenance.offerObservation.offerIds = ['aya-ucp-variant-67896256594140']; }],
    ['full declaration contradicts selector', row => { row.provenance.offerObservation.scope = 'product'; }],
  ];
  for (const [name, mutate] of cases) {
    const row = wire(); mutate(row);
    assert.throws(() => parseInspectResponse(row, SIZE52), name);
  }
  const base = wire(PAGE);
  base.provenance.offerObservation.scope = 'selected-variant';
  assert.throws(() => parseInspectResponse(base, PAGE), 'A base request cannot claim a selected variant.');
});

test('scope requires the actual requested selector and rejects normalization or echo mismatches', () => {
  const row = wire();
  for (const request of [undefined, PAGE, SIZE60, SIZE52 + '&variant=67896256594140', SIZE52.replace('?variant=', '?variant=0')]) {
    assert.throws(() => parseInspectResponse(row, request), 'Unbound or contradictory request: ' + request);
  }
  for (const suffix of ['&variant=67896256594140', '&utm_source=hidden']) {
    const mutated = wire(); mutated.sourceUrl += suffix;
    assert.throws(() => parseInspectResponse(mutated, SIZE52), 'Raw response query must be checked before sanitization.');
  }
  const encoded = wire();
  encoded.sourceUrl = PAGE + '?variant=%36' + '7896256463068';
  assert.throws(() => parseInspectResponse(encoded, SIZE52));
});

for (const declared of [true, false]) {
  test('hostile Aya identity or partial cardinality is rejected before filtering: ' + (declared ? 'declared' : 'legacy'), () => {
    const cases: [string, (row: any) => void][] = [
      ['missing provenance', row => { delete row.provenance; }],
      ['wrong provenance kind', row => { row.provenance.kind = 'unrelated'; }],
      ['wrong merchant', row => { row.provenance.merchantId = 'another'; }],
      ['wrong operation', row => { row.provenance.operation = 'search'; }],
      ['wrong UCP version', row => { row.provenance.ucpVersion = '2099-01-01'; }],
      ['wrong product GID', row => { row.provenance.productGid = 'gid://shopify/Product/999999'; }],
      ['wrong product ID', row => { row.products[0].id = 'aya-ucp-product-999999'; row.products[0].offers[0].productId = row.products[0].id; }],
      ['wrong variant GID', row => { row.provenance.variants[0].variantGid = 'gid://shopify/ProductVariant/67896256594140'; }],
      ['wrong provenance offer', row => { row.provenance.variants[0].offerId = 'aya-ucp-variant-67896256594140'; }],
      ['wrong offer URL', row => { row.products[0].offers[0].url = SIZE60; }],
      ['wrong product base', row => { row.products[0].sourceUrl = 'https://www.aya.app/products/abc1234'; }],
      ['wrong offer merchant', row => { row.products[0].offers[0].merchant.id = 'shop.example.org'; }],
      ['wrong merchant website', row => { row.products[0].offers[0].merchant.websiteUrl = 'https://shop.example.org/'; }],
      ['non-feed observation', row => { row.products[0].offers[0].verification = 'merchant-page'; }],
      ['unreported shipping deadline', row => { row.products[0].offers[0].shipping.validUntil = '2026-11-20'; }],
      ['wrong currency', row => { row.products[0].offers[0].price.currency = 'USD'; }],
      ['price differs from provenance', row => { row.provenance.variants[0].price.amount++; }],
      ['wrong price unit', row => { row.provenance.variants[0].price.unit = 'whole-currency'; }],
      ['SKU differs from provenance', row => { row.provenance.variants[0].merchantSku = 'OTHER'; }],
      ['product date differs', row => { row.products[0].observedAt = '2026-11-18T03:44:30.669Z'; }],
      ['offer date differs', row => { row.products[0].offers[0].observedAt = '2026-11-18T03:44:30.669Z'; }],
      ['additional raw product', row => { row.products.push({ invalid: true }); }],
      ['additional raw offer', row => { row.products[0].offers.push(structuredClone(row.products[0].offers[0])); }],
      ['additional provenance variant', row => { row.provenance.variants.push(structuredClone(row.provenance.variants[0])); }],
      ['missing provenance variants', row => { delete row.provenance.variants; }],
    ];
    for (const [name, mutate] of cases) {
      const row = wire(SIZE52, declared); mutate(row);
      assert.throws(() => parseInspectResponse(row, SIZE52), name);
    }
  });
}

test('unrelated unscoped merchant responses keep the existing full-response contract', () => {
  const raw = wire(PAGE, false), product = raw.products[0];
  delete raw.provenance;
  raw.sourceUrl = product.sourceUrl = 'https://shop.example.org/abaya';
  product.id = 'generic-product';
  product.offers = product.offers.map((offer: any, index: number) => ({
    ...offer, id: 'generic-' + index, productId: product.id, url: raw.sourceUrl + '?size=' + offer.variant.size,
    merchant: { id: 'shop.example.org', name: { ar: 'متجر', en: 'Shop' }, websiteUrl: 'https://shop.example.org/' },
    verification: 'merchant-page',
  }));
  const parsed = parseInspectResponse(raw);
  assert.equal(parsed.products[0].offers.length, 6);
  assert.equal(parsed.offerObservations, undefined);
});

test('canonical host, default port and harmless hash forms accepted by the producer retain scope', () => {
  const forms = [
    'https://WWW.AYA.APP/products/mwt5284?variant=67896256463068',
    'https://www.aya.app:443/products/mwt5284?variant=67896256463068',
    SIZE52 + '#size-52',
    'https://WWW.AYA.APP:443/products/mwt5284?variant=67896256463068#size-52',
  ];
  for (const request of forms) {
    assert.equal(ayaCatalogDetailTarget(request)?.url, SIZE52, 'Fixture must be admitted by the actual producer.');
    const parsed = parseInspectResponse(wire(request), request);
    assert.equal(parsed.offerObservations?.[0].scope, 'selected-variant');
    assert.equal(parsed.offerObservations?.[0].product, parsed.products[0]);
    assert.equal(parsed.products[0].offers[0].url, SIZE52);
  }
});

test('inspectProduct binds each offline response to its frozen sent clean URL across concurrent requests', async () => {
  const originalFetch = globalThis.fetch, previousOrigin = process.env.EXPO_PUBLIC_API_URL;
  const calls: { url: string; resolve: (response: Response) => void }[] = [];
  const inFlight: Promise<unknown>[] = [];
  process.env.EXPO_PUBLIC_API_URL = 'https://fixture-api.example.org';
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), 'https://fixture-api.example.org/v1/inspect');
    assert.equal(init?.method, 'POST');
    assert.equal(typeof init?.body, 'string');
    const { url } = JSON.parse(init!.body as string);
    return new Promise<Response>(resolve => { calls.push({ url, resolve }); });
  };
  const reply = (row: unknown) => new Response(JSON.stringify(row), { headers: { 'content-type': 'application/json' } });
  try {
    const first = inspectProduct('https://WWW.AYA.APP:443/products/mwt5284?variant=67896256463068&utm_source=campaign#size-52');
    const second = inspectProduct(SIZE60 + '#size-60');
    inFlight.push(first, second);
    assert.deepEqual(calls.map(call => call.url), [SIZE52 + '#size-52', SIZE60 + '#size-60']);
    calls[1].resolve(reply(wire(SIZE60)));
    const secondResult = await second;
    assert.equal(secondResult.products[0].offers[0].variant.size, '60');
    calls[0].resolve(reply(wire(SIZE52, false)));
    const firstResult = await first;
    assert.equal(firstResult.products[0].offers[0].variant.size, '52');
    assert.equal(firstResult.offerObservations?.[0].basis, 'validated-legacy-aya-selector');

    const mismatched = inspectProduct(SIZE52);
    inFlight.push(mismatched);
    assert.equal(calls[2].url, SIZE52);
    calls[2].resolve(reply(wire(SIZE60)));
    await assert.rejects(mismatched, /INVALID_RESPONSE/);
    assert.equal(calls.length, 3, 'Every request is handled by this offline stub; no live transport is used.');
  } finally {
    // Release any pending fixture request even if an earlier assertion failed.
    for (const call of calls) call.resolve(reply(wire(SIZE52, false)));
    await Promise.allSettled(inFlight);
    globalThis.fetch = originalFetch;
    if (previousOrigin === undefined) delete process.env.EXPO_PUBLIC_API_URL;
    else process.env.EXPO_PUBLIC_API_URL = previousOrigin;
  }
});
