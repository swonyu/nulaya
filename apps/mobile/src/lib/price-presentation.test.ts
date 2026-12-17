import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTotal, formatSar, type Language, type Offer } from '../../../../packages/core/index.ts';
import { pricePresentation } from './price-presentation.ts';
import { offerAmountText } from './ui-offer-status.ts';
import type { SarRate } from './fx-rates.ts';

const now = Date.parse('2026-11-18T10:00:00Z');
const rate: SarRate = { base: 'USD', quote: 'SAR', rate: 3.75, date: '2026-11-18' };
function offer(currency = 'USD', amountHalalas: number | null = 12345): Offer {
  return {
    id: 'offer-a', productId: 'product-a',
    merchant: { id: 'shop.example.org', name: { ar: 'متجر تجريبي', en: 'Test shop' }, websiteUrl: 'https://shop.example.org/' },
    url: 'https://shop.example.org/item', identity: {}, variant: {},
    price: { amountHalalas, currency, vat: 'included' },
    shipping: { amountHalalas: 0, destination: 'SA' }, availability: 'in-stock',
    observedAt: new Date(now - 1000).toISOString(), verification: 'merchant-page',
  };
}
const original = (language: Language) => '\u2066USD\u00a0' + (language === 'ar' ? '١٢٣٫٤٥' : '123.45') + '\u2069';

for (const language of ['ar', 'en'] as const) {
  test('successful conversion retains original units and exact-total safeguards (' + language + ')', () => {
    const source = offer(), before = structuredClone(source);
    const display = pricePresentation(source, language, rate, false, now);
    assert.equal(display.amountText, '≈ ' + formatSar(46294, language));
    assert.equal(display.originalAmountText, (language === 'ar' ? 'السعر بعملة المتجر: ' : 'Price in shop currency: ') + original(language));
    assert.ok(display.conversionNote.includes('USD · Frankfurter · '));
    assert.ok(display.conversionNote.includes(language === 'ar' ? 'قد يختلف سعر الصرف عند الدفع' : 'Your payment rate may differ'));
    assert.ok(display.conversionNote.includes(language === 'ar' ? '٢٠٢٦' : '2026'));
    assert.deepEqual(source, before);
    const total = calculateTotal(source, { destination: 'SA', now });
    assert.equal(total.totalHalalas, null);
    assert.equal(total.itemHalalas, null);
    assert.ok(total.issues.includes('unsupported-currency'));
  });
  test('pending and failed references preserve the original amount (' + language + ')', () => {
    for (const pending of [true, false]) {
      const display = pricePresentation(offer(), language, null, pending, now);
      assert.equal(display.amountText, original(language));
      assert.equal(display.originalAmountText, '');
      assert.equal(display.conversionNote, pending
        ? language === 'ar' ? 'جارٍ تحويل السعر…' : 'Converting price…'
        : language === 'ar' ? 'تعذّر توفير تحويل حديث للريال. راجعي السعر لدى المتجر.'
          : 'A current SAR conversion is unavailable. Check the price at the shop.');
    }
  });
  test('stale, mismatched and malformed references cannot replace the source price (' + language + ')', () => {
    for (const invalid of [
      { ...rate, base: 'EUR' }, { ...rate, date: '2026-11-14' },
      { ...rate, date: 'not-a-date' }, { ...rate, rate: 0 },
    ]) {
      const display = pricePresentation(offer(), language, invalid, false, now);
      assert.equal(display.amountText, original(language));
      assert.equal(display.originalAmountText, '');
      assert.ok(!display.amountText.includes('≈'));
    }
  });
  test('SAR zero, whole, fractional and missing prices keep their existing presentation (' + language + ')', () => {
    for (const amount of [0, 20000, 12345, null]) {
      const source = offer('SAR', amount);
      for (const pending of [true, false]) assert.deepEqual(pricePresentation(source, language, rate, pending, now), {
        amountText: offerAmountText(source, language), originalAmountText: '', conversionNote: '',
      });
    }
  });
}

test('zero and whole foreign prices retain the source currency and precision', () => {
  for (const [amount, expected] of [[0, '0'], [20000, '200']] as const) {
    const display = pricePresentation(offer('USD', amount), 'en', null, false, now);
    assert.equal(display.amountText, '\u2066USD\u00a0' + expected + '\u2069');
    const converted = pricePresentation(offer('USD', amount), 'en', rate, false, now);
    assert.equal(converted.amountText, '≈ ' + formatSar(Math.round(amount * 3.75), 'en'));
  }
});
test('missing or invalid amounts and unknown currency never invent a display price', () => {
  for (const source of [undefined, offer('USD', null), offer('USD', -1), offer('USD', 1.5), offer('USD', NaN),
    offer('USD', Infinity), offer('UNKNOWN'), offer('../USD'), offer('usd')]) {
    assert.deepEqual(pricePresentation(source, 'en', rate, true, now), {
      amountText: offerAmountText(source, 'en'), originalAmountText: '', conversionNote: '',
    });
  }
  // A valid source code remains useful even when no reference rate is offered for that currency.
  assert.equal(pricePresentation(offer('AED'), 'en', null, false, now).amountText, '\u2066AED\u00a0123.45\u2069');
});
