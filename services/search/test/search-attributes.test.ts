import test from 'node:test';
import assert from 'node:assert/strict';
import {SearchService} from '../src/search.ts';

type Source = 'web' | 'instagram' | 'x';
type Row = {url: string; title: string; content?: string};
const urlFor = (source: Source, index: number) => source === 'web' ? 'https://merchant.example.org/item/' + index
  : source === 'instagram' ? 'https://www.instagram.com/p/FIXTURE' + index : 'https://x.com/fixture/status/' + (index + 1);
async function search(query: string, source: Source, rows: Row[]) {
  let calls = 0;
  const service = new SearchService({baseUrl: 'https://provider.example.org',
    policy: {reuseQueries: false, shareSearches: false, maxPage: 1},
    request: async () => {calls++; return {results: rows};}});
  const result = await service.search(query, 'en', 1, source);
  assert.equal(calls, 2, 'Filtering must not dispatch a replacement search.');
  assert.ok(result.results.every(row => row.verification === 'search-result' && !('price' in row) && !('stock' in row)));
  return result;
}

for (const source of ['web', 'instagram', 'x'] as const) {
  for (const query of ['beige linen abaya', 'عباية كتان بيج']) {
    test(source + ': one observation must support both requested colour and fabric: ' + query, async () => {
      const titles = ['Beige linen abaya', 'عباية بالكتان البيج', 'Abaya shop', 'Black linen abaya', 'Beige crepe abaya', 'Instagram'];
      const rows = titles.map((title, index) => ({url: urlFor(source, index), title,
        content: index === 5 ? 'Photo by a Saudi abaya boutique.' : ''}));
      const response = await search(query, source, rows);
      assert.deepEqual(response.results.map(row => row.title), titles.slice(0, 2));
      assert.equal(response.status, 'partial');
      assert.ok(response.warnings.includes('some-search-results-not-relevant'));
    });
  }
}

test('a generic social profile, hostname or request query cannot supply missing garment attributes', async () => {
  for (const [source, url] of [
    ['x', 'https://x.com/black_crepe'],
    ['instagram', 'https://www.instagram.com/black_crepe'],
    ['web', 'https://black-crepe.example.org/item'],
    ['web', 'https://merchant.example.org/item?q=black+crepe'],
  ] as const) {
    const response = await search('black crepe abaya', source, [{url, title: 'Abaya boutique', content: 'Shop our abayas.'}]);
    assert.deepEqual(response.results, []); assert.equal(response.nextPage, null);
  }
  const direct = await search('black crepe abaya', 'web', [{url: 'https://merchant.example.org/black-crepe-abaya', title: 'Abaya'}]);
  assert.equal(direct.results.length, 1);
});

test('Arabic prefixes, vowel marks and ordinary product hashtags retain genuine attribute evidence', async () => {
  const rows = [
    {url: urlFor('instagram', 0), title: 'عباءة بِالْكِرِيب الْأَسْوَد'},
    {url: urlFor('instagram', 1), title: 'Abaya', content: '#black_crepe_abaya'},
  ];
  assert.equal((await search('عباية كريب سوداء', 'instagram', rows)).results.length, 2);
});

test('one complete later duplicate wins without combining contradictory or incomplete observations', async () => {
  const url = urlFor('instagram', 0);
  const colourOnly = {url, title: 'Black abaya', content: 'Our latest design'};
  const fabricOnly = {url: url + '?utm_source=second', title: 'Crepe abaya', content: 'Our latest design'};
  const complete = {url: url + '?utm_source=complete', title: 'Black crepe abaya', content: 'One complete observation'};
  for (const rows of [[colourOnly, fabricOnly], [fabricOnly, colourOnly]]) {
    assert.deepEqual((await search('black crepe abaya', 'instagram', rows)).results, []);
  }
  for (const rows of [[colourOnly, complete], [complete, colourOnly]]) {
    const response = await search('black crepe abaya', 'instagram', rows);
    assert.deepEqual(response.results.map(row => [row.title, row.snippet]), [[complete.title, complete.content]]);
  }
});

test('alternative colours remain alternatives while the requested fabric still applies', async () => {
  const titles = ['Black linen abaya', 'Beige linen abaya', 'Blue linen abaya', 'Black crepe abaya'];
  const rows = titles.map((title, index) => ({url: urlFor('web', index), title}));
  for (const query of ['black or beige linen abaya', 'عباية سوداء أو بيج كتان']) {
    assert.deepEqual((await search(query, 'web', rows)).results.map(row => row.title), titles.slice(0, 2));
  }
});

test('broad discovery and exact model identity retain their established behavior', async () => {
  const generic = [{url: 'https://x.com/fixture', title: 'Abaya boutique'}];
  assert.equal((await search('abaya', 'x', generic)).results.length, 1);
  assert.equal((await search('blackstone abaya', 'x', generic)).results.length, 1);
  const models = [{url: 'https://merchant.example.org/zx8102', title: 'ZX8102 abaya'},
    {url: 'https://merchant.example.org/zx8103', title: 'ZX8103 black crepe abaya', content: 'Related ZX8102'}];
  assert.deepEqual((await search('black crepe abaya ZX8102', 'web', models)).results.map(row => row.title), ['ZX8102 abaya']);
});

test('a negative request is not rewritten into a positive colour requirement', async () => {
  const rows = [{url: urlFor('web', 0), title: 'Blue abaya'}];
  assert.equal((await search('abaya not black', 'web', rows)).results.length, 1);
});


test('a feminine bisht needs the requested fabric as well as category and colour evidence', async () => {
  const rows = [
    {url: urlFor('web', 0), title: 'البشت النسائي من الكريب الأسود'},
    {url: urlFor('web', 1), title: 'Women’s black crepe bisht'},
    {url: urlFor('web', 2), title: 'بشت نسائي أسود'},
    {url: urlFor('web', 3), title: 'Men’s black crepe bisht'},
  ];
  for (const query of ['بشت نسائي كريب أسود', 'women’s black crepe bisht']) {
    assert.deepEqual((await search(query, 'web', rows)).results.map(row => row.title), rows.slice(0, 2).map(row => row.title));
  }
});
