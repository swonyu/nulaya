import test from 'node:test';
import assert from 'node:assert/strict';
import {extractProducts} from '../src/extract.ts';

const source = 'https://merchant.sa/abaya';
const when = '2026-11-17T09:00:00Z';
const person = {'@id': '/person', '@type': 'Person', name: 'Unrelated person'};
const product = (image: unknown) => ({
  '@type': 'Product', name: 'Fixture abaya', sku: 'IMAGE-ADDRESS-IDENTITY',
  image, offers: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR'}
});
function extract(image: unknown, definitions: unknown[] = [person]) {
  const data = {'@context': {'@vocab': 'https://schema.org/'}, '@graph': [product(image), ...definitions]};
  const result = extractProducts('<script type="application/ld+json">' + JSON.stringify(data) + '</script>', source, when).products[0];
  assert.ok(result);
  assert.equal(result.offers[0].price.amountHalalas, 25050);
  return result;
}

test('known Person contentUrl with a removed fragment cannot become an emitted image', () => {
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/person#name'}).imageUrl, undefined);
});
test('rejected fragment-bearing contentUrl falls through to the valid URL candidate', () => {
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/person#name', url: '/photo.jpg'}).imageUrl, 'https://merchant.sa/photo.jpg');
});
test('tracking-and-fragment URL candidate cannot become a known Person image', () => {
  assert.equal(extract({'@type': 'ImageObject', url: '/person?utm_source=fixture#name'}).imageUrl, undefined);
});
test('visited ImageObject reference retains fallback after emitted-identity rejection', () => {
  const photo = {'@id': '#photo', '@type': 'ImageObject', contentUrl: '/person#name', url: '/photo.jpg'};
  assert.equal(extract({'@id': '#photo'}, [photo, person]).imageUrl, 'https://merchant.sa/photo.jpg');
});
test('raw known Person fragment identity must still be rejected after URL normalization', () => {
  const fragmentPerson = {'@id': '/person#identity', '@type': 'Person', name: 'Unrelated entity'};
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/person#identity'}, [fragmentPerson]).imageUrl, undefined);
});
test('raw fragment identity rejection still falls through to a valid next candidate', () => {
  const fragmentPerson = {'@id': '/person#identity', '@type': 'Person', name: 'Unrelated entity'};
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/person?utm_source=fixture#identity', url: '/photo.jpg'}, [fragmentPerson]).imageUrl, 'https://merchant.sa/photo.jpg');
});

test('value and direct image strings are checked against the emitted known-role identity', () => {
  assert.equal(extract({'@type': 'ImageObject', '@value': '/person?utm_source=fixture#name'}).imageUrl, undefined);
  assert.equal(extract('/person#name').imageUrl, undefined);
});
test('ordinary photo fragments survive without globally conflating different named identities', () => {
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/photo.jpg#zoom'}).imageUrl, 'https://merchant.sa/photo.jpg');
  const differentEntity = {'@id': '/photo.jpg#identity', '@type': 'Person', name: 'Different named identity'};
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/photo.jpg#zoom'}, [differentEntity]).imageUrl, 'https://merchant.sa/photo.jpg');
});
test('meaningful query variants remain distinct after tracking and fragment removal', () => {
  const differentVariant = {'@id': '/photo.jpg?variant=white', '@type': 'Person', name: 'Different variant'};
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/photo.jpg?variant=black&utm_source=fixture#zoom'}, [differentVariant]).imageUrl, 'https://merchant.sa/photo.jpg?variant=black');
});
test('foreign vocabulary namesakes are not promoted into known Schema roles', () => {
  const foreign = {'@context': {'@vocab': 'https://foreign.example/vocab/'}, '@id': '/person', '@type': 'Person', name: 'Foreign name'};
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/person#name'}, [foreign]).imageUrl, 'https://merchant.sa/person');
});
test('a valid visited ImageObject reference retains its fragment-bearing photo address', () => {
  const photo = {'@id': '#photo', '@type': 'ImageObject', contentUrl: '/photo.jpg#zoom'};
  assert.equal(extract({'@id': '#photo'}, [photo, person]).imageUrl, 'https://merchant.sa/photo.jpg');
});
test('normalization preserves safe URL fallthrough and existing valid preference order', () => {
  assert.equal(extract({'@type': 'ImageObject', contentUrl: 'javascript:alert(1)', url: '/photo.jpg#zoom'}).imageUrl, 'https://merchant.sa/photo.jpg');
  assert.equal(extract({'@type': 'ImageObject', contentUrl: '/first.jpg#zoom', url: '/second.jpg', '@value': '/third.jpg'}).imageUrl, 'https://merchant.sa/first.jpg');
});
