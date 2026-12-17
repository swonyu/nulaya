import test from 'node:test';
import assert from 'node:assert/strict';
import {validateProduct as mobileValid, projectProduct as mobileProject} from '../../../packages/core/index.ts';
import {validateProduct as workerValid, projectProduct as workerProject} from '../vendor/nulaya/packages/core/index.ts';

function product() {
  const offer = {
    id: 'size-54', productId: 'abaya',
    merchant: {id: 'shop', name: {ar: 'متجر', en: 'Shop'}, websiteUrl: 'https://shop.example.com'},
    url: 'https://shop.example.com/abaya?size=54', identity: {}, variant: {size: '54'},
    price: {amountHalalas: 20000, currency: 'SAR', vat: 'unknown'},
    shipping: {amountHalalas: null}, availability: 'unknown',
    observedAt: '2026-11-20T10:00:00.000Z', verification: 'merchant-feed',
  };
  return {id: 'abaya', title: {ar: 'عباية', en: 'Abaya'},
    sourceUrl: 'https://shop.example.com/abaya', observedAt: offer.observedAt,
    offers: [offer, {...structuredClone(offer), id: 'size-60',
      url: 'https://shop.example.com/abaya?size=60', variant: {size: '60'}}]};
}

test('Worker and mobile preserve independently identified product options', () => {
  const value = product();
  assert.equal(workerValid(value), true);
  assert.equal(mobileValid(value), true);
  assert.deepEqual(workerProject(value), mobileProject(value));
  assert.deepEqual(workerProject(value).offers.map(offer => offer.variant.size), ['54', '60']);
});

test('Worker and mobile both reject ambiguous duplicate option IDs', () => {
  const value = product();
  value.offers[1].id = value.offers[0].id;
  assert.equal(mobileValid(value), false);
  assert.equal(mobileProject(value), null);
  assert.equal(workerValid(value), false);
  assert.equal(workerProject(value), null);
});
