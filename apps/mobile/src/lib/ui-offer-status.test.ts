import test from 'node:test';
import assert from 'node:assert/strict';
import type { Offer } from '../../../../packages/core/index.ts';
import { offerObservationState, offerObservationText, offerAvailabilityText, offerSummaryText } from './ui-offer-status.ts';

const now = Date.parse('2026-11-17T15:00:00Z');
function offer(): Offer {
  return {
    id: 'offer-a', productId: 'product-a',
    merchant: { id: 'shop.example.com', name: { ar: 'متجر تجريبي', en: 'Test shop' }, websiteUrl: 'https://shop.example.com/' },
    url: 'https://shop.example.com/abaya?size=54',
    identity: { merchantSku: 'A54' }, variant: { color: 'black', size: '54' },
    price: { amountHalalas: 20000, currency: 'SAR', vat: 'included' },
    shipping: { amountHalalas: 0, destination: 'SA' }, availability: 'in-stock',
    observedAt: new Date(now - 1000).toISOString(), verification: 'merchant-page',
  };
}

test('a saved price crosses the freshness boundary without retaining a current stock assurance', () => {
  const saved = offer();
  saved.observedAt = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  assert.equal(offerObservationState(saved, now), 'recent');
  assert.equal(offerAvailabilityText(saved, now).tone, 'positive');
  const later = now + 1;
  assert.equal(offerObservationState(saved, later), 'stale');
  assert.equal(offerAvailabilityText(saved, later).tone, 'warning');
  assert.match(offerObservationText('stale', 20000).en, /Previously observed/);
  assert.match(offerObservationText('stale', 20000).ar, /سعر سابق/);
  assert.match(offerAvailabilityText(saved, later).text.en, /Check availability/);
  assert.match(offerAvailabilityText(saved, later).text.ar, /تحقّقي/);
  assert.equal(saved.price.amountHalalas, 20000, 'the historical amount remains available with its explicit status');
});

test('freshly fetched but expired prices are identified separately in both languages', () => {
  const expired = offer();
  expired.price.validUntil = '2026-11-16';
  assert.equal(offerObservationState(expired, now), 'expired');
  assert.match(offerObservationText('expired', 20000).en, /expired/);
  assert.match(offerObservationText('expired', 20000).ar, /انتهت صلاحية/);
  assert.notEqual(offerAvailabilityText(expired, now).tone, 'positive');
  expired.price.validUntil = '2026-11-17';
  assert.equal(offerObservationState(expired, Date.parse('2026-11-17T20:59:59Z')), 'recent');
  assert.equal(offerObservationState(expired, Date.parse('2026-11-17T21:00:00Z')), 'expired');
});

test('future, missing and invalid timestamps cannot present stock as currently confirmed', () => {
  for (const observedAt of [new Date(now + 6 * 60 * 1000).toISOString(), '', '2026-02-30T00:00:00Z']) {
    const uncertain = { ...offer(), observedAt };
    assert.equal(offerObservationState(uncertain, now), 'unconfirmed');
    assert.equal(offerAvailabilityText(uncertain, now).tone, 'warning');
  }
  const uncertainExpiry = offer();
  uncertainExpiry.price.validUntil = 'invalid';
  assert.equal(offerObservationState(uncertainExpiry, now), 'unconfirmed');
});

test('sample availability stays distinct from merchant observations', () => {
  const sample = { ...offer(), verification: 'demo' as const };
  assert.equal(offerObservationState(sample, now), 'sample');
  assert.equal(offerAvailabilityText(sample, now).tone, 'muted');
  assert.match(offerAvailabilityText(sample, now).text.en, /Sample/);
  assert.match(offerAvailabilityText(sample, now).text.ar, /تجريبي/);
});

test('current merchant stock, sold-out, preorder and unknown observations retain their meanings', () => {
  const current = offer();
  assert.equal(offerAvailabilityText(current, now).text.en, 'In stock according to source');
  current.availability = 'out-of-stock';
  assert.equal(offerAvailabilityText(current, now).text.en, 'Sold out');
  current.availability = 'preorder';
  assert.equal(offerAvailabilityText(current, now).text.en, 'Preorder');
  current.availability = 'unknown';
  assert.equal(offerAvailabilityText(current, now).text.en, 'Availability unconfirmed');
});


test('missing amounts never imply a previously observed price, including accessible summaries', () => {
  const missing = offer();
  missing.price.amountHalalas = null;
  missing.observedAt = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();
  assert.equal(offerObservationState(missing, now), 'stale');
  for (const language of ['ar', 'en'] as const) {
    const summary = offerSummaryText(missing, language, now);
    assert.ok(summary.includes(language === 'ar' ? 'السعر غير متاح' : 'Price unavailable'));
    assert.ok(summary.includes(language === 'ar' ? 'معلومات سابقة' : 'Previously observed details'));
    assert.ok(!summary.includes(language === 'ar' ? 'سعر سابق' : 'Previously observed price'));
  }
  const numeric = offer();
  numeric.observedAt = missing.observedAt;
  assert.match(offerSummaryText(numeric, 'en', now), /Previously observed price/);
  assert.match(offerSummaryText(numeric, 'ar', now), /سعر سابق/);
  for (const status of ['recent', 'stale', 'expired', 'unconfirmed'] as const) {
    const text = offerObservationText(status, null);
    assert.ok(!text.en.toLowerCase().includes('price'), status);
  }
});

test('a failed source confirmation has its own persistent evidence warning in both languages', () => {
  const previous = { ...offer(), sourceConfirmation: 'unconfirmed' as const };
  assert.equal(offerObservationState(previous, now), 'unconfirmed-source');
  assert.equal(offerAvailabilityText(previous, now).tone, 'warning');
  assert.match(offerSummaryText(previous, 'en', now), /Previous price; option not confirmed on refresh/);
  assert.match(offerSummaryText(previous, 'ar', now), /لم يُؤكَّد الخيار عند التحديث/);
  assert.equal(previous.price.amountHalalas, 20000);
  assert.equal(previous.observedAt, offer().observedAt);
  previous.price.amountHalalas = null;
  assert.match(offerSummaryText(previous, 'en', now), /Previous details; option not confirmed on refresh/);
  assert.doesNotMatch(offerObservationText('unconfirmed-source', null).en, /price/i);
});
