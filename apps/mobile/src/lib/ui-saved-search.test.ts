import test from 'node:test';
import assert from 'node:assert/strict';
import { filterSavedLinks } from './ui-saved-search.ts';
import { discoverShades } from './discover-options.ts';
import { filterProducts, validateProduct, type Product } from '../../../../packages/core/index.ts';

const links = [
  { id: 'a', title: 'عَبَايَة كِتَان ٥٤', domain: 'linen.example.org', url: 'https://linen.example.org/items/a', snippet: 'عباية يومية' },
  { id: 'b', title: 'Occasion black abaya', domain: 'occasion.example.org', url: 'https://occasion.example.org/items/b', snippet: 'Velvet and silk' },
];

test('saved-page search works for link-only collections using Arabic normalization and digits', () => {
  assert.deepEqual(filterSavedLinks(links, 'عبايه كتان 54'), [links[0]]);
  assert.deepEqual(filterSavedLinks(links, 'عباية كتان ٥٤'), [links[0]]);
  assert.deepEqual(filterSavedLinks(links, 'يومية'), [links[0]]);
});

test('saved-page search matches merchant, original URL and text without exposing unmatched links', () => {
  assert.deepEqual(filterSavedLinks(links, 'OCCASION.EXAMPLE.ORG'), [links[1]]);
  assert.deepEqual(filterSavedLinks(links, 'velvet'), [links[1]]);
  assert.deepEqual(filterSavedLinks(links, '/items/a'), [links[0]]);
  assert.deepEqual(filterSavedLinks(links, 'not present'), []);
  assert.equal(filterSavedLinks(links, '  '), links);
  assert.equal(links.length, 2, 'Filtering must not delete the saved collection.');
});

test('saved pages match separated and reordered terms using the same bilingual product vocabulary', () => {
  const pages = [
    { id: 'crepe', title: 'Black crepe abaya', domain: 'shop.example.org', url: 'https://shop.example.org/collection/crepe', snippet: 'عَبَايَة كِرِيب سَوْداء ٥٤' },
    { id: 'linen', title: 'Beige linen abaya', domain: 'linen.example.org', url: 'https://linen.example.org/items/54', snippet: 'عباية كتان بيج' },
  ];
  for (const query of ['black abaya', 'abaya black', 'black abayas', 'عبايات سوداء', '٥٤ سَوْداء عَبَايَات', 'كريب black 54']) {
    assert.deepEqual(filterSavedLinks(pages, query), [pages[0]], query);
  }
  assert.deepEqual(filterSavedLinks(pages, 'black linen'), [], 'Every requested term must match the same saved page.');
  assert.deepEqual(filterSavedLinks(pages, 'shop.example.org'), [pages[0]], 'Original domain lookup remains available.');
  assert.deepEqual(filterSavedLinks(pages, '/items/54'), [pages[1]], 'Literal URL path lookup remains available.');
  assert.equal(filterSavedLinks(pages, '  '), pages, 'Blank search retains the saved collection without mutation.');
});


// Use the actual home queries and valid English-only saved products/pages.
const discoveryNow = Date.parse('2026-11-18T09:00:00Z');
const discoveryObserved = '2026-11-18T08:00:00Z';
const discoveryProducts: Product[] = discoverShades.map(shade => {
  const id = 'saved-' + shade.en.toLowerCase();
  const url = 'https://shop.example.org/items/' + id;
  return {
    id, title: { ar: '', en: shade.queryEn }, color: shade.en.toLowerCase(),
    sourceUrl: url, observedAt: discoveryObserved,
    offers: [{
      id: id + '-offer', productId: id,
      merchant: { id: 'fixture-shop', name: { ar: '', en: 'Fixture shop' }, websiteUrl: 'https://shop.example.org/' },
      url, identity: { merchantSku: id }, variant: { color: shade.en.toLowerCase(), size: '54' },
      price: { amountHalalas: 20000, currency: 'SAR', vat: 'included' },
      shipping: { amountHalalas: 0, destination: 'SA' },
      availability: 'in-stock', observedAt: discoveryObserved, verification: 'merchant-page',
    }],
  };
});
const discoveryLinks = discoveryProducts.map(product => ({
  id: product.id, title: product.title.en, domain: 'shop.example.org', url: product.sourceUrl!, savedAt: discoveryObserved,
}));

for (const shade of discoverShades) {
  test('home Arabic query finds its English-only saved product and page: ' + shade.en, () => {
    for (const item of discoveryProducts) assert.equal(validateProduct(item), true);
    const expected = ['saved-' + shade.en.toLowerCase()];
    assert.deepEqual(filterProducts(discoveryProducts, { query: shade.queryAr, destination: 'Riyadh' }, discoveryNow).map(item => item.id), expected);
    assert.deepEqual(filterSavedLinks(discoveryLinks, shade.queryAr).map(item => item.id), expected);
    assert.deepEqual(filterProducts(discoveryProducts, { query: shade.queryEn }, discoveryNow).map(item => item.id), expected);
  });
}

test('new discovery aliases retain old names and cannot combine unrelated saved items or mutate them', () => {
  const productsBefore = structuredClone(discoveryProducts), linksBefore = structuredClone(discoveryLinks);
  for (const [query, expected] of [
    ['عباية بني', 'saved-brown'], ['عباية وردي', 'saved-pink'], ['نقشات', 'saved-patterned'],
  ]) {
    assert.deepEqual(filterProducts(discoveryProducts, { query }, discoveryNow).map(item => item.id), [expected]);
    assert.deepEqual(filterSavedLinks(discoveryLinks, query).map(item => item.id), [expected]);
  }
  for (const query of ['عباية بنية وردية', 'عباية وردية منقوشة']) {
    assert.deepEqual(filterProducts(discoveryProducts, { query }, discoveryNow), []);
    assert.deepEqual(filterSavedLinks(discoveryLinks, query), []);
  }
  assert.deepEqual(discoveryProducts, productsBefore);
  assert.deepEqual(discoveryLinks, linksBefore);
});
