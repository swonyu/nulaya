import test from 'node:test';
import assert from 'node:assert/strict';
import { productImageUrls, type Product } from '../../../../packages/core/index.ts';
import { resolveProductOffer } from './persistence.ts';
import { detailLengthText, gallerySwipeIndex, productDetailEvidence } from './product-detail-evidence.ts';

function fixture(): Product {
  const product: Product = {
    id: 'detail-fixture',
    title: { ar: 'قطعة اختبار', en: 'Test item' },
    fabric: 'Source crepe', brand: 'Source brand',
    sourceUrl: 'https://shop.example.org/products/item',
    observedAt: '2026-11-19T10:00:00Z',
    offers: [],
  };
  product.offers = ['54', '56'].map((size, index) => ({
    id: 'offer-' + size, productId: product.id,
    merchant: { id: 'shop', name: { ar: 'متجر اختبار', en: 'Test shop' }, websiteUrl: 'https://shop.example.org' },
    url: product.sourceUrl + '?variant=' + size,
    identity: { merchantSku: size }, variant: { size, color: index ? 'Olive' : 'Black' },
    price: { amountHalalas: index ? 30000 : 20000, currency: 'SAR', vat: 'included' },
    shipping: { amountHalalas: null }, availability: 'unknown',
    observedAt: '2026-11-19T11:00:00Z', verification: 'merchant-page',
    returnPolicy: {
      text: { ar: 'شروط المصدر ' + size, en: 'Source conditions ' + size },
      sourceUrl: 'https://shop.example.org/policies/returns?option=' + size,
      observedAt: index ? '2026-11-01T08:00:00Z' : '2026-10-01T08:00:00Z',
    },
  }));
  return product;
}

test('selected size and policy stay bound to the explicit offer even after source reordering', () => {
  const product = fixture();
  product.offers.reverse();
  const offer = resolveProductOffer(product, 'offer-56').offer;
  const evidence = productDetailEvidence(product, offer);
  assert.equal(evidence.selected?.id, 'offer-56');
  assert.equal(evidence.selected?.url, product.sourceUrl + '?variant=56');
  assert.equal(evidence.selected?.size, '56');
  assert.equal(evidence.selected?.color, 'Olive');
  assert.equal(evidence.returnPolicy?.text.en, 'Source conditions 56');
  assert.equal(evidence.returnPolicy?.sourceUrl, 'https://shop.example.org/policies/returns?option=56');
});

test('a size number is not a garment length; only an explicit length receives a conversion', () => {
  const product = fixture();
  assert.equal(productDetailEvidence(product, product.offers[0]).selected?.lengthInches, null);
  product.offers[0].variant.lengthInches = 54.125;
  assert.equal(productDetailEvidence(product, product.offers[0]).selected?.lengthInches, 54.125);
  assert.equal(detailLengthText(54.125, 'en'), '54.125 in · about 137.48 cm');
  assert.equal(detailLengthText(56, 'ar'), '٥٦ بوصة · حوالي ١٤٢٫٢٤ سم');
  assert.equal(detailLengthText(NaN, 'en'), '');
  assert.equal(detailLengthText(-1, 'ar'), '');
});

test('policy, offer and product observation times remain independent and are never refreshed by projection', () => {
  const product = fixture();
  const evidence = productDetailEvidence(product, product.offers[1]);
  assert.equal(evidence.source.observedAt, '2026-11-19T10:00:00Z');
  assert.equal(evidence.selected?.observedAt, '2026-11-19T11:00:00Z');
  assert.equal(evidence.returnPolicy?.observedAt, '2026-11-01T08:00:00Z');
});

test('removed or unresolved selections keep product facts but cannot borrow another option or policy', () => {
  const product = fixture();
  const removed = product.offers[1];
  product.offers = [product.offers[0]];
  const resolved = resolveProductOffer(product, removed.id);
  assert.equal(resolved.selectionMissing, true);
  for (const candidate of [resolved.offer, removed]) {
    const evidence = productDetailEvidence(product, candidate);
    assert.equal(evidence.selected, null);
    assert.equal(evidence.returnPolicy, null);
    assert.equal(evidence.source.fabric, 'Source crepe');
  }
});

test('foreign-product or changed-link offer arguments cannot authorize source-specific guidance', () => {
  const product = fixture(), original = product.offers[0];
  for (const candidate of [
    { ...original, productId: 'other-product' },
    { ...original, url: original.url + '&different=true' },
  ]) {
    assert.equal(productDetailEvidence(product, candidate).selected, null);
    assert.equal(productDetailEvidence(product, candidate).returnPolicy, null);
  }
});

test('current canonical offer evidence wins over a stale object with the same identity and URL', () => {
  const product = fixture(), old = structuredClone(product.offers[0]);
  product.offers[0].variant.color = 'Current black';
  product.offers[0].returnPolicy!.text.en = 'Current conditions';
  product.offers[0].sourceConfirmation = 'unconfirmed';
  const evidence = productDetailEvidence(product, old);
  assert.equal(evidence.selected?.color, 'Current black');
  assert.equal(evidence.selected?.sourceUnconfirmed, true);
  assert.equal(evidence.returnPolicy?.text.en, 'Current conditions');
});

test('missing fields and invalid policy links stay missing, without inferred fit, care or eligibility', () => {
  const product = fixture();
  product.fabric = ' ';
  product.brand = undefined;
  product.observedAt = 'invalid';
  product.offers[0].variant = {};
  product.offers[0].returnPolicy!.sourceUrl = 'javascript:alert(1)';
  const evidence = productDetailEvidence(product, product.offers[0]);
  assert.equal(evidence.source.fabric, null);
  assert.equal(evidence.source.brand, null);
  assert.equal(evidence.source.observedAt, null);
  assert.equal(evidence.selected?.size, null);
  assert.equal(evidence.selected?.color, null);
  assert.equal(evidence.selected?.lengthInches, null);
  assert.equal(evidence.returnPolicy, null);
  assert.equal('care' in evidence, false);
  assert.equal('sizeChart' in evidence, false);
  assert.equal('returnEligible' in evidence, false);
});

test('a price-bearing offer without return evidence does not inherit the other offer policy', () => {
  const product = fixture();
  delete product.offers[1].returnPolicy;
  assert.equal(productDetailEvidence(product, product.offers[1]).returnPolicy, null);
  const before = JSON.stringify(product);
  productDetailEvidence(product, product.offers[0]);
  assert.equal(JSON.stringify(product), before);
});

test('gallery navigation uses the existing sanitized, unique, bounded source-image list', () => {
  const product = fixture();
  product.imageUrl = 'https://images.example.org/front.jpg';
  product.imageUrls = [product.imageUrl, 'javascript:alert(1)',
    ...Array.from({ length: 9 }, (_, i) => 'https://images.example.org/' + i + '.jpg')];
  const urls = productImageUrls(product);
  assert.equal(urls[0], product.imageUrl);
  assert.equal(new Set(urls).size, urls.length);
  assert.ok(urls.length <= 8);
  assert.ok(urls.every(url => url.startsWith('https://images.example.org/')));
  assert.equal(gallerySwipeIndex(0, 0, false, -80, 0), 0);
  assert.equal(gallerySwipeIndex(0, 1, false, -80, 0), 0);
  assert.equal(gallerySwipeIndex(6, 8, false, -80, 0), 7);
});

test('gallery swipe direction follows language and does not wrap or hijack vertical movement', () => {
  assert.equal(gallerySwipeIndex(2, 8, false, -80, 5), 3);
  assert.equal(gallerySwipeIndex(2, 8, false, 80, 5), 1);
  assert.equal(gallerySwipeIndex(2, 8, true, 80, 5), 3);
  assert.equal(gallerySwipeIndex(2, 8, true, -80, 5), 1);
  assert.equal(gallerySwipeIndex(0, 8, false, 80, 5), 0);
  assert.equal(gallerySwipeIndex(7, 8, true, 80, 5), 7);
  for (const [dx, dy] of [[20, 0], [80, 60], [0, 90], [NaN, 0], [80, Infinity]]) {
    assert.equal(gallerySwipeIndex(2, 8, false, dx, dy), 2);
  }
});
