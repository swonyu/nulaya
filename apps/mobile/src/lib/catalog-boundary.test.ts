import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSearchResponse, searchWeb } from './api.ts';
import { catalogRequestOptions, catalogStatusText, mergeSearchRows, retainCatalogCoverage,
  searchCoverageDisclosure, searchResultDisclaimer } from './catalog-presentation.ts';
import { initialState, insertSavedLink, fitState, restoreState } from './persistence.ts';
import type { CatalogCoverage, CatalogSearchOptions, SearchScope } from '../../../../packages/core/index.ts';

const observedAt = '2026-11-18T03:00:00Z';
const optIn = { catalog: 'merchant-v1' } as const;
const query = 'آيا موديل MWT5284';
const indexed = (id = 'index-1', url = 'https://shop.example.org/products/mwt5284') => ({
  id, title: 'Indexed abaya MWT5284', url, snippet: 'A public-page description.', domain: 'forged.example.org',
  engines: ['Tavily'], observedAt, source: 'web', verification: 'search-result',
});
const catalog = (overrides: Record<string, unknown> = {}) => ({
  id: 'catalog-aya-mwt5284', title: 'عباية تجريبية بنية - MWT5284',
  url: 'https://www.aya.app/products/mwt5284', snippet: '', domain: 'forged.example.org', engines: [],
  observedAt, source: 'web', verification: 'catalog-result', provenance: { kind: 'merchant-catalog', merchantId: 'aya' }, ...overrides,
});
function response(rows: Record<string, unknown>[], changes: Record<string, unknown> = {}) {
  const count = rows.filter(row => row.verification === 'catalog-result').length;
  return { status: 'ok', results: rows, nextPage: 2, warnings: [],
    coverage: { kind: 'public-web', merchantAllowlist: false, complete: false, indexedPagesOnly: !count,
      source: 'web', sources: [{ source: 'web', status: 'ok', queriedLanguages: ['ar', 'en'] }], queriedLanguages: ['ar', 'en'], queries: [],
      catalog: { version: 'merchant-v1', status: 'ok', merchantId: 'aya', resultCount: count } }, ...changes };
}
function parse(data: unknown, q = query, page = 1, scope: SearchScope = 'web', options: CatalogSearchOptions = optIn) {
  return parseSearchResponse(data, q, 'ar', page, scope, options);
}

test('old responses parse identically with absent capability or an ignored opt-in', () => {
  const old = { status: 'ok', results: [indexed()], nextPage: 2, coverage: { indexedPagesOnly: true } };
  assert.deepEqual(parse(old), parse(old, query, 1, 'web', {}));
  assert.equal(parse(old).coverage.catalog, undefined);
  assert.equal(parse(old).coverage.indexedPagesOnly, true);
});
test('explicitly opted-in catalog rows retain true provenance without creating indexed pagination', () => {
  const parsed = parse(response([catalog({ url: 'https://www.aya.app/products/mwt5284?utm_source=check#details', price: 299, availability: 'in-stock' })]));
  assert.equal(parsed.results.length, 1); assert.equal(parsed.results[0].verification, 'catalog-result');
  assert.equal(parsed.results[0].url, 'https://www.aya.app/products/mwt5284');
  assert.equal(parsed.results[0].domain, 'aya.app'); assert.equal(parsed.results[0].observedAt, observedAt);
  assert.equal('price' in parsed.results[0], false); assert.equal('availability' in parsed.results[0], false);
  assert.equal(parsed.nextPage, null); assert.equal(parsed.coverage.indexedPagesOnly, false);
  assert.deepEqual(parsed.coverage.catalog, { version: 'merchant-v1', status: 'ok', merchantId: 'aya', resultCount: 1 });
});
test('a caller without the capability never receives relabeled catalog data', () => {
  assert.throws(() => parse(response([catalog()]), query, 1, 'web', {}), /INVALID_RESPONSE/);
  const mixed = parse(response([indexed(), catalog()]), query, 1, 'web', {});
  assert.equal(mixed.status, 'partial'); assert.equal(mixed.results.length, 1);
  assert.equal(mixed.results[0].verification, 'search-result'); assert.equal(mixed.coverage.catalog, undefined);
  assert.equal(mixed.coverage.indexedPagesOnly, true);
});
test('query merchant/model, scope and page are independently checked at the response boundary', () => {
  for (const q of ['black abaya', 'آية MWT5284', 'Aya MWT5285', 'Aya MWT5284 AB1234']) {
    assert.throws(() => parse(response([catalog()]), q), /INVALID_RESPONSE/, q);
  }
  assert.throws(() => parse(response([catalog()]), query, 2), /INVALID_RESPONSE/);
  for (const scope of ['instagram', 'x'] as const) assert.throws(() => parse(response([catalog()]), query, 1, scope), /INVALID_RESPONSE/);
  assert.equal(parse(response([catalog()]), 'Aya MWT5284', 1, 'all').results[0].verification, 'catalog-result');
});
test('catalog identity comes from title or product path, never a related snippet', () => {
  const titleOnly = catalog({ url: 'https://www.aya.app/products/brown-bisht' });
  assert.equal(parse(response([titleOnly])).results.length, 1);
  const wrong = catalog({ title: 'MWT5285 related product', url: 'https://www.aya.app/products/mwt5285' });
  assert.throws(() => parse(response([wrong])), /INVALID_RESPONSE/);
  assert.throws(() => parse(response([{ ...wrong, snippet: 'Related model MWT5284' }])), /INVALID_RESPONSE/);
});
test('malformed catalog rows are rejected while valid indexed results remain partial', () => {
  for (const change of [
    { provenance: undefined }, { provenance: { kind: 'merchant-catalog', merchantId: 'other' } },
    { verification: 'search-result' }, { source: 'x' }, { engines: ['Tavily'] }, { snippet: 'Price confirmed' },
    { url: 'https://www.aya.app/products/mwt5284?variant=54' }, { observedAt: '2099-01-01T00:00:00Z' },
  ]) {
    const parsed = parse(response([indexed(), catalog(change)]));
    assert.equal(parsed.status, 'partial', JSON.stringify(change));
    assert.equal(parsed.results.length, 1); assert.equal(parsed.results[0].verification, 'search-result');
    assert.equal(parsed.coverage.indexedPagesOnly, true);
    assert.deepEqual(parsed.coverage.catalog, { version: 'merchant-v1', status: 'unavailable', merchantId: 'aya', resultCount: 0, reason: 'invalid-response' });
  }
});
test('missing, contradictory or miscounted coverage never authorizes catalog rows', () => {
  const data = response([indexed(), catalog()]);
  for (const patch of [
    { catalog: undefined }, { catalog: { ...data.coverage.catalog, version: 'merchant-v2' } },
    { catalog: { ...data.coverage.catalog, resultCount: 0 } }, { indexedPagesOnly: true },
    { catalog: { ...data.coverage.catalog, status: 'unavailable', reason: 'timeout' } },
  ]) {
    const parsed = parse({ ...data, coverage: { ...data.coverage, ...patch } });
    assert.equal(parsed.status, 'partial'); assert.deepEqual(parsed.results.map(row => row.verification), ['search-result']);
    assert.equal(parsed.coverage.indexedPagesOnly, true);
  }
});
test('same canonical URL retains one whole catalog observation in either order', () => {
  const row = catalog();
  const old = indexed('indexed-duplicate', row.url + '?utm_source=engine');
  for (const rows of [[old, row], [row, old]]) {
    const data = response(rows); data.coverage.catalog.resultCount = 1;
    const parsed = parse(data); assert.equal(parsed.results.length, 1);
    assert.equal(parsed.results[0].id, row.id); assert.deepEqual(parsed.results[0].engines, []);
    assert.equal(parsed.results[0].snippet, ''); assert.equal(parsed.results[0].observedAt, observedAt);
  }
});
test('catalog canonicalization never collapses an indexed variant-specific page', () => {
  const parsed = parse(response([catalog(), indexed('variant', 'https://www.aya.app/products/mwt5284?variant=54')]));
  assert.equal(parsed.results.length, 2); assert.equal(parsed.nextPage, 2);
  assert.notEqual(parsed.results[0].url, parsed.results[1].url);
});
test('the response cap remains60 and a catalog duplicate can upgrade an existing capped row', () => {
  const rows = Array.from({ length: 60 }, (_, i) => indexed(`index-${i}`, i === 0 ? 'https://www.aya.app/products/mwt5284' : `https://shop.example.org/products/item-${i}`));
  const data = response([...rows, catalog()]); data.coverage.catalog.resultCount = 1;
  const parsed = parse(data); assert.equal(parsed.results.length, 60);
  assert.equal(parsed.results[0].verification, 'catalog-result'); assert.equal(parsed.coverage.indexedPagesOnly, false);
});
test('catalog-only rescue keeps indexed gaps and provider cooldown distinct', () => {
  const data = response([catalog()], { status: 'partial', providerCooldown: { allRequestsLimited: true, retryAfterSeconds: 120 } });
  data.coverage.sources[0].status = 'unavailable';
  const parsed = parse(data); assert.equal(parsed.status, 'partial'); assert.equal(parsed.nextPage, null);
  assert.deepEqual(parsed.providerCooldown, { allRequestsLimited: true, retryAfterSeconds: 120 });
  assert.equal(parsed.coverage.sources[0].status, 'unavailable'); assert.equal(parsed.coverage.catalog?.status, 'ok');
});
test('independent catalog rate limiting preserves indexed results and cooldown', () => {
  const data = response([indexed()], { providerCooldown: { allRequestsLimited: false, retryAfterSeconds: 60 } });
  const catalogCoverage: CatalogCoverage = { version: 'merchant-v1', status: 'unavailable', merchantId: 'aya', resultCount: 0, reason: 'rate-limited', retryAfterSeconds: 300 };
  const parsed = parse({ ...data, coverage: { ...data.coverage, catalog: catalogCoverage } });
  assert.equal(parsed.status, 'partial'); assert.equal(parsed.results.length, 1);
  assert.deepEqual(parsed.coverage.catalog, catalogCoverage); assert.equal(parsed.providerCooldown?.retryAfterSeconds, 60);
  assert.equal(parsed.coverage.indexedPagesOnly, true);
});
test('zero catalog matches is a successful bounded lookup, not a stock assertion', () => {
  const parsed = parse(response([])); assert.equal(parsed.status, 'ok'); assert.equal(parsed.nextPage, null);
  assert.equal(parsed.coverage.catalog?.status, 'ok'); assert.equal(parsed.coverage.catalog?.resultCount, 0);
  for (const language of ['ar', 'en'] as const) {
    const copy = catalogStatusText(parsed.coverage.catalog, language);
    assert.ok(copy.length); assert.doesNotMatch(copy, /out of stock|نفد|غير متوفر|sold out/i);
  }
});
test('impossible unavailable-with-rows still fails even for an opted-in caller', () => {
  for (const status of ['unavailable', 'unconfigured']) assert.throws(() => parse(response([catalog()], { status })), /INVALID_RESPONSE/);
});
test('invalid capability values fail before fetching', async () => {
  const previous = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('unexpected'); };
  try {
    await assert.rejects(() => searchWeb(query, 'ar', 1, undefined, 'web', { catalog: 'merchant-v2' } as never), /INVALID_CATALOG_MODE/);
    await assert.rejects(() => searchWeb(query, 'ar', 1, undefined, 'web', null as never), /INVALID_CATALOG_MODE/);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = previous; }
});
test('the request explicitly freezes opt-in and the legacy caller sends no new parameter', async () => {
  const previous = globalThis.fetch; const previousOrigin = process.env.EXPO_PUBLIC_API_URL;
  process.env.EXPO_PUBLIC_API_URL = 'https://search.example.org'; const calls: {url: URL; body: Record<string, unknown>; method: string|undefined}[] = [];
  let supplied = response([catalog()]);
  globalThis.fetch = async (input, init) => { calls.push({url:new URL(String(input)),body:JSON.parse(String(init?.body)),method:init?.method}); return new Response(JSON.stringify(supplied), { headers: { 'content-type': 'application/json' } }); };
  try {
    const options: { catalog?: 'merchant-v1' } = { catalog: 'merchant-v1' };
    const pending = searchWeb(query, 'ar', 1, undefined, 'web', options); delete options.catalog;
    assert.equal((await pending).results[0].verification, 'catalog-result');
    assert.equal(calls[0].method, 'POST'); assert.equal(calls[0].url.search, ''); assert.equal(calls[0].body.catalog, 'merchant-v1');
    supplied = response([indexed()]);
    await searchWeb('black abaya', 'en', 1, undefined, 'web');
    assert.equal(calls[1].url.search, ''); assert.equal(Object.hasOwn(calls[1].body, 'catalog'), false);
    assert.equal(calls[1].body.source, 'web');
  } finally {
    globalThis.fetch = previous;
    if (previousOrigin === undefined) delete process.env.EXPO_PUBLIC_API_URL; else process.env.EXPO_PUBLIC_API_URL = previousOrigin;
  }
});
test('saved and restored catalog discoveries stay generic safe links, not Products or Offers', () => {
  const result = parse(response([catalog()])).results[0];
  const saved = insertSavedLink(initialState(), { ...result, savedAt: observedAt }); assert.equal(saved.ok, true);
  const fitted = fitState(saved.state); assert.equal(fitted.ok, true);
  const restored = restoreState(fitted.encoded); assert.equal(restored.links.length, 1);
  assert.equal(restored.links[0].url, result.url); assert.equal(restored.links[0].title, result.title);
  assert.deepEqual(Object.keys(restored.products), []); assert.deepEqual(restored.compareIds, []);
  assert.equal('verification' in restored.links[0], false); assert.equal('provenance' in restored.links[0], false);
  assert.equal('price' in restored.links[0], false);
});
test('later indexed pages cannot downgrade catalog provenance or invent a new observation time', () => {
  const first = parse(response([catalog()])).results;
  const later = parseSearchResponse({ status: 'ok', results: [indexed('later', first[0].url)] }, query, 'ar', 2, 'web').results;
  const merged = mergeSearchRows(first, later, 2);
  assert.deepEqual(merged, first); assert.equal(merged[0].observedAt, observedAt);
  assert.equal(mergeSearchRows(first, later, 1)[0].verification, 'search-result');
});
test('catalog observation and copy stay with retained rows across an indexed page', () => {
  const coverage = parse(response([catalog()])).coverage.catalog;
  assert.deepEqual(retainCatalogCoverage(2, coverage, undefined), coverage);
  assert.equal(retainCatalogCoverage(1, coverage, undefined), undefined);
  assert.deepEqual(catalogRequestOptions('web'), optIn); assert.deepEqual(catalogRequestOptions('all'), optIn);
  assert.deepEqual(catalogRequestOptions('instagram'), {}); assert.deepEqual(catalogRequestOptions('x'), {});
  for (const language of ['ar', 'en'] as const) {
    const catalogCopy = searchResultDisclaimer('catalog-result', 'web', language);
    assert.match(catalogCopy, language === 'ar' ? /كتالوج آيا/ : /Aya catalog/);
    assert.doesNotMatch(catalogCopy, /Search-engine|محرك البحث/);
    assert.doesNotMatch(searchCoverageDisclosure(true, language), /Only indexed|مفهرسة فقط/);
    assert.match(searchCoverageDisclosure(false, language), language === 'ar' ? /النتائج المعروضة من الصفحات العامة المفهرسة/ : /These results are indexed public pages/);
  }
  assert.equal(catalogStatusText(undefined, 'ar'), '');
  assert.equal(catalogStatusText({ version: 'merchant-v1', status: 'not-attempted', resultCount: 0, reason: 'ineligible' }, 'en'), '');
});

for (const catalogStatus of ['zero-matches', 'unavailable'] as const) {
  test(`indexed results disclosure remains truthful after eligible catalog ${catalogStatus}`, () => {
    const data = response([indexed()]);
    const coverage: CatalogCoverage = catalogStatus === 'zero-matches'
      ? { version: 'merchant-v1', status: 'ok', merchantId: 'aya', resultCount: 0 }
      : { version: 'merchant-v1', status: 'unavailable', merchantId: 'aya', resultCount: 0, reason: 'timeout' };
    const parsed = parse({ ...data, coverage: { ...data.coverage, catalog: coverage } });
    assert.equal(parsed.status, catalogStatus === 'zero-matches' ? 'ok' : 'partial');
    assert.equal(parsed.results.length, 1);
    assert.equal(parsed.results[0].verification, 'search-result');
    assert.equal(parsed.coverage.indexedPagesOnly, true);
    assert.deepEqual(parsed.coverage.catalog, coverage);
    for (const language of ['ar', 'en'] as const) {
      const hasCatalogRows = parsed.results.some(row => row.verification === 'catalog-result');
      const disclosure = searchCoverageDisclosure(hasCatalogRows, language);
      assert.match(disclosure, language === 'ar'
        ? /^النتائج المعروضة من الصفحات العامة المفهرسة/ : /^These results are indexed public pages/);
      assert.doesNotMatch(disclosure, /Only indexed public pages can appear|نعرض صفحات عامة مفهرسة فقط/);
      assert.match(disclosure, language === 'ar' ? /الخاص أو المحجوب/ : /Private or blocked/);
      assert.match(disclosure, language === 'ar' ? /تسجيل الدخول/ : /sign-in/);
      assert.match(disclosure, language === 'ar' ? /أكّدي الأسعار لدى المتجر/ : /Confirm prices with the shop/);
      assert.ok(catalogStatusText(parsed.coverage.catalog, language).length);
    }
  });
}

for (const contradictoryCase of [
  { name: 'eligible model reported ineligible', query: 'AYA MWT5284', catalog: { version: 'merchant-v1', status: 'not-attempted', resultCount: 0, reason: 'ineligible' } },
  { name: 'broad query reported merchant disabled', query: 'black abaya', catalog: { version: 'merchant-v1', status: 'not-attempted', merchantId: 'aya', resultCount: 0, reason: 'disabled' } },
] as const) {
  for (const withIndexedRow of [true, false]) {
    test(`catalog metadata contradiction is partial: ${contradictoryCase.name}, indexed=${withIndexedRow}`, () => {
      const data = response(withIndexedRow ? [indexed()] : []);
      const parsed = parse({ ...data, coverage: { ...data.coverage, catalog: contradictoryCase.catalog } }, contradictoryCase.query);
      assert.equal(parsed.status, 'partial');
      assert.equal(parsed.coverage.catalog, undefined);
      assert.equal(parsed.coverage.indexedPagesOnly, true);
      assert.equal(parsed.results.length, withIndexedRow ? 1 : 0);
      if (withIndexedRow) assert.equal(parsed.results[0].verification, 'search-result');
      assert.deepEqual(parsed.warnings, ['catalog-coverage-invalid-response']);
      assert.equal(catalogStatusText(parsed.coverage.catalog, 'en'), '');
      assert.equal(catalogStatusText(parsed.coverage.catalog, 'ar'), '');
    });
  }
}

test('catalog coverage consistency follows actual intent across page and source boundaries', () => {
  const allowedForIntent: CatalogCoverage[] = [
    { version: 'merchant-v1', status: 'ok', merchantId: 'aya', resultCount: 0 },
    { version: 'merchant-v1', status: 'unavailable', merchantId: 'aya', resultCount: 0, reason: 'timeout' },
    { version: 'merchant-v1', status: 'unavailable', merchantId: 'aya', resultCount: 0, reason: 'rate-limited', retryAfterSeconds: 10 },
    { version: 'merchant-v1', status: 'not-attempted', merchantId: 'aya', resultCount: 0, reason: 'disabled' },
    { version: 'merchant-v1', status: 'not-attempted', resultCount: 0, reason: 'deadline' },
  ];
  const data = response([indexed()]);
  for (const coverage of allowedForIntent) {
    const parsed = parse({ ...data, coverage: { ...data.coverage, catalog: coverage } });
    assert.deepEqual(parsed.coverage.catalog, coverage);
    assert.deepEqual(parsed.warnings, []);
  }
  const ineligible: CatalogCoverage = { version: 'merchant-v1', status: 'not-attempted', resultCount: 0, reason: 'ineligible' };
  for (const [q, page, source] of [['black abaya', 1, 'web'], [query, 2, 'web'], [query, 1, 'instagram']] as const) {
    const empty = response([]);
    const parsed = parse({ ...empty, coverage: { ...empty.coverage, catalog: ineligible } }, q, page, source);
    assert.equal(parsed.status, 'ok'); assert.deepEqual(parsed.coverage.catalog, ineligible);
    assert.deepEqual(parsed.warnings, []);
    for (const coverage of allowedForIntent) {
      const contradictory = parse({ ...empty, coverage: { ...empty.coverage, catalog: coverage } }, q, page, source);
      assert.equal(contradictory.status, 'partial'); assert.equal(contradictory.coverage.catalog, undefined);
      assert.deepEqual(contradictory.warnings, ['catalog-coverage-invalid-response']);
    }
  }
});

test('missing catalog metadata remains backward compatible even for an eligible empty response', () => {
  for (const rows of [[], [indexed()]]) {
    const old = { status: 'ok', results: rows, nextPage: null, coverage: { indexedPagesOnly: true } };
    const opted = parse(old); const legacy = parse(old, query, 1, 'web', {});
    assert.deepEqual(opted, legacy); assert.equal(opted.status, 'ok');
    assert.deepEqual(opted.warnings, []); assert.equal(opted.coverage.catalog, undefined);
  }
});
