import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SearchService} from '../src/search.ts';
import {ProviderCooldownError} from '../src/provider-cooldown.ts';
import type {CatalogOutcome, MerchantCatalogAdapter} from '../src/merchant-catalog.ts';
import {createMerchantCatalogAdapter} from '../src/merchant-catalog.ts';
import {MerchantCatalogState} from '../src/merchant-catalog-state.ts';
import {merchantCatalogProductURL} from '../../../packages/core/index.ts';
import {catalogFixtureStorage} from './catalog-fixture-storage.ts';
const observed = JSON.parse(readFileSync(new URL('./fixtures/aya-search-synthetic.json', import.meta.url), 'utf8'));
const opt = {catalog: 'merchant-v1' as const};
const POLICY = {reuseQueries: false, shareSearches: false, maxPage: 2};
const sample = (): CatalogOutcome => ({status: 'ok', products: observed.products.map(({title, url}: any) => ({title, url})), observedAt: new Date().toISOString()});
function harness(options: {outcome?: CatalogOutcome; provider?: (url: URL, context?: any) => Promise<any>; base?: boolean; sharing?: boolean} = {}) {
  const catalogCalls: any[] = [], providerCalls: any[] = [];
  const catalog: MerchantCatalogAdapter = {merchantId: 'aya', lookup: async input => {catalogCalls.push(input); return options.outcome ?? sample();}};
  const service = new SearchService({baseUrl: options.base === false ? undefined : 'https://index.example',
    policy: {...POLICY, shareSearches: !!options.sharing}, catalog, request: async (url, context) => {
      providerCalls.push({url: url.href, context}); return options.provider ? options.provider(url, context) : {results: []};
    }});
  return {service, catalogCalls, providerCalls};
}

test('legacy requests stay indexed-only and never dispatch the injected catalog', async () => {
  const h = harness();
  const result = await h.service.search('AYA MWT5284 abaya', 'en', 1, 'web');
  assert.equal(h.catalogCalls.length, 0); assert.equal(h.providerCalls.length, 2);
  assert.equal(result.coverage.indexedPagesOnly, true); assert.equal('catalog' in result.coverage, false);
  assert.equal(result.results.length, 0); assert.equal(result.nextPage, null);
});

test('eligibility metadata is truthful even when no catalog adapter is configured', async () => {
  const service = new SearchService({baseUrl: 'https://provider.example.org', policy: POLICY, request: async () => ({results: []})});
  const generic = await service.search('black abaya', 'en', 1, 'web', opt);
  assert.deepEqual(generic.coverage.catalog, {version: 'merchant-v1', status: 'not-attempted', reason: 'ineligible', resultCount: 0});
  const eligible = await service.search('AYA MWT5284 abaya', 'en', 1, 'web', opt);
  assert.equal(eligible.coverage.catalog?.status, 'not-attempted');
  assert.equal(eligible.coverage.catalog?.status === 'not-attempted' && eligible.coverage.catalog.reason, 'disabled');
  assert.equal(eligible.coverage.catalog?.merchantId, 'aya');
});

test('one explicit model/merchant produces the actual catalog discovery row in Arabic and English', async () => {
  for (const [query, language] of [['AYA MWT5284 abaya', 'en'], ['آيا MWT5284 عباية', 'ar']] as const) {
    const h = harness();
    const result = await h.service.search(query, language, 1, 'web', opt);
    assert.equal(h.catalogCalls.length, 1); assert.equal(h.catalogCalls[0].model, 'MWT5284'); assert.equal(h.providerCalls.length, 2);
    assert.equal(result.results.length, 1);
    const row = result.results[0];
    assert.equal(row.title, observed.products[0].title); assert.equal(row.url, observed.products[0].url);
    assert.equal(row.verification, 'catalog-result'); assert.equal(row.source, 'web'); assert.equal(row.snippet, ''); assert.deepEqual(row.engines, []);
    assert.ok(row.verification === 'catalog-result'); assert.deepEqual(row.provenance, {kind: 'merchant-catalog', merchantId: 'aya'});
    assert.equal(result.coverage.indexedPagesOnly, false);
    assert.deepEqual(result.coverage.catalog, {version: 'merchant-v1', status: 'ok', merchantId: 'aya', resultCount: 1});
    assert.equal(result.nextPage, null); assert.deepEqual(result.coverage.queriedLanguages, ['ar', 'en']);
  }
});

test('Arabic/Persian digits and model separators use one proven ASCII catalog query while indexed spelling remains entered', async () => {
  for (const model of ['MWT-٥٢٨٤', 'MWT_۵۲۸۴', 'mwt5284']) {
    const requests: any[] = [], indexedQueries: string[] = [], fixture = catalogFixtureStorage();
    const catalog = createMerchantCatalogAdapter({merchantId: 'aya', endpoint: 'https://www.aya.app/api/ucp/mcp',
      profileURL: 'https://nulaya-fixture.example/source/nulaya-catalog-profile.json', productURL: merchantCatalogProductURL,
      gate: new MerchantCatalogState(fixture.storage), fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)); requests.push(body);
        return new Response(JSON.stringify({jsonrpc: '2.0', id: body.id, result: {structuredContent: {
          ucp: {version: '2026-08-25', status: 'success', capabilities: {'dev.ucp.shopping.catalog.search': [{version: '2026-08-25'}]}},
          products: observed.products, messages: [],
        }}}), {headers: {'content-type': 'application/json'}});
      }});
    const service = new SearchService({baseUrl: 'https://provider.example.org', policy: POLICY, catalog, request: async url => {
      indexedQueries.push(url.searchParams.get('q')!); return {results: []};
    }});
    const result = await service.search(`آيا ${model} عباية`, 'ar', 1, 'web', opt);
    assert.equal(requests.length, 1); assert.equal(requests[0].params.arguments.catalog.query, 'MWT5284');
    assert.equal(indexedQueries.length, 2); assert.ok(indexedQueries.every(query => query.includes(model)));
    assert.equal(result.results[0].title, observed.products[0].title); assert.equal(result.results[0].url, observed.products[0].url);
  }
});

test('catalog is never dispatched for generic, seasonal, ambiguous, unverified alias, social, or later-page queries', async () => {
  const cases: Array<[string, 'web' | 'all' | 'instagram' | 'x', number]> = [
    ['black abaya', 'all', 1], ['MWT5284 abaya', 'web', 1], ['AYA abaya', 'web', 1], ['MAYA MWT5284 abaya', 'web', 1],
    ['aya.app.evil MWT5284 abaya', 'web', 1], ['آية MWT5284 عباية', 'web', 1], ['AYA Ramadan2026 abaya', 'web', 1],
    ['AYA SS26 abaya', 'web', 1], ['AYA MWT5284 MWT9999 abaya', 'web', 1], ['AYA MWT5284 abaya', 'instagram', 1],
    ['AYA MWT5284 abaya', 'x', 1], ['AYA MWT5284 abaya', 'web', 2],
  ];
  for (const [query, source, page] of cases) {
    const h = harness(); const result = await h.service.search(query, 'en', page, source, opt);
    assert.equal(h.catalogCalls.length, 0, query); assert.equal(result.coverage.catalog?.status, 'not-attempted');
    assert.equal(result.coverage.catalog?.status === 'not-attempted' && result.coverage.catalog.reason, 'ineligible');
  }
});

test('same model policy rejects another/related model and non-product URLs without weakening indexed matches', async () => {
  const invalid = [
    {title: 'Abaya MWT9999', url: 'https://www.aya.app/products/mwt9999', snippet: 'Related MWT5284'},
    {title: 'Abaya MWT52840', url: 'https://www.aya.app/products/mwt52840'},
    {title: 'AYA MWT5284 company software', url: 'https://www.aya.app/products/mwt5284'},
    {title: 'Abaya MWT5284', url: 'https://www.aya.app/collections/all'},
    {title: 'Abaya MWT5284', url: 'https://evil.example/products/mwt5284'},
    {title: 'Abaya MWT5284', url: 'https://www.aya.app/products/mwt5284?variant=123'},
    {title: 'Abaya MWT5284', url: 'https://www.aya.app/other/../products/mwt5284'},
  ];
  for (const product of invalid) {
    const h = harness({outcome: {status: 'ok', products: [product], observedAt: new Date().toISOString()}});
    const result = await h.service.search('AYA MWT5284 abaya', 'en', 1, 'web', opt);
    assert.equal(result.results.length, 0, product.url); assert.equal(result.coverage.indexedPagesOnly, true);
    assert.equal(result.coverage.catalog?.resultCount, 0);
  }
});

test('unconfigured indexed service can be rescued, but does not gain indexed coverage or pagination', async () => {
  const h = harness({base: false});
  const result = await h.service.search('AYA MWT5284 abaya', 'en', 1, 'all', opt);
  assert.equal(result.status, 'partial'); assert.equal(result.results.length, 1); assert.equal(result.nextPage, null);
  assert.equal(h.providerCalls.length, 0); assert.equal(h.catalogCalls.length, 1);
  assert.deepEqual(result.coverage.queriedLanguages, []);
  assert.ok(result.coverage.sources.every(source => source.status === 'unconfigured' && source.queriedLanguages.length === 0));
});

test('indexed cooldown remains distinct when catalog rows keep a partial result usable', async () => {
  const h = harness({provider: async () => {throw new ProviderCooldownError(120);}});
  const result = await h.service.search('AYA MWT5284 abaya', 'en', 1, 'all', opt);
  assert.equal(h.providerCalls.length, 6); assert.equal(h.catalogCalls.length, 1);
  assert.equal(result.status, 'partial'); assert.equal(result.results.length, 1); assert.equal(result.nextPage, null);
  assert.deepEqual(result.providerCooldown, {allRequestsLimited: true, retryAfterSeconds: 120});
  assert.ok(result.coverage.sources.every(source => source.status === 'unavailable'));
});

test('catalog failures are separate from successful indexed jobs and successful empty catalog is not a stock claim', async () => {
  for (const outcome of [{status: 'unavailable', reason: 'rate-limited', retryAfterSeconds: 120},
    {status: 'unavailable', reason: 'timeout'}, {status: 'not-attempted', reason: 'deadline'}] as const) {
    const h = harness({outcome}); const result = await h.service.search('AYA MWT5284 abaya', 'en', 1, 'web', opt);
    assert.equal(result.providerCooldown, undefined); assert.ok(result.coverage.sources.every(source => source.status === 'ok'));
    assert.equal(result.warnings.includes('some-search-requests-unavailable'), false);
    assert.equal(result.coverage.catalog?.status, outcome.status); assert.equal(result.coverage.catalog?.resultCount, 0);
  }
  const empty = harness({outcome: {status: 'ok', products: [], observedAt: new Date().toISOString()}, provider: async () => {throw new Error('fixture unavailable');}});
  const result = await empty.service.search('AYA MWT5284 abaya', 'en', 1, 'web', opt);
  assert.equal(result.status, 'unavailable'); assert.equal(result.nextPage, null); assert.equal(result.coverage.catalog?.status, 'ok');
  assert.equal(result.coverage.catalog?.resultCount, 0); assert.equal(result.coverage.indexedPagesOnly, true);
});

test('whole catalog observation wins a duplicate; indexed variant identity and page decision survive', async () => {
  const url = observed.products[0].url;
  const h = harness({provider: async () => ({results: [
    {title: 'Abaya MWT5284', url, content: 'Unverified indexed words', engine: 'index-fixture'},
    {title: 'Abaya MWT5284', url: url + '?variant=123', content: 'Unverified variant page', engine: 'index-fixture'},
  ]})});
  const result = await h.service.search('AYA MWT5284 abaya', 'en', 1, 'web', opt);
  assert.equal(result.results.length, 2); assert.equal(result.results[0].verification, 'catalog-result');
  assert.equal(result.results[0].snippet, ''); assert.deepEqual(result.results[0].engines, []);
  assert.equal(result.results[1].url, url + '?variant=123'); assert.equal(result.results[1].verification, 'search-result');
  assert.equal(result.nextPage, 2); assert.equal(result.coverage.catalog?.resultCount, 1);
});

test('all-source cap retains20 per source, both indexed languages, and exactly six indexed jobs', async () => {
  const h = harness({provider: async (_url, context) => ({results: Array.from({length: 20}, (_, index) => {
    const name = `${context.language}${index}`;
    const url = context.source === 'web' ? `https://merchant.example.org/${name}/mwt5284-abaya`
      : context.source === 'instagram' ? `https://www.instagram.com/p/${name}/` : `https://x.com/shop/status/${context.language === 'ar' ? '10' : '20'}${index}`;
    return {title: 'Abaya MWT5284', url, content: '', engine: context.language};
  })})});
  const result = await h.service.search('AYA MWT5284 abaya', 'en', 1, 'all', opt);
  assert.equal(h.providerCalls.length, 6); assert.equal(h.catalogCalls.length, 1); assert.equal(result.results.length, 60);
  for (const source of ['web', 'instagram', 'x']) {
    const rows = result.results.filter(row => row.source === source);
    assert.equal(rows.length, 20); for (const language of ['ar', 'en']) assert.ok(rows.some(row => row.verification === 'search-result' && row.engines.includes(language)));
  }
  assert.equal(result.coverage.catalog?.resultCount, 1); assert.equal(result.results[0].verification, 'catalog-result');
});

test('sharing keys separate legacy and catalog requests; shared catalog responses remain isolated', async () => {
  const h = harness({sharing: true});
  const [legacy, first, second] = await Promise.all([
    h.service.search('AYA MWT5284 abaya', 'en', 1, 'web'),
    h.service.search('AYA MWT5284 abaya', 'en', 1, 'web', opt),
    h.service.search('AYA MWT5284 abaya', 'en', 1, 'web', opt),
  ]);
  assert.equal(h.catalogCalls.length, 1); assert.equal(h.providerCalls.length, 4);
  assert.equal(legacy.coverage.catalog, undefined); assert.equal(legacy.results.length, 0);
  assert.equal(first.results.length, 1); assert.equal(second.results.length, 1);
  first.results[0].title = 'caller edit'; assert.notEqual(second.results[0].title, 'caller edit');
});

test('catalog starts concurrently and receives the exact caller deadline and cancellation signal', async () => {
  const h = harness();
  // Separate resolvers prevent accidental promise reuse from obscuring either indexed job.
  const resolvers: Array<(value: any) => void> = [];
  h.service.request = async () => new Promise(resolve => {resolvers.push(resolve);});
  const controller = new AbortController(), deadlineAt = Date.now() + 1000;
  const pending = h.service.search('AYA MWT5284 abaya', 'en', 1, 'web', {...opt, signal: controller.signal, deadlineAt});
  assert.equal(h.catalogCalls.length, 1); assert.equal(resolvers.length, 2);
  assert.equal(h.catalogCalls[0].signal, controller.signal); assert.equal(h.catalogCalls[0].deadlineAt, deadlineAt);
  for (const resolve of resolvers) resolve({results: []});
  assert.equal((await pending).results.length, 1);
});
