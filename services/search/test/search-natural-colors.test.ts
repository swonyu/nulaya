import test from 'node:test';
import assert from 'node:assert/strict';
import { expandedQueries, SearchService } from '../src/search.ts';
import { searchOptions, blankSearchPreferences, buildSearchQuery } from '../../../apps/mobile/src/lib/search-preferences.ts';

type Source = 'web' | 'instagram' | 'x';
const sources: Source[] = ['web', 'instagram', 'x'];
const urlFor = (source: Source, index: number) => source === 'web' ? 'https://merchant.example.org/item/' + index
  : source === 'instagram' ? 'https://www.instagram.com/p/FIXTURE' + index : 'https://x.com/fixture/status/' + (index + 1);

async function titlesFor(query: string, titles: string[], source: Source = 'web') {
  const requests: URL[] = [];
  const service = new SearchService({
    baseUrl: 'https://provider.example.org',
    policy: { reuseQueries: false, shareSearches: false, maxPage: 1 },
    request: async url => {
      requests.push(url);
      return { results: titles.map((title, index) => ({ url: urlFor(source, index), title, content: '' })) };
    },
  });
  const response = await service.search(query, /[\u0600-\u06ff]/u.test(query) ? 'ar' : 'en', 1, source);
  assert.equal(requests.length, 2, 'Use only the two intercepted bilingual requests; do not retry to replace filtered rows.');
  assert.ok(response.results.every(row => row.verification === 'search-result' && !('price' in row) && !('stock' in row)));
  return response.results.map(row => row.title);
}

test('Lilac uses the same positive evidence for the current Arabic choice and historical aliases in every source', async () => {
  const kept = ['Lilac crepe abaya', 'عباية كريب بنفسجي فاتح', 'عباية كريب ليلكي'];
  const rows = [...kept, 'Purple crepe abaya', 'White crepe abaya', 'Lilac linen abaya', 'Abaya boutique'];
  for (const source of sources) for (const query of ['lilac crepe abaya', 'عباية كريب بنفسجي فاتح', 'عباية كريب ليلكي', 'عباية كريب ليلاك']) {
    assert.deepEqual(await titlesFor(query, rows, source), kept, source + ': ' + query);
  }
});

test('Sage stays distinct from constituent green, grey and olive in Arabic and English', async () => {
  const kept = ['Sage crepe abaya', 'عباية كريب أخضر رمادي', 'عباية كريب أخضر مريمي'];
  const rows = [...kept, 'Green crepe abaya', 'Grey crepe abaya', 'Olive crepe abaya', 'Sage linen abaya'];
  for (const source of sources) for (const query of ['sage crepe abaya', 'عباية كريب أخضر رمادي', 'عباية كريب أخضر مريمي', 'عباية كريب ساج']) {
    assert.deepEqual(await titlesFor(query, rows, source), kept, source + ': ' + query);
  }
  for (const source of sources) {
    assert.deepEqual(await titlesFor('grey crepe abaya', rows, source), ['Grey crepe abaya'], source + ': grey is not Sage');
  }
});

test('Blush keeps its light-pink meaning without narrowing an ordinary Pink request', async () => {
  const blush = ['Blush crepe abaya', 'Light pink crepe abaya', 'عباية كريب وردي فاتح'];
  const pink = 'Pink crepe abaya';
  const rows = [...blush, pink, 'White crepe abaya', 'Blush linen abaya'];
  for (const source of sources) {
    for (const query of ['blush crepe abaya', 'light pink crepe abaya', 'عباية كريب وردي فاتح']) {
      assert.deepEqual(await titlesFor(query, rows, source), blush, source + ': ' + query);
    }
    for (const query of ['pink crepe abaya', 'عباية كريب وردي']) {
      assert.deepEqual(await titlesFor(query, rows, source), [...blush, pink], source + ': ' + query);
    }
  }
});

test('Patterned home and Search choices require pattern evidence as well as any requested colour and fabric', async () => {
  const kept = ['Patterned black crepe abaya', 'عباية سوداء كريب منقوشة', 'عباية سوداء كريب بنقشات'];
  const rows = [...kept, 'Black crepe abaya', 'Patterned beige crepe abaya', 'Patterned black linen abaya'];
  for (const source of sources) for (const query of ['patterned black crepe abaya', 'عباية سوداء كريب منقوشة', 'عباية سوداء كريب نقشات']) {
    assert.deepEqual(await titlesFor(query, rows, source), kept, source + ': ' + query);
  }
});

test('every actual Search colour has a corresponding bilingual expansion and cross-language positive match', async () => {
  for (const [ar, en] of searchOptions.color) {
    for (const language of ['ar', 'en'] as const) {
      const query = buildSearchQuery(language === 'ar' ? 'عباية' : 'abaya',
        { ...blankSearchPreferences, color: en }, language);
      const translated = expandedQueries(query);
      const expectedArabic = ar === 'نقشات' ? 'منقوشة' : ar === 'أسود' ? 'سوداء' : ar === 'أبيض' ? 'أبيض' : ar;
      assert.ok(translated[0].q.includes(expectedArabic), en + ': Arabic expansion');
      assert.ok(translated[1].q.toLowerCase().includes(en.toLowerCase()), en + ': English expansion');
      const titles = [en + ' abaya', 'عباية ' + (ar === 'نقشات' ? 'منقوشة' : ar)];
      assert.deepEqual(await titlesFor(query, titles), titles, language + ': ' + en);
    }
  }
});

test('compound phrases do not erase separately requested generic alternatives', async () => {
  for (const source of sources) {
    const purple = ['Lilac crepe abaya', 'Purple crepe abaya'];
    assert.deepEqual(await titlesFor('عباية كريب بنفسجي فاتح أو بنفسجي', [...purple, 'White crepe abaya'], source), purple);
    const green = ['Sage crepe abaya', 'Green crepe abaya'];
    assert.deepEqual(await titlesFor('sage or green crepe abaya', [...green, 'Grey crepe abaya'], source), green);
    const grey = ['Sage crepe abaya', 'Grey crepe abaya'];
    assert.deepEqual(await titlesFor('عباية كريب أخضر رمادي أو رمادي', [...grey, 'Olive crepe abaya'], source), grey);
  }
});

test('negative requests remain unfiltered, and phrases inside identifiers remain literal', async () => {
  const rows = ['Black crepe abaya'];
  for (const query of ['abaya without lilac', 'عباية بدون بنفسجي فاتح', 'عباية غير أخضر رمادي', 'abaya not blush', 'non-patterned black abaya', 'non patterned black abaya', 'non‑patterned black abaya', 'not-patterned black abaya']) {
    assert.deepEqual(await titlesFor(query, rows), rows, query);
  }
  for (const query of ['lilacwood abaya', 'sagebrush abaya', 'blushing abaya', 'بنفسجي_فاتح عباية', 'أخضر_رمادي عباية']) {
    assert.deepEqual(await titlesFor(query, rows), rows, query);
  }
});


test('positive Patterned requests do not count an explicitly negated pattern as evidence', async () => {
  const kept = ['Patterned black crepe abaya', 'عباية كريب سوداء منقوشة',
    'Patterned black crepe abaya; non-patterned options also available'];
  const rows = [...kept, 'Non-patterned black crepe abaya', 'Non patterned black crepe abaya',
    'Non‑patterned black crepe abaya', 'Not-patterned black crepe abaya', 'Black crepe abaya without patterned details',
    'عباية سوداء كريب غير منقوشة', 'عباية سوداء كريب بدون نقشات', 'Black crepe abaya'];
  for (const source of sources) for (const query of ['patterned black crepe abaya', 'عباية كريب سوداء منقوشة']) {
    assert.deepEqual(await titlesFor(query, rows, source), kept, source + ': ' + query);
  }
});
