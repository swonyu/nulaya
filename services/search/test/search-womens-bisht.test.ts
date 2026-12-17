import test from 'node:test';
import assert from 'node:assert/strict';
import {SearchService} from '../src/search.ts';

type Source = 'web' | 'instagram' | 'x';
type Language = 'ar' | 'en';
type Row = {title: string; content?: string};
const directUrl = (source: Source, index: number) => source === 'web'
  ? `https://merchant.example.org/item/${index}`
  : source === 'instagram' ? `https://www.instagram.com/p/TEST${index}/`
    : `https://x.com/merchant/status/${index + 1}`;

async function observed(rows: Row[], source: Source, language: Language, model = false) {
  let calls = 0;
  const service = new SearchService({baseUrl: 'https://provider.example.org',
    policy: {reuseQueries: false, shareSearches: false, maxPage: 1},
    request: async (_url, context) => {
      calls++;
      return {results: context!.language === language ? rows.map((row, index) => ({...row, url: directUrl(source, index)})) : []};
    }});
  const query = model ? (language === 'ar' ? 'بشت نسائي ZX8072' : 'women’s bisht ZX8072')
    : (language === 'ar' ? 'بشت نسائي' : 'women’s bisht'); // Category grammar controls; attributes have separate controls.
  const response = await service.search(query, language, 1, source);
  assert.equal(calls, 2, 'Eligibility filtering must keep the same two provider jobs.');
  assert.ok(response.results.every(row => row.verification === 'search-result' && !('price' in row) && !('stock' in row)));
  return response;
}

const feminineTitles = [
  'بشت نسائي أسود',
  'البشت النسائي الأسود',
  'بشوت نسائية كريب سوداء',
  'البشوت النسائية من الكريب الأسود',
  'والبشت النسائي الأسود',
  'فالبشوت النسائية من الكريب الأسود',
  'وبشوت نسائية كريب سوداء',
  'بالْبِشْت النِّسَائِيّ الأسود',
  'للبشوت النسائية السوداء',
  'وللبشوت النسائية السوداء',
  'Women’s black crepe bishts',
  'Ladies black crepe bisht',
];

for (const source of ['web', 'instagram', 'x'] as const) {
  for (const language of ['ar', 'en'] as const) {
    for (const title of feminineTitles) {
      test(`${source}/${language}: natural feminine garment wording remains a lead: ${title}`, async () => {
        const response = await observed([{title}], source, language);
        assert.equal(response.results.length, 1);
        assert.equal(response.results[0].title, title);
      });
    }
    test(`${source}/${language}: bare, masculine and unrelated substring controls remain rejected`, async () => {
      const titles = ['بشت أسود', 'البشت الأسود', 'بشوت سوداء', 'والبشوت السوداء',
        'بشت رجالي', 'البشت الرجالي', 'بشوت رجالية', 'والبشوت الرجالية',
        'Men’s black crepe bisht', 'Mens black bishts', 'Black crepe bishts',
        'Bisht pour hommes', 'Bishts pour hommes', 'Bisht noir',
        'مركز البشتوي للاستشارات النسائية', 'البشوتات النسائية', 'ملابس نسائية',
        'Women’s black crepe fabric'];
      const response = await observed(titles.map(title => ({title})), source, language);
      assert.deepEqual(response.results, []);
      assert.equal(response.status, 'partial');
    });
    test(`${source}/${language}: feminine category evidence cannot substitute for exact model identity`, async () => {
      const response = await observed([
        {title:'البشت النسائي ZX8072'},
        {title:'البشت النسائي ZX8073', content:'منتج آخر ذو صلة ZX8072'},
        {title:'البشوت النسائية'},
      ], source, language, true);
      assert.deepEqual(response.results.map(row => row.title), ['البشت النسائي ZX8072']);
    });
  }
}
