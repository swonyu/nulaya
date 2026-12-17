import test from 'node:test';
import assert from 'node:assert/strict';
import { extractProducts } from '../src/extract.ts';
import { validateProduct } from '../../../packages/core/index.ts';

const when = '2026-11-18T03:44:31.669Z';
function extract(size: unknown, nodes: object[] = []) {
  const input = { '@graph': [{ '@type': 'Product', name: 'Synthetic garment length case', color: 'Black', size,
    offers: { '@type': 'Offer', price: '200', priceCurrency: 'SAR' } }, ...nodes] };
  return extractProducts('<script type="application/ld+json">' + JSON.stringify(input) + '</script>',
    'https://shop.example.org/item', when).products[0];
}

test('one explicit centimetre QuantitativeValue preserves the original value and unit', () => {
  for (const fact of [
    { value: 143, unitCode: 'CMT' }, { value: '143', unitCode: 'https://schema.org/CMT' },
    { value: '١٤٣', unitText: 'سم', name: 'طول العباية' }, { value: '۱۴۳.۵', unitText: 'cm' },
    { value: 143.125, unitCode: 'CMT', unitText: 'centimetres' },
    { '@value': 143, unitText: 'centimeters', name: 'Garment length' },
    { value: 143, unitCode: 'CMT', name: undefined, valueReference: 'https://schema.org/WearableMeasurementLength' },
  ]) {
    const item = extract({ '@type': 'QuantitativeValue', name: 'Garment length', ...fact });
    assert.ok(validateProduct(item));
    const variant = item.offers[0].variant;
    assert.equal(variant.lengthCm, fact.value === '۱۴۳.۵' ? 143.5 : fact.value === 143.125 ? 143.125 : 143);
    assert.equal(variant.lengthInches, undefined);
    assert.equal(variant.size, undefined);
    assert.equal(item.offers[0].observedAt, when, 'Parsing is not a fresh merchant observation.');
  }
});

test('centimetre extraction rejects conflicting units, dimensions, ranges, prose and ambiguous graph references', () => {
  for (const size of [
    { name: 'Garment length', value: 143, unitCode: 'CMT', unitText: 'in' },
    { name: 'Garment length', value: 143, unitCode: 'INH', unitText: 'cm' },
    { value: 143, unitCode: 'https://foreign.example/CMT' }, { value: 143, unitCode: { '@value': 'CMT' } },
    { value: 143, unitText: 'cm', name: 'Chest circumference' },
    { value: 143, unitCode: 'CMT', valueReference: 'https://schema.org/BodyMeasurementHeight' },
    { value: 143, unitCode: 'CMT', minValue: 140 }, { value: 143, unitCode: 'CMT', maxValue: 145 },
    { value: 143, '@value': 144, unitCode: 'CMT' }, { value: [143], unitCode: 'CMT' },
    { value: '143 cm', unitCode: 'CMT' }, { value: '1.43e2', unitCode: 'CMT' },
    { value: '140-143', unitCode: 'CMT' }, { value: 0, unitCode: 'CMT' },
    { value: 2540.01, unitCode: 'CMT' }, { value: 143 },
    [{ value: 143, unitCode: 'CMT' }, { value: 144, unitCode: 'CMT' }],
  ]) {
    const variant = extract(size).offers[0].variant;
    assert.equal(variant.lengthCm, undefined, JSON.stringify(size));
    assert.equal(variant.lengthInches, undefined, JSON.stringify(size));
  }
  const linked = extract({ '@id': '#length' }, [
    { '@id': '#length', '@type': 'QuantitativeValue', name: 'Garment length', value: 143, unitCode: 'CMT' },
  ]);
  assert.equal(linked.offers[0].variant.lengthCm, 143);
  const ambiguous = extract({ '@id': '#length', value: 99, unitCode: 'CMT' }, [
    { '@id': '#length', value: 143, unitCode: 'CMT' },
  ]);
  assert.equal(ambiguous.offers[0].variant.lengthCm, undefined);
  for (const size of ['56', { '@value': '56' }]) {
    const variant = extract(size).offers[0].variant;
    assert.equal(variant.size, '56');
    assert.equal(variant.lengthCm, undefined);
    assert.equal(variant.lengthInches, undefined);
  }
});

test('distinct source units remain distinct extracted identities while legacy inches retain their contract', () => {
  const cm = extract({ name: 'Garment length', value: 56, unitCode: 'CMT' }).offers[0];
  const inches = extract({ value: 56, unitCode: 'INH' }).offers[0];
  assert.notEqual(cm.id, inches.id);
  assert.equal(inches.variant.lengthInches, 56);
  assert.equal(inches.variant.lengthCm, undefined);
});


test('new centimetre size facts require explicit garment-length semantics, unlike accepted legacy inches', () => {
  for(const size of [
    {value:143,unitCode:'CMT'}, {'@type':'QuantitativeValue',value:143,unitText:'cm'},
    {name:'Size',value:143,unitCode:'CMT'}, {name:'Waist',value:143,unitCode:'CMT'},
    {name:'Chest circumference',value:143,unitText:'cm'},
    {value:143,unitCode:'CMT',valueReference:'https://schema.org/WearableMeasurementWaist'},
  ]) {
    assert.equal(extract(size).offers[0].variant.lengthCm,undefined,JSON.stringify(size));
  }
  const unnamedGraph=extract({'@id':'#size'},[{'@id':'#size',value:143,unitCode:'CMT'}]);
  assert.equal(unnamedGraph.offers[0].variant.lengthCm,undefined);
  for(const semantic of [
    {name:'Garment length'}, {name:'طول العباءة'},
    {valueReference:'https://schema.org/WearableMeasurementLength'},
    {valueReference:{'@id':'https://schema.org/WearableMeasurementLength'}},
  ]) {
    assert.equal(extract({value:143,unitCode:'CMT',...semantic}).offers[0].variant.lengthCm,143);
  }
  assert.equal(extract({value:49,unitCode:'INH'}).offers[0].variant.lengthInches,49,
    'This scope does not change the already accepted legacy inch path.');
});
