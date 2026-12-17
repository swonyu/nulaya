import test from 'node:test';
import assert from 'node:assert/strict';
import { decimalHalalas, extractProducts } from '../src/extract.ts';

const when = '2026-11-17T09:00:00.000Z';
const source = 'https://shop.sa/products/abaya';
const extract = (offer: Record<string, unknown>) => extractProducts(
  `<script type="application/ld+json">${JSON.stringify({
    '@type': 'Product', name: 'عباية كريب', sku: 'SHOP-51', size: '56',
    offers: {priceCurrency: 'SAR', ...offer},
  })}</script>`, source, when,
);

test('Arabic and Persian scalar prices preserve exact halalas including zero and fractional values', () => {
  for (const [raw, expected] of [
    ['٢٥٠٫٥٠', 25050], ['۲۵۰.۵۰', 25050], ['١٢٣٤٥٦٧٨٫٩٠', 1234567890],
    ['۱۲۳۴۵۶۷۸٫۹۰', 1234567890], [' ٠٫٠٥ ', 5], ['۰', 0], ['٩٫٩', 990],
  ] as const) assert.equal(decimalHalalas(raw), expected, raw);
});

test('a localized scalar merchant price yields the same product and offer identity as ASCII', () => {
  const ascii = extract({price: '250.50'});
  assert.equal(ascii.products[0].offers[0].price.amountHalalas, 25050);
  for (const price of ['٢٥٠٫٥٠', '۲۵۰٫۵۰']) {
    assert.deepEqual(extract({price}), ascii, price);
  }
});

test('localized Saudi shipping and matching tax evidence retain the existing exact-total guards', () => {
  const detail = (value: string, tax?: boolean) => ({
    shippingDestination: {addressCountry: 'SA'},
    shippingRate: {value, currency: 'SAR', ...(tax === undefined ? {} : {valueAddedTaxIncluded: tax})},
  });
  const offered = (shippingDetails: object) => extract({
    price: '250.50', priceSpecification: {price: '۲۵۰٫۵۰', priceCurrency: 'SAR', valueAddedTaxIncluded: true},
    shippingDetails,
  }).products[0].offers[0];
  const final = offered(detail('٢٠٫٥٠', true));
  assert.equal(final.price.vat, 'included');
  assert.deepEqual(final.shipping, {amountHalalas: 2050, destination: 'SA'});
  assert.equal(offered(detail('٢٠٫٥٠')).shipping.amountHalalas, null);
  assert.deepEqual(offered(detail('٠')).shipping, {amountHalalas: 0, destination: 'SA'});
  assert.equal(offered({...detail('٢٠٫٥٠', true), shippingDestination: {addressCountry: 'AE'}}).shipping.amountHalalas, null);
});

test('localized digits do not turn grouped, ranged, conditional or overprecision amounts into exact prices', () => {
  for (const value of [
    '١٬٢٥٠٫٥٠', '۱,۲۵۰.۵۰', '١٫٢٫٣', '١٢٫٣٤٥', '١٢٣٤٥٦٧٨٩', '-١', '−١',
    '١e٢', '١٠–٢٠', '١٠ ريال', 'SAR 10', '١٠/كجم', '٠x١٠', '١\u200f٠',
    true, null, Infinity, {value: '١٠', unitCode: 'KGM'},
  ]) {
    assert.equal(decimalHalalas(value), null, JSON.stringify(value));
    assert.equal(extract({price: value}).products[0].offers[0].price.amountHalalas, null, JSON.stringify(value));
  }
});

test('localized price parsing preserves declared currency and conditional-price restrictions', () => {
  for (const extra of [
    {priceCurrency: {'@value': 'SAR', value: 'USD'}},
    {priceCurrency: 'UNKNOWN'},
    {eligibleQuantity: {minValue: 2}},
    {unitCode: 'KGM'},
    {priceValidUntil: '2026-10-10'},
  ]) assert.equal(extract({price: '٢٥٠٫٥٠', ...extra}).products[0].offers[0].price.amountHalalas, null);
});

// The exported scalar helper keeps its contract; merchant JSON-LD now explicitly
// supports one unambiguous typed amount or one amount list, including local digits.
test('typed localized merchant amounts extend extraction without widening the scalar parser', () => {
  for (const price of [['١٠'], {'@value': '١٠'}]) {
    assert.equal(decimalHalalas(price), null);
    assert.equal(extract({price}).products[0].offers[0].price.amountHalalas, 1000);
  }
});
