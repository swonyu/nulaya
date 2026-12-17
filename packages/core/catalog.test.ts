import test from 'node:test';
import assert from 'node:assert/strict';
import { merchantCatalogIntent, merchantCatalogProductURL, modelCodes, projectCatalogCoverage,
  projectMerchantCatalogResult, type CatalogCoverage } from './index.ts';

const observedAt = '2026-11-18T03:00:00Z';
const original = {
  id: 'catalog-aya-mwt5284', title: 'عباية تجريبية بنية - MWT5284',
  url: 'https://www.aya.app/products/mwt5284', snippet: '', domain: 'forged.example.org',
  observedAt, engines: [], source: 'web', verification: 'catalog-result',
  provenance: { kind: 'merchant-catalog', merchantId: 'aya' },
};

for (const query of ['Aya MWT5284', 'AYA model mwt-5284', 'آيا موديل MWT5284', 'ايا MWT٥٢٨٤',
  'عروض آيـا MWT5284', 'https://www.aya.app/products/mwt5284', 'aya.app MWT5284', 'Aya MWT5284 mwt_5284']) {
  test(`eligible merchant/model: ${query}`, () => {
    const intent = merchantCatalogIntent(query, 'web', 1);
    assert.equal(intent?.merchantId, 'aya'); assert.equal(intent?.modelCode, 'mwt5284');
    assert.equal(modelCodes(intent!.model, true)[0], 'mwt5284');
  });
}
for (const query of ['آية MWT5284', 'Aya', 'MWT5284', 'Mayaya MWT5284', 'aya.app.evil.example MWT5284',
  'not-aya MWT5284', 'Aya MWT5284 AB1234', 'Aya SS26', 'Aya size54', 'Aya SAR200', 'Aya EU42']) {
  test(`ineligible or ambiguous catalog query: ${query}`, () => assert.equal(merchantCatalogIntent(query, 'all', 1), undefined));
}
test('catalog opt-in never broadens social or later-page eligibility', () => {
  for (const scope of ['instagram', 'x'] as const) assert.equal(merchantCatalogIntent('Aya MWT5284', scope, 1), undefined);
  for (const page of [0, 2, 5, 1.1, NaN]) assert.equal(merchantCatalogIntent('Aya MWT5284', 'web', page), undefined);
  assert.equal(merchantCatalogIntent('Aya model SS26', 'all', 1)?.modelCode, 'ss26');
  assert.equal(merchantCatalogIntent('Aya MWT2026', 'web', 1)?.modelCode, 'mwt2026');
  assert.equal(merchantCatalogIntent(null, 'web', 1), undefined);
  assert.equal(merchantCatalogIntent('Aya MWT5284 ' + 'x'.repeat(200), 'web', 1), undefined);
});
test('merchant matching strips Arabic decoration without changing returned model text', () => {
  const intent = merchantCatalogIntent('  آيـا\u200f  موديل \u202eMWT-٥٢٨٤  ', 'all', 1);
  assert.equal(intent?.model, 'MWT-٥٢٨٤'); assert.equal(intent?.modelCode, 'mwt5284');
});

for (const value of [original.url, 'https://www.aya.app/ar/products/عباية-MWT5284',
  'https://www.aya.app/en/products/MT_1234', original.url + '?utm_source=review&gclid=synthetic#details']) {
  test(`fixed product URL accepts only declared product identity: ${value}`, () => {
    const canonical = merchantCatalogProductURL(value);
    assert.ok(canonical); assert.equal(new URL(canonical).origin, 'https://www.aya.app');
    assert.equal(new URL(canonical).search, ''); assert.equal(new URL(canonical).hash, '');
  });
}
for (const value of ['http://www.aya.app/products/mwt5284', 'https://aya.app/products/mwt5284',
  'https://www.aya.app.evil.example/products/mwt5284', 'https://www.aya.app./products/mwt5284',
  'https://name@www.aya.app/products/mwt5284', 'https://www.aya.app:8443/products/mwt5284',
  'https://www.aya.app/products/mwt5284?variant=54', 'https://www.aya.app/products/mwt5284?foo=bar',
  'https://www.aya.app/products/mwt5284/', 'https://www.aya.app/collections/mwt5284',
  'https://www.aya.app/products/../products/mwt5284', 'https://www.aya.app/products/%2e%2e/products/mwt5284',
  'https://www.aya.app/products/%252fMWT5284', 'https://www.aya.app/products/a%2fMWT5284',
  'https://www.aya.app/products/mwt%5c5284', 'https://www.aya.app/products/%ZZ',
  'https://www.aya.app/products/a.b', 'https://www.aya.app/products/' + 'a'.repeat(201)]) {
  test(`catalog URL rejects alternate authority/options/normalization: ${value}`, () => assert.equal(merchantCatalogProductURL(value), undefined));
}

test('catalog projection keeps provenance and actual observation, with no commercial claims', () => {
  const result = projectMerchantCatalogResult({ ...original, price: 299, currency: 'SAR', availability: 'in-stock',
    variant: { size: '54' }, imageUrl: 'https://image.example.org/guessed.jpg', offers: [{ verification: 'merchant-page' }] });
  assert.deepEqual(result, { ...original, domain: 'aya.app' });
  assert.equal(result?.observedAt, observedAt);
});
for (const mutation of [
  { provenance: { kind: 'merchant-catalog', merchantId: 'other' } },
  { provenance: { kind: 'public-web', merchantId: 'aya' } }, { provenance: null },
  { verification: 'search-result' }, { source: 'instagram' }, { engines: ['Tavily'] },
  { snippet: 'Guaranteed stock and price' }, { title: '' }, { observedAt: 'not-a-date' },
  { observedAt: '2099-01-01T00:00:00Z' }, { url: 'https://other.example.org/products/mwt5284' },
]) {
  test(`catalog row rejects mismatched boundary ${JSON.stringify(mutation)}`, () => assert.equal(projectMerchantCatalogResult({ ...original, ...mutation }), null));
}

test('optional coverage arms preserve exact counts and independent bounded catalog cooldown', () => {
  const examples: CatalogCoverage[] = [
    { version: 'merchant-v1', status: 'ok', merchantId: 'aya', resultCount: 0 },
    { version: 'merchant-v1', status: 'ok', merchantId: 'aya', resultCount: 60 },
    { version: 'merchant-v1', status: 'unavailable', merchantId: 'aya', resultCount: 0, reason: 'rate-limited', retryAfterSeconds: 0 },
    { version: 'merchant-v1', status: 'unavailable', merchantId: 'aya', resultCount: 0, reason: 'rate-limited', retryAfterSeconds: 31_536_000 },
    { version: 'merchant-v1', status: 'unavailable', merchantId: 'aya', resultCount: 0, reason: 'request-failed' },
    { version: 'merchant-v1', status: 'not-attempted', resultCount: 0, reason: 'ineligible' },
    { version: 'merchant-v1', status: 'not-attempted', merchantId: 'aya', resultCount: 0, reason: 'disabled' },
  ];
  for (const value of examples) assert.deepEqual(projectCatalogCoverage(value), value);
});
test('contradictory coverage and cross-arm retry metadata fail closed', () => {
  const good = { version: 'merchant-v1', status: 'unavailable', merchantId: 'aya', resultCount: 0, reason: 'rate-limited' };
  for (const changes of [{ version: 'merchant-v2' }, { merchantId: 'other' }, { resultCount: 1 }, { resultCount: -1 },
    { resultCount: 1.5 }, { retryAfterSeconds: '60' }, { retryAfterSeconds: -1 }, { retryAfterSeconds: 31_536_001 },
    { retryAfterSeconds: Infinity }, { reason: 'timeout', retryAfterSeconds: 30 },
    { reason: 'request-failed', retryAfterSeconds: 30 }, { reason: 'invalid-response', retryAfterSeconds: 30 },
    { status: 'ok', reason: undefined, retryAfterSeconds: 30 },
    { status: 'not-attempted', reason: 'ineligible', retryAfterSeconds: 30 }]) {
    assert.equal(projectCatalogCoverage({ ...good, ...changes }), null, JSON.stringify(changes));
  }
});
