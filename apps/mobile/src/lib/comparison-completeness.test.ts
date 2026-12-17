import test from 'node:test';
import assert from 'node:assert/strict';
import { type Offer } from '../../../../packages/core/index.ts';
import { comparisonCompleteness, comparisonCompletenessCopy } from './comparison-completeness.ts';

const NOW = Date.parse('2026-11-22T18:00:00Z');
const options = { destination: 'Riyadh', now: NOW };
function offer(overrides: Partial<Offer> = {}): Offer {
  return {
    id: 'choice-L', productId: 'item', url: 'https://shop.example.org/item?size=L',
    merchant: { id: 'shop', name: { ar: 'المتجر', en: 'Shop' }, websiteUrl: 'https://shop.example.org/' },
    identity: {}, variant: { size: 'L', color: 'Black' },
    price: { amountHalalas: 25000, currency: 'SAR', vat: 'included' },
    shipping: { amountHalalas: 2000, destination: 'Riyadh' },
    availability: 'in-stock', observedAt: '2026-11-22T17:30:00Z', verification: 'merchant-page',
    ...overrides,
  };
}
const selected = (value: Offer | undefined, selectionMissing = false) => ({ offer: value, selectionMissing });

test('summarizes actual chosen totals separately from missing selection and missing cost', () => {
  const result = comparisonCompleteness([
    selected(offer()),
    selected(offer({ shipping: { amountHalalas: null, destination: 'Riyadh' } })),
    selected(undefined, true),
    selected(undefined),
  ], options);
  assert.deepEqual(result, { itemCount: 4, completeTotalCount: 1, missingSelectionCount: 1, incompleteCostCount: 2 });
});

test('zero prices and free delivery are known, while unknown tax and currency stay incomplete', () => {
  const result = comparisonCompleteness([
    selected(offer({ price: { amountHalalas: 0, currency: 'SAR', vat: 'included' }, shipping: { amountHalalas: 0, destination: 'Riyadh' } })),
    selected(offer({ price: { amountHalalas: 25000, currency: 'SAR', vat: 'unknown' } })),
    selected(offer({ price: { amountHalalas: 25000, currency: 'USD', vat: 'included' } })),
  ], options);
  assert.deepEqual(result, { itemCount: 3, completeTotalCount: 1, missingSelectionCount: 0, incompleteCostCount: 2 });
});

test('destination, source confirmation and time retain the existing card total rules', () => {
  const rows = [selected(offer()), selected(offer({ sourceConfirmation: 'unconfirmed' }))];
  assert.equal(comparisonCompleteness(rows, options).completeTotalCount, 1);
  assert.equal(comparisonCompleteness(rows, { ...options, destination: 'Jeddah' }).completeTotalCount, 0);
  assert.equal(comparisonCompleteness(rows, { ...options, now: NOW + 25 * 60 * 60 * 1000 }).completeTotalCount, 0);
  assert.equal(comparisonCompleteness([selected(offer({ price: { amountHalalas: 25000, currency: 'SAR', vat: 'included', validUntil: '2026-11-21' } }))], options).completeTotalCount, 0);
});

test('complete totals do not depend on matching identities or availability', () => {
  const result = comparisonCompleteness([selected(offer()), selected(offer({ availability: 'out-of-stock', identity: { merchantSku: 'different-item' } }))], options);
  assert.equal(result.completeTotalCount, 2);
  const english = comparisonCompletenessCopy(result, 'en')!;
  assert.equal(english.title, 'Known totals: 2 of 2');
  assert.equal(english.body, 'Includes item price, delivery and tax for the options and destination shown.');
  assert.doesNotMatch(english.body, /cheapest|available|confirmed|match|fit/i);
});

test('Arabic and English explain the relevant next actions with localized counts', () => {
  const mixed = comparisonCompleteness([selected(offer()), selected(undefined, true), selected(undefined)], options);
  const ar = comparisonCompletenessCopy(mixed, 'ar')!, en = comparisonCompletenessCopy(mixed, 'en')!;
  assert.equal(ar.title, 'الإجماليات المعروفة: ١ من ٣');
  assert.equal(en.title, 'Known totals: 1 of 3');
  assert.match(ar.body, /اختاري الخيار من جديد/);
  assert.match(ar.body, /السعر والشحن والضريبة/);
  assert.match(en.body, /Choose an option again/);
  assert.match(en.body, /review price, delivery and tax/);
  const missingOnly = comparisonCompletenessCopy(comparisonCompleteness([selected(undefined, true)], options), 'en')!;
  assert.equal(missingOnly.body, 'Choose an option again for the marked items below.');
  assert.equal(comparisonCompletenessCopy(comparisonCompleteness([], options), 'ar'), null);
  assert.equal(comparisonCompletenessCopy(comparisonCompleteness([], options), 'en'), null);
});

test('derivation preserves chosen offers and never reads unrelated private data', () => {
  const item = offer();
  Object.defineProperties(item, {
    measurements: { get() { throw new Error('private measurements read'); } },
    history: { get() { throw new Error('private history read'); } },
    targets: { get() { throw new Error('private targets read'); } },
  });
  const rows = Object.freeze([Object.freeze(selected(Object.freeze(item)))]);
  const before = JSON.stringify(rows);
  assert.equal(comparisonCompleteness(rows, options).completeTotalCount, 1);
  assert.equal(JSON.stringify(rows), before);
});
