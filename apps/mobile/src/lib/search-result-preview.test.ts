import test from 'node:test';
import assert from 'node:assert/strict';
import type { Product } from '../../../../packages/core/index.ts';
import { earlierSearchPreview } from './search-result-preview.ts';

const observedAt = '2026-11-17T15:00:00Z';
const now = Date.parse('2026-11-19T16:40:00Z');
const sourceUrl = 'https://shop.example.com/abaya?variant=olive54&ref=partner';

function product(): Product {
  return {
    id: 'previous-olive', title: { ar: 'عباية زيتية', en: 'Olive abaya' },
    imageUrl: 'https://images.example.com/olive.jpg', sourceUrl, observedAt,
    offers: [{
      id: 'offer-olive54', productId: 'previous-olive',
      merchant: { id: 'shop', name: { ar: 'المتجر', en: 'Shop' }, websiteUrl: 'https://shop.example.com' },
      url: sourceUrl + '&option=54', identity: { merchantSku: 'olive54' },
      variant: { color: 'olive', size: '54' },
      price: { amountHalalas: 24500, currency: 'SAR', vat: 'included' },
      shipping: { amountHalalas: 2000 }, availability: 'in-stock', observedAt, verification: 'merchant-page',
    }],
  };
}

test('a unique earlier page observation preserves its actual date and does not choose or alter an offer', () => {
  const saved = product();
  const before = JSON.stringify(saved);
  const preview = earlierSearchPreview(sourceUrl, [saved], now);
  assert.equal(preview?.product, saved);
  assert.equal(preview?.observedAt, observedAt, 'a search must not refresh the earlier observation');
  assert.deepEqual(Object.keys(preview!).sort(), ['observedAt', 'product']);
  assert.equal(JSON.stringify(saved), before);
});

test('only existing canonical tracking removal is allowed; meaningful query and option identities remain separate', () => {
  const saved = product();
  assert.equal(earlierSearchPreview(sourceUrl + '&utm_source=search&gclid=synthetic', [saved], now)?.product, saved);
  for (const other of [
    sourceUrl.replace('olive54', 'olive56'), sourceUrl.replace('partner', 'other'),
    'https://shop.example.com/abaya', 'https://shop.example.com/another',
    'https://other.example.com/abaya?variant=olive54&ref=partner', saved.offers[0].url,
  ]) assert.equal(earlierSearchPreview(other, [saved], now), null, other);
});

test('ambiguous page products never supply the first photo, even when only one has a photo', () => {
  const first = product();
  const second = { ...product(), id: 'other-product', imageUrl: undefined };
  assert.equal(earlierSearchPreview(sourceUrl, [first, second], now), null);
  assert.equal(earlierSearchPreview(sourceUrl, [first, first], now), null);
});

test('no previous match, missing or unsafe photos and missing verification remain link-only', () => {
  assert.equal(earlierSearchPreview(sourceUrl, [], now), null);
  for (const imageUrl of [undefined, '', 'javascript:alert(1)', 'http://127.0.0.1/secret.jpg']) {
    assert.equal(earlierSearchPreview(sourceUrl, [{ ...product(), imageUrl }], now), null, String(imageUrl));
  }
  assert.equal(earlierSearchPreview(sourceUrl, [{ ...product(), offers: [] }], now), null);
});

test('social links, invalid destinations, demo and source-unconfirmed history cannot acquire merchant previews', () => {
  for (const url of ['https://instagram.com/p/abc', 'https://x.com/shop/status/123', 'javascript:alert(1)']) {
    assert.equal(earlierSearchPreview(url, [{ ...product(), sourceUrl: url }], now), null, url);
  }
  const sample = product(); sample.offers[0].verification = 'demo';
  assert.equal(earlierSearchPreview(sourceUrl, [sample], now), null);
  const lost = product(); lost.offers[0].sourceConfirmation = 'unconfirmed';
  assert.equal(earlierSearchPreview(sourceUrl, [lost], now), null);
  const mixed = product(); mixed.offers.push({ ...mixed.offers[0], id: 'unconfirmed', sourceConfirmation: 'unconfirmed' });
  assert.equal(earlierSearchPreview(sourceUrl, [mixed], now), null);
});

test('unknown, impossible and future observations are rejected while dated snapshots remain explicitly historical', () => {
  for (const date of ['', 'not-a-date', '2026-02-30T12:00:00Z', '2099-01-01T00:00:00Z']) {
    assert.equal(earlierSearchPreview(sourceUrl, [{ ...product(), observedAt: date }], now), null, date);
  }
  const snapshot = product(); snapshot.offers[0].verification = 'snapshot';
  assert.equal(earlierSearchPreview(sourceUrl, [snapshot], now)?.observedAt, observedAt);
});

test('a valid inspected gallery-only product supplies its first source photo', async () => {
  const { parseInspectResponse } = await import('./api.ts');
  const { productImageUrls } = await import('../../../../packages/core/index.ts');
  const galleryPhoto = 'https://images.example.com/shop-gallery.jpg';
  const galleryOnly = { ...product(), imageUrl: undefined, imageUrls: [galleryPhoto] };
  const response = parseInspectResponse({ status: 'ok', sourceUrl, observedAt, products: [galleryOnly], warnings: [] });
  assert.equal(response.products.length, 1);
  assert.deepEqual(productImageUrls(response.products[0]), [galleryPhoto]);
  assert.equal(earlierSearchPreview(sourceUrl, response.products, now)?.product, response.products[0]);
});

// The screen reuses this lookup until the immutable products collection changes.
test('the reusable lookup preserves matching, ambiguity and every historical restriction without mutation', async () => {
  const { createEarlierSearchPreviewLookup } = await import('./search-result-preview.ts');
  const cases: { name: string; url?: string; products: Product[]; expected: boolean }[] = [
    { name: 'primary', products: [product()], expected: true },
    { name: 'gallery only', products: [{ ...product(), imageUrl: undefined, imageUrls: ['https://images.example.com/gallery.jpg'] }], expected: true },
    { name: 'unsafe primary safe gallery', products: [{ ...product(), imageUrl: 'javascript:bad', imageUrls: ['https://images.example.com/gallery.jpg'] }], expected: true },
    { name: 'unsafe gallery', products: [{ ...product(), imageUrl: undefined, imageUrls: ['http://127.0.0.1/private.jpg'] }], expected: false },
    { name: 'no offers', products: [{ ...product(), offers: [] }], expected: false },
    { name: 'canonical tracking', url: sourceUrl + '&utm_source=one', products: [product()], expected: true },
    { name: 'different variant', url: sourceUrl.replace('olive54', 'olive56'), products: [product()], expected: false },
    { name: 'different meaningful query', url: sourceUrl.replace('partner', 'other'), products: [product()], expected: false },
    { name: 'offer is not source', url: product().offers[0].url, products: [product()], expected: false },
    { name: 'social', url: 'https://instagram.com/p/abc', products: [{ ...product(), sourceUrl: 'https://instagram.com/p/abc' }], expected: false },
    { name: 'unsafe', url: 'javascript:bad', products: [{ ...product(), sourceUrl: 'javascript:bad' }], expected: false },
    { name: 'unknown date', products: [{ ...product(), observedAt: '' }], expected: false },
    { name: 'invalid date', products: [{ ...product(), observedAt: '2026-02-30T00:00:00Z' }], expected: false },
    { name: 'future date', products: [{ ...product(), observedAt: '2099-01-01T00:00:00Z' }], expected: false },
    { name: 'ambiguity before filtering', products: [product(), { ...product(), imageUrl: undefined, offers: [] }], expected: false },
  ];
  for (const verification of ['demo', 'snapshot'] as const) {
    const saved = product(); saved.offers[0].verification = verification;
    cases.push({ name: verification, products: [saved], expected: verification === 'snapshot' });
  }
  const unconfirmed = product(); unconfirmed.offers[0].sourceConfirmation = 'unconfirmed';
  cases.push({ name: 'unconfirmed', products: [unconfirmed], expected: false });
  const repeated = product(); cases.push({ name: 'same object twice', products: [repeated, repeated], expected: false });
  const freeze = (value: unknown): void => {
    if (value && typeof value === 'object') { Object.freeze(value); Object.values(value).forEach(freeze); }
  };
  for (const row of cases) {
    const before = JSON.stringify(row.products); freeze(row.products);
    const lookup = createEarlierSearchPreviewLookup(row.products);
    for (let render = 0; render < 3; render++) {
      const preview = lookup(row.url ?? sourceUrl, now);
      assert.equal(Boolean(preview), row.expected, row.name);
      if (row.expected) { assert.equal(preview?.product, row.products[0]); assert.equal(preview?.observedAt, row.products[0].observedAt); }
    }
    assert.equal(JSON.stringify(row.products), before, row.name + ' mutated saved data');
  }
});

test('reused lookup reads 300 product sources once and evaluates dates against each current lookup clock', async () => {
  const { createEarlierSearchPreviewLookup } = await import('./search-result-preview.ts');
  let reads = 0;
  const products = Array.from({ length: 300 }, (_, index) => ({ ...product(), id: 'saved-' + index,
    get sourceUrl() { reads++; return 'https://shop.example.com/item/' + index; },
  }));
  const lookup = createEarlierSearchPreviewLookup(products);
  assert.equal(reads, 300);
  for (let render = 0; render < 5; render++) for (let index = 0; index < 40; index++) {
    assert.equal(lookup('https://shop.example.com/item/' + index, now)?.product, products[index]);
  }
  assert.equal(reads, 300, 'rerenders cannot rescan the saved product collection');
  const date = Date.parse(observedAt);
  assert.equal(lookup('https://shop.example.com/item/0', date - 86400000), null);
  assert.equal(lookup('https://shop.example.com/item/0', date + 1000)?.observedAt, observedAt);
  assert.equal(lookup('https://shop.example.com/item/0', date - 86400000), null);
});
