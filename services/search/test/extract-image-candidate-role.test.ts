import test from 'node:test';
import assert from 'node:assert/strict';
import {extractProducts, decimalHalalas} from '../src/extract.ts';

const source = 'https://merchant.sa/abaya';
const when = '2026-11-17T09:00:00Z';
const product = (image: unknown) => ({
  '@type': 'Product', name: 'Fixture abaya', sku: 'FIXTURE-51',
  image, offers: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR'}
});
const person = {'@id': 'https://merchant.sa/person', '@type': 'Person', name: 'Unrelated person'};
function extract(image: unknown, definition: unknown = person) {
  const root = {'@context': {'@vocab': 'https://schema.org/', contentUrl: {'@id': 'https://schema.org/contentUrl', '@type': '@id'}},
    '@graph': [product(image), definition]};
  const result = extractProducts('<script type="application/ld+json">' + JSON.stringify(root) + '</script>', source, when).products[0];
  assert.ok(result);
  assert.equal(result.offers[0].price.amountHalalas, 25050);
  return result;
}

test('control: the newly guarded direct known Person URL is rejected', () => {
  assert.equal(extract('/person?utm_source=fixture').imageUrl, undefined);
});
test('ImageObject contentUrl cannot re-admit the same known Person canonical URL', () => {
  const result = extract({'@type': 'ImageObject', contentUrl: '/person?utm_source=fixture'});
  assert.equal(result.imageUrl, undefined);
});
test('a rejected known Person contentUrl must fall through to a valid declared photo URL', () => {
  const result = extract({'@type': 'ImageObject', contentUrl: '/person?utm_source=fixture', url: '/photo.jpg'});
  assert.equal(result.imageUrl, 'https://merchant.sa/photo.jpg');
});
test('control: ordinary declared ImageObject contentUrl remains accepted', () => {
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/photo.jpg'}).imageUrl, 'https://merchant.sa/photo.jpg');
});
test('control: a foreign-vocabulary namesake does not become a known Schema role', () => {
  const foreign = {'@context': {'@vocab': 'https://foreign.example/vocab/'}, '@id': '/person', '@type': 'Person', name: 'Foreign declaration'};
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/person'}, foreign).imageUrl, 'https://merchant.sa/person');
});
test('control: different meaningful variants retain distinct canonical identities', () => {
  const other = {'@id': '/photo.jpg?variant=white', '@type': 'Person', name: 'Different identity'};
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/photo.jpg?variant=black'}, other).imageUrl, 'https://merchant.sa/photo.jpg?variant=black');
});

test('url and value candidates apply the same known canonical-role guard', () => {
  for (const field of ['url', '@value']) {
    assert.equal(extract({'@type': 'ImageObject', [field]: '/person?utm_source=fixture'}).imageUrl, undefined, field);
    assert.equal(extract({'@type': 'ImageObject', [field]: '/photo.jpg'}).imageUrl, 'https://merchant.sa/photo.jpg', field);
  }
});
test('a valid visited ImageObject reference preserves valid URL fallback', () => {
  const imageDefinition = {'@id': '#photo', '@type': 'ImageObject', contentUrl: '/person?utm_source=fixture', url: '/photo.jpg'};
  const root = {'@context': {'@vocab': 'https://schema.org/'}, '@graph': [product({'@id': '#photo'}), imageDefinition, person]};
  const result = extractProducts('<script type="application/ld+json">' + JSON.stringify(root) + '</script>', source, when).products[0];
  assert.ok(result);
  assert.equal(result.imageUrl, 'https://merchant.sa/photo.jpg');
  assert.equal(result.offers[0].price.amountHalalas, 25050);
});
test('multiple valid declared candidates retain their existing preference order', () => {
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/first.jpg', url: '/second.jpg', '@value': '/third.jpg'}).imageUrl, 'https://merchant.sa/first.jpg');
});
test('Arabic and Persian decimal money parsing remains intact', () => {
  assert.equal(decimalHalalas('٢٥٠٫٥٠'), 25050);
  assert.equal(decimalHalalas('۲۵۰٫۵۰'), 25050);
});
