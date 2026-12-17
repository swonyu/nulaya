import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyPopularityFeed, parsePopularityFeed, POPULARITY_WEEK_MS } from './popularity.ts';
import { searchShopLists } from './shop-list-search.ts';

const now = Date.parse('2026-11-21T13:00:00.000Z');
const captured = JSON.parse(readFileSync(
  new URL('../../hosting/cloudflare-workers/test/fixtures/popularity-synthetic.json', import.meta.url), 'utf8',
));
const fixture = () => parsePopularityFeed(captured, now);

test('ordinary Arabic and English linen searches match the test titles', () => {
  const feed = fixture();
  const arabic = searchShopLists(feed, 'عباية كتان');
  const english = searchShopLists(feed, 'linen abaya');
  assert.deepEqual(english.map(row => row.item.id), arabic.map(row => row.item.id));
  assert.equal(english.length, 2);
  assert.ok(english.some(row => row.item.title === 'S638 عباية كتان بسيطة'));
  assert.ok(english.every(row => row.item.title.includes('كتان')));
  assert.deepEqual(searchShopLists(feed, 'سيرة linen abaya').map(row => row.item.id),
    english.map(row => row.item.id));
  assert.deepEqual(searchShopLists(feed, 'silk abaya'), []);
});

test('English travel abaya finds only the sample Arabic travel titles', () => {
  const feed = fixture();
  const titles = searchShopLists(feed, 'travel abaya').map(row => row.item.title);
  assert.deepEqual(titles, [
    'عباية سفر كريب S357',
    'عباية سفر كتان SH07',
    'عباية سفر واسعة S795',
  ]);
  assert.deepEqual(titles, searchShopLists(feed, 'عباية سفر').map(row => row.item.title));
  assert.deepEqual(searchShopLists(feed, 'travel abaya S798'), []);
});

test('shop names work in either language and a cleared field browses only available rows', () => {
  const feed = fixture();
  for (const query of ['', '  ', 'Seera', 'سيرة', 'سِيرَة']) {
    const rows = searchShopLists(feed, query);
    assert.equal(rows.length, 11, query);
    assert.ok(rows.every(row => row.source.id === 'seera' && row.merchant.id === 'seera'));
  }
  assert.deepEqual(searchShopLists(feed, 'Aya'), []);
  assert.deepEqual(searchShopLists(feed, '????'), []);
  assert.deepEqual(searchShopLists(feed, 'unobserved velvet design'), []);
});

test('Arabic and Persian digits and separated model codes match exact title codes', () => {
  const feed = fixture();
  for (const query of ['S798', 'S٧٩٨', 's۷۹۸', 'S-٧٩٨', 'Seera S٧٩٨']) {
    const rows = searchShopLists(feed, query);
    assert.equal(rows.length, 1, query);
    assert.ok(rows[0].item.title.startsWith('S798 '));
  }
  assert.equal(searchShopLists(feed, 'F٢٠٣')[0].item.title,
    'عباية عملية خفيفة F-203');
  assert.equal(searchShopLists(feed, 'F-٢٠٣').length, 1);
  assert.deepEqual(searchShopLists(feed, 'S٧٩٨ linen'), []);
  assert.deepEqual(searchShopLists(feed, 'A850'), []);
  assert.equal(searchShopLists(feed, 'S850').length, 1);
});

test('model prefixes and suffixes cannot select another product', () => {
  const feed = fixture();
  const first = feed.sources[0].items[0];
  feed.sources[0].items = [
    first,
    { ...first, id: 'popular-seera-' + 'a'.repeat(24), title: 'S7980 عباية كريب',
      url: 'https://seerashop.com/products/s7980' },
    { ...first, id: 'popular-seera-' + 'b'.repeat(24), title: 'S798A عباية كريب',
      url: 'https://seerashop.com/products/s798a' },
  ];
  const validated = parsePopularityFeed(feed, now);
  assert.deepEqual(searchShopLists(validated, 'S٧٩٨').map(row => row.item.id), [first.id]);
  assert.deepEqual(searchShopLists(validated, 'S79'), []);
  assert.equal(searchShopLists(validated, 'S7980')[0].item.title, 'S7980 عباية كريب');
});

test('model labels in either language keep the exact code and the other search terms', () => {
  const feed = fixture();
  const selected = searchShopLists(feed, 'S798');
  assert.equal(selected.length, 1);
  for (const query of ['model S798', 'موديل S٧٩٨', 'Seera SKU: “S798”', 'كريب كود S۷۹۸']) {
    assert.deepEqual(searchShopLists(feed, query), selected, query);
  }
  for (const query of ['model S79', 'موديل S٧٩٨ كتان', 'supermodel S798', 'model S798 code F203']) {
    assert.deepEqual(searchShopLists(feed, query), [], query);
  }
});

test('matches retain original links, merchant attribution, check dates and stale status', () => {
  const feed = parsePopularityFeed(captured, now + POPULARITY_WEEK_MS);
  const before = structuredClone(feed);
  const source = feed.sources[0];
  const item = source.items.find(row => row.title.startsWith('S638 '))!;
  const match = searchShopLists(feed, 'S٦٣٨')[0];
  assert.equal(match.source, source);
  assert.equal(match.item, item);
  assert.equal(match.item.url, item.url);
  assert.equal(match.source.checkedAt, '2026-11-18T08:33:22.721Z');
  assert.equal(match.source.status, 'stale');
  assert.deepEqual(match.merchant.name, { ar: 'سيرة', en: 'Seera' });
  assert.equal('price' in match.item, false);
  assert.equal('size' in match.item, false);
  assert.deepEqual(feed, before);
});

test('unavailable lists remain unavailable and yield no invented catalog rows', () => {
  const feed = parsePopularityFeed(emptyPopularityFeed(), now);
  for (const query of ['', 'linen abaya', 'عباية كتان', 'S٧٩٨', 'Seera']) {
    assert.deepEqual(searchShopLists(feed, query), [], query);
  }
});
