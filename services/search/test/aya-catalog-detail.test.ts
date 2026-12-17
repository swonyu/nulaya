import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {ayaCatalogDetailTarget, projectAyaCatalogDetail} from '../src/aya-catalog-detail.ts';
import {createMerchantCatalogAdapter} from '../src/merchant-catalog.ts';
import {MerchantCatalogState, CATALOG_STATE_KEY} from '../src/merchant-catalog-state.ts';
import {catalogFixtureStorage} from './catalog-fixture-storage.ts';
import {calculateTotal, compareOffers, merchantCatalogProductURL, projectProduct} from '../../../packages/core/index.ts';
import {extractProducts} from '../src/extract.ts';
import {selectProductRefresh, unconfirmedInspectionProducts} from '../../../apps/mobile/src/lib/product-refresh.ts';
import {initialState, mergeProducts, resolveProductOffer} from '../../../apps/mobile/src/lib/persistence.ts';

const PAGE = 'https://www.aya.app/products/mwt5284';
const ENDPOINT = 'https://www.aya.app/api/ucp/mcp';
const PROFILE = 'https://nulaya-fixture.example/source/nulaya-catalog-profile.json';
const OBSERVED = '2026-11-18T03:44:31.669Z';
const bytes = readFileSync(new URL('./fixtures/aya-catalog-synthetic.json', import.meta.url));
const envelope = JSON.parse(bytes.toString('utf8'));
const data = () => structuredClone(envelope.result.structuredContent.products);
const target = (url = PAGE) => {
  const value = ayaCatalogDetailTarget(url); assert.ok(value); return value;
};
function detail(products = data(), url = PAGE) {
  const result = projectAyaCatalogDetail(products, target(url), OBSERVED);
  assert.equal(result.status, 'ok');
  assert.ok(result.status === 'ok');
  return result;
}
const originalFetch = globalThis.fetch;
const forbidden: string[] = [];
globalThis.fetch = async input => {forbidden.push(String(input)); throw new Error('Real network forbidden by fixture.');};
after(() => {globalThis.fetch = originalFetch; assert.deepEqual(forbidden, []);});

test('synthetic catalog response retains its hash and timestamp and exact minor-unit amounts without tax or stock inference', () => {
  assert.equal(bytes.length, 9676);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), '441f0dfe4d0d18058457f78b1dba796143da7dd8f9e6aa2c26f3f9074179d300');
  const result = detail(), product = result.products[0];
  assert.equal(result.observedAt, OBSERVED);
  assert.equal(product.sourceUrl, PAGE);
  assert.equal(product.offers.length, 6);
  assert.ok(projectProduct(product));
  for (const offer of product.offers) {
    assert.deepEqual(offer.price, {amountHalalas: 30435, currency: 'SAR', vat: 'unknown'});
    assert.deepEqual(offer.shipping, {amountHalalas: null});
    assert.equal(offer.availability, 'unknown');
    assert.equal(offer.verification, 'merchant-feed');
    assert.equal(offer.observedAt, OBSERVED);
    assert.equal(offer.identity.mpn, undefined);
    assert.equal(offer.variant.lengthInches, undefined, 'size label is not a measured length');
    assert.equal(calculateTotal(offer).totalHalalas, null);
  }
  assert.equal(compareOffers(product.offers, {now: Date.parse(OBSERVED)}).bestOfferId, null);
  assert.deepEqual(result.provenance.offerObservation, {version: 1, scope: 'product', offerIds: product.offers.map(offer => offer.id)});
  assert.equal(result.provenance.productGid, 'gid://shopify/Product/15463021707484');
  assert.equal(result.provenance.variants[0].variantGid, 'gid://shopify/ProductVariant/67896256430300');
  assert.equal(result.provenance.variants[0].merchantSku, 'MWT528450');
  assert.equal(result.provenance.variants[0].catalogAvailable, true);
  assert.equal(result.provenance.variantURL.observationScope, 'one-product-two-variants');
  assert.equal(result.provenance.marketContext, 'unspecified');
  assert.equal(result.provenance.taxTreatment, 'unspecified');
  assert.equal(result.provenance.responseStorage, 'not-cached');
  assert.equal(JSON.stringify(product).includes('31800'), false, 'list price does not become a discount/checkout claim');
});

test('explicit 52 and 60 selectors preserve exact identity and never display the first option instead', () => {
  for (const [id, size] of [['67896256463068', '52'], ['67896256594140', '60']]) {
    const result = detail(data(), PAGE + '?variant=' + id);
    assert.equal(result.products[0].offers.length, 1);
    const offer = result.products[0].offers[0];
    assert.equal(offer.id, 'aya-ucp-variant-' + id);
    assert.equal(offer.url, PAGE + '?variant=' + id);
    assert.equal(offer.variant.size, size);
    assert.deepEqual(result.provenance.offerObservation, {version: 1, scope: 'selected-variant', offerIds: [offer.id]});
    assert.equal(result.provenance.variants.length, 1);
    assert.equal(result.provenance.variants[0].variantGid, 'gid://shopify/ProductVariant/' + id);
  }
  assert.deepEqual(projectAyaCatalogDetail(data(), target(PAGE + '?variant=99999999'), OBSERVED),
    {status: 'unavailable', reason: 'variant-not-found'});
});

test('coverage is derived from the admitted target and selected offers, never upstream metadata', () => {
  const products = data();
  products[0].offerObservation = {version: 99, scope: 'selected-variant', offerIds: ['invented']};
  const full = detail(products);
  assert.deepEqual(full.provenance.offerObservation, {version: 1, scope: 'product',
    offerIds: full.products[0].offers.map(offer => offer.id)});
  products[0].offerObservation = {version: 1, scope: 'product', offerIds: []};
  const partial = detail(products, PAGE + '?variant=67896256463068');
  assert.deepEqual(partial.provenance.offerObservation, {version: 1, scope: 'selected-variant',
    offerIds: ['aya-ucp-variant-67896256463068']});
  assert.equal(partial.products[0].offers.length, 1);
});

test('strict URL boundary rejects selector/query/path ambiguity before catalog admission', () => {
  for (const invalid of [
    'http://www.aya.app/products/mwt5284', 'https://aya.app/products/mwt5284',
    'https://user:pass@www.aya.app/products/mwt5284', 'https://www.aya.app.evil.invalid/products/mwt5284',
    PAGE + '?variant=1&variant=2', PAGE + '?variant=1&x=2', PAGE + '?variant=01', PAGE + '?variant=-1',
    PAGE + '?variant=1.2', PAGE + '?variant=%31', PAGE + '?foo=1', PAGE + '?utm_source=x',
    'https://www.aya.app/products/%2e%2e/products/mwt5284', 'https://www.aya.app/products/x/../mwt5284',
    'https://www.aya.app/products/mwt%2f5284', 'https://www.aya.app/products/mwt%255284',
    'https://www.aya.app/collections/mwt5284', 'https://www.aya.app/products/descriptive-slug',
  ]) assert.equal(ayaCatalogDetailTarget(invalid), undefined, invalid);
  assert.equal(target(PAGE + '#photos').url, PAGE);
  assert.equal(target(PAGE).model, 'MWT5284');
});

test('merchant template is not hardcoded to the observed SKU but requires an API-returned matching canonical URL', () => {
  const next = data();
  const page = 'https://www.aya.app/products/abc1234';
  next[0].url = page; next[0].id = 'gid://shopify/Product/987654321';
  next[0].handle = 'an-unrelated-handle'; // Never used to construct the link.
  const result = detail(next, page + '?variant=67896256594140');
  assert.equal(result.products[0].sourceUrl, page);
  assert.equal(result.products[0].offers[0].url, page + '?variant=67896256594140');
  assert.equal(result.provenance.variantURL.observedProductURL, PAGE, 'do not relabel fixture coverage as browser verification');
  delete next[0].url;
  assert.deepEqual(projectAyaCatalogDetail(next, target(page), OBSERVED), {status: 'unavailable', reason: 'product-not-found'});
  assert.deepEqual(projectAyaCatalogDetail(data(), target(page), OBSERVED), {status: 'unavailable', reason: 'product-not-found'});
});

test('ambiguous product/variant IDs and option tuples fail closed', () => {
  const mutations: Array<(products: any[]) => void> = [
    products => {products.push(structuredClone(products[0]));},
    products => {const other = structuredClone(products[0]); other.id = 'gid://shopify/Product/111111'; products.push(other);},
    products => {products[0].variants[1].id = products[0].variants[0].id;},
    products => {products[0].variants[1].options = structuredClone(products[0].variants[0].options);},
  ];
  for (const mutate of mutations) {
    const products = data(); mutate(products);
    assert.deepEqual(projectAyaCatalogDetail(products, target(), OBSERVED), {status: 'unavailable', reason: 'ambiguous-detail'});
  }
});

test('malformed money, option identity, identifiers and images are not partially promoted', () => {
  const mutations: Array<(products: any[]) => void> = [
    p => {p[0].id = 'opaque-product';},
    p => {p[0].variants[0].id = 'gid://shopify/Product/123';},
    p => {p[0].variants[0].price.amount = 304.35;},
    p => {p[0].variants[0].price.amount = '30435';},
    p => {p[0].variants[0].price.amount = Number.MAX_SAFE_INTEGER + 1;},
    p => {p[0].variants[0].price.currency = 'USD';},
    p => {p[0].variants[0].price.amount = -1;},
    p => {p[0].price_range.min.amount = 30436;},
    p => {p[0].variants[0].options[0].label = '52';},
    p => {p[0].variants[0].options[0].name = 'Fit';},
    p => {p[0].variants[0].options.pop();},
    p => {p[0].options.push({name: 'Fabric', values: [{label: 'Velvet'}]});},
    p => {p[0].variants[0].sku = 'bad\u0000sku';},
    p => {p[0].variants[0].availability.available = 'yes';},
    p => {p[0].variants[0].url = PAGE + '?variant=67896256594140';},
    p => {p[0].media[0].url = 'http://127.0.0.1/private';},
  ];
  for (const mutate of mutations) {
    const products = data(); mutate(products);
    assert.notEqual(projectAyaCatalogDetail(products, target(), OBSERVED).status, 'ok', String(mutate));
  }
  assert.notEqual(projectAyaCatalogDetail(data(), {...target(), model: 'OTHER123'}, OBSERVED).status, 'ok');
  assert.notEqual(projectAyaCatalogDetail(data(), target(), 'not-a-date').status, 'ok');
});

function harness(action?: (request: {body: any; init: RequestInit; url: string}) => Response | Promise<Response>) {
  const store = catalogFixtureStorage(), gate = new MerchantCatalogState(store.storage);
  const calls: Array<{body: any; init: RequestInit; url: string}> = [];
  const now = () => Date.parse(OBSERVED);
  const adapter = createMerchantCatalogAdapter({merchantId: 'aya', endpoint: ENDPOINT, profileURL: PROFILE,
    productURL: merchantCatalogProductURL, gate, now,
    fetchImpl: async (url, init) => {
      const request = {url: String(url), init: init!, body: JSON.parse(String(init!.body))}; calls.push(request);
      if (action) return action(request);
      const replay = structuredClone(envelope); replay.id = request.body.id;
      return new Response(JSON.stringify(replay), {headers: {'content-type': 'application/json', 'cache-control': 'no-cache, no-store'}});
    }});
  return {adapter, store, gate, calls, now};
}

test('detail uses one existing negotiated request with no buyer context, retries, provider storage or shared success cache', async () => {
  const h = harness();
  const first = await h.adapter.inspect({url: PAGE + '?variant=67896256594140'});
  assert.equal(first.status, 'ok');
  assert.equal(h.calls.length, 1);
  const call = h.calls[0];
  assert.equal(call.url, ENDPOINT);
  assert.equal(call.init.method, 'POST'); assert.equal(call.init.redirect, 'error'); assert.equal(call.init.cache, 'no-store');
  assert.deepEqual(call.init.headers, {'accept': 'application/json', 'content-type': 'application/json'});
  assert.deepEqual(call.body.params, {name: 'search_catalog', arguments: {
    meta: {'ucp-agent': {profile: PROFILE}}, catalog: {query: 'MWT5284', pagination: {limit: 10}}}});
  assert.equal((await h.gate.status()).state.pending, null);
  assert.ok([...h.store.keysRead, ...h.store.keysWritten].every(key => key === CATALOG_STATE_KEY));
  await h.adapter.inspect({url: PAGE + '?variant=67896256594140'});
  assert.equal(h.calls.length, 2, 'second explicit caller request cannot silently reuse a no-store result');
  const discovery = await h.adapter.lookup({model: 'MWT5284'});
  assert.equal(discovery.status, 'ok');
  if (discovery.status === 'ok') assert.deepEqual(Object.keys(discovery.products[0]).sort(), ['title', 'url']);
});

test('selected option absent from a valid envelope returns unavailable after exactly one request', async () => {
  const h = harness();
  assert.deepEqual(await h.adapter.inspect({url: PAGE + '?variant=99999999'}),
    {status: 'unavailable', reason: 'variant-not-found'});
  assert.equal(h.calls.length, 1);
});

test('unsupported, cancelled, unreadable or durably pending states dispatch no API request', async () => {
  for (const mode of ['unsupported', 'cancelled', 'unreadable', 'pending']) {
    const h = harness();
    const controller = new AbortController();
    if (mode === 'cancelled') controller.abort();
    if (mode === 'unreadable') h.store.failReads(true);
    if (mode === 'pending') await h.gate.begin(crypto.randomUUID(), h.now());
    const result = await h.adapter.inspect({url: mode === 'unsupported' ? PAGE + '?variant=01' : PAGE, signal: controller.signal});
    assert.notEqual(result.status, 'ok', mode);
    assert.equal(h.calls.length, 0, mode);
  }
});

test('auth refusal and Retry-After retain the shared durable restrictions across lookup/detail calls', async () => {
  for (const status of [403, 429, 503]) {
    const h = harness(() => new Response('', {status, headers: {'retry-after': '120'}}));
    assert.equal((await h.adapter.inspect({url: PAGE})).status, 'unavailable');
    assert.equal(h.calls.length, 1);
    assert.equal((await h.adapter.lookup({model: 'MWT5284'})).status, 'unavailable');
    assert.equal(h.calls.length, 1, 'discovery cannot retry a refused detail request');
    assert.equal((await h.adapter.inspect({url: PAGE})).status, 'unavailable');
    assert.equal(h.calls.length, 1);
    const state = (await h.gate.status()).state;
    if (status === 403) assert.equal(state.authenticationRefused, true);
    else assert.equal(state.restriction?.until, h.now() + 120_000);
  }
});

function htmlProduct() {
  const item = data()[0];
  const schema = {'@context': 'https://schema.org', '@type': 'Product', '@id': '#mwt5284',
    name: item.title, sku: 'MWT5284', offers: item.variants.map((variant: any) => ({
      '@type': 'Offer', '@id': '#' + variant.sku, url: PAGE + '?variant=' + variant.id.split('/').at(-1),
      price: '350.00', priceCurrency: 'SAR', availability: 'https://schema.org/InStock',
      priceSpecification: {valueAddedTaxIncluded: true},
      itemOffered: {sku: variant.sku, size: variant.options[0].label, color: variant.options[1].label},
    }))};
  const product = extractProducts('<script type="application/ld+json">' + JSON.stringify(schema) + '</script>', PAGE,
    '2026-11-18T02:00:00.000Z').products[0];
  assert.ok(product); assert.equal(product.offers.length, 6); return product;
}

test('actual HTML-to-feed reconciliation preserves a uniquely matched saved product, offer choice and unknown fresh facts', () => {
  const old = htmlProduct(), selected = old.offers.find(offer => offer.variant.size === '60')!;
  const fresh = detail();
  assert.notEqual(old.id, fresh.products[0].id);
  const refreshed = selectProductRefresh(old, fresh.products);
  assert.ok(refreshed);
  assert.equal(refreshed.id, old.id);
  const resolved = resolveProductOffer(refreshed, selected.id);
  assert.equal(resolved.selectionMissing, false);
  assert.equal(resolved.offer?.variant.size, '60');
  assert.equal(resolved.offer?.price.amountHalalas, 30435);
  assert.equal(resolved.offer?.price.vat, 'unknown', 'old HTML tax assertion cannot leak into API price');
  assert.equal(resolved.offer?.availability, 'unknown', 'old HTML stock assertion cannot leak into API observation');
  const state = initialState(); state.products[old.id] = old; state.favoriteIds = [old.id]; state.selectedOfferIds[old.id] = selected.id;
  const merged = mergeProducts(state, fresh.products);
  assert.equal(merged.state.selectedOfferIds[old.id], selected.id);
  assert.equal(resolveProductOffer(merged.state.products[old.id], selected.id).offer?.variant.size, '60');
});

test('removed or mismatched saved variant stays missing/unconfirmed without choosing the first API variant', () => {
  const old = htmlProduct(), selected = old.offers.find(offer => offer.variant.size === '60')!;
  const missing = data(); missing[0].variants = missing[0].variants.filter((variant: any) => !variant.id.endsWith('/67896256594140'));
  const refreshed = selectProductRefresh(old, detail(missing).products);
  assert.ok(refreshed);
  assert.deepEqual(resolveProductOffer(refreshed, selected.id), {offer: undefined, selectionMissing: true});
  const different = data(); different[0].variants.forEach((variant: any) => {variant.sku = 'different-' + variant.sku;});
  const result = detail(different);
  assert.equal(selectProductRefresh(old, result.products), undefined);
  assert.deepEqual(unconfirmedInspectionProducts([old], {...result, warnings: ['merchant-reported-snapshot']}), [old]);
  assert.equal(old.offers.find(offer => offer.id === selected.id)?.variant.size, '60');
});
