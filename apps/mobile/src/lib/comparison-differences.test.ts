import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTotal, type Offer } from '../../../../packages/core/index.ts';
import { identicalComparisonFacts } from './comparison-differences.ts';

const NOW = Date.parse('2026-11-21T19:00:00Z');
const OBSERVED = '2026-11-21T18:30:00Z';
const options = { language: 'en' as const, destination: 'Riyadh', now: NOW };
const none = { total: false, itemPrice: false, shipping: false, returns: false, length: false };
function offer(id = 'a', overrides: Partial<Offer> = {}): Offer {
  return {
    id, productId: id, url: 'https://shop.example.org/' + id,
    merchant: { id: 'shop-' + id, name: { ar: 'المتجر ' + id, en: 'Shop ' + id }, websiteUrl: 'https://shop.example.org/' },
    identity: {}, variant: { size: 'M', color: 'Black', lengthCm: 143 },
    price: { amountHalalas: 25000, currency: 'SAR', vat: 'included' },
    shipping: { amountHalalas: 2000, destination: 'Riyadh' },
    availability: 'in-stock', observedAt: OBSERVED, verification: 'merchant-page',
    returnPolicy: { text: { ar: 'إرجاع خلال 14 يومًا', en: 'Returns within 14 days' },
      sourceUrl: 'https://shop.example.org/returns', observedAt: OBSERVED },
    ...overrides,
  };
}

test('250 SAR item prices can match while 20 SAR shipping and an unknown fee stay different', () => {
  const left = offer(), right = offer('b', { shipping: { amountHalalas: null, destination: 'Riyadh' } });
  const facts = identicalComparisonFacts([left, right], options);
  assert.equal(facts.itemPrice, true); assert.equal(facts.shipping, false); assert.equal(facts.total, false);
  assert.equal(calculateTotal(left, options).totalHalalas, 27000);
  assert.equal(calculateTotal(right, options).status, 'partial');
  assert.equal(calculateTotal(right, options).totalHalalas, null);
});

test('only known equal values across every item may collapse', () => {
  const all = { total: true, itemPrice: true, shipping: true, returns: true, length: true };
  for (const count of [2, 3, 4]) {
    const offers = Array.from({ length: count }, (_, index) => offer(String(index)));
    assert.deepEqual(identicalComparisonFacts(offers, options), all);
    offers[count - 1].price.amountHalalas = 25001;
    const facts = identicalComparisonFacts(offers, options);
    assert.equal(facts.itemPrice, false); assert.equal(facts.total, false);
  }
  for (const rows of [[], [offer()], [offer(), undefined], Array.from({ length: 5 }, (_, index) => offer(String(index)))]) {
    assert.deepEqual(identicalComparisonFacts(rows, options), none);
  }
});

test('zero shipping is known and never equals unknown shipping', () => {
  const free = offer('free', { shipping: { amountHalalas: 0, destination: 'Riyadh' } });
  const unknown = offer('unknown', { shipping: { amountHalalas: null, destination: 'Riyadh' } });
  assert.equal(identicalComparisonFacts([free, unknown], options).shipping, false);
  assert.equal(identicalComparisonFacts([unknown, { ...unknown, id: 'other' }], options).shipping, false);
  const threshold = offer('threshold', { shipping: { amountHalalas: null, freeAboveHalalas: 25000, destination: 'Riyadh' } });
  assert.equal(identicalComparisonFacts([free, threshold], options).shipping, true);
  assert.equal(identicalComparisonFacts([free, threshold], options).total, true);
});

test('equal delivered totals do not erase different item and shipping amounts', () => {
  const left = offer(), right = offer('b', {
    price: { amountHalalas: 24000, currency: 'SAR', vat: 'included' },
    shipping: { amountHalalas: 3000, destination: 'Riyadh' },
  });
  const facts = identicalComparisonFacts([left, right], options);
  assert.equal(facts.total, true); assert.equal(facts.itemPrice, false); assert.equal(facts.shipping, false);
});

test('original currency and exact minor-unit amounts control item equality', () => {
  const usd = offer('usd', { price: { amountHalalas: 25000, currency: 'USD', vat: 'included' } });
  const eur = offer('eur', { price: { amountHalalas: 25000, currency: 'EUR', vat: 'included' } });
  assert.equal(identicalComparisonFacts([usd, eur], options).itemPrice, false);
  const sameUsd = { ...usd, id: 'same-usd' };
  const facts = identicalComparisonFacts([usd, sameUsd], options);
  assert.equal(facts.itemPrice, true); assert.equal(facts.total, false); assert.equal(facts.shipping, false);
  assert.equal(identicalComparisonFacts([usd, { ...sameUsd, price: { ...usd.price, amountHalalas: 25001 } }], options).itemPrice, false);
  assert.equal(identicalComparisonFacts([offer(), offer('missing', { price: { amountHalalas: null, currency: 'SAR', vat: 'included' } })], options).itemPrice, false);
});

test('incomplete totals never collapse because both totals are null', () => {
  const unknownShipping = offer('a', { shipping: { amountHalalas: null, destination: 'Riyadh' } });
  const unknownVat = offer('b', { price: { amountHalalas: 25000, currency: 'SAR', vat: 'unknown' } });
  const facts = identicalComparisonFacts([unknownShipping, unknownVat], options);
  assert.equal(facts.total, false); assert.equal(facts.shipping, false); assert.equal(facts.itemPrice, true);
});

test('destination and time changes recompute current financial equality', () => {
  const rows = [offer(), offer('b')], before = JSON.stringify(rows);
  assert.equal(identicalComparisonFacts(rows, options).total, true);
  const otherCity = identicalComparisonFacts(rows, { ...options, destination: 'Jeddah' });
  assert.equal(otherCity.itemPrice, true); assert.equal(otherCity.shipping, false); assert.equal(otherCity.total, false);
  const later = identicalComparisonFacts(rows, { ...options, now: NOW + 25 * 60 * 60 * 1000 });
  assert.equal(later.itemPrice, false); assert.equal(later.shipping, false); assert.equal(later.total, false);
  assert.equal(JSON.stringify(rows), before);
});

test('unconfirmed sources, invalid amounts, expiry and future observations do not hide financial uncertainty', () => {
  const original = offer();
  for (const changed of [
    { ...original, sourceConfirmation: 'unconfirmed' as const },
    { ...original, verification: 'demo' as const },
    { ...original, observedAt: 'not-a-date' },
    { ...original, observedAt: '2026-11-22T18:30:00Z' },
    { ...original, price: { ...original.price, validUntil: '2026-11-20' } },
  ]) {
    const facts = identicalComparisonFacts([original, changed], options);
    assert.equal(facts.itemPrice, false); assert.equal(facts.shipping, false); assert.equal(facts.total, false);
  }
  const invalid = offer('invalid', { price: { amountHalalas: -1, currency: 'SAR', vat: 'included' } });
  assert.equal(identicalComparisonFacts([invalid, { ...invalid, id: 'other' }], options).itemPrice, false);
  assert.deepEqual(identicalComparisonFacts([original, { ...original, sourceConfirmation: 'unconfirmed' }], options), none);
});

test('returns use exact provided text in the active language, with missing text retained', () => {
  const left = offer(), right = offer('b', { returnPolicy: undefined });
  assert.equal(identicalComparisonFacts([left, right], options).returns, false);
  assert.equal(identicalComparisonFacts([right, { ...right, id: 'c' }], options).returns, false);
  right.returnPolicy = { ...left.returnPolicy!, text: { ar: 'إرجاع خلال 7 أيام', en: left.returnPolicy!.text.en } };
  assert.equal(identicalComparisonFacts([left, right], options).returns, true);
  assert.equal(identicalComparisonFacts([left, right], { ...options, language: 'ar' }).returns, false);
  right.returnPolicy.text.en += ' ';
  assert.equal(identicalComparisonFacts([left, right], options).returns, false, 'No inferred semantic policy equivalence.');
});

test('explicit garment lengths compare across units without converting size codes or rounding real differences', () => {
  const inch = offer('inch', { variant: { size: 'M', lengthInches: 49 } });
  const cm = offer('cm', { variant: { size: 'M', lengthCm: 124.46 } });
  assert.equal(identicalComparisonFacts([inch, cm], options).length, true);
  assert.equal(identicalComparisonFacts([inch, { ...cm, variant: { lengthCm: 124.461 } }], options).length, false);
  const raw = offer();
  assert.equal(identicalComparisonFacts([raw, offer('size-only', { variant: { size: '143' } })], options).length, false);
  assert.equal(identicalComparisonFacts([raw, offer('changed', { variant: { lengthCm: 143 + Number.EPSILON * 143 } })], options).length, false);
  assert.equal(identicalComparisonFacts([raw, offer('ambiguous', { variant: { lengthCm: 143, lengthInches: 56 } })], options).length, false);
});

test('the derivation preserves order and data and never reads private reference/history/targets', () => {
  const left = offer('left'), right = offer('right');
  for (const row of [left, right]) {
    Object.defineProperties(row, {
      measurements: { get() { throw new Error('private measurements read'); } },
      history: { get() { throw new Error('private history read'); } },
      targets: { get() { throw new Error('private targets read'); } },
    });
    Object.freeze(row);
  }
  const rows = Object.freeze([right, left]), before = JSON.stringify(rows);
  assert.equal(identicalComparisonFacts(rows, options).total, true);
  assert.equal(JSON.stringify(rows), before); assert.deepEqual(rows.map(row => row.id), ['right', 'left']);
});

test('three-item length equality preserves strict original centimetres in every display order', () => {
  const rows = [
    offer('inch', { variant: { lengthInches: 49 } }),
    offer('cm', { variant: { lengthCm: 124.46 } }),
    offer('distinct-cm', { variant: { lengthCm: 124.46000000000004 } }),
  ];
  assert.notEqual(rows[1].variant.lengthCm, rows[2].variant.lengthCm);
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const arranged = order.map(index => rows[index]);
    assert.equal(identicalComparisonFacts(arranged, options).length, false, 'Strict cm evidence must survive order ' + order.join(','));
    assert.deepEqual(arranged.map(row => row.id), order.map(index => rows[index].id));
  }
});
