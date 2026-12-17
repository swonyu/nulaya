import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSar, calculateTotal, type Offer } from '../../../../packages/core/index.ts';
import { RIYAL_SIGN, moneyTextForSpeech } from './money-text.ts';
import { offerAmountText, offerSummaryText } from './ui-offer-status.ts';

test('SAR spans keep the official symbol left of the amount in Arabic and English', () => {
  for (const language of ['ar', 'en'] as const) {
    for (const amount of [0, 1, 100, 12345, 15000, 9999900]) {
      const formatted = formatSar(amount, language);
      assert.ok(formatted.startsWith('\u2066' + RIYAL_SIGN + '\u00a0'));
      assert.ok(formatted.endsWith('\u2069'));
      assert.equal(formatted.split(RIYAL_SIGN).length, 2);
      assert.doesNotMatch(formatted, /SAR|ر\.س|﷼/);
    }
  }
  assert.equal(formatSar(12345, 'en'), '\u2066\u20c1\u00a0123.45\u2069');
  assert.equal(formatSar(15000, 'en'), '\u2066\u20c1\u00a0150\u2069');
  assert.equal(formatSar(1, 'en'), '\u2066\u20c1\u00a00.01\u2069');
});

test('missing, negative and invalid prices never turn into a zero-riyal price', () => {
  for (const amount of [null, undefined, NaN, Infinity, -1, 0.5]) {
    assert.equal(formatSar(amount, 'en'), 'Price unavailable');
    assert.equal(formatSar(amount, 'ar'), 'السعر غير متاح');
  }
  assert.notEqual(formatSar(0, 'en'), 'Price unavailable');
});

test('spoken currency is explicit and never contains glyph or bidi controls', () => {
  assert.equal(moneyTextForSpeech('Up to ' + formatSar(15000, 'en'), 'en'), 'Up to Saudi riyals 150');
  const arabic = moneyTextForSpeech('حتى ' + formatSar(15000, 'ar'), 'ar');
  assert.ok(arabic.includes('ريال سعودي'));
  assert.doesNotMatch(arabic, /[\u20c1\u2066-\u2069]/);
  assert.equal(moneyTextForSpeech('Price unavailable', 'en'), 'Price unavailable');
});

const foreign: Offer = {
  id: 'foreign-price', productId: 'foreign-item',
  merchant: { id: 'shop.example.com', name: { ar: 'متجر اختبار', en: 'Test shop' }, websiteUrl: 'https://shop.example.com/' },
  url: 'https://shop.example.com/abaya', identity: { merchantSku: 'AB54' }, variant: { size: '54' },
  price: { amountHalalas: 20000, currency: 'AED', vat: 'included' },
  shipping: { amountHalalas: 0, destination: 'SA' }, availability: 'in-stock',
  observedAt: '2026-11-18T10:00:00.000Z', verification: 'merchant-page',
};
test('foreign prices cannot become SAR amounts or known SAR totals without exchange evidence', () => {
  for (const currency of ['AED', 'USD', 'KWD', 'JPY']) {
    const input = { ...foreign, price: { ...foreign.price, currency } };
    assert.equal(offerAmountText(input, 'en'), 'SAR price unavailable');
    assert.equal(offerAmountText(input, 'ar'), 'السعر بالريال غير متاح');
    assert.equal(calculateTotal(input).totalHalalas, null);
    assert.equal(input.price.currency, currency);
    assert.equal(input.price.amountHalalas, 20000);
  }
});
test('visible SAR prices and accessible summaries describe the same amount and warnings', () => {
  const sar = { ...foreign, price: { ...foreign.price, currency: 'SAR' } };
  assert.equal(offerAmountText(sar, 'en'), formatSar(20000, 'en'));
  const summary = offerSummaryText(sar, 'en', Date.parse('2026-11-18T10:00:01.000Z'));
  assert.ok(summary.startsWith('Saudi riyals 200.'));
  assert.doesNotMatch(summary, /[\u20c1\u2066-\u2069]/);
});
