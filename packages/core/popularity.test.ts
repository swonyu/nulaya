import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {emptyPopularityFeed, parsePopularityFeed, popularityImageUrl, popularityProductUrl,
  popularityWeekStart, POPULARITY_WEEK_MS} from './popularity.ts';
const now = Date.parse('2026-11-18T09:00:00.000Z');
function fixture() {
  const feed = emptyPopularityFeed();
  feed.sources[0] = {id:'seera', status:'current', checkedAt:'2026-11-18T08:00:00.000Z',
    lastAttemptAt:'2026-11-18T08:00:00.000Z', items:[{id:'popular-seera-'+'a'.repeat(24),
      title:'عباية كريب S798', url:'https://seerashop.com/products/s798'}]};
  return feed;
}
test('Saudi week boundary admits the first Sunday after a midweek initial observation', () => {
  assert.equal(popularityWeekStart(now), Date.parse('2026-11-14T21:00:00.000Z'));
  assert.equal(popularityWeekStart(Date.parse('2026-11-21T20:59:59.999Z')), popularityWeekStart(now));
  assert.equal(popularityWeekStart(Date.parse('2026-11-21T21:00:00.000Z')), popularityWeekStart(now)+POPULARITY_WEEK_MS);
});
test('old observations become stale; future timestamps are never current', () => {
  assert.equal(parsePopularityFeed(fixture(), now).sources[0].status, 'current');
  assert.equal(parsePopularityFeed(fixture(), now+POPULARITY_WEEK_MS).sources[0].status, 'stale');
  assert.throws(() => parsePopularityFeed(fixture(), now-2*3600000));
});
test('unknown geography, national sales claims and sales periods are rejected', () => {
  for (const patch of [{market:'AE'}, {nationalRanking:true}, {salesPeriod:'last-week'}, {basis:'views'}, {refreshIntervalDays:30}])
    assert.throws(() => parsePopularityFeed({...fixture(),...patch},now));
});
test('only source-owned product pages and bounded product images survive', () => {
  assert.equal(popularityProductUrl('/products/s798?variant=42&utm_source=test#x','seera'),'https://seerashop.com/products/s798');
  for (const url of ['https://evil.example/products/s798','//evil.example/products/x','https://seerashop.com@evil.example/products/x',
    'http://seerashop.com/products/x','/account','/products/%2e%2e','/products/a%2fb'])
    assert.equal(popularityProductUrl(url,'seera'),null,url);
  assert.equal(popularityImageUrl('https://evil.example/image.jpg','seera'),undefined);
  assert.equal(popularityImageUrl('/cdn/shop/files/x.jpg?v=12&tracking=1','seera'),'https://seerashop.com/cdn/shop/files/x.jpg?v=12&width=480');
});
test('missing dates, missing sources and duplicate identities fail closed', () => {
  const bad = fixture(); bad.sources[0].checkedAt=null;
  assert.throws(() => parsePopularityFeed(bad,now));
  assert.throws(() => parsePopularityFeed({...fixture(),sources:[]},now));
  for (const duplicate of [fixture().sources[0].items[0], {...fixture().sources[0].items[0],url:'https://seerashop.com/products/s999'}]) {
    const feed=fixture();feed.sources[0].items.push(duplicate);assert.throws(() => parsePopularityFeed(feed,now));
  }
});

test('sample list records its source and expires without rewriting its date', () => {
  const captured=JSON.parse(readFileSync(new URL('../../hosting/cloudflare-workers/test/fixtures/popularity-synthetic.json',import.meta.url),'utf8'));
  const feed=parsePopularityFeed(captured,now);
  assert.equal(feed.sources[0].items.length,11);
  assert.equal(feed.sources[0].checkedAt,'2026-11-18T08:33:22.721Z');
  assert.equal(feed.sources[1].status,'unavailable');
  const later=parsePopularityFeed(captured,now+POPULARITY_WEEK_MS);
  assert.equal(later.sources[0].status,'stale');
  assert.equal(later.sources[0].checkedAt,feed.sources[0].checkedAt);
});
