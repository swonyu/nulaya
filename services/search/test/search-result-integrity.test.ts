import test from 'node:test';
import assert from 'node:assert/strict';
import { SearchService } from '../src/search.ts';
import type { SearchSource } from '../../../packages/core/index.ts';

// Synthetic provider observations only; these tests make no upstream requests.
function sourceForQuery(url: URL): SearchSource {
  const query = url.searchParams.get('q') || '';
  return query.includes('-site:instagram.com') ? 'web'
    : query.includes('site:instagram.com') ? 'instagram' : 'x';
}
function row(source: SearchSource) {
  const host = source === 'web' ? 'merchant.example.org' : source === 'instagram' ? 'instagram.com' : 'x.com';
  const path = source === 'instagram' ? '/p/test-fixture' : source === 'x' ? '/fixture/status/1' : '/test-fixture/item';
  return {title: 'TEST FIXTURE linen abaya ' + source, url: 'https://' + host + path};
}

test('malformed-only provider results stay incomplete and immediately recover for every search scope', async () => {
  for (const source of ['all', 'web', 'instagram', 'x'] as const) {
    let healthy = false, calls = 0;
    const service = new SearchService({baseUrl: 'https://provider.example.org', request: async (url) => {
      calls++;
      return healthy ? {results: [row(sourceForQuery(url))]} : {results: [
        null, 'malformed', [],
        {title: 'TEST FIXTURE unsafe', url: 'https://127.0.0.1/'},
        {title: ' ', url: 'https://merchant.example.org/item'},
      ]};
    }});
    const language = source === 'all' ? 'ar' : 'en';
    const first = await service.search('عباية كتان', language, 1, source);
    assert.equal(first.status, 'partial', source);
    assert.equal(first.results.length, 0, source);
    assert.equal(first.nextPage, null);
    assert.ok(first.coverage.sources.every(item => item.status === 'partial'));
    assert.ok(first.warnings.includes('some-search-results-invalid'));
    assert.ok(!first.warnings.includes('source-result-filtered'), 'Malformed/unsafe rows are not a proven source-host mismatch.');
    healthy = true;
    const retry = await service.search('عباية كتان', language, 1, source);
    assert.equal(retry.status, 'ok', source);
    assert.equal(retry.results.length, source === 'all' ? 3 : 1, source);
    assert.equal(calls, source === 'all' ? 12 : 4, 'Empty incomplete observations must not suppress a same-input retry.');
    assert.ok(retry.coverage.sources.every(item => item.status === 'ok'));
    assert.ok(!retry.warnings.includes('some-search-results-invalid'));
  }
});

test('usable rows survive malformed neighbors with accurate source-specific coverage and warning reasons', async () => {
  const service = new SearchService({baseUrl: 'https://provider.example.org', request: async (url) => {
    const source = sourceForQuery(url);
    return {results: source === 'web' ? [row(source), {url: 'https://merchant.example.org/missing-title'}]
      : source === 'instagram' ? [row(source)] : [row('web')]};
  }});
  const response = await service.search('abaya', 'ar');
  assert.equal(response.status, 'partial');
  assert.deepEqual(response.coverage.sources.map(item => [item.source, item.status]), [['web', 'partial'], ['instagram', 'ok'], ['x', 'partial']]);
  assert.deepEqual(response.results.map(item => item.source), ['web', 'instagram']);
  assert.ok(response.warnings.includes('some-search-results-invalid'));
  assert.ok(response.warnings.includes('source-result-filtered'));
});

test('a genuinely empty provider result remains a cacheable healthy empty search', async () => {
  let calls = 0;
  const service = new SearchService({baseUrl: 'https://provider.example.org', request: async () => {calls++; return {results: []};}});
  const first = await service.search('abaya', 'en', 1, 'web');
  assert.equal(first.status, 'ok');
  assert.deepEqual(first.results, []);
  assert.deepEqual(first.coverage.sources.map(item => item.status), ['ok']);
  assert.ok(!first.warnings.includes('some-search-results-invalid'));
  assert.ok(!first.warnings.includes('source-result-filtered'));
  first.warnings.push('caller mutation');
  const cached = await service.search('abaya', 'en', 1, 'web');
  assert.equal(cached.status, 'ok');
  assert.equal(cached.observedAt, first.observedAt);
  assert.ok(!cached.warnings.includes('caller mutation'));
  assert.equal(calls, 2);
});

test('a blank duplicate snippet does not hide later text for the same public url', async () => {
  const cross = new SearchService({baseUrl: 'https://provider.example.org', request: async (url) => {
    const language = url.searchParams.get('language');
    return {results: [{title: 'Shop abaya', url: 'https://shop.example.org/abaya',
      content: language === 'ar' ? '' : 'Linen abaya in Riyadh', engines: [language!]}]};
  }});
  const bilingual = await cross.search('abaya', 'ar', 1, 'web');
  assert.equal(bilingual.results.length, 1);
  assert.equal(bilingual.results[0].snippet, 'Linen abaya in Riyadh');
  assert.deepEqual(bilingual.results[0].engines, ['ar', 'en']);
  assert.equal(bilingual.status, 'ok');

  const kept = new SearchService({baseUrl: 'https://provider.example.org', request: async (url) => {
    const language = url.searchParams.get('language');
    return {results: [{title: 'Shop abaya', url: 'https://shop.example.org/abaya',
      content: language === 'ar' ? 'وصف عربي' : 'English description', engines: [language!]}]};
  }});
  const arabicFirst = await kept.search('abaya', 'ar', 1, 'web');
  assert.equal(arabicFirst.results[0].snippet, 'وصف عربي');

  const within = new SearchService({baseUrl: 'https://provider.example.org', request: async () => ({results: [
    {title: 'Shop abaya', url: 'https://shop.example.org/abaya', content: '   ', engines: ['first']},
    {title: 'Shop abaya', url: 'https://shop.example.org/abaya', content: '<b>Second snippet</b>', engines: ['second']},
  ]})});
  const samePayload = await within.search('abaya', 'en', 1, 'web');
  assert.equal(samePayload.results.length, 1);
  assert.equal(samePayload.results[0].snippet, 'Second snippet');
  assert.deepEqual(samePayload.results[0].engines, ['first', 'second']);
});

test('a client tracking parameter does not split one page into a blank card and a hidden snippet', async () => {
  const policy = {reuseQueries: false, shareSearches: false, maxPage: 1, requestTimeoutMs: 10_500} as const;
  const service = new SearchService({baseUrl: 'https://provider.example.org', policy, request: async (url) => {
    const language = url.searchParams.get('language');
    return {results: [{title: 'Shop abaya', url: language === 'ar'
      ? 'https://www.instagram.com/p/abc/?igshid=first&mc_cid=a'
      : 'https://www.instagram.com/p/abc/?igshid=second&mc_eid=b',
      content: language === 'ar' ? '' : 'Linen abaya in Riyadh', engines: [language!]}]};
  }});
  const merged = await service.search('abaya', 'ar', 1, 'instagram');
  assert.equal(merged.results.length, 1);
  assert.equal(merged.results[0].url, 'https://www.instagram.com/p/abc/');
  assert.equal(merged.results[0].snippet, 'Linen abaya in Riyadh');
  assert.equal(merged.results[0].title, 'Shop abaya');

  const kept = new SearchService({baseUrl: 'https://provider.example.org', policy, request: async () => ({results: [
    {title: 'Arabic abaya title', url: 'https://www.instagram.com/p/abc/?igshid=a', content: 'وصف', engines: ['ar']},
    {title: 'English abaya title', url: 'https://www.instagram.com/p/abc/?IgShId=b', content: 'English description', engines: ['en']},
  ]})});
  const firstSnippet = await kept.search('abaya', 'en', 1, 'instagram');
  assert.equal(firstSnippet.results.length, 1);
  assert.equal(firstSnippet.results[0].title, 'Arabic abaya title');
  assert.equal(firstSnippet.results[0].snippet, 'وصف');
  assert.equal(firstSnippet.results[0].url, 'https://www.instagram.com/p/abc/');

  const distinct = new SearchService({baseUrl: 'https://provider.example.org', policy, request: async () => ({results: [
    {title: 'Size 54', url: 'https://shop.example.org/abaya?variant=54&dclid=a', content: 'First', engines: ['a']},
    {title: 'Size 56', url: 'https://shop.example.org/abaya?variant=56&dclid=b', content: 'Second', engines: ['b']},
    {title: 'Share abaya', url: 'https://shop.example.org/post?si=aaa', content: '', engines: ['a']},
    {title: 'Share abaya', url: 'https://shop.example.org/post?si=bbb', content: 'Visible post', engines: ['b']},
  ]})});
  const rows = await distinct.search('abaya', 'en', 1, 'web');
  assert.deepEqual(rows.results.map(row => [row.url, row.snippet]), [
    ['https://shop.example.org/abaya?variant=54', 'First'],
    ['https://shop.example.org/abaya?variant=56', 'Second'],
    ['https://shop.example.org/post?si=aaa', ''],
    ['https://shop.example.org/post?si=bbb', 'Visible post'],
  ]);
});

test('a trailing DNS dot does not split one page into a blank card and a hidden snippet', async () => {
  const policy = {reuseQueries: false, shareSearches: false, maxPage: 1, requestTimeoutMs: 10_500} as const;
  const service = new SearchService({baseUrl: 'https://provider.example.org', policy, request: async () => ({results: [
    {title: 'Shop abaya', url: 'https://www.instagram.com./p/abc/', content: '', engines: ['ar']},
    {title: 'Shop abaya', url: 'https://www.instagram.com/p/abc/', content: 'Linen abaya in Riyadh', engines: ['en']},
  ]})});
  const merged = await service.search('abaya', 'en', 1, 'instagram');
  assert.equal(merged.results.length, 1);
  assert.equal(merged.results[0].url, 'https://www.instagram.com/p/abc/');
  assert.equal(merged.results[0].snippet, 'Linen abaya in Riyadh');
  assert.equal(merged.results[0].title, 'Shop abaya');

  const kept = new SearchService({baseUrl: 'https://provider.example.org', policy, request: async () => ({results: [
    {title: 'Arabic abaya title', url: 'https://www.instagram.com./p/abc/', content: 'وصف', engines: ['ar']},
    {title: 'English abaya title', url: 'https://WWW.Instagram.com/p/abc/', content: 'English description', engines: ['en']},
  ]})});
  const firstSnippet = await kept.search('abaya', 'en', 1, 'instagram');
  assert.equal(firstSnippet.results.length, 1);
  assert.equal(firstSnippet.results[0].title, 'Arabic abaya title');
  assert.equal(firstSnippet.results[0].snippet, 'وصف');
  assert.equal(firstSnippet.results[0].url, 'https://www.instagram.com/p/abc/');

  const question = new SearchService({baseUrl: 'https://provider.example.org', policy, request: async () => ({results: [
    {title: 'Bare', url: 'https://shop.example.org/abaya?', content: '', engines: ['a']},
    {title: 'Useful', url: 'https://shop.example.org/abaya', content: 'Visible post', engines: ['b']},
  ]})});
  const rows = await question.search('abaya', 'en', 1, 'web');
  assert.deepEqual(rows.results.map(row => [row.url, row.snippet]), [
    ['https://shop.example.org/abaya?', ''],
    ['https://shop.example.org/abaya', 'Visible post'],
  ]);
});
