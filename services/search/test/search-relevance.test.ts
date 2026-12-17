import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SearchService} from '../src/search.ts';
import {createTavilyProvider} from '../src/tavily.ts';
import {searchJourneyState, incompleteSourcesSentence} from '../../../apps/mobile/src/lib/search-presentation.ts';

type Row = {url: string; title: string; content?: string; engines?: string[]};
type Source = 'web' | 'instagram' | 'x';
const fixtures = JSON.parse(readFileSync(new URL('./fixtures/relevance-synthetic.json', import.meta.url), 'utf8')) as
  Record<Source, {keep: Row[]; remove: Row[]}> & {modelArabic: Row[]; modelEnglish: Row[]};
const uncached = {reuseQueries: false, shareSearches: false, maxPage: 1, requestTimeoutMs: 10_500} as const;
function make(rows: Row[] | ((source: Source, language: string) => Row[]), cached = false) {
  const calls: Array<{source: Source; language: string; q: string}> = [];
  const service = new SearchService({baseUrl: 'https://provider.example.org', ...(cached ? {} : {policy: uncached}), request: async (url, context) => {
    const source = context!.source, language = context!.language;
    calls.push({source, language, q: url.searchParams.get('q')!});
    return {results: typeof rows === 'function' ? rows(source, language) : rows};
  }});
  return {service, calls};
}

for (const source of ['web', 'instagram', 'x'] as const) {
  test(`synthetic ${source} search results: category eligibility keeps topical merchants/content and removes unrelated results`, async () => {
    const {keep, remove} = fixtures[source];
    const {service, calls} = make([...keep, ...remove]);
    // These test rows exercise category matching separately from colour or fabric.
    const response = await service.search('عباية', 'ar', 1, source);
    const expected = [...new Set(keep.map(row => {
      const url = new URL(row.url);
      if (source === 'x' && !url.pathname.includes('/status/')) {url.pathname = url.pathname.toLowerCase(); url.searchParams.delete('lang');}
      return url.href;
    }))];
    assert.deepEqual(response.results.map(row => row.url), expected);
    assert.equal(response.status, 'partial');
    assert.equal(response.coverage.sources[0].status, 'partial');
    assert.ok(response.warnings.includes('some-search-results-not-relevant'));
    assert.ok(!response.warnings.includes('source-result-filtered'), 'This is relevance rejection, not a different source.');
    assert.equal(calls.length, 2, 'No replacement search or retry is paid for by filtering.');
    assert.deepEqual(response.coverage.queriedLanguages, ['ar', 'en']);
    assert.equal(response.coverage.complete, false); assert.equal(response.coverage.merchantAllowlist, false);
    assert.ok(response.results.every(row => row.verification === 'search-result' && !('price' in row) && !('stock' in row)));
  });
}

test('both synthetic exact-model searches fail honestly instead of ranking a different Aya/model as a match', async () => {
  for (const [query, rows] of [['آية MWT5284', fixtures.modelArabic], ['AYA MWT5284 abaya', fixtures.modelEnglish]] as const) {
    const {service, calls} = make([...rows]);
    const response = await service.search(query, 'ar', 1, 'web');
    assert.deepEqual(response.results, []);
    assert.equal(response.status, 'partial'); assert.equal(response.nextPage, null);
    assert.equal(calls.length, 2); assert.ok(calls.every(call => call.q.includes('MWT5284')));
    const state = searchJourneyState({loading: false, attempted: true, resultCount: 0, responseStatus: response.status,
      requestError: false, continuationPage: null});
    assert.equal(state.emptyKind, 'incomplete');
    assert.match(incompleteSourcesSentence(false, ['Web'], 'empty'), /Search is incomplete/);
    assert.match(incompleteSourcesSentence(true, ['الويب'], 'empty'), /البحث غير مكتمل/);
  }
});

test('synthetic model controls require exact title/path identity, accept genuine direct URLs, and preserve variants', async () => {
  // The first URL was independently observed on Aya's public site; it did not
  // occur in W1. These added controls are synthetic provider observations.
  const rows: Row[] = [
    {url: 'https://www.aya.app/products/mwt5284', title: 'MWT5284 - عباية بشكل يدوي ناعمة'},
    {url: 'https://another-merchant.example.org/product?variant=54', title: 'MWT-5284 abaya'},
    {url: 'https://another-merchant.example.org/product?variant=56', title: 'MWT5284 abaya'},
    {url: 'https://shop.example.org/mwt52845', title: 'MWT52845 abaya', content: 'Related: MWT5284'},
    {url: 'https://shop.example.org/other', title: 'MWT2223 abaya', content: 'Related: MWT5284 abaya'},
    {url: 'https://shop.example.org/mwt5284a', title: 'MWT5284A abaya'},
    {url: 'https://shop.example.org/search?q=MWT5284&category=abaya', title: 'Other products'},
  ];
  const {service} = make(rows);
  for (const query of ['AYA MWT5284 abaya', 'آية MWT٥٢٨٤']) {
    const response = await service.search(query, 'ar', 1, 'web');
    assert.deepEqual(response.results.map(row => row.url), rows.slice(0, 3).map(row => row.url));
    assert.equal(new Set(response.results.map(row => row.id)).size, 3);
  }
});

test('Arabic spelling/diacritics, English garment synonyms and bilingual social profiles remain eligible', async () => {
  const rows: Row[] = [
    {url: 'https://one.example.org/item', title: 'عَبَاءَة كريب'},
    {url: 'https://two.example.org/item', title: 'متجر للعبايات'},
    {url: 'https://three.example.org/item', title: 'عبايه سوداء'},
    {url: 'https://four.example.org/item', title: 'Black abayah'},
    {url: 'https://five.example.org/item', title: 'Women’s bisht', content: 'A women\'s modest cloak'},
    {url: 'https://six.example.org/item', title: 'بشت نسائي'},
    {url: 'https://seven.example.org/item', title: 'Abayat collection'},
  ];
  const {service} = make(rows);
  assert.equal((await service.search('abaya S54 SAR300', 'en', 1, 'web')).results.length, rows.length);
  const profile = make([{url: 'https://www.instagram.com/merchant_sa', title: 'المصممة ريم', content: 'عباءات سعودية'}]);
  assert.equal((await profile.service.search('عبايات', 'ar', 1, 'instagram')).results.length, 1);
  const unrelated = make([{url: 'https://surabaya.example.org/', title: 'Surabaya travel'},
    {url: 'https://cloth.example.org/item', title: 'Black crepe fabric'}, {url: 'https://shop.example.org/item', title: 'Men’s bisht'}]);
  assert.equal((await unrelated.service.search('black abaya', 'en', 1, 'web')).results.length, 0);
});

test('operational social paths cannot use a topical snippet to impersonate direct public content', async () => {
  const blocked: Record<'instagram' | 'x', string[]> = {
    instagram: ['https://help.instagram.com/356648689595660', 'https://business.instagram.com/shopping', 'https://www.instagram.com/accounts/login/',
      'https://www.instagram.com/explore/tags/abaya/', 'https://www.instagram.com/popular/black-abaya/', 'https://www.instagram.com/'],
    x: ['https://docs.x.com/tutorials', 'https://mobile.x.com/explore', 'https://x.com/login', 'https://x.com/i/flow/login',
      'https://x.com/search?q=abaya', 'https://x.com/intent/tweet', 'https://x.com/'],
  };
  const allowed: Record<'instagram' | 'x', string[]> = {
    instagram: ['https://www.instagram.com/p/ABC_123/', 'https://www.instagram.com/reel/Abc-123/', 'https://www.instagram.com/tv/Abc123/',
      'https://www.instagram.com/merchant_sa/', 'https://www.instagram.com/merchant_sa/reel/ABC123/'],
    x: ['https://x.com/merchant_sa', 'https://twitter.com/merchant_sa/status/123', 'https://mobile.x.com/merchant_sa/status/123/photo/1',
      'https://x.com/i/web/status/123', 'https://x.com/merchant_sa/media'],
  };
  for (const source of ['instagram', 'x'] as const) {
    const {service} = make([...allowed[source], ...blocked[source]].map(url => ({url, title: 'Abaya merchant'})));
    const response = await service.search('abaya', 'en', 1, source);
    assert.deepEqual(response.results.map(row => row.url), allowed[source]);
    assert.equal(response.status, 'partial');
  }
});

test('duplicates recover later useful snippets, retain variant identity, and never turn a related model into proof', async () => {
  const {service} = make([
    {url: 'https://shop.example.org./product?variant=54&utm_source=first', title: 'MWT5284', content: ''},
    {url: 'https://shop.example.org/product?variant=54&gclid=second', title: 'MWT5284', content: 'Black abaya'},
    {url: 'https://shop.example.org/product?variant=56', title: 'MWT5284', content: 'Black abaya'},
    {url: 'https://shop.example.org/other', title: 'MWT2223 abaya', content: ''},
    {url: 'https://shop.example.org/other?utm_source=next', title: 'MWT2223 abaya', content: 'Related MWT5284 abaya'},
  ]);
  const response = await service.search('MWT5284', 'en', 1, 'web');
  assert.deepEqual(response.results.map(row => [row.url, row.snippet]), [
    ['https://shop.example.org/product?variant=54', 'Black abaya'], ['https://shop.example.org/product?variant=56', 'Black abaya'],
  ]);
});

test('fully filtered observations remain retryable while genuinely empty searches remain healthy', async () => {
  let healthy = false;
  const {service, calls} = make(() => healthy ? [{url: 'https://shop.example.org/product', title: 'Abaya'}]
    : [{url: 'https://news.example.org/item', title: 'Saudi news'}], true);
  const first = await service.search('abaya', 'en', 1, 'web');
  assert.equal(first.status, 'partial'); assert.equal(first.results.length, 0);
  healthy = true;
  const second = await service.search('abaya', 'en', 1, 'web');
  assert.equal(second.status, 'ok'); assert.equal(second.results.length, 1); assert.equal(calls.length, 4);
  const empty = make([]);
  assert.equal((await empty.service.search('abaya', 'en', 1, 'web')).status, 'ok');
});

test('filtering before the All cap keeps 20 rows per source, 10 per language, with the same six jobs', async () => {
  const {service, calls} = make((source, language) => {
    const host = source === 'web' ? 'shop.example.org' : source === 'instagram' ? 'www.instagram.com' : 'x.com';
    const path = (index: number) => source === 'instagram' ? `/p/${language}_${index}` : source === 'x' ? `/fixture_${language}/status/${index + 1}` : `/abaya/${language}/${index}`;
    return [{url: `https://${host}/unrelated`, title: 'Unrelated result'}, ...Array.from({length: 20}, (_, index) => ({
      url: `https://${host}${path(index)}`, title: `Black abaya ${language} ${index}`, engines: [language],
    }))];
  });
  const response = await service.search('black abaya', 'ar');
  assert.equal(calls.length, 6); assert.equal(response.results.length, 60); assert.equal(response.status, 'partial');
  for (const source of ['web', 'instagram', 'x']) {
    const rows = response.results.filter(row => row.source === source);
    assert.equal(rows.length, 20);
    for (const language of ['ar', 'en']) assert.equal(rows.filter(row => row.engines.includes(language)).length, 10);
  }
});

test('real Tavily adapter and accounting interface debit all dispatched jobs despite filtering', async () => {
  let reserves = 0, settlements = 0, fetches = 0;
  const reservationIds = new Set<string>();
  const provider = createTavilyProvider({apiKey: 'tvly-OFFLINE-RELEVANCE-FIXTURE', budget: {
    kind: 'durable-account-gate',
    reserve: async ({credits}) => {
      assert.equal(credits, 1); reserves++;
      const attemptId = crypto.randomUUID(); reservationIds.add(attemptId);
      return {allowed: true, attemptId, leaseExpiresAt: Date.now() + 30_000};
    },
    settle: async ({attemptId, outcome}) => {
      assert.ok(reservationIds.has(attemptId)); assert.deepEqual(outcome, {kind: 'complete'}); settlements++;
    },
  }, fetchImpl: async () => {
    fetches++;
    return new Response(JSON.stringify({results: [{url: 'https://news.example.org/item', title: 'Saudi news'}], usage: {credits: 1}}), {headers: {'content-type': 'application/json'}});
  }});
  // All methods are offline; this exercises the real adapter/settlement path.
  const service = new SearchService(provider);
  const response = await service.search('black abaya', 'en', 1, 'web');
  assert.equal(response.results.length, 0); assert.equal(response.status, 'partial');
  assert.equal(fetches, 2); assert.equal(reserves, 2); assert.equal(settlements, 2); assert.equal(reservationIds.size, 2);
});
