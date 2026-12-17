import test from 'node:test';
import assert from 'node:assert/strict';
import { extractProducts, decimalHalalas } from '../src/extract.ts';
import { calculateTotal, validateProduct, productImageUrls } from '../../../packages/core/index.ts';
const when = '2026-11-17T09:00:00.000Z';
const page = (value: unknown) => `<html><script type="application/ld+json">${JSON.stringify(value)}</script></html>`;
const product = (extra = {}) => ({'@type': 'Product', name: 'عباية كريب', sku: 'SHOP-51', color: 'Black', size: '56', offers: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', availability: 'https://schema.org/InStock'}, ...extra});

// Recovered completed N3 behavior. Existing current extractor tests remain unchanged.
test('an offer catalog keeps the exact offers inside it', () => {
  const direct = extractProducts(page(product({offers: {'@type': 'OfferCatalog', price: '1.00', priceCurrency: 'SAR', itemListElement: [
    {'@type': 'Offer', '@id': '#a', price: '250.50', priceCurrency: 'SAR'},
  ]}})), 'https://shop.sa/p', when);
  assert.deepEqual(direct.products[0].offers.map((o) => o.price.amountHalalas), [25050]);
  assert.equal(validateProduct(direct.products[0]), true);
  const listed = extractProducts(page(product({offers: {'@type': 'OfferCatalog', itemListElement: [
    {'@type': 'ListItem', position: 1, item: {'@type': 'Offer', '@id': '#a', price: '250.50', priceCurrency: 'SAR'}},
  ]}})), 'https://shop.sa/p', when);
  assert.deepEqual(listed.products[0].offers.map((o) => o.price.amountHalalas), [25050]);
  const pair = extractProducts(page(product({offers: {'@type': 'OfferCatalog', offers: [
    {'@type': 'Offer', '@id': '#a', price: '250.50', priceCurrency: 'SAR'},
    {'@type': 'Offer', '@id': '#b', price: '199.00', priceCurrency: 'SAR'},
  ]}})), 'https://shop.sa/p', when);
  assert.deepEqual(pair.products[0].offers.map((o) => o.price.amountHalalas), [25050, 19900]);
  const wrapped = extractProducts(page(product({offers: {'@type': 'ListItem', item: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR'}}})), 'https://shop.sa/p', when);
  assert.equal(wrapped.products[0].offers[0].price.amountHalalas, 25050);
  const shell = extractProducts(page(product({offers: {'@type': 'OfferCatalog', price: '1.00', priceCurrency: 'SAR'}})), 'https://shop.sa/p', when);
  assert.equal(shell.products[0].offers.length, 0);
});

test('Arabic-Indic rating digits stay attached to the product', () => {
  const result = extractProducts(page(product({aggregateRating: {ratingValue: '٤٫٧', reviewCount: '٢٣'}})), 'https://shop.sa/p', when);
  assert.deepEqual(result.products[0].offers[0].review, {value: 4.7, count: 23, scale: 5, scope: 'product', sourceUrl: 'https://shop.sa/p', observedAt: when});
  const persian = extractProducts(page(product({aggregateRating: {ratingValue: '۴.۵', reviewCount: '۱۰', bestRating: '۵'}})), 'https://shop.sa/p', when);
  assert.equal(persian.products[0].offers[0].review?.value, 4.5);
  assert.equal(persian.products[0].offers[0].review?.count, 10);
  assert.equal(persian.products[0].offers[0].review?.scale, 5);
  const comma = extractProducts(page(product({aggregateRating: {ratingValue: '٤،٧', reviewCount: '٢٣'}})), 'https://shop.sa/p', when);
  assert.equal(comma.products[0].offers[0].review, undefined);
});

test('a JSON-LD rating value stays attached to the declared price', () => {
  const result = extractProducts(page(product({aggregateRating: {ratingValue: {'@value': '٤٫٧'}, reviewCount: {'@value': '٢٣'}}})), 'https://shop.sa/p', when);
  assert.deepEqual(result.products[0].offers[0].review, {value: 4.7, count: 23, scale: 5, scope: 'product', sourceUrl: 'https://shop.sa/p', observedAt: when});
  assert.equal(result.products[0].offers[0].price.amountHalalas, 25050);
  const scaled = extractProducts(page(product({aggregateRating: {ratingValue: {'@value': 4.5}, reviewCount: {'@value': 10}, bestRating: {'@value': '٥'}}})), 'https://shop.sa/p', when);
  assert.equal(scaled.products[0].offers[0].review?.value, 4.5);
  assert.equal(scaled.products[0].offers[0].review?.count, 10);
  assert.equal(scaled.products[0].offers[0].review?.scale, 5);
  for (const aggregateRating of [
    {ratingValue: {'@value': '4.7', value: '1'}, reviewCount: 12},
    {ratingValue: {value: '4.7'}, reviewCount: 12},
    {ratingValue: {'@value': true}, reviewCount: 12},
    {ratingValue: {'@value': '٤،٧'}, reviewCount: 12},
  ]) {
    const rejected = extractProducts(page(product({aggregateRating})), 'https://shop.sa/p', when);
    assert.equal(rejected.products[0].offers[0].review, undefined, JSON.stringify(aggregateRating));
    assert.equal(rejected.products[0].offers[0].price.amountHalalas, 25050);
  }
});

test('Arabic-Indic price dates keep a current declared price', () => {
  const active = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', priceValidUntil: '٢٠٢٦-١٢-٣١'}})), 'https://shop.sa/p', when);
  assert.equal(active.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(active.products[0].offers[0].price.validUntil, '2026-12-31');
  assert.equal(active.warnings.includes('price-expiry-invalid'), false);
  assert.equal(validateProduct(active.products[0]), true);
  const persian = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', priceValidUntil: '۲۰۲۶-۱۲-۳۱'}})), 'https://shop.sa/p', when);
  assert.equal(persian.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(persian.products[0].offers[0].price.validUntil, '2026-12-31');
  const from = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', validFrom: '٢٠٢٦-١١-٠١', priceValidUntil: '2026-12-31'}})), 'https://shop.sa/p', when);
  assert.equal(from.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(from.products[0].offers[0].price.validUntil, '2026-12-31');
  const stamp = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', priceValidUntil: '٢٠٢٦-١٢-٣١T٢٣:٥٩:٥٩.٩٩٩+٠٣:٠٠'}})), 'https://shop.sa/p', when);
  assert.equal(stamp.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(stamp.products[0].offers[0].price.validUntil, '2026-12-31T23:59:59.999+03:00');
  const expired = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', priceValidUntil: '٢٠٢٦-١٠-١٠'}})), 'https://shop.sa/p', when);
  assert.equal(expired.products[0].offers[0].price.amountHalalas, null);
  assert.equal(expired.products[0].offers[0].price.validUntil, '2026-10-10');
  assert.ok(expired.warnings.includes('price-expired'));
  const future = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', validFrom: '٢٠٢٧-٠١-٠١'}})), 'https://shop.sa/p', when);
  assert.equal(future.products[0].offers[0].price.amountHalalas, null);
  assert.ok(future.warnings.includes('price-not-yet-valid'));
  for (const raw of ['٢٠٢٦-٠٢-٣٠', '٢٠٢٦،١٢،٣١', '٢٠٢٦/١٢/٣١', ' 2026-12-31 ']) {
    const rejected = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', priceValidUntil: raw}})), 'https://shop.sa/p', when);
    assert.equal(rejected.products[0].offers[0].price.amountHalalas, null, raw);
    assert.ok(rejected.warnings.includes('price-expiry-invalid'), raw);
  }
});

test('a JSON-LD date value keeps a current declared price', () => {
  const typed = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', priceValidUntil: {'@type': 'http://www.w3.org/2001/XMLSchema#date', '@value': '2026-12-31'}}})), 'https://shop.sa/p', when);
  assert.equal(typed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(typed.products[0].offers[0].price.validUntil, '2026-12-31');
  assert.equal(validateProduct(typed.products[0]), true);
  const arabic = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', priceValidUntil: {'@value': '٢٠٢٦-١٢-٣١'}}})), 'https://shop.sa/p', when);
  assert.equal(arabic.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(arabic.products[0].offers[0].price.validUntil, '2026-12-31');
  const plain = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', priceValidUntil: {value: '2026-12-31'}}})), 'https://shop.sa/p', when);
  assert.equal(plain.products[0].offers[0].price.amountHalalas, 25050);
  const spec = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', priceSpecification: {'@type': 'UnitPriceSpecification', price: '250.50', priceCurrency: 'SAR', validThrough: {'@value': '٢٠٢٦-١٢-٣١'}}}})), 'https://shop.sa/p', when);
  assert.equal(spec.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(spec.products[0].offers[0].price.validUntil, '2026-12-31');
  const expired = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', priceValidUntil: {'@value': '٢٠٢٦-١٠-١٠'}}})), 'https://shop.sa/p', when);
  assert.equal(expired.products[0].offers[0].price.amountHalalas, null);
  assert.equal(expired.products[0].offers[0].price.validUntil, '2026-10-10');
  assert.ok(expired.warnings.includes('price-expired'));
  for (const raw of [{'@value': '2026-12-31', value: '2026-01-01'}, {'@value': 'not-a-date'}, {'@type': 'Date', name: '2026-12-31'}, {'@value': 20261231}]) {
    const rejected = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', priceValidUntil: raw}})), 'https://shop.sa/p', when);
    assert.equal(rejected.products[0].offers[0].price.amountHalalas, null);
    assert.ok(rejected.warnings.includes('price-expiry-invalid'));
  }
});

test('a lowercase ISO currency and Saudi destination still expose the declared amounts', () => {
  const offer = {price: '250.50', priceCurrency: ' sar ', priceSpecification: {valueAddedTaxIncluded: true},
    shippingDetails: {shippingDestination: {addressCountry: 'sa'}, shippingRate: {value: '20', currency: 'sar', valueAddedTaxIncluded: true}}};
  const result = extractProducts(page(product({offers: offer})), 'https://shop.sa/p', when);
  const extracted = result.products[0].offers[0];
  assert.equal(extracted.price.amountHalalas, 25050);
  assert.equal(extracted.price.currency, 'SAR');
  assert.equal(extracted.price.vat, 'included');
  assert.equal(extracted.shipping.amountHalalas, 2000);
  assert.equal(extracted.shipping.destination, 'SA');
  assert.equal(result.warnings.includes('currency-unknown'), false);
  assert.equal(validateProduct(result.products[0]), true);
  const named = structuredClone(offer);
  named.shippingDetails.shippingDestination.addressCountry = 'Saudi Arabia';
  assert.equal(extractProducts(page(product({offers: named})), 'https://shop.sa/p', when).products[0].offers[0].shipping.amountHalalas, null);
});

test('Arabic-Indic prices and schema code objects keep the declared SAR facts', () => {
  const offer = {price: '٢٥٠٫٥٠', priceCurrency: {'@type': 'Currency', name: 'sar'} as {'@type'?: string; identifier?: string; name?: string}, priceSpecification: {valueAddedTaxIncluded: true, priceCurrency: {name: 'SAR'}},
    shippingDetails: {shippingDestination: {addressCountry: {'@type': 'Country', identifier: 'sa'} as {'@type'?: string; identifier?: string; name?: string}},
      shippingRate: {value: '٢٠', currency: {currency: 'SAR'}, valueAddedTaxIncluded: true}},
    availability: 'https://schema.org/InStock/'};
  const result = extractProducts(page(product({offers: offer})), 'https://shop.sa/p', when);
  const extracted = result.products[0].offers[0];
  assert.equal(extracted.price.amountHalalas, 25050);
  assert.equal(extracted.price.currency, 'SAR');
  assert.equal(extracted.price.vat, 'included');
  assert.equal(extracted.shipping.amountHalalas, 2000);
  assert.equal(extracted.shipping.destination, 'SA');
  assert.equal(extracted.availability, 'in-stock');
  assert.equal(result.warnings.includes('currency-unknown'), false);
  assert.equal(validateProduct(result.products[0]), true);
  assert.equal(decimalHalalas('۲۵۰.۵۰'), 25050);
  assert.equal(decimalHalalas('١٩.٩٩٩'), null);
  assert.equal(decimalHalalas('٢٥٠،٥٠'), null);
  assert.equal(decimalHalalas('1,99'), null);
  const named = structuredClone(offer);
  named.shippingDetails.shippingDestination.addressCountry = {'@type': 'Country', name: 'Saudi Arabia'};
  assert.equal(extractProducts(page(product({offers: named})), 'https://shop.sa/p', when).products[0].offers[0].shipping.amountHalalas, null);
  const conflicted = structuredClone(offer);
  conflicted.priceCurrency = {identifier: 'USD', name: 'SAR'};
  const hidden = extractProducts(page(product({offers: conflicted})), 'https://shop.sa/p', when).products[0].offers[0];
  assert.equal(hidden.price.currency, 'UNKNOWN');
  assert.equal(hidden.price.amountHalalas, null);
  const spaced = structuredClone(offer);
  spaced.availability = ' https://schema.org/OutOfStock/ ';
  assert.equal(extractProducts(page(product({offers: spaced})), 'https://shop.sa/p', when).products[0].offers[0].availability, 'out-of-stock');
  const fragment = structuredClone(offer);
  fragment.availability = 'https://schema.org/InStock#extra';
  assert.equal(extractProducts(page(product({offers: fragment})), 'https://shop.sa/p', when).products[0].offers[0].availability, 'unknown');
  assert.equal(extractProducts(page(product({offers: {...offer, availability: {'@id': 'https://schema.org/InStock'}}})), 'https://shop.sa/p', when).products[0].offers[0].availability, 'in-stock');
  assert.equal(extractProducts(page(product({offers: {...offer, availability: {'@id': 'https://schema.org/InStock', name: 'OutOfStock'}}})), 'https://shop.sa/p', when).products[0].offers[0].availability, 'unknown');
  assert.equal(extractProducts(page(product({offers: {...offer, price: {value: '250.50'}}})), 'https://shop.sa/p', when).products[0].offers[0].price.amountHalalas, null);
});

test('a JSON-LD availability value cannot report the wrong stock', () => {
  const inStock = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', availability: {'@value': 'https://schema.org/InStock'}}})), 'https://shop.sa/p', when);
  assert.equal(inStock.products[0].offers[0].availability, 'in-stock');
  assert.equal(inStock.products[0].offers[0].price.amountHalalas, 25050);
  const agreed = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', availability: {'@id': 'https://schema.org/InStock', '@value': 'https://schema.org/InStock'}}})), 'https://shop.sa/p', when);
  assert.equal(agreed.products[0].offers[0].availability, 'in-stock');
  const conflict = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', availability: {'@value': 'https://schema.org/OutOfStock', name: 'InStock'}}})), 'https://shop.sa/p', when);
  assert.equal(conflict.products[0].offers[0].availability, 'unknown');
  assert.equal(conflict.products[0].offers[0].price.amountHalalas, 25050);
  const word = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', availability: {'@value': 'متوفر'}}})), 'https://shop.sa/p', when);
  assert.equal(word.products[0].offers[0].availability, 'unknown');
  assert.equal(word.products[0].offers[0].price.amountHalalas, 25050);
  const preorder = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', availability: {'@value': 'https://schema.org/PreOrder'}}})), 'https://shop.sa/p', when);
  assert.equal(preorder.products[0].offers[0].availability, 'preorder');
});

test('a JSON-LD typed price and currency keep the declared SAR amount', () => {
  const result = extractProducts(page(product({offers: {
    price: {'@value': '٢٥٠٫٥٠'}, priceCurrency: {'@value': 'sar'},
    priceSpecification: {valueAddedTaxIncluded: true, price: {'@value': '250.50'}, priceCurrency: {'@value': 'SAR'}},
    shippingDetails: {shippingDestination: {addressCountry: {'@value': 'sa'}}, shippingRate: {value: {'@value': '20'}, currency: {'@value': 'sar'}, valueAddedTaxIncluded: true}},
  }})), 'https://shop.sa/p', when);
  const extracted = result.products[0].offers[0];
  assert.equal(extracted.price.amountHalalas, 25050);
  assert.equal(extracted.price.currency, 'SAR');
  assert.equal(extracted.price.vat, 'included');
  assert.equal(extracted.shipping.amountHalalas, 2000);
  assert.equal(extracted.shipping.destination, 'SA');
  assert.equal(result.warnings.includes('currency-unknown'), false);
  assert.equal(validateProduct(result.products[0]), true);
  const conflicted = extractProducts(page(product({offers: {price: {'@value': '250.50'}, priceCurrency: {'@value': 'USD', name: 'SAR'}}})), 'https://shop.sa/p', when).products[0].offers[0];
  assert.equal(conflicted.price.currency, 'UNKNOWN');
  assert.equal(conflicted.price.amountHalalas, null);
  assert.equal(extractProducts(page(product({offers: {price: {'@value': '250.50', value: '1.00'}, priceCurrency: 'SAR'}})), 'https://shop.sa/p', when).products[0].offers[0].price.amountHalalas, null);
  assert.equal(decimalHalalas({'@value': '1,99'}), null);
});

test('a one-value price list keeps the declared price', () => {
  const listed = extractProducts(page(product({offers: {price: ['٢٥٠٫٥٠'], priceCurrency: 'SAR'}})), 'https://shop.sa/p', when);
  assert.equal(listed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(listed.products[0].offers[0].price.currency, 'SAR');
  const repeated = extractProducts(page(product({offers: {price: ['250.50', {'@value': '250.50'}], priceCurrency: 'SAR'}})), 'https://shop.sa/p', when);
  assert.equal(repeated.products[0].offers[0].price.amountHalalas, 25050);
  const shipped = extractProducts(page(product({offers: {
    price: ['250.50'], priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
    shippingDetails: {shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: ['20'], currency: 'SAR', valueAddedTaxIncluded: true}},
  }})), 'https://shop.sa/p', when);
  assert.equal(shipped.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(shipped.products[0].offers[0].shipping.amountHalalas, 2000);
  const expired = extractProducts(page(product({offers: {
    price: ['100'], priceCurrency: 'SAR',
    priceSpecification: {price: '100', priceCurrency: 'SAR', validThrough: '2026-01-01T00:00:00Z'},
  }})), 'https://shop.sa/p', when);
  assert.equal(expired.products[0].offers[0].price.amountHalalas, null);
  assert.ok(expired.warnings.includes('price-expired'));
  for (const price of [['250.50', '1.00'], ['1,99'], [], [{value: '250.50'}], [['250.50']]]) {
    const rejected = extractProducts(page(product({offers: {price, priceCurrency: 'SAR'}})), 'https://shop.sa/p', when);
    assert.equal(rejected.products[0].offers[0].price.amountHalalas, null, JSON.stringify(price));
    assert.equal(rejected.products[0].offers[0].price.currency, 'SAR');
  }
  const splitShip = extractProducts(page(product({offers: {
    price: '250.50', priceCurrency: 'SAR',
    shippingDetails: {shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: ['20', '30'], currency: 'SAR', valueAddedTaxIncluded: true}},
  }})), 'https://shop.sa/p', when);
  assert.equal(splitShip.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(splitShip.products[0].offers[0].shipping.amountHalalas, null);
});

test('a JSON-LD SalePrice token keeps the declared price', () => {
  for (const priceType of [
    'https://schema.org/SalePrice/',
    {'@id': 'https://schema.org/SalePrice'},
    {'@value': 'https://schema.org/SalePrice'},
    {name: 'SalePrice'},
    {'@id': 'https://schema.org/SalePrice/', '@value': 'SalePrice'},
    ['https://schema.org/SalePrice'],
  ]) {
    const result = extractProducts(page(product({offers: {priceCurrency: 'SAR', priceSpecification: {
      '@type': 'UnitPriceSpecification', price: '250.50', priceCurrency: 'SAR', valueAddedTaxIncluded: true, priceType,
    }}})), 'https://shop.sa/p', when);
    const offer = result.products[0].offers[0];
    assert.equal(offer.price.amountHalalas, 25050, JSON.stringify(priceType));
    assert.equal(offer.price.currency, 'SAR');
    assert.equal(offer.price.vat, 'included');
  }
  const different = extractProducts(page(product({offers: {price: '100', priceCurrency: 'SAR', priceSpecification: {
    price: '200', priceCurrency: 'SAR', valueAddedTaxIncluded: true, priceType: {'@id': 'https://schema.org/SalePrice'},
  }}})), 'https://shop.sa/p', when);
  assert.equal(different.products[0].offers[0].price.amountHalalas, 10000);
  assert.equal(different.products[0].offers[0].price.vat, 'unknown');
  for (const priceType of [
    {'@id': 'https://schema.org/SalePrice', name: 'ListPrice'},
    {'@id': 'https://schema.org/ListPrice'},
    'schema:SalePrice',
    'سعر البيع',
    ['https://schema.org/SalePrice', 'https://schema.org/ListPrice'],
  ]) {
    const hidden = extractProducts(page(product({offers: {priceSpecification: {
      '@type': 'UnitPriceSpecification', price: '250.50', priceCurrency: 'SAR', priceType,
    }}})), 'https://shop.sa/p', when);
    assert.equal(hidden.products[0].offers[0].price.amountHalalas, null, JSON.stringify(priceType));
    assert.equal(hidden.products[0].offers[0].price.currency, 'UNKNOWN');
  }
});

test('a JSON-LD currency code keeps the declared price', () => {
  for (const priceCurrency of [
    ['SAR'],
    ['sar'],
    ['SAR', 'sar'],
    {'@id': 'SAR'},
    {'@id': ' sar '},
    {'@id': 'SAR', name: 'SAR'},
    ['SAR', {'@id': 'SAR'}],
  ]) {
    const result = extractProducts(page(product({offers: {price: '250.50', priceCurrency}})), 'https://shop.sa/p', when);
    const offer = result.products[0].offers[0];
    assert.equal(offer.price.amountHalalas, 25050, JSON.stringify(priceCurrency));
    assert.equal(offer.price.currency, 'SAR');
    assert.equal(result.warnings.includes('currency-unknown'), false);
  }
  const sau = extractProducts(page(product({offers: {price: '250.50', priceCurrency: {'@id': 'SAU'}}})), 'https://shop.sa/p', when).products[0].offers[0];
  assert.equal(sau.price.amountHalalas, 25050);
  assert.equal(sau.price.currency, 'SAU');
  const besideFragment = extractProducts(page(product({offers: {price: '250.50', priceCurrency: {'@id': '#cur', name: 'SAR'}}})), 'https://shop.sa/p', when).products[0].offers[0];
  assert.equal(besideFragment.price.amountHalalas, 25050);
  assert.equal(besideFragment.price.currency, 'SAR');
  for (const priceCurrency of [
    {'@id': 'USD', name: 'SAR'},
    ['SAR', 'USD'],
    {'@id': 'https://schema.org/SAR'},
    [],
    [['SAR']],
    'ر.س',
    'SR',
  ]) {
    const hidden = extractProducts(page(product({offers: {price: '250.50', priceCurrency}})), 'https://shop.sa/p', when);
    assert.equal(hidden.products[0].offers[0].price.amountHalalas, null, JSON.stringify(priceCurrency));
    assert.equal(hidden.products[0].offers[0].price.currency, 'UNKNOWN');
    assert.equal(hidden.warnings.includes('currency-unknown'), true);
  }
  const shipped = extractProducts(page(product({offers: {
    price: '250.50', priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
    shippingDetails: {shippingDestination: {addressCountry: {'@id': 'SA'}}, shippingRate: {value: '20', currency: ['sar'], valueAddedTaxIncluded: true}},
  }})), 'https://shop.sa/p', when);
  assert.equal(shipped.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(shipped.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(shipped.products[0].offers[0].shipping.destination, 'SA');
  const countryList = extractProducts(page(product({offers: {
    price: '250.50', priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
    shippingDetails: {shippingDestination: {addressCountry: ['sa']}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded: true}},
  }})), 'https://shop.sa/p', when);
  assert.equal(countryList.products[0].offers[0].shipping.amountHalalas, 2000);
  for (const addressCountry of [
    {'@id': 'US', name: 'SA'},
    ['SA', 'AE'],
    {'@id': 'https://schema.org/SA'},
  ]) {
    const hiddenShip = extractProducts(page(product({offers: {
      price: '250.50', priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
      shippingDetails: {shippingDestination: {addressCountry}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded: true}},
    }})), 'https://shop.sa/p', when);
    assert.equal(hiddenShip.products[0].offers[0].price.amountHalalas, 25050, JSON.stringify(addressCountry));
    assert.equal(hiddenShip.products[0].offers[0].shipping.amountHalalas, null, JSON.stringify(addressCountry));
  }
});

test('a JSON-LD currency reference keeps the declared price', () => {
  const linked = extractProducts(page({'@graph': [
    product({offers: {price: '250.50', priceCurrency: {'@id': '#cur'}}}),
    {'@id': '#cur', name: 'sar'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(linked.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(linked.products[0].offers[0].price.currency, 'SAR');
  assert.equal(linked.warnings.includes('currency-unknown'), false);
  const typed = extractProducts(page({'@graph': [
    product({offers: {price: '250.50', priceCurrency: {'@id': '#cur'}}}),
    {'@id': '#cur', '@value': 'SAR'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(typed.products[0].offers[0].price.currency, 'SAR');
  assert.equal(typed.products[0].offers[0].price.amountHalalas, 25050);
  const listed = extractProducts(page({'@graph': [
    product({offers: {price: ['250.50'], priceCurrency: [{'@id': '#cur'}]}}),
    {'@id': '#cur', name: 'SAR'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(listed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(listed.products[0].offers[0].price.currency, 'SAR');
  const taxed = extractProducts(page({'@graph': [
    product({offers: {
      price: '250.50', priceCurrency: {'@id': '#cur'},
      priceSpecification: {price: '250.50', priceCurrency: {'@id': '#cur'}, valueAddedTaxIncluded: true},
    }}),
    {'@id': '#cur', name: 'SAR'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(taxed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(taxed.products[0].offers[0].price.vat, 'included');
  const specOnly = extractProducts(page({'@graph': [
    product({offers: {price: '250.50', priceSpecification: {
      price: '250.50', priceCurrency: {'@id': '#cur'}, valueAddedTaxIncluded: true,
    }}}),
    {'@id': '#cur', name: 'SAR'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(specOnly.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(specOnly.products[0].offers[0].price.currency, 'SAR');
  assert.equal(specOnly.products[0].offers[0].price.vat, 'included');
  const namedUrl = extractProducts(page({'@graph': [
    product({offers: {price: '250.50', priceCurrency: {'@id': 'https://schema.org/SAR'}}}),
    {'@id': 'https://schema.org/SAR', name: 'SAR'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(namedUrl.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(namedUrl.products[0].offers[0].price.currency, 'SAR');
  const conflict = extractProducts(page({'@graph': [
    product({offers: {price: '250.50', priceCurrency: {'@id': '#cur'}}}),
    {'@id': '#cur', name: 'SAR'},
    {'@id': '#cur', name: 'USD'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(conflict.products[0].offers[0].price.amountHalalas, null);
  assert.equal(conflict.products[0].offers[0].price.currency, 'UNKNOWN');
  assert.ok(conflict.warnings.includes('ambiguous-structured-data'));
  const localConflict = extractProducts(page({'@graph': [
    product({offers: {price: '250.50', priceCurrency: {'@id': '#cur', name: 'USD'}}}),
    {'@id': '#cur', name: 'SAR'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(localConflict.products[0].offers[0].price.amountHalalas, null);
  assert.equal(localConflict.products[0].offers[0].price.currency, 'UNKNOWN');
  assert.ok(localConflict.warnings.includes('ambiguous-structured-data'));
  const twoCodes = extractProducts(page({'@graph': [
    product({offers: {price: '250.50', priceCurrency: {'@id': '#cur'}}}),
    {'@id': '#cur', name: 'SAR', currency: 'USD'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(twoCodes.products[0].offers[0].price.amountHalalas, null);
  assert.equal(twoCodes.products[0].offers[0].price.currency, 'UNKNOWN');
  const bareValue = extractProducts(page({'@graph': [
    product({offers: {price: '250.50', priceCurrency: {'@id': '#cur'}}}),
    {'@id': '#cur', value: 'SAR'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(bareValue.products[0].offers[0].price.amountHalalas, null);
  assert.equal(bareValue.products[0].offers[0].price.currency, 'UNKNOWN');
  assert.equal(bareValue.warnings.includes('ambiguous-structured-data'), false);
  const missing = extractProducts(page(product({offers: {price: '250.50', priceCurrency: {'@id': '#missing'}}})), 'https://shop.sa/p', when);
  assert.equal(missing.products[0].offers[0].price.amountHalalas, null);
  assert.equal(missing.products[0].offers[0].price.currency, 'UNKNOWN');
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
});

test('a JSON-LD shipping currency reference keeps the declared rate', () => {
  const shipped = (shippingRate: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [
    product({offers: {
      price: '250.50', priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
      shippingDetails: {shippingDestination: {addressCountry: 'SA'}, shippingRate},
    }}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const linked = shipped({value: '20', currency: {'@id': '#cur'}, valueAddedTaxIncluded: true}, {'@id': '#cur', name: 'sar'});
  assert.equal(linked.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(linked.products[0].offers[0].price.currency, 'SAR');
  assert.equal(linked.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(linked.products[0].offers[0].shipping.destination, 'SA');
  assert.equal(linked.warnings.includes('currency-unknown'), false);
  const typed = shipped({value: '20', currency: {'@id': '#cur'}, valueAddedTaxIncluded: true}, {'@id': '#cur', '@value': 'SAR'});
  assert.equal(typed.products[0].offers[0].shipping.amountHalalas, 2000);
  const listed = shipped({value: '20', currency: [{'@id': '#cur'}], valueAddedTaxIncluded: true}, {'@id': '#cur', name: 'SAR'});
  assert.equal(listed.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(listed.products[0].offers[0].shipping.destination, 'SA');
  const other = shipped({value: '20', currency: {'@id': '#cur'}, valueAddedTaxIncluded: true}, {'@id': '#cur', name: 'AED'});
  assert.equal(other.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(other.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(other.warnings.includes('ambiguous-structured-data'), false);
  const conflict = shipped({value: '20', currency: {'@id': '#cur'}, valueAddedTaxIncluded: true}, {'@id': '#cur', name: 'SAR'}, {'@id': '#cur', name: 'USD'});
  assert.equal(conflict.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(conflict.products[0].offers[0].shipping.amountHalalas, null);
  assert.ok(conflict.warnings.includes('ambiguous-structured-data'));
  const localConflict = shipped({value: '20', currency: {'@id': '#cur', name: 'USD'}, valueAddedTaxIncluded: true}, {'@id': '#cur', name: 'SAR'});
  assert.equal(localConflict.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(localConflict.products[0].offers[0].price.currency, 'SAR');
  assert.equal(localConflict.products[0].offers[0].shipping.amountHalalas, null);
  assert.ok(localConflict.warnings.includes('ambiguous-structured-data'));
  const twoCodes = shipped({value: '20', currency: {'@id': '#cur'}, valueAddedTaxIncluded: true}, {'@id': '#cur', name: 'SAR', currency: 'USD'});
  assert.equal(twoCodes.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(twoCodes.products[0].offers[0].shipping.amountHalalas, null);
  const bareValue = shipped({value: '20', currency: {'@id': '#cur'}, valueAddedTaxIncluded: true}, {'@id': '#cur', value: 'SAR'});
  assert.equal(bareValue.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(bareValue.warnings.includes('ambiguous-structured-data'), false);
  const missing = shipped({value: '20', currency: {'@id': '#missing'}, valueAddedTaxIncluded: true});
  assert.equal(missing.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(missing.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
});

test('a JSON-LD shipping rate reference keeps the declared rate', () => {
  const shipped = (shippingRate: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [
    product({offers: {
      price: '250.50', priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
      shippingDetails: {shippingDestination: {addressCountry: 'SA'}, shippingRate},
    }}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const linked = shipped({'@id': '#rate'}, {'@id': '#rate', '@type': 'MonetaryAmount', value: '٢٠', currency: 'SAR', valueAddedTaxIncluded: true});
  assert.equal(linked.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(linked.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(linked.products[0].offers[0].shipping.destination, 'SA');
  const chained = shipped({'@id': '#rate'}, {'@id': '#rate', value: '20', currency: {'@id': '#cur'}, valueAddedTaxIncluded: true}, {'@id': '#cur', name: 'sar'});
  assert.equal(chained.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(chained.products[0].offers[0].shipping.destination, 'SA');
  const listed = shipped([{'@id': '#rate'}], {'@id': '#rate', value: '20', currency: 'SAR', valueAddedTaxIncluded: true});
  assert.equal(listed.products[0].offers[0].shipping.amountHalalas, 2000);
  const other = shipped({'@id': '#rate'}, {'@id': '#rate', value: '20', currency: 'AED', valueAddedTaxIncluded: true});
  assert.equal(other.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(other.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(other.warnings.includes('ambiguous-structured-data'), false);
  const conflict = shipped({'@id': '#rate'}, {'@id': '#rate', value: '20', currency: 'SAR', valueAddedTaxIncluded: true}, {'@id': '#rate', value: '30', currency: 'SAR', valueAddedTaxIncluded: true});
  assert.equal(conflict.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(conflict.products[0].offers[0].shipping.amountHalalas, null);
  assert.ok(conflict.warnings.includes('ambiguous-structured-data'));
  const localConflict = shipped({'@id': '#rate', value: '1'}, {'@id': '#rate', value: '20', currency: 'SAR', valueAddedTaxIncluded: true});
  assert.equal(localConflict.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(localConflict.products[0].offers[0].shipping.amountHalalas, null);
  assert.ok(localConflict.warnings.includes('ambiguous-structured-data'));
  const unit = shipped({'@id': '#rate'}, {'@id': '#rate', value: {value: '20'}, currency: 'SAR', valueAddedTaxIncluded: true});
  assert.equal(unit.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(unit.products[0].offers[0].shipping.amountHalalas, null);
  const twoRates = shipped([{'@id': '#a'}, {'@id': '#b'}], {'@id': '#a', value: '20', currency: 'SAR', valueAddedTaxIncluded: true}, {'@id': '#b', value: '30', currency: 'SAR', valueAddedTaxIncluded: true});
  assert.equal(twoRates.products[0].offers[0].shipping.amountHalalas, null);
  const missing = shipped({'@id': '#missing'});
  assert.equal(missing.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(missing.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
});

test('a JSON-LD shipping country reference keeps the declared rate', () => {
  const shipped = (addressCountry: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [
    product({offers: {
      price: '250.50', priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
      shippingDetails: {shippingDestination: {addressCountry}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded: true}},
    }}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const linked = shipped({'@id': '#sa'}, {'@id': '#sa', '@type': 'Country', name: 'sa'});
  assert.equal(linked.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(linked.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(linked.products[0].offers[0].shipping.destination, 'SA');
  const valued = shipped({'@id': '#sa'}, {'@id': '#sa', '@value': 'SA'});
  assert.equal(valued.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(valued.products[0].offers[0].shipping.destination, 'SA');
  const listed = shipped([{'@id': '#sa'}], {'@id': '#sa', name: 'SA'});
  assert.equal(listed.products[0].offers[0].shipping.amountHalalas, 2000);
  const namedUrl = shipped({'@id': 'https://schema.org/SA'}, {'@id': 'https://schema.org/SA', name: 'SA'});
  assert.equal(namedUrl.products[0].offers[0].shipping.amountHalalas, 2000);
  const other = shipped({'@id': '#ae'}, {'@id': '#ae', name: 'AE'});
  assert.equal(other.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(other.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(other.warnings.includes('ambiguous-structured-data'), false);
  const conflict = shipped({'@id': '#cc'}, {'@id': '#cc', name: 'SA'}, {'@id': '#cc', name: 'AE'});
  assert.equal(conflict.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(conflict.products[0].offers[0].shipping.amountHalalas, null);
  assert.ok(conflict.warnings.includes('ambiguous-structured-data'));
  const localConflict = shipped({'@id': '#sa', name: 'US'}, {'@id': '#sa', name: 'SA'});
  assert.equal(localConflict.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(localConflict.products[0].offers[0].shipping.amountHalalas, null);
  assert.ok(localConflict.warnings.includes('ambiguous-structured-data'));
  const twoCodes = shipped({'@id': '#sa'}, {'@id': '#sa', name: 'SA', identifier: 'AE'});
  assert.equal(twoCodes.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(twoCodes.products[0].offers[0].shipping.amountHalalas, null);
  const bareValue = shipped({'@id': '#sa'}, {'@id': '#sa', value: 'SA'});
  assert.equal(bareValue.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(bareValue.warnings.includes('ambiguous-structured-data'), false);
  const countryName = shipped({'@id': '#sa'}, {'@id': '#sa', name: 'Saudi Arabia'});
  assert.equal(countryName.products[0].offers[0].shipping.amountHalalas, null);
  const sau = shipped({'@id': '#sa'}, {'@id': '#sa', name: 'SAU'});
  assert.equal(sau.products[0].offers[0].shipping.amountHalalas, null);
  const urlOnly = shipped({'@id': 'https://schema.org/SA'});
  assert.equal(urlOnly.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(urlOnly.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(urlOnly.warnings.includes('ambiguous-structured-data'), false);
  const missing = shipped({'@id': '#missing'});
  assert.equal(missing.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(missing.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
  const destinationOnly = extractProducts(page({'@graph': [
    product({offers: {
      price: '250.50', priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
      shippingDetails: {shippingDestination: {'@id': '#dest'}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded: true}},
    }}),
    {'@id': '#dest', addressCountry: 'SA'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(destinationOnly.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(destinationOnly.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(destinationOnly.products[0].offers[0].shipping.destination, 'SA');
});

test('a JSON-LD shipping details reference keeps the declared rate', () => {
  const shipped = (shippingDetails: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [
    product({offers: {
      price: '250.50', priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
      shippingDetails,
    }}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const linked = shipped({'@id': '#ship'}, {'@id': '#ship', shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: '٢٠', currency: 'SAR', valueAddedTaxIncluded: true}});
  assert.equal(linked.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(linked.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(linked.products[0].offers[0].shipping.destination, 'SA');
  const listed = shipped([{'@id': '#ship'}], {'@id': '#ship', shippingDestination: {addressCountry: 'sa'}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded: true}});
  assert.equal(listed.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(listed.products[0].offers[0].shipping.destination, 'SA');
  const chained = shipped({'@id': '#ship'}, {
    '@id': '#ship',
    shippingDestination: {addressCountry: {'@id': '#sa'}},
    shippingRate: {'@id': '#rate'},
  }, {'@id': '#sa', name: 'SA'}, {'@id': '#rate', value: '20', currency: {'@id': '#cur'}, valueAddedTaxIncluded: true}, {'@id': '#cur', name: 'sar'});
  assert.equal(chained.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(chained.products[0].offers[0].shipping.destination, 'SA');
  const other = shipped({'@id': '#ship'}, {'@id': '#ship', shippingDestination: {addressCountry: 'AE'}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded: true}});
  assert.equal(other.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(other.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(other.warnings.includes('ambiguous-structured-data'), false);
  const otherCurrency = shipped({'@id': '#ship'}, {'@id': '#ship', shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: '20', currency: 'AED', valueAddedTaxIncluded: true}});
  assert.equal(otherCurrency.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(otherCurrency.products[0].offers[0].shipping.amountHalalas, null);
  const conflict = shipped({'@id': '#ship'}, {'@id': '#ship', shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded: true}}, {'@id': '#ship', shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: '30', currency: 'SAR', valueAddedTaxIncluded: true}});
  assert.equal(conflict.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(conflict.products[0].offers[0].shipping.amountHalalas, null);
  assert.ok(conflict.warnings.includes('ambiguous-structured-data'));
  const localConflict = shipped({'@id': '#ship', shippingRate: {value: '1', currency: 'SAR', valueAddedTaxIncluded: true}}, {'@id': '#ship', shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded: true}});
  assert.equal(localConflict.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(localConflict.products[0].offers[0].shipping.amountHalalas, null);
  assert.ok(localConflict.warnings.includes('ambiguous-structured-data'));
  const twoDetails = shipped([{'@id': '#a'}, {'@id': '#b'}], {'@id': '#a', shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded: true}}, {'@id': '#b', shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: '30', currency: 'SAR', valueAddedTaxIncluded: true}});
  assert.equal(twoDetails.products[0].offers[0].shipping.amountHalalas, null);
  const unit = shipped({'@id': '#ship'}, {'@id': '#ship', shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: {value: '20'}, currency: 'SAR', valueAddedTaxIncluded: true}});
  assert.equal(unit.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(unit.products[0].offers[0].shipping.amountHalalas, null);
  const bareValue = shipped({'@id': '#ship'}, {'@id': '#ship', shippingDestination: {addressCountry: {value: 'SA'}}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded: true}});
  assert.equal(bareValue.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(bareValue.warnings.includes('ambiguous-structured-data'), false);
  const destinationNode = shipped({shippingDestination: {'@id': '#dest'}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded: true}}, {'@id': '#dest', addressCountry: 'SA'});
  assert.equal(destinationNode.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(destinationNode.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(destinationNode.products[0].offers[0].shipping.destination, 'SA');
  const missing = shipped({'@id': '#missing'});
  assert.equal(missing.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(missing.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
});

test('a JSON-LD shipping destination node keeps the declared rate', () => {
  const shipped = (shippingDetails: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [
    product({offers: {
      price: '250.50', priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
      shippingDetails,
    }}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const rate = {value: '20', currency: 'SAR', valueAddedTaxIncluded: true};
  const linked = shipped({shippingDestination: {'@id': '#dest'}, shippingRate: rate}, {'@id': '#dest', addressCountry: 'SA'});
  assert.equal(linked.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(linked.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(linked.products[0].offers[0].shipping.destination, 'SA');
  const valued = shipped({shippingDestination: {'@id': '#dest'}, shippingRate: rate}, {'@id': '#dest', addressCountry: {'@value': 'sa'}});
  assert.equal(valued.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(valued.products[0].offers[0].shipping.destination, 'SA');
  const throughDetails = shipped({'@id': '#ship'}, {'@id': '#ship', shippingDestination: {'@id': '#dest'}, shippingRate: rate}, {'@id': '#dest', addressCountry: 'SA'});
  assert.equal(throughDetails.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(throughDetails.products[0].offers[0].shipping.destination, 'SA');
  const chained = shipped({shippingDestination: {'@id': '#dest'}, shippingRate: rate}, {'@id': '#dest', addressCountry: {'@id': '#sa'}}, {'@id': '#sa', name: 'SA'});
  assert.equal(chained.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(chained.products[0].offers[0].shipping.destination, 'SA');
  const localCountry = shipped({shippingDestination: {'@id': '#dest', addressCountry: 'SA'}, shippingRate: rate}, {'@id': '#dest', addressCountry: 'AE'});
  assert.equal(localCountry.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(localCountry.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(localCountry.products[0].offers[0].shipping.destination, undefined);
  assert.ok(localCountry.warnings.includes('ambiguous-structured-data'));
  const nodeCountry = shipped({shippingDestination: {'@id': '#dest', addressCountry: 'AE'}, shippingRate: rate}, {'@id': '#dest', addressCountry: 'SA'});
  assert.equal(nodeCountry.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(nodeCountry.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(nodeCountry.products[0].offers[0].shipping.destination, undefined);
  assert.ok(nodeCountry.warnings.includes('ambiguous-structured-data'));
  const missing = shipped({shippingDestination: {'@id': '#missing'}, shippingRate: rate});
  assert.equal(missing.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(missing.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
  const bareValue = shipped({shippingDestination: {'@id': '#dest'}, shippingRate: rate}, {'@id': '#dest', addressCountry: {value: 'SA'}});
  assert.equal(bareValue.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(bareValue.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(bareValue.warnings.includes('ambiguous-structured-data'), false);
  const countryName = shipped({shippingDestination: {'@id': '#dest'}, shippingRate: rate}, {'@id': '#dest', addressCountry: 'Saudi Arabia'});
  assert.equal(countryName.products[0].offers[0].shipping.amountHalalas, null);
  const sau = shipped({shippingDestination: {'@id': '#dest'}, shippingRate: rate}, {'@id': '#dest', addressCountry: 'SAU'});
  assert.equal(sau.products[0].offers[0].shipping.amountHalalas, null);
  const listed = shipped({shippingDestination: [{'@id': '#dest'}], shippingRate: rate}, {'@id': '#dest', addressCountry: 'SA'});
  assert.equal(listed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(listed.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(listed.products[0].offers[0].shipping.destination, 'SA');
  const inlineListed = shipped({shippingDestination: [{'@type': 'DefinedRegion', addressCountry: 'SA'}], shippingRate: rate});
  assert.equal(inlineListed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(inlineListed.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(inlineListed.products[0].offers[0].shipping.destination, 'SA');
  const twoDestinations = shipped({shippingDestination: [{'@id': '#dest'}, {'@id': '#other'}], shippingRate: rate}, {'@id': '#dest', addressCountry: 'SA'}, {'@id': '#other', addressCountry: 'SA'});
  assert.equal(twoDestinations.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(twoDestinations.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(twoDestinations.warnings.includes('ambiguous-structured-data'), false);
  const countryList = shipped({shippingDestination: ['SA'], shippingRate: rate});
  assert.equal(countryList.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(countryList.products[0].offers[0].shipping.amountHalalas, null);
  assert.equal(countryList.warnings.includes('ambiguous-structured-data'), false);
  for (const extra of [{addressRegion: 'Riyadh'}, {addressLocality: 'Riyadh'}, {postalCode: '12345'}]) {
    const restricted = shipped({shippingDestination: {'@id': '#dest'}, shippingRate: rate}, {'@id': '#dest', addressCountry: 'SA', ...extra});
    assert.equal(restricted.products[0].offers[0].price.amountHalalas, 25050, JSON.stringify(extra));
    assert.equal(restricted.products[0].offers[0].shipping.amountHalalas, null, JSON.stringify(extra));
  }
});

test('a one-value availability list keeps the declared stock', () => {
  const stocked = (availability: unknown) => extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', availability}})), 'https://shop.sa/p', when);
  const listed = stocked(['https://schema.org/InStock']);
  assert.equal(listed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(listed.products[0].offers[0].availability, 'in-stock');
  assert.equal(stocked([{'@value': 'https://schema.org/OutOfStock'}]).products[0].offers[0].availability, 'out-of-stock');
  assert.equal(stocked(['https://schema.org/PreOrder']).products[0].offers[0].availability, 'preorder');
  assert.equal(stocked(['https://schema.org/InStock/']).products[0].offers[0].availability, 'in-stock');
  assert.equal(stocked([]).products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(stocked([]).products[0].offers[0].availability, 'unknown');
  assert.equal(stocked(['https://schema.org/InStock', 'https://schema.org/OutOfStock']).products[0].offers[0].availability, 'unknown');
  assert.equal(stocked([['https://schema.org/InStock']]).products[0].offers[0].availability, 'unknown');
  assert.equal(stocked([{'@id': 'https://schema.org/InStock', name: 'OutOfStock'}]).products[0].offers[0].availability, 'unknown');
  assert.equal(stocked(['متوفر']).products[0].offers[0].availability, 'unknown');
  assert.equal(stocked([{'@value': 'متوفر'}]).products[0].offers[0].availability, 'unknown');
});

test('a JSON-LD availability reference keeps the declared stock', () => {
  const stocked = (...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({offers: {price: '250.50', priceCurrency: 'SAR', availability: nodes[0]}}),
    ...nodes.slice(1),
  ]}), 'https://shop.sa/p', when);
  const linked = stocked({'@id': '#stock'}, {'@id': '#stock', '@value': 'https://schema.org/InStock'});
  assert.equal(linked.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(linked.products[0].offers[0].availability, 'in-stock');
  assert.equal(stocked({'@id': '#stock'}, {'@id': '#stock', name: 'OutOfStock'}).products[0].offers[0].availability, 'out-of-stock');
  assert.equal(stocked({'@id': '#stock'}, {'@id': '#stock', '@value': 'https://schema.org/PreOrder/'}).products[0].offers[0].availability, 'preorder');
  assert.equal(stocked([{'@id': '#stock'}], {'@id': '#stock', '@value': 'https://schema.org/InStock'}).products[0].offers[0].availability, 'in-stock');
  const word = stocked({'@id': '#stock'}, {'@id': '#stock', '@value': 'متوفر'});
  assert.equal(word.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(word.products[0].offers[0].availability, 'unknown');
  assert.equal(word.warnings.includes('ambiguous-structured-data'), false);
  const bare = stocked({'@id': '#stock'}, {'@id': '#stock', value: 'https://schema.org/InStock'});
  assert.equal(bare.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(bare.products[0].offers[0].availability, 'unknown');
  assert.equal(bare.warnings.includes('ambiguous-structured-data'), false);
  const disagree = stocked({'@id': '#stock', '@value': 'https://schema.org/OutOfStock'}, {'@id': '#stock', '@value': 'https://schema.org/InStock'});
  assert.equal(disagree.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(disagree.products[0].offers[0].availability, 'unknown');
  assert.ok(disagree.warnings.includes('ambiguous-structured-data'));
  const localName = stocked({'@id': '#stock', name: 'OutOfStock'}, {'@id': '#stock', '@value': 'https://schema.org/InStock'});
  assert.equal(localName.products[0].offers[0].availability, 'unknown');
  assert.equal(stocked({'@id': '#stock'}, {'@id': '#stock', '@value': 'https://schema.org/InStock', name: 'OutOfStock'}).products[0].offers[0].availability, 'unknown');
  assert.equal(stocked([{'@id': '#a'}, {'@id': '#b'}], {'@id': '#a', '@value': 'https://schema.org/InStock'}, {'@id': '#b', '@value': 'https://schema.org/OutOfStock'}).products[0].offers[0].availability, 'unknown');
  const missing = stocked({'@id': '#missing'});
  assert.equal(missing.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(missing.products[0].offers[0].availability, 'unknown');
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
});

test('a JSON-LD price reference keeps the declared price', () => {
  const linked = extractProducts(page({'@graph': [
    product({offers: {price: {'@id': '#amount'}, priceCurrency: 'SAR'}}),
    {'@id': '#amount', '@value': '٢٥٠٫٥٠'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(linked.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(linked.products[0].offers[0].price.currency, 'SAR');
  assert.equal(linked.warnings.includes('currency-unknown'), false);
  const agreed = extractProducts(page({'@graph': [
    product({offers: {price: {'@id': '#amount', '@value': '250.50'}, priceCurrency: 'SAR'}}),
    {'@id': '#amount', '@value': '250.50'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(agreed.products[0].offers[0].price.amountHalalas, 25050);
  const taxed = extractProducts(page({'@graph': [
    product({offers: {
      price: {'@id': '#amount'}, priceCurrency: 'SAR',
      priceSpecification: {price: {'@id': '#amount'}, priceCurrency: 'SAR', valueAddedTaxIncluded: true},
    }}),
    {'@id': '#amount', '@value': '250.50'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(taxed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(taxed.products[0].offers[0].price.vat, 'included');
  const specOnly = extractProducts(page({'@graph': [
    product({offers: {priceCurrency: 'SAR', priceSpecification: {
      '@type': 'UnitPriceSpecification', price: {'@id': '#amount'}, priceCurrency: 'SAR',
      valueAddedTaxIncluded: true, priceType: 'https://schema.org/SalePrice',
    }}}),
    {'@id': '#amount', '@value': '250.50'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(specOnly.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(specOnly.products[0].offers[0].price.vat, 'included');
  const listed = extractProducts(page({'@graph': [
    product({offers: {price: [{'@id': '#amount'}], priceCurrency: 'SAR'}}),
    {'@id': '#amount', '@value': '250.50'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(listed.products[0].offers[0].price.amountHalalas, 25050);
  const different = extractProducts(page({'@graph': [
    product({offers: {
      price: {'@id': '#current'}, priceCurrency: 'SAR',
      priceSpecification: {price: {'@id': '#list'}, priceCurrency: 'SAR', valueAddedTaxIncluded: true, priceType: {'@id': 'https://schema.org/ListPrice'}},
    }}),
    {'@id': '#current', '@value': '100'},
    {'@id': '#list', '@value': '200'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(different.products[0].offers[0].price.amountHalalas, 10000);
  assert.equal(different.products[0].offers[0].price.vat, 'unknown');
  const conflict = extractProducts(page({'@graph': [
    product({offers: {price: {'@id': '#amount'}, priceCurrency: 'SAR'}}),
    {'@id': '#amount', '@value': '250.50'},
    {'@id': '#amount', '@value': '1.00'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(conflict.products[0].offers[0].price.amountHalalas, null);
  assert.equal(conflict.products[0].offers[0].price.currency, 'SAR');
  assert.ok(conflict.warnings.includes('ambiguous-structured-data'));
  const localConflict = extractProducts(page({'@graph': [
    product({offers: {price: {'@id': '#amount', '@value': '1.00'}, priceCurrency: 'SAR'}}),
    {'@id': '#amount', '@value': '250.50'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(localConflict.products[0].offers[0].price.amountHalalas, null);
  assert.ok(localConflict.warnings.includes('ambiguous-structured-data'));
  const unit = extractProducts(page({'@graph': [
    product({offers: {price: {'@id': '#amount'}, priceCurrency: 'SAR'}}),
    {'@id': '#amount', value: '250.50'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(unit.products[0].offers[0].price.amountHalalas, null);
  const missing = extractProducts(page(product({offers: {price: {'@id': '#missing'}, priceCurrency: 'SAR'}})), 'https://shop.sa/p', when);
  assert.equal(missing.products[0].offers[0].price.amountHalalas, null);
  assert.equal(missing.products[0].offers[0].price.currency, 'SAR');
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
});

test('a language-tagged product name keeps the declared price', () => {
  const tagged = extractProducts(page(product({name: {'@value': 'عباية كريب', '@language': 'ar'}})), 'https://shop.sa/p', when);
  assert.equal(tagged.products.length, 1);
  assert.equal(tagged.products[0].title.ar, 'عباية كريب');
  assert.equal(tagged.products[0].title.en, 'عباية كريب');
  assert.equal(tagged.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(validateProduct(tagged.products[0]), true);
  const bilingual = extractProducts(page(product({name: [{'@value': 'عباية كريب', '@language': 'ar'}, {'@value': 'Crepe abaya', '@language': 'en'}]})), 'https://shop.sa/p', when);
  assert.equal(bilingual.products[0].title.ar, 'عباية كريب');
  assert.equal(bilingual.products[0].offers[0].price.amountHalalas, 25050);
  const nested = extractProducts(page(product({name: {name: 'عباية كريب'}})), 'https://shop.sa/p', when);
  assert.equal(nested.products[0].title.ar, 'عباية كريب');
  const strings = extractProducts(page(product({name: ['عباية كريب', 'Crepe abaya']})), 'https://shop.sa/p', when);
  assert.equal(strings.products[0].title.ar, 'عباية كريب');
  const markup = extractProducts(page(product({name: {'@value': '<b>عباية</b>'}})), 'https://shop.sa/p', when);
  assert.equal(markup.products[0].title.ar, 'عباية');
  for (const name of [{'@value': 'عباية', value: 'Other'}, {'@value': 'عباية', name: 'Other'}, {value: 'Only value'}, {'@value': 12}]) {
    const rejected = extractProducts(page(product({name})), 'https://shop.sa/p', when);
    assert.equal(rejected.products.length, 0);
    assert.ok(rejected.warnings.includes('no-supported-product-data'));
  }
});

test('a JSON-LD url value keeps the declared offer on the same store', () => {
  const tracked = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', url: {'@id': 'https://shop.sa/p?utm_source=x'}}})), 'https://shop.sa/p', when);
  assert.equal(tracked.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(tracked.products[0].offers[0].url, 'https://shop.sa/p');
  assert.equal(tracked.warnings.includes('unsafe-offer-url'), false);
  assert.equal(validateProduct(tracked.products[0]), true);
  const relative = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', url: {'@value': '/buy'}}})), 'https://shop.sa/p', when);
  assert.equal(relative.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(relative.products[0].offers[0].url, 'https://shop.sa/buy');
  const productLink = extractProducts(page(product({url: {'@id': 'https://shop.sa/p'}})), 'https://shop.sa/p', when);
  assert.equal(productLink.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(productLink.products[0].offers[0].url, 'https://shop.sa/p');
  assert.equal(productLink.warnings.includes('unsafe-product-url'), false);
  const photo = extractProducts(page(product({image: {'@type': 'ImageObject', contentUrl: {'@value': 'https://shop.sa/a.jpg'}}})), 'https://shop.sa/p', when);
  assert.equal(photo.products[0].imageUrl, 'https://shop.sa/a.jpg');
  assert.equal(photo.products[0].offers[0].price.amountHalalas, 25050);
  for (const url of [
    {'@id': 'javascript:alert(1)'},
    {'@value': 'https://user:secret@shop.sa/p'},
    {'@id': 'https://127.0.0.1/p'},
    {'@id': 'https://shop.example/p'},
    {'@id': 'https://shop.sa/p', '@value': 'https://shop.sa/buy'},
    ['https://shop.sa/p'],
  ]) {
    const rejected = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', url}})), 'https://shop.sa/p', when);
    assert.equal(rejected.products[0].offers.length, 0, JSON.stringify(url));
    assert.ok(rejected.warnings.includes('unsafe-offer-url'), JSON.stringify(url));
  }
  const otherStore = extractProducts(page(product({offers: {price: '250.50', priceCurrency: 'SAR', url: {'@id': 'https://another.sa/p'}}})), 'https://shop.sa/p', when);
  assert.equal(otherStore.products[0].offers.length, 0);
  assert.ok(otherStore.warnings.includes('cross-store-offer-unverified'));
  assert.equal(otherStore.warnings.includes('unsafe-offer-url'), false);
  const scriptProduct = extractProducts(page(product({url: {'@value': 'javascript:alert(1)'}})), 'https://shop.sa/p', when);
  assert.equal(scriptProduct.products[0].offers.length, 0);
  assert.ok(scriptProduct.warnings.includes('unsafe-product-url'));
});

test('a JSON-LD size or color value keeps two declared prices', () => {
  const varied = (offers: unknown[]) => extractProducts(page(product({offers})), 'https://shop.sa/p', when);
  const prices = (result: ReturnType<typeof extractProducts>) => result.products[0].offers.map((offer) => offer.price.amountHalalas);
  const pair = (field: 'size' | 'color', first: unknown, second: unknown) => varied([
    {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', [field]: first}},
    {'@type': 'Offer', price: '199.00', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', [field]: second}},
  ]);
  const typedSize = pair('size', {'@value': '56'}, {'@value': '58'});
  assert.deepEqual(prices(typedSize), [25050, 19900]);
  assert.deepEqual(typedSize.products[0].offers.map((offer) => offer.variant.size), ['56', '58']);
  assert.equal(typedSize.warnings.includes('ambiguous-offer-variants'), false);
  const typedColor = pair('color', {'@value': 'Black'}, {'@value': 'Navy'});
  assert.deepEqual(prices(typedColor), [25050, 19900]);
  assert.deepEqual(typedColor.products[0].offers.map((offer) => offer.variant.color), ['Black', 'Navy']);
  const namedColor = pair('color', {name: 'Black'}, {name: 'Navy'});
  assert.deepEqual(prices(namedColor), [25050, 19900]);
  assert.deepEqual(namedColor.products[0].offers.map((offer) => offer.variant.color), ['Black', 'Navy']);
  const listed = pair('size', ['56'], ['58']);
  assert.deepEqual(prices(listed), [25050, 19900]);
  assert.deepEqual(listed.products[0].offers.map((offer) => offer.variant.size), ['56', '58']);
  const graph = extractProducts(page({'@graph': [
    product({offers: [
      {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', size: {'@id': '#s56'}}},
      {'@type': 'Offer', price: '199.00', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', size: {'@id': '#s58'}}},
    ]}),
    {'@id': '#s56', '@value': '56'},
    {'@id': '#s58', '@value': '58'},
  ]}), 'https://shop.sa/p', when);
  assert.deepEqual(prices(graph), [25050, 19900]);
  assert.deepEqual(graph.products[0].offers.map((offer) => offer.variant.size), ['56', '58']);
  const plain = pair('size', '56', '58');
  assert.deepEqual(prices(plain), [25050, 19900]);
  const bare = pair('size', {value: '56'}, {value: '58'});
  assert.deepEqual(prices(bare), [null]);
  assert.equal(bare.products[0].offers[0].variant.size, undefined);
  assert.ok(bare.warnings.includes('ambiguous-offer-variants'));
  const both = varied([{'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', size: ['56', '58']}}]);
  assert.deepEqual(prices(both), [25050]);
  assert.equal(both.products[0].offers[0].variant.size, undefined);
  const disagree = extractProducts(page({'@graph': [
    product({offers: [
      {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', size: {'@id': '#size', '@value': '56'}}},
      {'@type': 'Offer', price: '199.00', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', size: {'@id': '#size', '@value': '58'}}},
    ]}),
    {'@id': '#size', '@value': '60'},
  ]}), 'https://shop.sa/p', when);
  assert.deepEqual(prices(disagree), [null]);
  assert.equal(disagree.products[0].offers[0].variant.size, undefined);
  assert.ok(disagree.warnings.includes('ambiguous-structured-data'));
  const missing = pair('size', {'@id': '#missing-a'}, {'@id': '#missing-b'});
  assert.deepEqual(prices(missing), [null]);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
});

test('a JSON-LD sku value keeps two declared prices', () => {
  const priced = (sku: unknown, price: string) => product({
    sku,
    offers: {'@type': 'Offer', price, priceCurrency: 'SAR', availability: 'https://schema.org/InStock'},
  });
  const pair = extractProducts(page({'@graph': [
    priced({'@value': 'A-1'}, '199.99'),
    priced({'@value': 'B-2'}, '249.00'),
  ]}), 'https://shop.sa/p', when);
  assert.equal(pair.products.length, 2);
  assert.deepEqual(pair.products.map((item) => item.offers[0].price.amountHalalas).sort((a, b) => (a ?? 0) - (b ?? 0)), [19999, 24900]);
  assert.deepEqual(pair.products.map((item) => item.offers[0].identity.merchantSku).sort(), ['A-1', 'B-2']);
  assert.equal(pair.warnings.includes('ambiguous-offer-variants'), false);

  const shared = extractProducts(page(product({
    sku: 'SHARED',
    offers: [
      {'@type': 'Offer', price: '199.99', priceCurrency: 'SAR', sku: {'@value': 'A-1'}},
      {'@type': 'Offer', price: '249.00', priceCurrency: 'SAR', sku: {'@value': 'B-2'}},
    ],
  })), 'https://shop.sa/p', when);
  assert.equal(shared.products.length, 1);
  assert.equal(shared.products[0].offers.length, 2);
  assert.deepEqual(shared.products[0].offers.map((offer) => offer.price.amountHalalas).sort((a, b) => (a ?? 0) - (b ?? 0)), [19999, 24900]);
  assert.deepEqual(shared.products[0].offers.map((offer) => offer.identity.merchantSku).sort(), ['A-1', 'B-2']);
  assert.equal(shared.warnings.includes('ambiguous-offer-variants'), false);

  const single = extractProducts(page(product({sku: {'@value': 'A-1'}})), 'https://shop.sa/p', when);
  assert.equal(single.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(single.products[0].offers[0].identity.merchantSku, 'A-1');
  const namedSku = extractProducts(page(product({sku: {name: 'A-1'}})), 'https://shop.sa/p', when);
  assert.equal(namedSku.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(namedSku.products[0].offers[0].identity.merchantSku, 'A-1');
  const graph = extractProducts(page({'@graph': [
    product({sku: {'@id': '#s'}}),
    {'@id': '#s', '@value': 'A-1'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(graph.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(graph.products[0].offers[0].identity.merchantSku, 'A-1');
  assert.equal(graph.warnings.includes('ambiguous-structured-data'), false);

  const disagree = extractProducts(page({'@graph': [
    product({sku: {'@id': '#s', '@value': 'محلي'}}),
    {'@id': '#s', '@value': 'A-1'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(disagree.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(disagree.products[0].offers[0].identity.merchantSku, undefined);
  assert.ok(disagree.warnings.includes('ambiguous-structured-data'));
  const bare = extractProducts(page(product({sku: {value: 'A-1'}})), 'https://shop.sa/p', when);
  assert.equal(bare.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(bare.products[0].offers[0].identity.merchantSku, undefined);
  const listed = extractProducts(page(product({sku: [{'@value': 'A-1'}]})), 'https://shop.sa/p', when);
  assert.equal(listed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(listed.products[0].offers[0].identity.merchantSku, undefined);
  const missing = extractProducts(page(product({sku: {'@id': '#missing'}})), 'https://shop.sa/p', when);
  assert.equal(missing.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(missing.products[0].offers[0].identity.merchantSku, undefined);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
});

test('a JSON-LD gtin value keeps two declared prices', () => {
  const source = 'https://shop.sa/p';
  const offered = (gtin13: unknown, price: string) => ({'@type': 'Offer', price, priceCurrency: 'SAR', itemOffered: {'@type': 'Product', gtin13}});
  const pair = extractProducts(page(product({offers: [
    offered({'@value': '4006381333931'}, '250.50'),
    offered({'@value': '4006381333948'}, '199.00'),
  ]})), source, when);
  assert.equal(pair.products.length, 1);
  assert.equal(pair.products[0].offers.length, 2);
  assert.deepEqual(pair.products[0].offers.map((offer) => offer.price.amountHalalas), [25050, 19900]);
  assert.deepEqual(pair.products[0].offers.map((offer) => offer.identity.gtin), ['04006381333931', '04006381333948']);
  assert.equal(pair.warnings.includes('ambiguous-offer-variants'), false);
  const plain = extractProducts(page(product({offers: [
    offered('4006381333931', '250.50'),
    offered('4006381333948', '199.00'),
  ]})), source, when);
  assert.deepEqual(plain.products[0].offers.map((offer) => offer.identity.gtin), ['04006381333931', '04006381333948']);
  const single = extractProducts(page(product({gtin13: {'@value': '4006381333931'}})), source, when);
  assert.equal(single.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(single.products[0].offers[0].identity.gtin, '04006381333931');
  const named = extractProducts(page(product({gtin13: {name: '4006381333931'}})), source, when);
  assert.equal(named.products[0].offers[0].identity.gtin, '04006381333931');
  const arabic = extractProducts(page(product({gtin13: {'@value': '٤٠٠٦٣٨١٣٣٣٩٣١'}})), source, when);
  assert.equal(arabic.products[0].offers[0].identity.gtin, '04006381333931');
  const graph = extractProducts(page({'@graph': [
    product({gtin13: {'@id': '#g'}}),
    {'@id': '#g', '@value': '4006381333931'},
  ]}), source, when);
  assert.equal(graph.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(graph.products[0].offers[0].identity.gtin, '04006381333931');
  assert.equal(graph.warnings.includes('ambiguous-structured-data'), false);
  const disagree = extractProducts(page({'@graph': [
    product({gtin13: {'@id': '#g', '@value': '4006381333931'}}),
    {'@id': '#g', '@value': '4006381333948'},
  ]}), source, when);
  assert.equal(disagree.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(disagree.products[0].offers[0].identity.gtin, undefined);
  assert.ok(disagree.warnings.includes('ambiguous-structured-data'));
  const bare = extractProducts(page(product({gtin13: {value: '4006381333931'}})), source, when);
  assert.equal(bare.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(bare.products[0].offers[0].identity.gtin, undefined);
  const listed = extractProducts(page(product({gtin13: [{'@value': '4006381333931'}]})), source, when);
  assert.equal(listed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(listed.products[0].offers[0].identity.gtin, undefined);
  const invalid = extractProducts(page(product({gtin13: {'@value': '4006381333932'}})), source, when);
  assert.equal(invalid.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(invalid.products[0].offers[0].identity.gtin, undefined);
  const missing = extractProducts(page(product({gtin13: {'@id': '#missing'}})), source, when);
  assert.equal(missing.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(missing.products[0].offers[0].identity.gtin, undefined);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
});

test('a trailing type or another entity spelling cannot become the product brand', () => {
  const source = 'https://shop.sa/p';
  const baseline = extractProducts(page(product()), source, when).products[0];
  const branded = (brand: unknown, ...nodes: unknown[]) => {
    const result = extractProducts(page({'@context': {schema: 'https://schema.org/'}, '@graph': [product({brand}), ...nodes]}), source, when);
    return result.products.find(item => item.id === baseline.id)!;
  };
  for (const type of ['http://schema.org/Person/', ' https://schema.org/Person/ ', 'ProductModel', 'IndividualProduct', 'Vehicle', 'OfferCatalog', 'WebPage', 'schema:Person']) {
    const item = branded({'@id': source + '#entity'}, {'@id': '#entity', '@type': type, name: 'Unrelated node name'});
    assert.equal(item.brand, undefined, JSON.stringify(type));
    assert.equal(item.offers[0].identity.brand, undefined, JSON.stringify(type));
    assert.equal(item.offers[0].price.amountHalalas, 25050, JSON.stringify(type));
  }
  for (const type of ['Brand', 'Organization', 'ClothingStore', 'schema:Brand', 'schema:Organization', 'schema:ClothingStore']) {
    const item = branded({'@id': '#brand'}, {'@id': source + '#brand', '@type': type, name: 'نولايا'});
    assert.equal(item.brand, 'نولايا', type);
    assert.equal(item.offers[0].identity.brand, 'نولايا', type);
    assert.equal(item.offers[0].price.amountHalalas, 25050, type);
  }
});

test('a JSON-LD mpn value keeps two declared prices', () => {
  const source = 'https://shop.sa/p';
  const offered = (mpn: unknown, price: string) => ({'@type': 'Offer', price, priceCurrency: 'SAR', itemOffered: {'@type': 'Product', mpn}});
  const pair = extractProducts(page(product({offers: [
    offered({'@value': 'MODEL-250'}, '250.50'),
    offered({'@value': 'MODEL-199'}, '199.00'),
  ]})), source, when);
  assert.equal(pair.products.length, 1);
  assert.equal(pair.products[0].offers.length, 2);
  assert.deepEqual(pair.products[0].offers.map((offer) => offer.price.amountHalalas), [25050, 19900]);
  assert.deepEqual(pair.products[0].offers.map((offer) => offer.identity.mpn), ['MODEL-250', 'MODEL-199']);
  assert.equal(pair.warnings.includes('ambiguous-offer-variants'), false);
  const plain = extractProducts(page(product({offers: [
    offered('MODEL-250', '250.50'),
    offered('MODEL-199', '199.00'),
  ]})), source, when);
  assert.deepEqual(plain.products[0].offers.map((offer) => offer.identity.mpn), ['MODEL-250', 'MODEL-199']);
  const single = extractProducts(page(product({mpn: {'@value': 'MODEL-250'}})), source, when);
  assert.equal(single.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(single.products[0].offers[0].identity.mpn, 'MODEL-250');
  const named = extractProducts(page(product({mpn: {name: 'MODEL-250'}})), source, when);
  assert.equal(named.products[0].offers[0].identity.mpn, 'MODEL-250');
  const graph = extractProducts(page({'@graph': [
    product({mpn: {'@id': '#m'}}),
    {'@id': '#m', '@value': 'MODEL-250'},
  ]}), source, when);
  assert.equal(graph.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(graph.products[0].offers[0].identity.mpn, 'MODEL-250');
  assert.equal(graph.warnings.includes('ambiguous-structured-data'), false);
  const disagree = extractProducts(page({'@graph': [
    product({mpn: {'@id': '#m', '@value': 'MODEL-250'}}),
    {'@id': '#m', '@value': 'MODEL-199'},
  ]}), source, when);
  assert.equal(disagree.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(disagree.products[0].offers[0].identity.mpn, undefined);
  assert.ok(disagree.warnings.includes('ambiguous-structured-data'));
  const bare = extractProducts(page(product({mpn: {value: 'MODEL-250'}})), source, when);
  assert.equal(bare.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(bare.products[0].offers[0].identity.mpn, undefined);
  const listed = extractProducts(page(product({mpn: [{'@value': 'MODEL-250'}]})), source, when);
  assert.equal(listed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(listed.products[0].offers[0].identity.mpn, undefined);
  const missing = extractProducts(page(product({mpn: {'@id': '#missing'}})), source, when);
  assert.equal(missing.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(missing.products[0].offers[0].identity.mpn, undefined);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
});

test('a JSON-LD color, fabric, or category value stays on the product', () => {
  const source = 'https://shop.sa/p';
  const shown = extractProducts(page({'@graph': [
    product({color: {'@value': 'أسود'}, material: {name: 'قطن'}, category: {'@id': '#cat'}}),
    {'@id': '#cat', name: 'عباية'},
  ]}), source, when);
  assert.equal(shown.products[0].color, 'أسود');
  assert.equal(shown.products[0].fabric, 'قطن');
  assert.equal(shown.products[0].category, 'عباية');
  assert.equal(shown.products[0].offers[0].variant.color, 'أسود');
  assert.equal(shown.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(shown.warnings.includes('ambiguous-structured-data'), false);
  const plain = extractProducts(page(product({color: 'أسود', material: 'قطن', category: 'عباية'})), source, when);
  assert.equal(plain.products[0].color, 'أسود');
  assert.equal(plain.products[0].fabric, 'قطن');
  assert.equal(plain.products[0].category, 'عباية');
  const listed = extractProducts(page(product({color: [{'@value': 'أسود'}], material: ['قطن'], category: ['عباية']})), source, when);
  assert.equal(listed.products[0].color, 'أسود');
  assert.equal(listed.products[0].fabric, 'قطن');
  assert.equal(listed.products[0].category, 'عباية');
  assert.equal(listed.products[0].offers[0].price.amountHalalas, 25050);
  const hidden = extractProducts(page(product({color: ['أسود', 'كحلي'], material: {value: 'قطن'}, category: {'@id': '#missing'}})), source, when);
  assert.equal(hidden.products[0].color, undefined);
  assert.equal(hidden.products[0].fabric, undefined);
  assert.equal(hidden.products[0].category, undefined);
  assert.equal(hidden.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(hidden.warnings.includes('ambiguous-structured-data'), false);
  const disagree = extractProducts(page({'@graph': [
    product({category: {'@id': '#cat', name: 'عباية'}}),
    {'@id': '#cat', name: 'فستان'},
  ]}), source, when);
  assert.equal(disagree.products[0].category, undefined);
  assert.equal(disagree.products[0].offers[0].price.amountHalalas, 25050);
  assert.ok(disagree.warnings.includes('ambiguous-structured-data'));
});

test('a one-value price specification keeps the declared price', () => {
  const specified = (priceSpecification: unknown) => extractProducts(page(product({offers: {
    '@type': 'Offer', priceCurrency: 'SAR', priceSpecification,
  }})), 'https://shop.sa/p', when);
  const spec = {'@type': 'UnitPriceSpecification', price: '250.50', priceCurrency: 'SAR', valueAddedTaxIncluded: true};
  const listed = specified([spec]);
  assert.equal(listed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(listed.products[0].offers[0].price.currency, 'SAR');
  assert.equal(listed.products[0].offers[0].price.vat, 'included');
  const alongside = extractProducts(page(product({offers: {
    '@type': 'Offer', price: '250.50', priceCurrency: 'SAR', priceSpecification: [spec],
  }})), 'https://shop.sa/p', when);
  assert.equal(alongside.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(alongside.products[0].offers[0].price.vat, 'included');
  const linked = extractProducts(page({'@graph': [
    product({offers: {'@type': 'Offer', priceCurrency: 'SAR', priceSpecification: [{'@id': '#spec'}]}}),
    {'@id': '#spec', ...spec},
  ]}), 'https://shop.sa/p', when);
  assert.equal(linked.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(linked.products[0].offers[0].price.vat, 'included');
  assert.equal(linked.warnings.includes('ambiguous-structured-data'), false);
  const two = specified([spec, {...spec, price: '199.00'}]);
  assert.equal(two.products[0].offers[0].price.amountHalalas, null);
  assert.equal(two.products[0].offers[0].price.currency, 'SAR');
  const nested = specified([[spec]]);
  assert.equal(nested.products[0].offers[0].price.amountHalalas, null);
  const listPrice = specified([{'@type': 'UnitPriceSpecification', price: '250.50', priceCurrency: 'SAR', priceType: 'https://schema.org/ListPrice', valueAddedTaxIncluded: true}]);
  assert.equal(listPrice.products[0].offers[0].price.amountHalalas, null);
  assert.ok(listPrice.warnings.includes('conditional-price-unverified'));
});

test('a one-value brand list keeps the declared brand', () => {
  const branded = (brand: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({brand, offers: {price: '250.50', priceCurrency: 'SAR'}}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const named = branded([{name: 'نولايا'}]);
  assert.equal(named.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(named.products[0].brand, 'نولايا');
  assert.equal(named.products[0].offers[0].identity.brand, 'نولايا');
  assert.equal(branded(['نولايا']).products[0].brand, 'نولايا');
  assert.equal(branded([{'@value': 'نولايا'}]).products[0].brand, 'نولايا');
  const linked = branded([{'@id': '#brand'}], {'@id': '#brand', '@type': 'Brand', name: 'نولايا'});
  assert.equal(linked.products[0].brand, 'نولايا');
  assert.equal(linked.products[0].offers[0].identity.brand, 'نولايا');
  assert.equal(linked.warnings.includes('ambiguous-structured-data'), false);
  const two = branded([{name: 'نولايا'}, {name: 'أخرى'}]);
  assert.equal(two.products[0].brand, undefined);
  assert.equal(two.products[0].offers[0].price.amountHalalas, 25050);
  const nested = branded([[{name: 'نولايا'}]]);
  assert.equal(nested.products[0].brand, undefined);
  const person = branded([{'@type': 'Person', name: 'نولايا'}]);
  assert.equal(person.products[0].brand, undefined);
  assert.equal(person.products[0].offers[0].price.amountHalalas, 25050);
  const bare = branded([{value: 'نولايا'}]);
  assert.equal(bare.products[0].brand, undefined);
  const missing = branded([{'@id': '#missing'}]);
  assert.equal(missing.products[0].brand, undefined);
  assert.equal(missing.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
  const disagree = branded([{'@id': '#brand', name: 'محلي'}], {'@id': '#brand', name: 'نولايا'});
  assert.equal(disagree.products[0].brand, undefined);
  assert.equal(disagree.products[0].offers[0].identity.brand, undefined);
  assert.ok(disagree.warnings.includes('ambiguous-structured-data'));
  assert.equal(disagree.products[0].offers[0].price.amountHalalas, 25050);
});

test('a foreign person type does not erase the declared brand', () => {
  const branded = (brand: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({brand, offers: {price: '250.50', priceCurrency: 'SAR'}}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const foreign = branded({'@type': 'https://example.com/ns/Person', name: 'نولايا'});
  assert.equal(foreign.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(foreign.products[0].brand, 'نولايا');
  assert.equal(foreign.products[0].offers[0].identity.brand, 'نولايا');
  const linked = branded({'@id': '#brand'}, {'@id': '#brand', '@type': 'https://example.com/ns/Person', name: 'نولايا'});
  assert.equal(linked.products[0].brand, 'نولايا');
  assert.equal(linked.warnings.includes('ambiguous-structured-data'), false);
  const unbound = branded({'@context': {schema: null}, '@type': 'schema:Person', name: 'نولايا'});
  assert.equal(unbound.products[0].brand, 'نولايا');
  assert.equal(unbound.products[0].offers[0].identity.brand, 'نولايا');
  const inherited = extractProducts(page({
    '@context': {schema: 'https://schema.org/'},
    '@graph': [product({
      brand: {'@context': {schema: null}, '@type': 'schema:Person', name: 'نولايا'},
      offers: {price: '250.50', priceCurrency: 'SAR'},
    })],
  }), 'https://shop.sa/p', when);
  assert.equal(inherited.products[0].brand, 'نولايا');
  assert.equal(inherited.products[0].offers[0].price.amountHalalas, 25050);
  const retargeted = branded({'@context': {schema: 'https://example.com/ns/'}, '@type': 'schema:Person', name: 'نولايا'});
  assert.equal(retargeted.products[0].brand, 'نولايا');
  const schemaPerson = branded({'@type': 'https://schema.org/Person', name: 'نولايا'});
  assert.equal(schemaPerson.products[0].brand, undefined);
  assert.equal(schemaPerson.products[0].offers[0].price.amountHalalas, 25050);
  const undeclared = branded({'@type': 'schema:Person', name: 'نولايا'});
  assert.equal(undeclared.products[0].brand, 'نولايا', 'The current contract never invents an undeclared schema prefix.');
  const compact = branded({'@context': {schema: 'https://schema.org/'}, '@type': 'schema:Person', name: 'نولايا'});
  assert.equal(compact.products[0].brand, undefined);
  assert.equal(compact.products[0].offers[0].price.amountHalalas, 25050);
});

test('a one-value price date keeps a current declared price', () => {
  const priced = (offers: unknown) => extractProducts(page(product({offers})), 'https://shop.sa/p', when);
  const listed = priced({price: '250.50', priceCurrency: 'SAR', priceValidUntil: ['2026-12-31']});
  assert.equal(listed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(listed.products[0].offers[0].price.validUntil, '2026-12-31');
  assert.equal(listed.warnings.includes('price-expiry-invalid'), false);
  const typed = priced({price: '250.50', priceCurrency: 'SAR', priceValidUntil: [{'@value': '2026-12-31'}]});
  assert.equal(typed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(typed.products[0].offers[0].price.validUntil, '2026-12-31');
  const arabic = priced({price: '250.50', priceCurrency: 'SAR', priceValidUntil: ['٢٠٢٦-١٢-٣١']});
  assert.equal(arabic.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(arabic.products[0].offers[0].price.validUntil, '2026-12-31');
  const from = priced({price: '250.50', priceCurrency: 'SAR', validFrom: ['2026-11-01'], priceValidUntil: '2026-12-31'});
  assert.equal(from.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(from.products[0].offers[0].price.validUntil, '2026-12-31');
  const through = priced({price: '250.50', priceCurrency: 'SAR', priceSpecification: {'@type': 'UnitPriceSpecification', price: '250.50', priceCurrency: 'SAR', validThrough: ['2026-12-31']}});
  assert.equal(through.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(through.products[0].offers[0].price.validUntil, '2026-12-31');
  const two = priced({price: '250.50', priceCurrency: 'SAR', priceValidUntil: ['2026-12-31', '2026-11-01']});
  assert.equal(two.products[0].offers[0].price.amountHalalas, null);
  assert.ok(two.warnings.includes('price-expiry-invalid'));
  const nested = priced({price: '250.50', priceCurrency: 'SAR', priceValidUntil: [['2026-12-31']]});
  assert.equal(nested.products[0].offers[0].price.amountHalalas, null);
  assert.ok(nested.warnings.includes('price-expiry-invalid'));
  const empty = priced({price: '250.50', priceCurrency: 'SAR', priceValidUntil: []});
  assert.equal(empty.products[0].offers[0].price.amountHalalas, null);
  assert.ok(empty.warnings.includes('price-expiry-invalid'));
  const number = priced({price: '250.50', priceCurrency: 'SAR', priceValidUntil: [20261231]});
  assert.equal(number.products[0].offers[0].price.amountHalalas, null);
  assert.ok(number.warnings.includes('price-expiry-invalid'));
});

test('a JSON-LD price date node keeps a current declared price', () => {
  const dated = (offers: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({offers}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const linked = dated({price: '250.50', priceCurrency: 'SAR', priceValidUntil: {'@id': '#until'}}, {'@id': '#until', '@value': '2026-12-31'});
  assert.equal(linked.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(linked.products[0].offers[0].price.validUntil, '2026-12-31');
  assert.equal(linked.warnings.includes('ambiguous-structured-data'), false);
  assert.equal(linked.warnings.includes('price-expiry-invalid'), false);
  const typed = dated(
    {price: '250.50', priceCurrency: 'SAR', priceValidUntil: {'@id': '#until'}},
    {'@id': '#until', '@type': 'http://www.w3.org/2001/XMLSchema#date', '@value': '2026-12-31'},
  );
  assert.equal(typed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(typed.products[0].offers[0].price.validUntil, '2026-12-31');
  const arabic = dated({price: '250.50', priceCurrency: 'SAR', priceValidUntil: {'@id': '#until'}}, {'@id': '#until', '@value': '٢٠٢٦-١٢-٣١'});
  assert.equal(arabic.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(arabic.products[0].offers[0].price.validUntil, '2026-12-31');
  const listed = dated({price: '250.50', priceCurrency: 'SAR', priceValidUntil: [{'@id': '#until'}]}, {'@id': '#until', '@value': '2026-12-31'});
  assert.equal(listed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(listed.products[0].offers[0].price.validUntil, '2026-12-31');
  const from = dated(
    {price: '250.50', priceCurrency: 'SAR', validFrom: {'@id': '#from'}, priceValidUntil: '2026-12-31'},
    {'@id': '#from', '@value': '2026-11-01'},
  );
  assert.equal(from.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(from.products[0].offers[0].price.validUntil, '2026-12-31');
  const through = dated({
    price: '250.50', priceCurrency: 'SAR',
    priceSpecification: {'@type': 'UnitPriceSpecification', price: '250.50', priceCurrency: 'SAR', validThrough: {'@id': '#until'}},
  }, {'@id': '#until', '@value': '2026-12-31'});
  assert.equal(through.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(through.products[0].offers[0].price.validUntil, '2026-12-31');
  const expired = dated({price: '250.50', priceCurrency: 'SAR', priceValidUntil: {'@id': '#until'}}, {'@id': '#until', '@value': '2026-10-10'});
  assert.equal(expired.products[0].offers[0].price.amountHalalas, null);
  assert.equal(expired.products[0].offers[0].price.validUntil, '2026-10-10');
  assert.ok(expired.warnings.includes('price-expired'));
  const missing = dated({price: '250.50', priceCurrency: 'SAR', priceValidUntil: {'@id': '#missing'}});
  assert.equal(missing.products[0].offers[0].price.amountHalalas, null);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
  assert.ok(missing.warnings.includes('price-expiry-invalid'));
  const conflict = dated(
    {price: '250.50', priceCurrency: 'SAR', priceValidUntil: {'@id': '#until'}},
    {'@id': '#until', '@value': '2026-12-31'},
    {'@id': '#until', '@value': '2026-11-01'},
  );
  assert.equal(conflict.products[0].offers[0].price.amountHalalas, null);
  assert.ok(conflict.warnings.includes('ambiguous-structured-data'));
  const disagree = dated({price: '250.50', priceCurrency: 'SAR', priceValidUntil: {'@id': '#until'}}, {'@id': '#until', '@value': '2026-12-31', value: '2026-01-01'});
  assert.equal(disagree.products[0].offers[0].price.amountHalalas, null);
  assert.ok(disagree.warnings.includes('price-expiry-invalid'));
});

test('a one-value image address keeps the declared photo', () => {
  const source = 'https://shop.sa/p';
  const pictured = (image: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({image, offers: {price: '250.50', priceCurrency: 'SAR'}}),
    ...nodes,
  ]}), source, when);
  const kept = (image: unknown, ...nodes: unknown[]) => {
    const result = pictured(image, ...nodes);
    assert.equal(result.products[0].offers[0].price.amountHalalas, 25050);
    assert.equal(result.products[0].imageUrl, 'https://shop.sa/a.jpg');
    assert.deepEqual(result.products[0].imageUrls, ['https://shop.sa/a.jpg']);
    return result;
  };
  kept({'@type': 'ImageObject', contentUrl: ['https://shop.sa/a.jpg']});
  kept({'@type': 'ImageObject', contentUrl: [{'@value': 'https://shop.sa/a.jpg'}]});
  kept({'@type': 'ImageObject', url: ['https://shop.sa/a.jpg']});
  kept({'@value': ['https://shop.sa/a.jpg']});
  kept({'@type': 'ImageObject', contentUrl: {'@id': '#photo'}}, {'@id': '#photo', '@value': 'https://shop.sa/a.jpg'});
  kept({'@type': 'ImageObject', contentUrl: [{'@id': '#photo'}]}, {'@id': '#photo', '@value': 'https://shop.sa/a.jpg'});
  kept({'@type': 'ImageObject', contentUrl: {'@id': '#photo'}}, {'@id': '#photo', contentUrl: 'https://shop.sa/a.jpg'});
  const omitted = (image: unknown, ...nodes: unknown[]) => {
    const result = pictured(image, ...nodes);
    assert.equal(result.products[0].offers[0].price.amountHalalas, 25050);
    assert.equal(result.products[0].imageUrl, undefined);
    assert.equal(result.products[0].imageUrls, undefined);
    assert.notEqual(result.products[0].imageUrl, source);
    return result;
  };
  omitted({'@type': 'ImageObject', contentUrl: ['https://shop.sa/a.jpg', 'https://shop.sa/b.jpg']});
  omitted({'@type': 'ImageObject', contentUrl: [['https://shop.sa/a.jpg']]});
  omitted({'@type': 'ImageObject', contentUrl: []});
  omitted({'@type': 'ImageObject', contentUrl: [1]});
  omitted({'@type': 'ImageObject', contentUrl: {value: 'https://shop.sa/a.jpg'}});
  omitted({'@type': 'ImageObject', contentUrl: {'@id': '#missing'}});
  assert.equal(omitted({'@type': 'ImageObject', contentUrl: {'@id': '#missing'}}).warnings.includes('ambiguous-structured-data'), false);
  omitted({'@type': 'ImageObject', contentUrl: 'https://shop.sa/p#missing'});
  omitted({'@type': 'ImageObject', contentUrl: '/p#missing'});
  omitted({'@type': 'ImageObject', contentUrl: {'@id': 'https://shop.sa/p#missing'}});
  omitted({'@type': 'ImageObject', contentUrl: ['https://shop.example/a.jpg']});
  omitted({'@type': 'ImageObject', contentUrl: ['javascript:alert(1)']});
  omitted({'@type': 'ImageObject', contentUrl: {'@id': 'https://shop.sa/a.jpg', '@value': 'https://shop.sa/b.jpg'}});
  omitted({'@type': 'ImageObject', contentUrl: {'@id': '#photo'}}, {'@id': '#photo', '@value': 'https://shop.sa/a.jpg', value: 'https://shop.sa/b.jpg'});
  omitted({'@type': 'ImageObject', contentUrl: {'@id': '#photo'}}, {'@id': '#photo', contentUrl: {'@id': '#deeper', '@value': 'https://shop.sa/a.jpg'}});
});

test('a one-value offered item keeps the declared price', () => {
  const source = 'https://shop.sa/p';
  const offered = (itemOffered: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({offers: {price: '250.50', priceCurrency: 'SAR', itemOffered}}),
    ...nodes,
  ]}), source, when);
  const kept = (itemOffered: unknown, ...nodes: unknown[]) => {
    const result = offered(itemOffered, ...nodes);
    assert.equal(result.products.length, 1);
    assert.equal(result.products[0].offers.length, 1);
    assert.equal(result.products[0].offers[0].price.amountHalalas, 25050);
    assert.deepEqual(result.products[0].offers[0].variant, {size: '54', color: 'sage'});
    assert.equal(result.products[0].offers[0].identity.merchantSku, 'SAGE-54');
    assert.equal(result.warnings.includes('unresolved-offer-item'), false);
    return result;
  };
  kept([{'@type': 'Product', size: '54', color: 'sage', sku: 'SAGE-54'}]);
  kept([{'@id': '#item'}], {'@id': '#item', size: '54', color: 'sage', sku: 'SAGE-54'});
  const dropped = (itemOffered: unknown, ...nodes: unknown[]) => {
    const result = offered(itemOffered, ...nodes);
    assert.equal(result.products.length, 1);
    assert.equal(result.products[0].offers.length, 0);
    assert.ok(result.warnings.includes('unresolved-offer-item'));
    return result;
  };
  dropped([
    {'@type': 'Product', size: '54', color: 'sage', sku: 'SAGE-54'},
    {'@type': 'Product', size: '58', color: 'black', sku: 'BLACK-58'},
  ]);
  dropped([[{'@type': 'Product', size: '54', color: 'sage', sku: 'SAGE-54'}]]);
  dropped([]);
  dropped([1]);
  dropped(['https://shop.sa/variant']);
  dropped(null);
  dropped('https://shop.sa/variant');
  dropped([{'@id': '#missing'}]);
  assert.equal(dropped([{'@id': '#missing'}]).warnings.includes('ambiguous-structured-data'), false);
  dropped([{'@id': '#item'}], {'@id': '#item', size: '54', sku: 'SAGE-54'}, {'@id': '#item', size: '58', sku: 'BLACK-58'});
  assert.ok(dropped([{'@id': '#item'}], {'@id': '#item', size: '54', sku: 'SAGE-54'}, {'@id': '#item', size: '58', sku: 'BLACK-58'}).warnings.includes('ambiguous-structured-data'));
});

test('a one-value rating keeps the declared review', () => {
  const source = 'https://shop.sa/p';
  const rated = (aggregateRating: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({aggregateRating, offers: {price: '250.50', priceCurrency: 'SAR'}}),
    ...nodes,
  ]}), source, when);
  const kept = (aggregateRating: unknown, ...nodes: unknown[]) => {
    const result = rated(aggregateRating, ...nodes);
    const review = result.products[0].offers[0].review;
    assert.equal(result.products[0].offers[0].price.amountHalalas, 25050);
    assert.equal(review?.value, 4.5);
    assert.equal(review?.count, 12);
    assert.equal(review?.scale, 5);
    return result;
  };
  kept([{ratingValue: 4.5, reviewCount: 12}]);
  kept([{'@id': '#rating'}], {'@id': '#rating', ratingValue: '4.5', reviewCount: '12'});
  const omitted = (aggregateRating: unknown, ...nodes: unknown[]) => {
    const result = rated(aggregateRating, ...nodes);
    assert.equal(result.products[0].offers[0].price.amountHalalas, 25050);
    assert.equal(result.products[0].offers[0].review, undefined);
    return result;
  };
  omitted([{ratingValue: 4.5, reviewCount: 12}, {ratingValue: 3, reviewCount: 4}]);
  omitted([{ratingValue: 4.5, reviewCount: 12}, {ratingValue: 4.5, reviewCount: 12}]);
  omitted([[{ratingValue: 4.5, reviewCount: 12}]]);
  omitted([]);
  omitted([1]);
  omitted(null);
  omitted([{ratingValue: [4.5], reviewCount: [12]}]);
  omitted([{'@id': '#missing'}]);
  assert.equal(omitted([{'@id': '#missing'}]).warnings.includes('ambiguous-structured-data'), false);
  omitted([{'@id': '#rating'}], {'@id': '#rating', ratingValue: 4.5, reviewCount: 12}, {'@id': '#rating', ratingValue: 1, reviewCount: 12});
  assert.ok(omitted([{'@id': '#rating'}], {'@id': '#rating', ratingValue: 4.5, reviewCount: 12}, {'@id': '#rating', ratingValue: 1, reviewCount: 12}).warnings.includes('ambiguous-structured-data'));
  omitted([{ratingValue: {'@value': '4.5', value: '1'}, reviewCount: 12}]);
});

test('a JSON-LD name node keeps the declared product', () => {
  const source = 'https://shop.sa/p';
  const named = (name: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({name, offers: {price: '250.50', priceCurrency: 'SAR'}}),
    ...nodes,
  ]}), source, when);
  const kept = (name: unknown, ...nodes: unknown[]) => {
    const result = named(name, ...nodes);
    assert.equal(result.products.length, 1);
    assert.equal(result.products[0].title.ar, 'عباية كريب');
    assert.equal(result.products[0].offers[0].price.amountHalalas, 25050);
    return result;
  };
  kept({'@id': '#title'}, {'@id': '#title', '@value': 'عباية كريب'});
  kept([{'@id': '#title'}], {'@id': '#title', '@value': 'عباية كريب'});
  kept({'@id': '#title'}, {'@id': '#title', name: 'عباية كريب'});
  kept({'@id': '#inline', '@value': 'عباية كريب'});
  kept('عباية كريب');
  kept(['عباية كريب', 'Crepe abaya']);
  kept([{'@id': '#ar'}, {'@id': '#en'}], {'@id': '#ar', '@value': 'عباية كريب'}, {'@id': '#en', '@value': 'Crepe abaya'});
  const hidden = (name: unknown, ...nodes: unknown[]) => {
    const result = named(name, ...nodes);
    assert.equal(result.products.length, 0);
    assert.ok(result.warnings.includes('no-supported-product-data'));
    return result;
  };
  hidden({'@id': '#missing'});
  assert.equal(hidden({'@id': '#missing'}).warnings.includes('ambiguous-structured-data'), false);
  hidden({'@id': '#title'}, {'@id': '#title', '@value': 'عباية كريب'}, {'@id': '#title', '@value': 'Crepe abaya'});
  assert.ok(hidden({'@id': '#title'}, {'@id': '#title', '@value': 'عباية كريب'}, {'@id': '#title', '@value': 'Crepe abaya'}).warnings.includes('ambiguous-structured-data'));
  hidden([[{'@id': '#title'}]], {'@id': '#title', '@value': 'عباية كريب'});
  hidden([]);
  hidden([1]);
  hidden(null);
  hidden({value: 'عباية كريب'});
  hidden({'@id': '#title'}, {'@id': '#title', '@value': 'عباية كريب', value: 'Other'});
  hidden({'@id': '#title'}, {'@id': '#title', name: {'@id': '#deeper'}}, {'@id': '#deeper', '@value': 'عباية كريب'});
});

test('a JSON-LD rating number keeps the declared review', () => {
  const source = 'https://shop.sa/p';
  const rated = (aggregateRating: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({aggregateRating, offers: {price: '250.50', priceCurrency: 'SAR'}}),
    ...nodes,
  ]}), source, when);
  const kept = (aggregateRating: unknown, ...nodes: unknown[]) => {
    const result = rated(aggregateRating, ...nodes);
    const review = result.products[0].offers[0].review;
    assert.equal(result.products[0].offers[0].price.amountHalalas, 25050);
    assert.equal(review?.value, 4.5);
    assert.equal(review?.count, 12);
    assert.equal(review?.scale, 5);
    return result;
  };
  kept({ratingValue: {'@id': '#score'}, reviewCount: 12}, {'@id': '#score', '@value': 4.5});
  kept({ratingValue: {'@id': '#score'}, reviewCount: 12}, {'@id': '#score', '@value': '4.5'});
  kept({ratingValue: [{'@id': '#score'}], reviewCount: 12}, {'@id': '#score', '@value': 4.5});
  kept({ratingValue: 4.5, reviewCount: {'@id': '#count'}}, {'@id': '#count', '@value': 12});
  kept({ratingValue: 4.5, ratingCount: {'@id': '#count'}}, {'@id': '#count', '@value': 12});
  kept({ratingValue: {'@id': '#score'}, reviewCount: {'@id': '#count'}}, {'@id': '#score', '@value': '٤٫٥'}, {'@id': '#count', '@value': '١٢'});
  const omitted = (aggregateRating: unknown, ...nodes: unknown[]) => {
    const result = rated(aggregateRating, ...nodes);
    assert.equal(result.products[0].offers[0].price.amountHalalas, 25050);
    assert.equal(result.products[0].offers[0].review, undefined);
    return result;
  };
  omitted({ratingValue: {'@id': '#missing'}, reviewCount: 12});
  assert.equal(omitted({ratingValue: {'@id': '#missing'}, reviewCount: 12}).warnings.includes('ambiguous-structured-data'), false);
  omitted({ratingValue: {'@id': '#score'}, reviewCount: 12}, {'@id': '#score', '@value': 4.5}, {'@id': '#score', '@value': 1});
  assert.ok(omitted({ratingValue: {'@id': '#score'}, reviewCount: 12}, {'@id': '#score', '@value': 4.5}, {'@id': '#score', '@value': 1}).warnings.includes('ambiguous-structured-data'));
  omitted({ratingValue: [4.5], reviewCount: 12});
  omitted({ratingValue: [{'@value': 4.5}], reviewCount: 12});
  omitted({ratingValue: [[{'@id': '#score'}]], reviewCount: 12}, {'@id': '#score', '@value': 4.5});
  omitted({ratingValue: [{'@id': '#score'}, {'@id': '#score'}], reviewCount: 12}, {'@id': '#score', '@value': 4.5});
  omitted({ratingValue: {value: 4.5}, reviewCount: 12});
  omitted({ratingValue: {'@id': '#score'}, reviewCount: 12}, {'@id': '#score', '@value': 4.5, value: 1});
  omitted({ratingValue: {'@id': '#score'}, reviewCount: 12}, {'@id': '#score', '@value': {'@id': '#deeper'}}, {'@id': '#deeper', '@value': 4.5});
  omitted({ratingValue: 4.5, reviewCount: {'@id': '#missing'}, ratingCount: 12});
});

test('a JSON-LD shipping amount node keeps the declared rate', () => {
  const shipped = (value: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [
    product({offers: {
      price: '250.50', priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
      shippingDetails: {
        shippingDestination: {addressCountry: 'SA'},
        shippingRate: {value, currency: 'SAR', valueAddedTaxIncluded: true},
      },
    }}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const kept = (value: unknown, ...nodes: object[]) => {
    const extracted = shipped(value, ...nodes);
    assert.equal(extracted.products[0].offers[0].price.amountHalalas, 25050);
    assert.equal(extracted.products[0].offers[0].shipping.amountHalalas, 2000);
    assert.equal(extracted.products[0].offers[0].shipping.destination, 'SA');
  };
  const omitted = (value: unknown, ...nodes: object[]) => {
    const extracted = shipped(value, ...nodes);
    assert.equal(extracted.products[0].offers[0].price.amountHalalas, 25050);
    assert.equal(extracted.products[0].offers[0].shipping.amountHalalas, null);
    return extracted;
  };
  kept({'@id': '#amount'}, {'@id': '#amount', '@value': '20'});
  kept({'@id': '#amount'}, {'@id': '#amount', '@value': 20});
  kept({'@id': '#amount'}, {'@id': '#amount', '@value': '٢٠'});
  kept([{'@id': '#amount'}], {'@id': '#amount', '@value': '20'});
  const throughRate = extractProducts(page({'@graph': [
    product({offers: {
      price: '250.50', priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
      shippingDetails: {shippingDestination: {addressCountry: 'SA'}, shippingRate: {'@id': '#rate'}},
    }}),
    {'@id': '#rate', value: {'@id': '#amount'}, currency: 'SAR', valueAddedTaxIncluded: true},
    {'@id': '#amount', '@value': '20'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(throughRate.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(throughRate.products[0].offers[0].shipping.amountHalalas, 2000);
  assert.equal(throughRate.products[0].offers[0].shipping.destination, 'SA');
  const missing = omitted({'@id': '#missing'});
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
  const conflict = omitted({'@id': '#amount'}, {'@id': '#amount', '@value': '20'}, {'@id': '#amount', '@value': '30'});
  assert.ok(conflict.warnings.includes('ambiguous-structured-data'));
  const localConflict = omitted({'@id': '#amount', '@value': '1'}, {'@id': '#amount', '@value': '20'});
  assert.ok(localConflict.warnings.includes('ambiguous-structured-data'));
  const listedConflict = omitted([{'@id': '#amount', '@value': '1'}], {'@id': '#amount', '@value': '20'});
  assert.ok(listedConflict.warnings.includes('ambiguous-structured-data'));
  omitted({value: '20'});
  omitted([{'@id': '#amount'}, {'@id': '#amount'}], {'@id': '#amount', '@value': '20'});
  omitted([{'@id': '#low'}, {'@id': '#high'}], {'@id': '#low', '@value': '20'}, {'@id': '#high', '@value': '20'});
  omitted([[{'@id': '#amount'}]], {'@id': '#amount', '@value': '20'});
  omitted({'@id': '#amount'}, {'@id': '#amount', '@value': {'@id': '#deeper'}}, {'@id': '#deeper', '@value': '20'});
  omitted({'@id': '#amount'}, {'@id': '#amount', value: '20'});
  omitted({'@id': '#amount'}, {'@id': '#amount', '@value': '20', value: '1'});
  omitted({'@id': '#amount'}, {'@id': '#amount', '@value': '20', minValue: 0});
  omitted({'@id': '#amount'}, {'@id': '#amount', '@value': '20', maxValue: 20});
});

test('a JSON-LD url node keeps the declared offer on the same store', () => {
  const linked = (url: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [
    product({offers: {price: '250.50', priceCurrency: 'SAR', url}}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const kept = (url: unknown, ...nodes: object[]) => {
    const extracted = linked(url, ...nodes);
    assert.equal(extracted.products[0].offers[0].price.amountHalalas, 25050);
    assert.equal(extracted.products[0].offers[0].url, 'https://shop.sa/buy');
    assert.equal(extracted.warnings.includes('unsafe-offer-url'), false);
    assert.equal(extracted.warnings.includes('cross-store-offer-unverified'), false);
  };
  const dropped = (url: unknown, ...nodes: object[]) => {
    const extracted = linked(url, ...nodes);
    assert.equal(extracted.products.length, 1);
    assert.equal(extracted.products[0].offers.length, 0);
    return extracted;
  };
  kept({'@id': 'https://shop.sa/buy'});
  kept({'@value': '/buy'});
  kept({'@id': '/buy'});
  const listed = dropped(['https://shop.sa/buy']);
  assert.ok(listed.warnings.includes('unsafe-offer-url'));
  const absoluteList = dropped([{'@id': 'https://shop.sa/buy'}]);
  assert.ok(absoluteList.warnings.includes('unsafe-offer-url'));
  const twoStrings = dropped({'@id': 'https://shop.sa/p', '@value': 'https://shop.sa/buy'});
  assert.ok(twoStrings.warnings.includes('unsafe-offer-url'));
  const otherAbsolute = dropped({'@id': 'https://another.sa/p'});
  assert.ok(otherAbsolute.warnings.includes('cross-store-offer-unverified'));
  assert.equal(otherAbsolute.warnings.includes('unsafe-offer-url'), false);
  kept({'@id': '#buy'}, {'@id': '#buy', '@value': 'https://shop.sa/buy'});
  kept({'@id': '#buy'}, {'@id': '#buy', '@value': '/buy'});
  kept([{'@id': '#buy'}], {'@id': '#buy', '@value': 'https://shop.sa/buy'});
  kept({'@id': '#buy', '@value': 'https://shop.sa/buy'});
  const productLink = extractProducts(page({'@graph': [
    product({url: {'@id': '#buy'}}),
    {'@id': '#buy', '@value': 'https://shop.sa/buy'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(productLink.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(productLink.products[0].offers[0].url, 'https://shop.sa/buy');
  assert.equal(productLink.warnings.includes('unsafe-product-url'), false);
  const missing = dropped({'@id': '#missing'});
  assert.ok(missing.warnings.includes('unsafe-offer-url'));
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
  const otherStore = dropped({'@id': '#buy'}, {'@id': '#buy', '@value': 'https://another.sa/p'});
  assert.ok(otherStore.warnings.includes('cross-store-offer-unverified'));
  assert.equal(otherStore.warnings.includes('unsafe-offer-url'), false);
  const conflict = dropped({'@id': '#buy'}, {'@id': '#buy', '@value': 'https://shop.sa/buy'}, {'@id': '#buy', '@value': 'https://shop.sa/other'});
  assert.ok(conflict.warnings.includes('ambiguous-structured-data'));
  assert.ok(conflict.warnings.includes('unsafe-offer-url'));
  const localConflict = dropped({'@id': '#buy', '@value': 'https://shop.sa/buy'}, {'@id': '#buy', '@value': 'https://another.sa/p'});
  assert.ok(localConflict.warnings.includes('ambiguous-structured-data'));
  assert.ok(localConflict.warnings.includes('unsafe-offer-url'));
  dropped([[{'@id': '#buy'}]], {'@id': '#buy', '@value': 'https://shop.sa/buy'});
  dropped([{'@id': '#buy'}, {'@id': '#buy'}], {'@id': '#buy', '@value': 'https://shop.sa/buy'});
  dropped({'@id': '#buy'}, {'@id': '#buy', '@value': {'@id': '#deeper'}}, {'@id': '#deeper', '@value': 'https://shop.sa/buy'});
  dropped({'@id': '#buy'}, {'@id': '#buy', value: 'https://shop.sa/buy'});
  dropped({'@id': '#buy'}, {'@id': '#buy', '@value': 'https://shop.sa/buy', value: 'https://shop.sa/other'});
  const missingProduct = extractProducts(page({'@graph': [
    product({url: {'@id': '#missing'}}),
  ]}), 'https://shop.sa/p', when);
  assert.equal(missingProduct.products.length, 1);
  assert.equal(missingProduct.products[0].offers.length, 0);
  assert.ok(missingProduct.warnings.includes('unsafe-product-url'));
  assert.equal(missingProduct.warnings.includes('ambiguous-structured-data'), false);
});

test('a JSON-LD url property keeps the declared offer on the same store', () => {
  const linked = (url: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [
    product({offers: {price: '250.50', priceCurrency: 'SAR', url}}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const kept = (url: unknown, ...nodes: object[]) => {
    const extracted = linked(url, ...nodes);
    assert.equal(extracted.products[0].offers.length, 1);
    assert.equal(extracted.products[0].offers[0].price.amountHalalas, 25050);
    assert.equal(extracted.products[0].offers[0].url, 'https://shop.sa/buy');
    assert.equal(extracted.warnings.includes('unsafe-offer-url'), false);
    assert.equal(extracted.warnings.includes('cross-store-offer-unverified'), false);
  };
  const dropped = (url: unknown, ...nodes: object[]) => {
    const extracted = linked(url, ...nodes);
    assert.equal(extracted.products.length, 1);
    assert.equal(extracted.products[0].offers.length, 0);
    return extracted;
  };
  kept({'@id': '#buy'}, {'@id': '#buy', '@value': 'https://shop.sa/buy'});
  kept({'@id': '#buy'}, {'@id': '#buy', url: 'https://shop.sa/buy'});
  kept({'@id': '#buy'}, {'@id': '#buy', url: '/buy'});
  kept([{'@id': '#buy'}], {'@id': '#buy', url: 'https://shop.sa/buy'});
  kept({'@id': '#buy'}, {'@id': '#buy', '@value': 'https://shop.sa/buy', url: 'https://shop.sa/buy'});
  const productLink = extractProducts(page({'@graph': [
    product({url: {'@id': '#buy'}}),
    {'@id': '#buy', url: 'https://shop.sa/buy'},
  ]}), 'https://shop.sa/p', when);
  assert.equal(productLink.products[0].offers.length, 1);
  assert.equal(productLink.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(productLink.products[0].offers[0].url, 'https://shop.sa/buy');
  assert.equal(productLink.warnings.includes('unsafe-product-url'), false);
  const otherStore = dropped({'@id': '#buy'}, {'@id': '#buy', url: 'https://another.sa/p'});
  assert.ok(otherStore.warnings.includes('cross-store-offer-unverified'));
  assert.equal(otherStore.warnings.includes('unsafe-offer-url'), false);
  const conflict = dropped({'@id': '#buy'}, {'@id': '#buy', '@value': 'https://shop.sa/buy', url: 'https://shop.sa/other'});
  assert.ok(conflict.warnings.includes('unsafe-offer-url'));
  assert.equal(conflict.warnings.includes('ambiguous-structured-data'), false);
  const relativeConflict = dropped({'@id': '#buy'}, {'@id': '#buy', '@value': 'https://shop.sa/buy', url: '/buy'});
  assert.ok(relativeConflict.warnings.includes('unsafe-offer-url'));
  dropped({'@id': '#buy'}, {'@id': '#buy', url: {'@id': '#deeper'}}, {'@id': '#deeper', '@value': 'https://shop.sa/buy'});
  dropped({'@id': '#buy'}, {'@id': '#buy', url: ['https://shop.sa/buy']});
  dropped({'@id': '#buy'}, {'@id': '#buy', url: 'https://shop.sa/buy', value: 'https://shop.sa/other'});
});

test('a JSON-LD shipping tax flag keeps the declared Saudi rate', () => {
  const rate = (valueAddedTaxIncluded: unknown) => ({
    '@type': 'Offer', price: '250.50', priceCurrency: 'SAR',
    shippingDetails: {shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded}},
  });
  const read = (valueAddedTaxIncluded: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [
    product({offers: rate(valueAddedTaxIncluded)}), ...nodes,
  ]}), 'https://shop.sa/p', when);
  const kept = (valueAddedTaxIncluded: unknown, ...nodes: object[]) => {
    const result = read(valueAddedTaxIncluded, ...nodes);
    const offer = result.products[0].offers[0];
    assert.equal(offer.price.amountHalalas, 25050);
    assert.equal(offer.price.vat, 'unknown');
    assert.equal(offer.shipping.amountHalalas, 2000);
    assert.equal(offer.shipping.destination, 'SA');
    assert.equal(offer.shipping.freeAboveHalalas, undefined);
    return result;
  };
  const dropped = (valueAddedTaxIncluded: unknown, ...nodes: object[]) => {
    const result = read(valueAddedTaxIncluded, ...nodes);
    const offer = result.products[0].offers[0];
    assert.equal(offer.price.amountHalalas, 25050);
    assert.equal(offer.shipping.amountHalalas, null);
    assert.equal(offer.shipping.freeAboveHalalas, undefined);
    return result;
  };
  kept(true);
  kept({'@value': true});
  kept([{'@value': true}]);
  kept({'@value': true, value: true});
  kept({'@id': '#tax'}, {'@id': '#tax', '@value': true});
  kept([{'@id': '#tax'}], {'@id': '#tax', '@value': true});
  const free = extractProducts(page(product({offers: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR',
    shippingDetails: {shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: '0', currency: 'SAR'}}}})), 'https://shop.sa/p', when);
  assert.equal(free.products[0].offers[0].shipping.amountHalalas, 0);
  assert.equal(free.products[0].offers[0].shipping.freeAboveHalalas, undefined);
  dropped(undefined);
  dropped({'@value': false});
  dropped({value: true});
  dropped({'@value': true, value: false});
  dropped([true, true]);
  dropped({'@value': {'@id': '#deeper'}}, {'@id': '#deeper', '@value': true});
  dropped({'@id': '#missing'});
  const ambiguous = dropped({'@id': '#tax'}, {'@id': '#tax', '@value': true}, {'@id': '#tax', '@value': false});
  assert.ok(ambiguous.warnings.includes('ambiguous-structured-data'));
  const exclusive = dropped({'@id': '#tax'}, {'@id': '#tax', '@value': false});
  assert.equal(exclusive.warnings.includes('ambiguous-structured-data'), false);
});

test('a JSON-LD price tax flag keeps the declared VAT state', () => {
  const offer = (valueAddedTaxIncluded: unknown) => ({
    '@type': 'Offer', price: '250.50', priceCurrency: 'SAR',
    priceSpecification: {valueAddedTaxIncluded},
  });
  const read = (valueAddedTaxIncluded: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [
    product({offers: offer(valueAddedTaxIncluded)}), ...nodes,
  ]}), 'https://shop.sa/p', when);
  const state = (valueAddedTaxIncluded: unknown, vat: 'included' | 'excluded' | 'unknown', ...nodes: object[]) => {
    const result = read(valueAddedTaxIncluded, ...nodes);
    const price = result.products[0].offers[0].price;
    assert.equal(price.amountHalalas, 25050);
    assert.equal(price.currency, 'SAR');
    assert.equal(price.vat, vat);
    assert.equal(result.products[0].offers[0].shipping.amountHalalas, null);
    return result;
  };
  state(true, 'included');
  state({'@value': true}, 'included');
  state([{'@value': true}], 'included');
  state({'@value': true, value: true}, 'included');
  state({'@id': '#vat'}, 'included', {'@id': '#vat', '@value': true});
  state([{'@id': '#vat'}], 'included', {'@id': '#vat', '@value': true});
  state(false, 'excluded');
  state({'@value': false}, 'excluded');
  state([{'@value': false}], 'excluded');
  state({'@value': false, value: false}, 'excluded');
  state({'@id': '#vat'}, 'excluded', {'@id': '#vat', '@value': false});
  state(undefined, 'unknown');
  state({value: true}, 'unknown');
  state({'@value': true, value: false}, 'unknown');
  state([true, true], 'unknown');
  state([false, false], 'unknown');
  state({'@value': {'@id': '#deeper'}}, 'unknown', {'@id': '#deeper', '@value': true});
  state({'@id': '#missing'}, 'unknown');
  const ambiguous = state({'@id': '#vat', '@value': true}, 'unknown', {'@id': '#vat', '@value': false});
  assert.ok(ambiguous.warnings.includes('ambiguous-structured-data'));
  const exclusive = state({'@id': '#vat'}, 'excluded', {'@id': '#vat', '@value': false});
  assert.equal(exclusive.warnings.includes('ambiguous-structured-data'), false);
});

test('a JSON-LD return policy keeps its declared text and same-store link', () => {
  const offer = (policy: unknown) => ({
    '@type': 'Offer', price: '250.50', priceCurrency: 'SAR',
    ...(policy === undefined ? {} : {hasMerchantReturnPolicy: policy}),
  });
  const read = (policy: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [
    product({offers: offer(policy)}), ...nodes,
  ]}), 'https://shop.sa/p', when);
  const kept = (policy: unknown, sourceUrl = 'https://shop.sa/returns', text = '14 day returns', ...nodes: object[]) => {
    const result = read(policy, ...nodes);
    const item = result.products[0].offers[0];
    assert.equal(item.price.amountHalalas, 25050);
    assert.deepEqual(item.returnPolicy, {text: {ar: text, en: text}, sourceUrl, observedAt: when});
    return result;
  };
  const dropped = (policy: unknown, ...nodes: object[]) => {
    const result = read(policy, ...nodes);
    const item = result.products[0].offers[0];
    assert.equal(item.price.amountHalalas, 25050);
    assert.equal(item.returnPolicy, undefined);
    return result;
  };
  const policy = (extra: Record<string, unknown> = {}) => ({
    '@type': 'MerchantReturnPolicy', description: '14 day returns', merchantReturnLink: 'https://shop.sa/returns', ...extra,
  });
  const returns = {'@id': '#ret', '@type': 'MerchantReturnPolicy', description: '14 day returns', merchantReturnLink: 'https://shop.sa/returns'};
  kept(policy());
  kept(policy({description: {'@value': '14 day returns'}}));
  kept(policy({description: [{'@value': '14 day returns'}]}));
  kept(policy({description: {'@value': '14 day returns', value: '14 day returns'}}));
  kept(policy({description: undefined, name: '14 day returns'}));
  kept(policy({name: 'store policy'}));
  kept(policy({description: 'إرجاع خلال ١٤ يوماً'}), 'https://shop.sa/returns', 'إرجاع خلال ١٤ يوماً');
  kept(policy({merchantReturnLink: '/returns'}));
  kept(policy({merchantReturnLink: 'https://www.shop.sa/returns'}), 'https://www.shop.sa/returns');
  kept(policy({merchantReturnLink: 'https://shop.sa/returns?utm_source=ad'}));
  kept(policy({merchantReturnLink: 'https://shop.sa/returns#how'}));
  kept(policy({merchantReturnLink: {'@value': 'https://shop.sa/returns'}}));
  kept(policy({merchantReturnLink: [{'@value': 'https://shop.sa/returns'}]}));
  kept(policy({merchantReturnLink: {'@id': '#link'}}), 'https://shop.sa/returns', '14 day returns', {'@id': '#link', '@value': 'https://shop.sa/returns'});
  kept(policy({merchantReturnLink: {'@id': 'https://shop.sa/returns'}}));
  kept(policy({description: {'@id': '#copy'}}), 'https://shop.sa/returns', '14 day returns', {'@id': '#copy', '@value': '14 day returns'});
  kept({'@id': '#ret'}, 'https://shop.sa/returns', '14 day returns', returns);
  kept([{'@id': '#ret'}], 'https://shop.sa/returns', '14 day returns', returns);
  kept([policy()]);
  const namedNode = kept({'@id': '#ret'}, 'https://shop.sa/returns', '14 day returns', returns);
  assert.equal(namedNode.warnings.includes('ambiguous-structured-data'), false);
  dropped(undefined);
  dropped(policy({description: 'https://schema.org/MerchantReturnFiniteReturnWindow', name: '14 day returns'}));
  dropped({returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow', merchantReturnLink: 'https://shop.sa/returns'});
  dropped({merchantReturnDays: 14, merchantReturnLink: 'https://shop.sa/returns'});
  dropped(policy({merchantReturnLink: undefined}));
  dropped({description: '14 day returns'});
  dropped(policy({merchantReturnLink: 'https://another.sa/returns'}));
  dropped(policy({merchantReturnLink: 'javascript:alert(1)'}));
  dropped(policy({merchantReturnLink: 'http://shop.sa/returns'}));
  dropped(policy({merchantReturnLink: '#returns'}));
  dropped([policy(), policy()]);
  dropped(policy({description: ['14 day returns', '14 day returns'], name: '14 day returns'}));
  dropped(policy({description: {'@value': '14 day returns', value: 'other'}}));
  dropped(policy({description: {value: '14 day returns'}}));
  dropped(policy({description: {'@value': {'@id': '#deeper'}}}), {'@id': '#deeper', '@value': '14 day returns'});
  dropped(policy({description: {'@id': '#missing'}}));
  dropped(policy({merchantReturnLink: ['https://shop.sa/returns', 'https://shop.sa/returns']}));
  dropped(policy({merchantReturnLink: {value: 'https://shop.sa/returns'}}));
  dropped(policy({merchantReturnLink: {'@value': {'@id': '#deeper'}}}), {'@id': '#deeper', '@value': 'https://shop.sa/returns'});
  dropped(policy({merchantReturnLink: {'@id': '#missing'}}));
  const ambiguousCopy = dropped(policy({description: {'@id': '#copy', '@value': 'local leak'}}), {'@id': '#copy', '@value': '14 day returns'});
  assert.ok(ambiguousCopy.warnings.includes('ambiguous-structured-data'));
  assert.equal(JSON.stringify(ambiguousCopy).includes('local leak'), false);
  const ambiguousPolicy = dropped({'@id': '#ret', description: 'local leak', merchantReturnLink: 'https://shop.sa/returns'}, returns);
  assert.ok(ambiguousPolicy.warnings.includes('ambiguous-structured-data'));
  assert.equal(JSON.stringify(ambiguousPolicy).includes('local leak'), false);
  const ambiguousLink = dropped(policy({merchantReturnLink: {'@id': '#link', '@value': 'https://evil.example/returns'}}), {'@id': '#link', '@value': 'https://shop.sa/returns'});
  assert.ok(ambiguousLink.warnings.includes('ambiguous-structured-data'));
  assert.equal(JSON.stringify(ambiguousLink).includes('evil.example'), false);
});

test('a JSON-LD product return policy stays visible when the offer does not declare one', () => {
  const policy = (extra: Record<string, unknown> = {}) => ({
    '@type': 'MerchantReturnPolicy', description: '14 day returns', merchantReturnLink: 'https://shop.sa/returns', ...extra,
  });
  const returns = {'@id': '#ret', '@type': 'MerchantReturnPolicy', description: '14 day returns', merchantReturnLink: 'https://shop.sa/returns'};
  const read = (value: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [value, ...nodes]}), 'https://shop.sa/p', when);
  const kept = (value: unknown, text = '14 day returns', sourceUrl = 'https://shop.sa/returns', ...nodes: object[]) => {
    const result = read(value, ...nodes);
    const offer = result.products[0].offers[0];
    assert.equal(offer.price.amountHalalas, 25050);
    assert.deepEqual(offer.returnPolicy, {text: {ar: text, en: text}, sourceUrl, observedAt: when});
    return result;
  };
  const dropped = (value: unknown, ...nodes: object[]) => {
    const result = read(value, ...nodes);
    const offer = result.products[0].offers[0];
    assert.equal(offer.price.amountHalalas, 25050);
    assert.equal(offer.returnPolicy, undefined);
    return result;
  };
  const offer = (policyValue: unknown) => ({
    '@type': 'Offer', price: '250.50', priceCurrency: 'SAR',
    ...(policyValue === undefined ? {} : {hasMerchantReturnPolicy: policyValue}),
  });
  kept(product({hasMerchantReturnPolicy: policy()}));
  kept(product({hasMerchantReturnPolicy: {'@id': '#ret'}}), '14 day returns', 'https://shop.sa/returns', returns);
  kept(product({hasMerchantReturnPolicy: [policy()]}));
  kept(product({hasMerchantReturnPolicy: [{'@id': '#ret'}]}), '14 day returns', 'https://shop.sa/returns', returns);
  kept(product({offers: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', hasMerchantReturnPolicy: policy()}}}));
  kept(product({
    hasMerchantReturnPolicy: policy({description: 'product policy'}),
    offers: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', itemOffered: {'@id': '#variant'}},
  }), 'variant returns', 'https://shop.sa/returns', {'@id': '#variant', '@type': 'Product', hasMerchantReturnPolicy: policy({description: 'variant returns'})});
  kept(product({
    hasMerchantReturnPolicy: policy({description: 'product policy'}),
    offers: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', name: 'variant'}},
  }), 'product policy');
  kept(product({
    hasMerchantReturnPolicy: policy({description: 'product policy'}),
    offers: offer(policy({description: 'offer policy'})),
  }), 'offer policy');
  dropped(product({hasMerchantReturnPolicy: policy({merchantReturnLink: 'https://another.sa/returns'})}));
  dropped(product({hasMerchantReturnPolicy: [policy(), policy()]}));
  dropped(product({
    hasMerchantReturnPolicy: policy(),
    offers: offer(policy({merchantReturnLink: 'javascript:alert(1)'})),
  }));
  dropped(product({hasMerchantReturnPolicy: policy(), offers: offer(null)}));
  dropped(product({hasMerchantReturnPolicy: policy(), offers: offer([policy(), policy()])}));
  dropped(product({
    hasMerchantReturnPolicy: policy(),
    offers: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', hasMerchantReturnPolicy: policy({merchantReturnLink: 'https://another.sa/returns'})}},
  }));
  const ambiguous = dropped(product({hasMerchantReturnPolicy: {'@id': '#ret', description: 'local leak', merchantReturnLink: 'https://shop.sa/returns'}}), returns);
  assert.ok(ambiguous.warnings.includes('ambiguous-structured-data'));
  assert.equal(JSON.stringify(ambiguous).includes('local leak'), false);
});

test('a JSON-LD inch size keeps the declared length', () => {
  const offered = (size: unknown, ...nodes: object[]) => extractProducts(page({'@graph': [
    product({offers: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', size}}}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const kept = (size: unknown, lengthInches = 56, ...nodes: object[]) => {
    const result = offered(size, ...nodes);
    const offer = result.products[0].offers[0];
    assert.equal(offer.price.amountHalalas, 25050);
    assert.equal(offer.variant.size, undefined);
    assert.equal(offer.variant.lengthInches, lengthInches);
    assert.equal(offer.variant.lengthCm, undefined);
    return result;
  };
  const dropped = (size: unknown, ...nodes: object[]) => {
    const result = offered(size, ...nodes);
    const offer = result.products[0].offers[0];
    assert.equal(offer.price.amountHalalas, 25050);
    assert.equal(offer.variant.lengthInches, undefined);
    assert.equal(offer.variant.lengthCm, undefined);
    return result;
  };
  const inch = (extra: Record<string, unknown> = {}) => ({value: 56, unitCode: 'INH', ...extra});
  kept(inch());
  kept(inch({value: '56'}));
  kept(inch({value: '٥٦'}));
  kept(inch({value: 56.5}), 56.5);
  kept(inch({value: 1000}), 1000);
  kept(inch({unitCode: 'inh'}));
  kept(inch({unitCode: 'https://schema.org/INH'}));
  kept({value: 56, unitText: 'in'});
  kept({value: 56, unitText: 'inch'});
  kept({value: 56, unitText: 'inches'});
  kept({value: 56, unitText: 'بوصة'});
  kept(inch({unitText: 'in'}));
  kept(inch({unitText: 'بوصة'}));
  kept(inch({value: undefined, '@value': 56}));
  kept([inch()]);
  kept([{'@id': '#len'}], 56, {'@id': '#len', value: 56, unitCode: 'INH'});
  kept({'@id': '#len'}, 56, {'@id': '#len', value: 56, unitCode: 'INH'});
  const named = kept({'@id': '#len'}, 56, {'@id': '#len', '@type': 'QuantitativeValue', value: 56, unitCode: 'INH'});
  assert.equal(named.warnings.includes('ambiguous-structured-data'), false);
  const plain = extractProducts(page(product()), 'https://shop.sa/p', when);
  assert.equal(plain.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(plain.products[0].offers[0].variant.size, '56');
  assert.equal(plain.products[0].offers[0].variant.lengthInches, undefined);
  const coded = offered('56');
  assert.equal(coded.products[0].offers[0].variant.size, '56');
  assert.equal(coded.products[0].offers[0].variant.lengthInches, undefined);
  const typed = offered({'@value': '56'});
  assert.equal(typed.products[0].offers[0].variant.size, '56');
  assert.equal(typed.products[0].offers[0].variant.lengthInches, undefined);
  const pair = extractProducts(page(product({offers: [
    {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', size: inch()}},
    {'@type': 'Offer', price: '199.00', priceCurrency: 'SAR', itemOffered: {'@type': 'Product', size: {value: 58, unitCode: 'INH'}}},
  ]})), 'https://shop.sa/p', when);
  assert.deepEqual(pair.products[0].offers.map((offer) => offer.price.amountHalalas), [25050, 19900]);
  assert.deepEqual(pair.products[0].offers.map((offer) => offer.variant.lengthInches), [56, 58]);
  assert.deepEqual(pair.products[0].offers.map((offer) => offer.variant.size), [undefined, undefined]);
  dropped(inch({unitCode: 'CMT'}));
  dropped({value: 56, unitText: 'cm'});
  dropped({value: 56, unitCode: 'FOT'});
  dropped({value: 22, unitText: 'ft'});
  dropped({value: 56});
  dropped(inch({value: 0}));
  dropped(inch({value: -1}));
  dropped(inch({value: 1000.01}));
  dropped(inch({value: true}));
  dropped(inch({value: '56in'}));
  dropped(inch({value: [56]}));
  dropped(inch({value: {'@value': 56}}));
  dropped(inch({minValue: 54, maxValue: 56}));
  dropped(inch({maxValue: 56}));
  dropped([inch(), inch()]);
  dropped([[inch()]]);
  dropped(inch({unitCode: 'CMT', unitText: 'in'}));
  dropped(inch({unitText: 'cm'}));
  dropped(inch({value: 56, '@value': 58}));
  dropped(inch({unitCode: {'@value': 'INH'}}));
  dropped({'@id': '#missing'});
  const ambiguous = dropped({'@id': '#len', value: 22, unitCode: 'INH'}, {'@id': '#len', value: 56, unitCode: 'INH'});
  assert.ok(ambiguous.warnings.includes('ambiguous-structured-data'));
  assert.equal(JSON.stringify(ambiguous).includes('22'), false);
});

test('a JSON-LD product group keeps the declared offer', () => {
  const source = 'https://shop.sa/p';
  const kept = (value: unknown) => extractProducts(page(value), source, when);
  const group = kept(product({'@type': 'ProductGroup'}));
  assert.equal(group.products.length, 1);
  assert.equal(group.products[0].title.ar, 'عباية كريب');
  assert.equal(group.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(group.products[0].offers[0].availability, 'in-stock');
  assert.equal(kept(product({'@type': 'https://schema.org/ProductGroup'})).products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(kept(product({'@type': 'ProductModel'})).products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(kept(product({'@type': 'IndividualProduct'})).products[0].offers[0].price.amountHalalas, 25050);
  const variants = kept({
    '@type': 'ProductGroup',
    name: 'مجموعة',
    offers: {'@type': 'Offer', price: '199.00', priceCurrency: 'SAR', availability: 'https://schema.org/InStock'},
    hasVariant: [product()],
  });
  assert.equal(variants.products.length, 1);
  assert.equal(variants.products[0].offers[0].price.amountHalalas, 25050);
  const linked = kept({'@graph': [
    {'@type': 'ProductGroup', name: 'مجموعة', hasVariant: [{'@id': '#v'}]},
    product({'@id': '#v'}),
  ]});
  assert.equal(linked.products.length, 1);
  assert.equal(linked.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(linked.warnings.includes('ambiguous-structured-data'), false);
  const bareVariant = kept({
    '@type': 'ProductGroup',
    name: 'عباية كريب',
    hasVariant: [{size: '56'}],
    offers: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', availability: 'https://schema.org/InStock'},
  });
  assert.equal(bareVariant.products.length, 1);
  assert.equal(bareVariant.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(kept({'@type': 'ProductGroup', offers: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR'}}).products.length, 0);
  assert.equal(kept(product({'@type': 'Vehicle'})).products.length, 0);
  assert.equal(kept(product()).products[0].offers[0].price.amountHalalas, 25050);
});
