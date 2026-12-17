import test from 'node:test';
import assert from 'node:assert/strict';
import {SearchService} from '../src/search.ts';
import type {ProviderRequest} from '../src/search.ts';

const T0 = Date.parse('2026-11-17T15:43:31.987Z');
const BASE = 'https://provider.example.org';
const QUERY = 'عبايات ملونة';
function scope(url: URL) {
  const q = url.searchParams.get('q')!;
  return q.endsWith('(site:x.com OR site:twitter.com)') ? 'x'
    : q.endsWith('site:instagram.com') ? 'instagram' : 'web';
}
function fixture(url: URL, count = 1) {
  const source = scope(url), language = url.searchParams.get('language')!;
  const host = source === 'instagram' ? 'www.instagram.com' : source === 'x' ? 'x.com' : 'shop.example.org';
  return {results: Array.from({length: count}, (_, i) => ({
    title: 'Fixture abaya ' + source + ' ' + language + ' ' + i,
    url: 'https://' + host + (source === 'x' ? '/' + language + '_' + i : '/' + (source === 'instagram' ? 'p' : source) + '/' + language + '-' + i),
    content: 'Synthetic result only', engines: ['fixture-' + language],
  }))};
}

test('All then each scope and display-language changes reuse six normalized actual provider queries', async t => {
  t.mock.timers.enable({apis: ['Date'], now: T0});
  const urls: string[] = [];
  const service = new SearchService({baseUrl: BASE, request: async url => {
    urls.push(url.href); return {...fixture(url), unresponsive_engines: [['fixture-engine', 'unavailable']]};
  }});
  const all = await service.search(QUERY, 'ar');
  assert.equal(urls.length, 6); assert.equal(all.results.length, 6);
  t.mock.timers.setTime(T0 + 1_000);
  for (const source of ['web', 'instagram', 'x'] as const) {
    for (const language of ['ar', 'en'] as const) {
      const response = await service.search(QUERY, language, 1, source);
      assert.equal(response.results.length, 2);
      assert.equal(response.status, 'partial');
      assert.ok(response.results.every(row => row.source === source && row.observedAt === all.observedAt));
      assert.equal(response.observedAt, all.observedAt);
      assert.ok(response.warnings.includes('some-search-engines-unavailable'));
      assert.equal(response.language, language);
      assert.equal(response.coverage.source, source);
      assert.deepEqual(response.coverage.queriedLanguages, ['ar', 'en']);
      assert.equal(new URL(response.externalSearch[0].url).searchParams.get('hl'), language);
    }
  }
  assert.equal(urls.length, 6);
});

test('concurrent All, scope and same-input display language share pending provider work', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => {release = resolve;});
  const urls: string[] = [];
  const service = new SearchService({baseUrl: BASE, request: async url => {
    urls.push(url.href); await gate; return fixture(url);
  }});
  const pending = [
    service.search(QUERY, 'ar'), service.search(QUERY, 'ar', 1, 'web'),
    service.search(QUERY, 'en'), service.search(QUERY, 'en', 1, 'instagram'),
    service.search(QUERY, 'en', 1, 'x'), service.search(QUERY, 'ar'),
  ];
  assert.equal(urls.length, 6); assert.equal(new Set(urls).size, 6);
  release();
  const values = await Promise.all(pending);
  assert.deepEqual(values.map(item => item.results.length), [6, 2, 6, 2, 2, 6]);
  values[0].results[0].engines.push('caller-mutation');
  assert.ok(!values[5].results[0].engines.includes('caller-mutation'));
  assert.equal(urls.length, 6);
});

test('single-source views retain rows beyond the round-robin All cap', async () => {
  let calls = 0;
  const service = new SearchService({baseUrl: BASE, request: async url => {
    calls++; return fixture(url, 60);
  }});
  const all = await service.search(QUERY, 'ar');
  assert.equal(all.results.length, 60);
  for (const source of ['web', 'instagram', 'x'] as const) {
    assert.equal(all.results.filter(row => row.source === source).length, 20);
    const response = await service.search(QUERY, 'ar', 1, source);
    assert.equal(response.results.length, 60);
    assert.ok(response.results.some(row => row.title.endsWith(' ar 59')));
    assert.ok(response.results.every(row => row.source === source));
  }
  assert.equal(calls, 6);
});

test('an All cap keeps both language pages when every source page is full', async () => {
  const service = new SearchService({baseUrl: BASE, policy: {reuseQueries: false, shareSearches: false, maxPage: 1, requestTimeoutMs: 10_500}, request: async url => {
    const language = url.searchParams.get('language')!;
    const source = scope(url);
    const host = source === 'instagram' ? 'www.instagram.com' : source === 'x' ? 'x.com' : 'shop.example.org';
    return {results: Array.from({length: 20}, (_, i) => ({
      title: 'Page linen abaya ' + source + ' ' + language + ' ' + i,
      url: 'https://' + host + (source === 'x' ? '/' + language + '_' + i : '/p/' + language + '-' + i),
      content: 'Useful ' + language + ' page ' + i,
    }))};
  }});
  const all = await service.search('linen', 'en');
  assert.equal(all.results.length, 60);
  for (const source of ['web', 'instagram', 'x'] as const) {
    const rows = all.results.filter(row => row.source === source);
    assert.equal(rows.length, 20);
    assert.equal(rows.filter(row => row.title.includes(' ar ')).length, 10);
    assert.equal(rows.filter(row => row.title.includes(' en ')).length, 10);
    assert.equal(rows.find(row => row.title.endsWith(' en 0'))?.snippet, 'Useful en page 0');
  }
  const web = await service.search('linen', 'en', 1, 'web');
  assert.equal(web.results.length, 40);
  assert.equal(web.results.filter(row => row.url.includes('/ar-')).length, 20);
  assert.equal(web.results.filter(row => row.url.includes('/en-')).length, 20);
});

test('reuse near expiry cannot freshen either row or envelope time or renew a scope cache', async t => {
  t.mock.timers.enable({apis: ['Date'], now: T0});
  let calls = 0;
  const service = new SearchService({baseUrl: BASE, request: async url => {calls++; return fixture(url);}});
  const first = await service.search(QUERY, 'ar');
  t.mock.timers.setTime(T0 + 299_999);
  const reused = await service.search(QUERY, 'en', 1, 'web');
  assert.equal(calls, 6); assert.equal(reused.observedAt, first.observedAt);
  assert.ok(reused.results.every(row => row.observedAt === first.observedAt));
  t.mock.timers.setTime(T0 + 300_001);
  const fresh = await service.search(QUERY, 'en', 1, 'web');
  assert.equal(calls, 8);
  assert.equal(fresh.observedAt, new Date(T0 + 300_001).toISOString());
  assert.ok(fresh.results.every(row => row.observedAt === fresh.observedAt));
});

test('mixed observations keep per-row times and the oldest envelope observation', async t => {
  t.mock.timers.enable({apis: ['Date'], now: T0});
  let calls = 0;
  const service = new SearchService({baseUrl: BASE, request: async url => {calls++; return fixture(url);}});
  await service.search(QUERY, 'ar', 1, 'web');
  t.mock.timers.setTime(T0 + 1_000);
  const combined = await service.search(QUERY, 'ar');
  assert.equal(calls, 6);
  assert.equal(combined.observedAt, new Date(T0).toISOString());
  for (const row of combined.results)
    assert.equal(row.observedAt, new Date(row.source === 'web' ? T0 : T0 + 1_000).toISOString());
});

for (const failure of ['empty-engine-partial', 'empty-filtered', 'invalid-shape', 'rejected'] as const) {
  test(failure + ' does not become a cached empty success and retries immediately', async () => {
    let recovered = false, calls = 0;
    const service = new SearchService({baseUrl: BASE, request: async url => {
      calls++;
      if (recovered) return fixture(url);
      if (failure === 'empty-engine-partial') return {results: [], unresponsive_engines: [['fixture', 'unavailable']]};
      if (failure === 'empty-filtered') return {results: [{title: 'Wrong source', url: 'https://www.instagram.com/wrong/'}]};
      if (failure === 'invalid-shape') return {results: 'invalid'};
      throw new Error('Synthetic upstream rejection');
    }});
    const first = await service.search(QUERY, 'ar', 1, 'web');
    assert.equal(first.results.length, 0);
    assert.equal(first.status, failure.startsWith('empty-') ? 'partial' : 'unavailable');
    recovered = true;
    const next = await service.search(QUERY, 'ar', 1, 'web');
    assert.equal(next.status, 'ok'); assert.equal(next.results.length, 2); assert.equal(calls, 4);
  });
}

test('healthy empty observations remain cacheable across scope/display recomposition', async () => {
  let calls = 0;
  const service = new SearchService({baseUrl: BASE, request: async () => {calls++; return {results: []};}});
  const first = await service.search(QUERY, 'ar');
  assert.equal(first.status, 'ok'); assert.equal(first.nextPage, null);
  assert.equal((await service.search(QUERY, 'en', 1, 'web')).status, 'ok');
  assert.equal((await service.search(QUERY, 'en')).results.length, 0);
  assert.equal(calls, 6);
});

test('a timed-out actual query is retryable and late underlying resolution cannot warm the cache', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: T0});
  let retry = false, calls = 0;
  const releases: Array<() => void> = [];
  const service = new SearchService({baseUrl: BASE, request: url => {
    calls++;
    return retry ? Promise.resolve(fixture(url))
      : new Promise(resolve => releases.push(() => resolve(fixture(url))));
  }});
  const pending = service.search(QUERY, 'ar', 1, 'web');
  assert.equal(calls, 2);
  t.mock.timers.tick(9_501);
  assert.equal((await pending).status, 'unavailable');
  for (const release of releases) release();
  await Promise.resolve(); await Promise.resolve();
  retry = true;
  const response = await service.search(QUERY, 'ar', 1, 'web');
  assert.equal(response.status, 'ok'); assert.equal(calls, 4);
  assert.equal(response.observedAt, new Date(T0 + 9_501).toISOString());
});

test('pagination, different input and provider base/path stay separate while existing bounds stay enforced', async () => {
  const urls: string[] = [];
  const request: ProviderRequest = async url => {urls.push(url.href); return fixture(url);};
  const service = new SearchService({baseUrl: BASE, request});
  const first = await service.search(QUERY, 'ar', 1, 'web');
  const second = await service.search(QUERY, 'ar', 2, 'web');
  await service.search('colored abaya', 'en', 1, 'web');
  service.base = new URL('https://other-provider.example.org/instance');
  await service.search(QUERY, 'ar', 1, 'web');
  assert.equal(urls.length, 8); assert.equal(new Set(urls).size, 8);
  assert.equal(first.nextPage, 2); assert.equal(second.nextPage, 3);
  await assert.rejects(service.search(QUERY, 'ar', 6, 'web'), /Page must be from 1 to 5/);
  assert.ok(urls.every(value => new URL(value).searchParams.get('safesearch') === '1'));
  assert.ok(urls.every(value => new URL(value).searchParams.get('categories') === 'general'));
});

test('source/safety filtering and useful-partial flags survive normalized caching', async () => {
  let calls = 0;
  const service = new SearchService({baseUrl: BASE, request: async url => {
    calls++;
    return {results: [
      {title: '<b>Allowed abaya</b>', url: 'https://www.instagram.com/allowed/?utm_source=x&gclid=x', content: '<i>Clean</i>', engines: ['fixture']},
      {title: 'Spoof', url: 'https://instagram.com.evil.example.org/post'},
      {title: 'Private', url: 'http://127.0.0.1/private'},
      {title: 'Wrong source', url: 'https://x.com/fixture/status/1'},
    ], unresponsive_engines: [['fixture-other', 'unavailable']]};
  }});
  const first = await service.search(QUERY, 'ar', 1, 'instagram');
  assert.equal(first.results.length, 1);
  assert.equal(first.results[0].url, 'https://www.instagram.com/allowed/');
  assert.equal(first.results[0].title, 'Allowed abaya'); assert.equal(first.results[0].snippet, 'Clean');
  assert.equal(first.status, 'partial');
  assert.ok(first.warnings.includes('source-result-filtered'));
  assert.ok(first.warnings.includes('some-search-engines-unavailable'));
  const reused = await service.search(QUERY, 'en', 1, 'instagram');
  assert.deepEqual(reused.results, first.results); assert.deepEqual(reused.warnings, first.warnings);
  assert.equal(calls, 2);
});

test('engine merges and caller mutations cannot contaminate retained per-query observations', async t => {
  t.mock.timers.enable({apis: ['Date'], now: T0});
  let calls = 0;
  const service = new SearchService({baseUrl: BASE, request: async url => {
    calls++;
    return {results: [{title: 'Same merchant result', content: 'Abaya', url: 'https://shop.example.org/same',
      engines: [url.searchParams.get('language')!]}]};
  }});
  const first = await service.search(QUERY, 'ar', 1, 'web');
  assert.deepEqual(first.results[0].engines, ['ar', 'en']);
  first.results[0].engines.push('caller-mutation'); first.results[0].title = 'Wrong';
  first.coverage.queriedLanguages.push('wrong'); first.warnings.push('wrong');
  const second = await service.search(QUERY, 'en', 1, 'web');
  assert.deepEqual(second.results[0].engines, ['ar', 'en']);
  assert.equal(second.results[0].title, 'Same merchant result');
  assert.deepEqual(second.coverage.queriedLanguages, ['ar', 'en']);
  assert.ok(!second.warnings.includes('wrong')); assert.equal(calls, 2);
});

test('unconfigured response remains explicit and performs no provider work', async () => {
  let calls = 0;
  const service = new SearchService({request: async () => {calls++; return {results: []};}});
  const response = await service.search(QUERY, 'ar', 1, 'x');
  assert.equal(response.status, 'unconfigured'); assert.equal(response.results.length, 0);
  assert.deepEqual(response.warnings, ['web-search-not-configured']);
  assert.equal(response.coverage.sources[0].source, 'x');
  assert.equal(calls, 0);
});

test('even an identical provider URL cannot reuse another source-filtered projection', async () => {
  let calls = 0;
  const service = new SearchService({baseUrl: BASE, request: async () => {
    calls++;
    return {results: [
      {title: 'Merchant', content: 'Abaya', url: 'https://shop.example.org/item'},
      {title: 'Instagram', content: 'Abaya', url: 'https://instagram.com/p/item'},
    ]};
  }});
  // Defense at the normalization boundary; current public scope queries have distinct URLs.
  const boundary = service as unknown as {requestJob: (url: URL, context: {source: 'web' | 'instagram'; language: 'ar'; page: number}) => Promise<{results: Array<{source: string}>}>};
  const sameURL = new URL(BASE + '/search?q=identical&language=ar&pageno=1');
  const web = await boundary.requestJob(sameURL, {source: 'web', language: 'ar', page: 1});
  const instagram = await boundary.requestJob(sameURL, {source: 'instagram', language: 'ar', page: 1});
  assert.deepEqual(web.results.map(row => row.source), ['web']);
  assert.deepEqual(instagram.results.map(row => row.source), ['instagram']);
  assert.equal(calls, 2);
  await boundary.requestJob(sameURL, {source: 'web', language: 'ar', page: 1});
  await boundary.requestJob(sameURL, {source: 'instagram', language: 'ar', page: 1});
  assert.equal(calls, 2);
});
