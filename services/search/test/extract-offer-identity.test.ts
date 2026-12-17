import test from 'node:test';
import assert from 'node:assert/strict';
import {extractProducts} from '../src/extract.ts';
import {extractProducts as extractWorkerProducts} from '../../../hosting/cloudflare-workers/vendor/nulaya/services/search/src/extract.ts';

const source = 'https://www.aya.app/products/mwt5284';
const when = '2026-11-18T15:48:08.677Z';
const page = (value: unknown) => '<script type="application/ld+json">' + JSON.stringify(value) + '</script>';
const offer = (extra: Record<string, unknown> = {}) => ({
  '@type': 'Offer', url: source + '?variant=52', price: '304.35', priceCurrency: 'SAR', ...extra,
});
const parent = (offers: unknown, extra: Record<string, unknown> = {}) => ({
  '@type': 'Product', name: 'Parent model', sku: 'PARENT-50', mpn: 'PARENT-MODEL-50',
  gtin13: '4006381333931', brand: {'@type': 'Brand', name: 'Fixture label'}, offers, ...extra,
});
const extract = (offers: unknown, extra: Record<string, unknown> = {}, nodes: unknown[] = []) =>
  extractProducts(page({'@graph': [parent(offers, extra), ...nodes]}), source, when);

test('captured Aya offer identities remain specific to all six declared variant URLs', () => {
  // Factual shape from one bounded capture (2026-11-18), HTML SHA-256:
  // 6cdb4ab789c8dbaff14483506e8042aff38c3c839a2d548354a03b602b9c8ae1.
  // Names are synthetic. No remote request or title-derived measurement is used.
  const rows = [
    ['50', '67896256430300'], ['52', '67896256463068'], ['54', '67896256495836'],
    ['56', '67896256528604'], ['58', '67896256561372'], ['60', '67896256594140'],
  ].map(([size, variant]) => ({size, url: source + '?variant=' + variant, sku: 'MWT5284' + size}));
  const offers = rows.map(row => offer({url: row.url, sku: row.sku, mpn: row.sku}));
  const family = {'@type': 'Product', name: 'Observed MWT5284', url: source,
    sku: 'MWT528450', mpn: 'MWT528450', brand: {'@type': 'Brand', name: 'Fixture label'}, offers};
  const group = {'@type': 'ProductGroup', '@id': source + '#group', name: 'Observed group',
    hasVariant: rows.map(row => ({'@type': 'Product', '@id': row.url + '#variant',
      name: 'Observed MWT5284 - ' + row.size, sku: row.sku, mpn: row.sku, offers: offer({url: row.url})}))};
  const result = extractProducts(page({'@graph': [family, group]}), source, when);
  assert.equal(result.products.length, 7, 'Do not collapse the existing family and variant records');
  const parsed = result.products.find(item => item.title.en === 'Observed MWT5284')!;
  assert.deepEqual(parsed.offers.map(item => [item.url, item.identity.merchantSku, item.identity.mpn]),
    rows.map(row => [row.url, row.sku, row.sku]));
  assert.ok(parsed.offers.every(item => item.identity.brand === 'Fixture label'));
  for (const row of rows) {
    const variant = result.products.find(item => item.title.en === 'Observed MWT5284 - ' + row.size)!;
    assert.equal(variant.offers[0].identity.merchantSku, row.sku);
    assert.equal(variant.offers[0].identity.mpn, row.sku);
  }
  assert.ok(result.products.flatMap(item => item.offers).every(item =>
    item.price.amountHalalas === 30435 && item.price.currency === 'SAR' && Object.keys(item.variant).length === 0));
  assert.deepEqual(result.warnings, []);
});

test('offer-local identity is one record and never borrows missing ancestor identifiers', () => {
  const cases: Array<{facts: Record<string, unknown>; expected: Record<string, string>}> = [
    {facts: {sku: 'LOCAL-52'}, expected: {merchantSku: 'LOCAL-52'}},
    {facts: {mpn: 'MODEL-52'}, expected: {mpn: 'MODEL-52'}},
    {facts: {gtin: '4006381333948'}, expected: {gtin: '04006381333948'}},
    {facts: {gtin8: '96385074'}, expected: {gtin: '00000096385074'}},
    {facts: {gtin12: '012345678905'}, expected: {gtin: '00012345678905'}},
    {facts: {gtin13: '4006381333948'}, expected: {gtin: '04006381333948'}},
    {facts: {gtin14: '04006381333948'}, expected: {gtin: '04006381333948'}},
  ];
  for (const {facts, expected} of cases) {
    const parsed = extract(offer(facts)).products[0].offers[0];
    assert.deepEqual(parsed.identity, {brand: 'Fixture label', ...expected}, JSON.stringify(facts));
  }
});

test('malformed or ambiguous local identity cannot fall back to a different parent identity', () => {
  const cases = [
    {sku: ['A', 'B']}, {sku: {value: 'A'}}, {sku: null}, {sku: {'@id': '#missing'}},
    {mpn: ['A', 'B']}, {mpn: {value: 'A'}}, {mpn: null},
    {gtin13: '4006381333949'}, {gtin13: ['4006381333948']},
    {sku: {'@id': '#ambiguous'}}, {mpn: {'@id': '#ambiguous'}},
  ];
  for (const facts of cases) {
    const parsed = extract(offer(facts), {}, [
      {'@id': '#ambiguous', '@value': 'FIRST'}, {'@id': '#ambiguous', '@value': 'SECOND'},
    ]).products[0].offers[0];
    assert.deepEqual(parsed.identity, {brand: 'Fixture label'}, JSON.stringify(facts));
  }
});

test('linked and typed offer-local identifiers retain their existing bounded parsing rules', () => {
  const parsed = extract(offer({sku: {'@id': '#sku'}, mpn: {'@value': 'MODEL-52'},
    gtin13: {'@id': '#gtin'}}), {}, [
    {'@id': '#sku', '@value': 'LOCAL-52'}, {'@id': '#gtin', '@value': '4006381333948'},
  ]).products[0].offers[0];
  assert.deepEqual(parsed.identity, {brand: 'Fixture label', gtin: '04006381333948', mpn: 'MODEL-52', merchantSku: 'LOCAL-52'});
});

test('offers without local identifiers retain declared parent identity and variant facts', () => {
  const parsed = extract(offer(), {color: 'black', size: '56'}).products[0].offers[0];
  assert.deepEqual(parsed.identity, {brand: 'Fixture label', gtin: '04006381333931', mpn: 'PARENT-MODEL-50', merchantSku: 'PARENT-50'});
  assert.deepEqual(parsed.variant, {color: 'black', size: '56'});
  const local = extract(offer({sku: 'LOCAL-52'}), {color: 'black', size: '56'}).products[0].offers[0];
  assert.deepEqual(local.variant, parsed.variant, 'Identifier precedence does not reinterpret existing variant rules');
});

test('explicit itemOffered remains the identity boundary, including its existing SKU fallback', () => {
  const item = {'@type': 'Product', sku: 'ITEM-52', mpn: 'ITEM-MODEL-52', gtin13: '4006381333948', color: 'lilac', size: '52'};
  for (const itemOffered of [item, [item], {'@id': '#item'}]) {
    const parsed = extract(offer({sku: 'SELLER-52', mpn: 'OFFER-MODEL', itemOffered}), {}, [
      {'@id': '#item', ...item},
    ]).products[0].offers[0];
    assert.deepEqual(parsed.identity, {brand: 'Fixture label', gtin: '04006381333948', mpn: 'ITEM-MODEL-52', merchantSku: 'ITEM-52'});
    assert.deepEqual(parsed.variant, {color: 'lilac', size: '52'});
  }
  const fallback = extract(offer({sku: 'SELLER-52', mpn: 'OFFER-MODEL',
    itemOffered: {mpn: 'ITEM-MODEL-52'}})).products[0].offers[0];
  assert.deepEqual(fallback.identity, {brand: 'Fixture label', mpn: 'ITEM-MODEL-52', merchantSku: 'SELLER-52'});
});

test('local identifiers do not bypass unresolved or ambiguous itemOffered rejection', () => {
  for (const itemOffered of [null, {'@id': '#missing'}, {'@id': '#item'}, [{sku: 'A'}, {sku: 'B'}]]) {
    const result = extract(offer({sku: 'LOCAL-52', mpn: 'MODEL-52', itemOffered}), {}, [
      {'@id': '#item', sku: 'A'}, {'@id': '#item', sku: 'B'},
    ]);
    assert.equal(result.products[0].offers.length, 0);
    assert.ok(result.warnings.includes('unresolved-offer-item'));
  }
});

test('offer identity priority does not bypass unsafe or cross-store URL guards', () => {
  for (const url of ['javascript:alert(1)', 'https://another.sa/products/mwt5284']) {
    const result = extract(offer({url, sku: 'LOCAL-52', mpn: 'MODEL-52'}));
    assert.equal(result.products[0].offers.length, 0);
    assert.ok(result.warnings.includes(url.startsWith('javascript:') ? 'unsafe-offer-url' : 'cross-store-offer-unverified'));
  }
});

for (const [runtime, extractRuntime] of [['Node', extractProducts], ['Worker vendor', extractWorkerProducts]] as const) {
  const parse = (offers: unknown, extra: Record<string, unknown> = {}, nodes: unknown[] = []) =>
    extractRuntime(page({'@graph': [parent(offers, extra), ...nodes]}), source, when);
  test(`${runtime} conflicting GTIN declarations cannot establish an exact offer identity`, () => {
    const fields = Object.entries({gtin: '4006381333931', gtin8: '96385074', gtin12: '012345678905',
      gtin13: '4006381333948', gtin14: '14006381333938'});
    for (let left = 0; left < fields.length; left++) for (let right = left + 1; right < fields.length; right++) {
      const facts = {[fields[left][0]]: fields[left][1], [fields[right][0]]: fields[right][1]};
      for (const result of [
        parse(offer(), {gtin13: undefined, ...facts}),
        parse(offer(facts)),
        parse(offer({itemOffered: {'@type': 'Product', ...facts}})),
      ]) {
        assert.equal(result.products[0].offers.length, 0, `${fields[left][0]} versus ${fields[right][0]}`);
        assert.ok(result.warnings.includes('ambiguous-structured-data'));
      }
    }
  });
  test(`${runtime} equivalent GTIN declarations retain stable identity through normalized and linked forms`, () => {
    const baseline = parse(offer({gtin13: '4006381333931'})).products[0].offers[0];
    const result = parse(offer({gtin: '٤٠٠٦٣٨١٣٣٣٩٣١', gtin13: {'@value': '4006381333931'}, gtin14: {'@id': '#same-gtin'}}), {}, [
      {'@id': '#same-gtin', '@value': '04006381333931'},
    ]);
    assert.deepEqual(result.products[0].offers[0], baseline);
    assert.deepEqual(result.warnings, []);
    const sparse = parse(offer({gtin: 'not-a-GTIN', gtin13: '4006381333931'}));
    assert.deepEqual(sparse.products[0].offers[0], baseline, 'Malformed alternate facts do not invent a second valid GTIN');
  });
  test(`${runtime} a conflicting offer cannot fall back to brand-MPN and does not hide a sound sibling`, () => {
    const good = offer({url: source + '?variant=54', gtin13: '4006381333931'});
    const expected = parse(good).products[0].offers[0];
    const result = parse([
      offer({gtin: {'@id': '#first-gtin'}, gtin13: {'@id': '#second-gtin'}, mpn: 'MATCHABLE-MPN', sku: 'MATCHABLE-SKU'}),
      good,
    ], {}, [
      {'@id': '#first-gtin', '@value': '4006381333931'},
      {'@id': '#second-gtin', '@value': '4006381333948'},
    ]);
    assert.deepEqual(result.products[0].offers, [expected]);
    assert.ok(result.warnings.includes('ambiguous-structured-data'));
  });
}
