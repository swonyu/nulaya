import test from 'node:test';
import assert from 'node:assert/strict';
import { extractProducts } from '../src/extract.ts';

const extract = (extra: Record<string, unknown>) => extractProducts(
  `<script type="application/ld+json">${JSON.stringify({
    '@type': 'Product', name: 'Abaya', sku: 'P1',
    offers: {price: '250.50', priceCurrency: 'SAR'}, ...extra,
  })}</script>`, 'https://shop.sa/p', '2026-11-17T09:00:00.000Z',
).products[0].offers[0];

for (const [name, size] of [
  ['chest/bust', {'@type': 'QuantitativeValue', value: 42, unitCode: 'INH', valueReference: 'https://schema.org/WearableMeasurementChestOrBust'}],
  ['body height', {'@type': 'QuantitativeValue', value: 64, unitCode: 'INH', valueReference: 'https://schema.org/BodyMeasurementHeight'}],
  ['named chest circumference', {'@type': 'QuantitativeValue', name: 'Chest circumference', value: 42, unitCode: 'INH'}],
  ['foreign unit identifier', {value: 56, unitCode: 'https://unrelated.example/INH'}],
] as const) {
  test(`${name} must not become an exact garment length`, () => {
    assert.equal(extract({size}).variant.lengthInches, undefined);
  });
}

test('typed unit prices do not become exact single-garment prices', () => {
  assert.equal(extract({offers: {price: {'@value': '10', unitCode: 'KGM'}, priceCurrency: 'SAR'}}).price.amountHalalas, null);
});

test('conflicting currency fields do not become one verified currency', () => {
  const offer = extract({offers: {price: '100', priceCurrency: {'@value': 'SAR', value: 'USD'}}});
  assert.equal(offer.price.currency, 'UNKNOWN');
  assert.equal(offer.price.amountHalalas, null);
});

test('explicit garment length remains readable with its measurement identity', () => {
  for (const valueReference of ['https://schema.org/WearableMeasurementLength', {'@id': 'https://schema.org/WearableMeasurementLength'}]) {
    assert.equal(extract({size: {value: '٥٦', unitCode: 'INH', name: 'طول العباءة', valueReference}}).variant.lengthInches, 56);
  }
});

test('one-hop monetary and size facts keep their measurement and conditional restrictions', () => {
  const graph = (product: object, fact: object) => extractProducts(
    `<script type="application/ld+json">${JSON.stringify({'@graph': [
      {'@type': 'Product', name: 'Abaya', sku: 'P1', offers: {price: '250.50', priceCurrency: 'SAR'}, ...product}, fact,
    ]})}</script>`, 'https://shop.sa/p', '2026-11-17T09:00:00.000Z',
  ).products[0].offers[0];
  assert.equal(graph({size: {'@id': '#measure'}}, {'@id': '#measure', value: 42, unitCode: 'INH', valueReference: 'https://schema.org/WearableMeasurementChestOrBust'}).variant.lengthInches, undefined);
  assert.equal(graph({offers: {price: {'@id': '#price'}, priceCurrency: 'SAR'}}, {'@id': '#price', '@value': '10', eligibleQuantity: {minValue: 2}}).price.amountHalalas, null);
});
