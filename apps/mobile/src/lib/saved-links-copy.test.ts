import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState} from './persistence.ts';
import {savedLinksCopy} from './saved-links-copy.ts';
test('saved-link copies omit private notes, prices, history and tracking context', () => {
  const state=initialState();state.language='en';state.city='Makkah';
  state.measurements={lengthCm:'141',chestCm:'60',shoulderCm:'40',sleeveCm:'50'};
  state.history=['private history'];state.links=[
    {id:'one',title:'A\nshop',url:'https://example.com/products/a',domain:'example.com',savedAt:'2026-11-18T08:00:00.000Z',snippet:'private snippet'},
    {id:'two',title:'Repeated',url:'https://example.com/products/a',domain:'example.com',savedAt:'2026-11-18T08:00:00.000Z'},
  ];
  const copy=savedLinksCopy(state);assert.equal(copy.count,1);assert.match(copy.message,/A shop\nhttps:\/\/example.com\/products\/a/);
  for(const value of ['141','Makkah','private history','private snippet','Repeated'])assert.ok(!copy.message.includes(value));
});
test('empty collection exports no invented item and Arabic wording is complete', () => {
  const copy=savedLinksCopy(initialState());assert.equal(copy.count,0);assert.equal(copy.title,'روابطي المحفوظة في نولايا');
});

for (const language of ['ar', 'en'] as const) {
  test('Saved share titles preserve complete Unicode and strip display-control injection: ' + language, () => {
    const state = initialState(); state.language = language;
    const titles = ['A\u061c\u200e\u200f\u0085B\u202eC', 'x'.repeat(239) + '😀', 'قبل\ud800بعد'];
    state.links = titles.map((title, i) => ({id: 'item-' + i, title, url: 'https://shop.example.org/item-' + i, domain: 'shop.example.org', savedAt: '2026-11-18T08:00:00.000Z'}));
    const result = savedLinksCopy(state);
    assert.equal(result.count, 3);
    assert.ok(result.message.includes('1. A B C\nhttps://shop.example.org/item-0'));
    assert.ok(result.message.includes('2. ' + 'x'.repeat(239) + '\nhttps://shop.example.org/item-1'));
    assert.ok(result.message.includes('3. قبلبعد\nhttps://shop.example.org/item-2'));
    assert.ok(Array.from(result.message).every(char => char.length === 2 || !/[\ud800-\udfff]/.test(char)));
    assert.doesNotMatch(result.message, /[\u061c\u200e\u200f\u0085\u202e]/);
  });

  test('Saved share keeps the link and labels it when the title has no visible content: ' + language, () => {
    const state = initialState(); state.language = language;
    const url = 'https://shop.example.org/blank';
    state.links = [{id: 'blank', title: '\u200b\u0651', url, domain: 'shop.example.org', savedAt: '2026-11-18T08:00:00.000Z'}];
    const result = savedLinksCopy(state);
    const label = language === 'ar' ? 'رابط محفوظ' : 'Saved link';
    assert.equal(result.count, 1);
    assert.equal(result.message.split('\n\n').at(-1), '1. ' + label + '\n' + url);
  });
}
