import test from 'node:test';
import assert from 'node:assert/strict';
import type { Product } from '../../../../packages/core/index.ts';
import { initialState, chooseProductOffer, toggleProductComparison, type State } from './persistence.ts';
import { comparisonShareCopy } from './comparison-share-copy.ts';
import { compareGarmentLength } from './garment-length-comparison.ts';
import { variantLengthText } from './product-detail-evidence.ts';

function product(id: string): Product {
  return {
    id, title: { ar: 'عباية ' + id + ' MWT5284', en: 'Abaya ' + id + ' MWT5284' },
    sourceUrl: 'https://shop.example.org/' + id, observedAt: '2026-11-18T03:44:31.669Z',
    color: 'DO NOT INFER THIS COLOUR', imageUrl: 'https://images.example.org/private-photo.jpg',
    offers: ['54', '60'].map(size => ({
      id: id + '-' + size, productId: id,
      url: 'https://shop.example.org/' + id + '?variant=' + id + size,
      merchant: { id: 'shop-' + id, name: { ar: 'متجر ' + id, en: 'Shop ' + id }, websiteUrl: 'https://shop.example.org/' },
      identity: {}, variant: { size, color: size === '60' ? 'Brown' : 'Black', lengthInches: 61 },
      price: { amountHalalas: 98765, currency: 'SAR', vat: 'included' },
      shipping: { amountHalalas: 1234, destination: 'SA' }, availability: 'in-stock',
      observedAt: '2026-11-18T03:44:31.669Z', verification: 'merchant-page',
    })),
  };
}
function state(): State {
  let value = initialState(); value.language = 'en';
  for (const id of ['p', 'q', 'PRIVATE_THIRD']) value.products[id] = product(id);
  value.favoriteIds = ['p', 'q', 'PRIVATE_THIRD'];
  value = chooseProductOffer(value, 'p', 'p-60')!;
  value = toggleProductComparison(value, 'q').state;
  value = toggleProductComparison(value, 'p').state;
  value.history = ['PRIVATE_SEARCH'];
  value.measurements = { lengthCm: 'PRIVATE_LENGTH', chestCm: 'PRIVATE_CHEST', shoulderCm: '', sleeveCm: '' };
  value.links = [{ id: 'private-link', title: 'PRIVATE_LINK', url: 'https://private.example.org/saved', domain: 'private.example.org', savedAt: '2026-11-18T00:00:00Z' }];
  value.targets.p = { id: 'PRIVATE_TARGET', productId: 'p', offerId: 'p-60', merchantId: 'shop-p',
    sourceUrl: 'https://shop.example.org/p?variant=p60', identity: {}, variant: { size: '60' },
    destination: 'Riyadh', targetTotalHalalas: 112233, createdAt: '2026-11-18T00:00:00Z' };
  return value;
}
function copy(value = state()) {
  const result = comparisonShareCopy(value); assert.ok(result); return result;
}

test('exact compared display order and non-default selection exclude the third Saved item and all private fields', () => {
  const value = state(), before = JSON.stringify(value), result = copy(value);
  assert.equal(result.count, 2);
  assert.ok(result.message.indexOf('1. Abaya q MWT5284') < result.message.indexOf('2. Abaya p MWT5284'));
  assert.ok(result.message.includes('Size: 60\nColour: Brown\nShop link:\nhttps://shop.example.org/p?variant=p60'));
  assert.ok(!result.message.includes('https://shop.example.org/p?variant=p54'));
  for (const secret of ['PRIVATE_', '98765', '1234', '112233', '61', '2026-11-18', 'private-photo', 'DO NOT INFER']) {
    assert.ok(!result.message.includes(secret), 'Unexpected non-allowlisted field: ' + secret);
  }
  assert.equal(JSON.stringify(value), before, 'Building share text must not mutate persisted state.');
});

test('private-only state edits leave the entire public copy and local comparison binding unchanged', () => {
  const value = state(), before = copy(value);
  value.city = 'Jeddah'; value.history.push('ANOTHER_PRIVATE_QUERY');
  value.measurements.lengthCm = '999'; value.targets.p.targetTotalHalalas = 444444;
  value.favoriteIds.reverse(); value.links = [];
  value.products.PRIVATE_THIRD.title.en = 'CHANGED_PRIVATE_THIRD';
  assert.deepEqual(copy(value), before);
});

test('builder never reads private collections, unchosen product fields, price, dates, photos or garment measurements', () => {
  const value = state();
  const forbidden = () => { throw new Error('A non-allowlisted field was read'); };
  for (const key of ['favoriteIds', 'links', 'targets', 'history', 'measurements', 'city'] as const) {
    Object.defineProperty(value, key, { get: forbidden });
  }
  Object.defineProperty(value.products, 'PRIVATE_THIRD', { get: forbidden });
  for (const id of value.compareIds) {
    const item = value.products[id];
    for (const key of ['sourceUrl', 'observedAt', 'imageUrl', 'imageUrls', 'color'] as const) {
      Object.defineProperty(item, key, { get: forbidden });
    }
    for (const offer of item.offers) {
      for (const key of ['price', 'shipping', 'observedAt', 'returnPolicy'] as const) Object.defineProperty(offer, key, { get: forbidden });
      Object.defineProperty(offer.variant, 'lengthInches', { get: forbidden });
      Object.defineProperty(offer.variant, 'lengthCm', { get: forbidden });
    }
  }
  assert.equal(copy(value).count, 2);
});

test('four entries retain comparison order even when their merchant URLs are identical', () => {
  const value = state();
  for (const id of ['r', 's']) { value.products[id] = product(id); value.selectedOfferIds[id] = id + '-60'; }
  value.compareIds = ['s', 'q', 'p', 'r'];
  for (const id of value.compareIds) value.products[id].offers.forEach(offer => { offer.url = 'https://shop.example.org/same'; });
  const result = copy(value);
  assert.equal(result.count, 4);
  assert.equal(result.message.match(/https:\/\/shop\.example\.org\/same/g)?.length, 4);
  assert.deepEqual([...result.message.matchAll(/\d\. Abaya (\w) MWT5284/g)].map(match => match[1]), value.compareIds);
});

test('invalid count, duplicate IDs and missing explicit selections refuse the whole copy without fallback', () => {
  for (const ids of [[], ['p'], ['p', 'q', 'p'], ['p', 'q', 'r', 's', 't']]) {
    const value = state(); value.compareIds = ids; assert.equal(comparisonShareCopy(value), null);
  }
  for (const selected of [undefined, 'removed-option']) {
    const value = state();
    if (selected === undefined) delete value.selectedOfferIds.p; else value.selectedOfferIds.p = selected;
    assert.equal(comparisonShareCopy(value), null);
  }
  const missing = state(); delete missing.products.p; assert.equal(comparisonShareCopy(missing), null);
});

test('unsafe selected URLs are refused while safe exact variant queries retain their identity', () => {
  for (const url of ['javascript:alert(1)', 'http://shop.example.org/p', 'https://127.0.0.1/p', 'https://user:pass@shop.example.org/p']) {
    const value = state(); value.products.p.offers[1].url = url; assert.equal(comparisonShareCopy(value), null);
  }
  const value = state(); value.products.p.offers[1].url += '&utm_source=PRIVATE_TRACKING';
  const result = copy(value);
  assert.ok(result.message.includes('https://shop.example.org/p?variant=p60'));
  assert.ok(!result.message.includes('PRIVATE_TRACKING'));
  assert.ok(!result.message.includes('opens the selected variant'));
});

test('unknown size and colour stay absent instead of borrowing product colour or listed length', () => {
  const value = state(); value.products.p.offers[1].variant = { lengthInches: 61 };
  const entry = copy(value).message.split('\n\n').at(-1)!;
  assert.ok(!entry.includes('Size:')); assert.ok(!entry.includes('Colour:'));
  assert.ok(!entry.includes('61')); assert.ok(!entry.includes(value.products.p.color!));
});

for (const language of ['ar', 'en'] as const) {
  test('comparison requires visible product and shop names and omits blank variant fields: ' + language, () => {
    const value = state(); value.language = language;
    const item = value.products.p, offer = item.offers[1];
    const title = item.title[language], shop = offer.merchant.name[language];
    item.title[language] = '\u200d\ufe0f';
    assert.equal(comparisonShareCopy(value), null);
    item.title[language] = title;
    offer.merchant.name[language] = '\u064e\u0651';
    assert.equal(comparisonShareCopy(value), null);
    offer.merchant.name[language] = shop;
    offer.variant = {size: '\u2800', color: '\ufff9\u2060', lengthCm: 143};
    const result = copy(value), entry = result.message.split('\n\n').at(-1)!;
    assert.equal(result.count, 2);
    assert.doesNotMatch(entry, /Size:|Colour:|المقاس:|اللون:|143/);
    assert.ok(entry.includes('https://shop.example.org/p?variant=p60'));
    assert.doesNotMatch(result.message, /PRIVATE_/);
  });
}

test('Arabic names retain Latin model IDs while merchant field controls cannot inject new payload lines', () => {
  const value = state(); value.language = 'ar';
  value.products.p.title.ar = 'عباية\nMWT5284\u202e بني';
  const result = copy(value);
  assert.ok(result.message.includes('2. عباية MWT5284 بني'));
  assert.ok(result.message.includes('المقاس: 60\nاللون: Brown'));
  assert.ok(!result.message.includes('\u202e'));
  assert.equal(result.message.split('\n').filter(line => line.startsWith('رابط المتجر:')).length, 2);
});

test('changing only the selected offer ID invalidates the binding even when visible text and URL match', () => {
  const value = state(), original = copy(value);
  const replacement = { ...value.products.p.offers[1], id: 'p-other-explicit-choice' };
  value.products.p.offers.push(replacement); value.selectedOfferIds.p = replacement.id;
  const updated = copy(value);
  assert.equal(updated.message, original.message); assert.notEqual(updated.binding, original.binding);
});


test('explicit centimetres and a private 140-to-143 comparison never enter Share copy or binding', () => {
  const value=state(),offer=value.products.p.offers[1];
  const before=copy(value);
  offer.variant={size:'60',color:'Brown',lengthCm:143};value.measurements.lengthCm='140';
  const comparison=compareGarmentLength(value.products.p,offer,value.measurements.lengthCm);
  assert.equal(comparison.status,'known');if(comparison.status!=='known')throw new Error('Expected local comparison');
  assert.equal(comparison.differenceCm,3);
  const evidenceBeforeDisplay=JSON.stringify(value);
  assert.equal(variantLengthText(offer.variant,'ar'),'\u2067143\u00a0سم\u2069');
  assert.equal(JSON.stringify(value),evidenceBeforeDisplay);
  assert.deepEqual(copy(value),before);
  for(const reference of ['139','']) {
    value.measurements.lengthCm=reference;
    assert.deepEqual(copy(value),before);
  }
  const payload=copy(value).message;
  assert.doesNotMatch(payload,/143|140|centimeter|Garment length|longer|طول القطعة|أطول|[\u2066-\u2069]/);
  offer.variant={lengthCm:143};
  const entry=copy(value).message.split('\n\n').at(-1)!;
  assert.doesNotMatch(entry,/Size:|Colour:|143|cm/);
});
