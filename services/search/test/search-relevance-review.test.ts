import test from 'node:test';
import assert from 'node:assert/strict';
import {SearchService} from '../src/search.ts';

type Row = {url: string; title: string; content?: string; engines?: string[]};
function make(rows: Row[]) {
  return new SearchService({baseUrl: 'https://provider.example.org', policy: {reuseQueries: false, shareSearches: false, maxPage: 1},
    request: async () => ({results: rows})});
}

test('ordinary Arabic possessives and compound clitics keep relevant results in every source', async () => {
  const titles = ['اختاري عباءتك', 'عباءتي الجديدة', 'مختصون بالجلابيات وبالعبايات', 'للجلابيات وللعبايات',
    'عباءتها الجديدة', 'تفاصيل لعباياتكن', 'ولعبايتي لمسة مختلفة', 'عباياتنا الجديدة'];
  for (const source of ['web', 'instagram', 'x'] as const) {
    for (const title of titles) {
      const url = source === 'web' ? 'https://merchant.example.org/item' : source === 'instagram'
        ? 'https://www.instagram.com/p/ABC123/' : 'https://x.com/merchant/status/123';
      const response = await make([{url, title}]).search('عبايات', 'ar', 1, source);
      assert.equal(response.results.length, 1, `${source}: ${title}`); assert.equal(response.results[0].title, title);
    }
  }
});

test('a generic nonempty duplicate cannot erase a whole later relevant observation, in either order', async () => {
  for (const source of ['web', 'instagram', 'x'] as const) {
    const url = source === 'web' ? 'https://merchant.example.org/item' : source === 'instagram'
      ? 'https://www.instagram.com/p/ABC123/' : 'https://x.com/merchant/status/123';
    const unrelated = {url, title: 'Store', content: 'See the latest range', engines: ['generic']};
    const relevant = {url: url + '?utm_source=later', title: 'عباءة كريب سوداء', content: 'وصف العباية', engines: ['relevant']};
    for (const rows of [[unrelated, relevant], [relevant, unrelated]]) {
      const response = await make(rows).search('عباية كريب سوداء', 'ar', 1, source);
      assert.equal(response.results.length, 1);
      assert.equal(response.results[0].title, relevant.title);
      assert.equal(response.results[0].snippet, relevant.content);
      assert.deepEqual([...response.results[0].engines].sort(), ['generic', 'relevant']);
    }
  }
});

test('duplicate selection preserves exact model identity without constructing evidence from related snippets', async () => {
  const url = 'https://merchant.example.org/item';
  const wrong = {url, title: 'MWT2223 abaya', content: 'Related item: MWT5284 abaya'};
  const right = {url, title: 'MWT5284 abaya', content: 'The requested model'};
  for (const rows of [[wrong, right], [right, wrong]]) {
    const response = await make(rows).search('MWT5284', 'en', 1, 'web');
    assert.equal(response.results.length, 1);
    assert.equal(response.results[0].title, right.title); assert.equal(response.results[0].snippet, right.content);
  }
  // Neither observation below independently establishes both topic and model.
  // Their text must not be combined into an invented match.
  const modelOnly = {url, title: 'MWT5284', content: ''};
  for (const rows of [[modelOnly, wrong], [wrong, modelOnly]]) {
    const response = await make(rows).search('MWT5284', 'en', 1, 'web');
    assert.equal(response.results.length, 0); assert.equal(response.status, 'partial');
  }
});
