import test from 'node:test';
import assert from 'node:assert/strict';
import { extractProducts, decimalHalalas } from '../src/extract.ts';
import { calculateTotal, validateProduct, productImageUrls } from '../../../packages/core/index.ts';

const when = '2026-11-17T09:00:00.000Z';
const page = (value: unknown) => `<html><script type="application/ld+json">${JSON.stringify(value)}</script></html>`;
const product = (extra = {}) => ({'@type': 'Product', name: 'عباية كريب', sku: 'SHOP-51', color: 'Black', size: '56', offers: {'@type': 'Offer', price: '250.50', priceCurrency: 'SAR', availability: 'https://schema.org/InStock'}, ...extra});

test('structured price extraction retains unknown shipping/VAT and source evidence', () => {
  const result = extractProducts(page(product()), 'https://shop.sa/abaya?size=56', when);
  assert.equal(result.products.length, 1);
  const offer = result.products[0].offers[0];
  assert.equal(offer.price.amountHalalas, 25050);
  assert.equal(offer.price.vat, 'unknown');
  assert.equal(offer.shipping.amountHalalas, null);
  assert.equal(offer.observedAt, when);
  assert.equal(offer.verification, 'merchant-page');
  assert.equal(offer.identity.merchantSku, 'SHOP-51');
  assert.equal(offer.identity.mpn, undefined);
});

test('aggregate low/high prices never masquerade as an exact buyable variant', () => {
  const result = extractProducts(page(product({offers: {'@type': 'AggregateOffer', lowPrice: 99, highPrice: 399, priceCurrency: 'SAR'}})), 'https://shop.sa/p', when);
  assert.equal(result.products[0].offers[0].price.amountHalalas, null);
  assert.ok(result.warnings.includes('price-range-not-exact'));
});

test('nested exact offers under an aggregate keep their independent amounts', () => {
  const result = extractProducts(page(product({offers: {'@type': 'AggregateOffer', offers: [
    {'@type': 'Offer', '@id': '#offer-a', price: '199.99', priceCurrency: 'SAR'}, {'@type': 'Offer', '@id': '#offer-b', price: '249.00', priceCurrency: 'SAR'}
  ]}})), 'https://shop.sa/p', when);
  assert.deepEqual(result.products[0].offers.map((o) => o.price.amountHalalas), [19999, 24900]);
});

test('organization ratings are not silently attributed to a product', () => {
  const document = {'@graph': [{'@type': 'Organization', aggregateRating: {ratingValue: 5, reviewCount: 1000}}, product()]};
  const result = extractProducts(page(document), 'https://shop.sa/p', when);
  assert.equal(result.products[0].offers[0].review, undefined);
});

test('product rating includes count, scale, scope and exact source', () => {
  const result = extractProducts(page(product({aggregateRating: {'@type': 'AggregateRating', ratingValue: 4.7, reviewCount: 23}})), 'https://shop.sa/p', when);
  assert.deepEqual(result.products[0].offers[0].review, {value: 4.7, count: 23, scale: 5, scope: 'product', sourceUrl: 'https://shop.sa/p', observedAt: when});
});

test('invalid scores, missing counts and invalid GTINs are omitted', () => {
  const result = extractProducts(page(product({gtin13: '1234567890123', aggregateRating: {ratingValue: 9, reviewCount: 2}})), 'https://shop.sa/p', when);
  assert.equal(result.products[0].offers[0].review, undefined);
  assert.equal(result.products[0].offers[0].identity.gtin, undefined);
  const noCount = extractProducts(page(product({aggregateRating: {ratingValue: 4.7}})), 'https://shop.sa/p', when);
  assert.equal(noCount.products[0].offers[0].review, undefined);
});

test('valid GTIN is retained and malformed price text does not become a number', () => {
  const result = extractProducts(page(product({gtin13: '4006381333931', offers: {price: 'from SAR 99', priceCurrency: 'SAR'}})), 'https://shop.sa/p', when);
  assert.equal(result.products[0].offers[0].identity.gtin, '04006381333931');
  assert.equal(result.products[0].offers[0].price.amountHalalas, null);
  for (const bad of ['1,99', '-1', '19.999', '99–199', 'free', Infinity, null]) assert.equal(decimalHalalas(bad), null);
  assert.equal(decimalHalalas('0'), 0);
});

test('JSON-LD graph references resolve without treating raw script as executable', () => {
  const value = {'@graph': [product({offers: {'@id': '#offer'}}), {'@id': '#offer', '@type': 'Offer', price: '120', priceCurrency: 'SAR'}]};
  const result = extractProducts(page(value) + '<script>throw Error("never execute")</script>', 'https://shop.sa/p', when);
  assert.equal(result.products[0].offers[0].price.amountHalalas, 12000);
});

test('unknown currency and expired offer prices are unavailable', () => {
  const unknown = extractProducts(page(product({offers: {price: '120'}})), 'https://shop.sa/p', when);
  assert.equal(unknown.products[0].offers[0].price.amountHalalas, null);
  const expired = extractProducts(page(product({offers: {price: '120', priceCurrency: 'SAR', priceValidUntil: '2026-10-10'}})), 'https://shop.sa/p', when);
  assert.equal(expired.products[0].offers[0].price.amountHalalas, null);
  assert.ok(expired.warnings.includes('price-expired'));
});

test('shipping requires Saudi destination, unambiguous method, and known final tax-inclusive price', () => {
  const offer = {price: '120', priceCurrency: 'SAR', priceSpecification: {valueAddedTaxIncluded: true},
    shippingDetails: {shippingDestination: {addressCountry: 'SA'}, shippingRate: {value: '20', currency: 'SAR', valueAddedTaxIncluded: true}}};
  const extracted = extractProducts(page(product({offers: offer})), 'https://shop.sa/p', when).products[0].offers[0];
  assert.equal(extracted.shipping.amountHalalas, 2000);
  assert.equal(extracted.price.vat, 'included');
  const noTax = structuredClone(offer); delete (noTax.shippingDetails.shippingRate as Record<string, unknown>).valueAddedTaxIncluded;
  assert.equal(extractProducts(page(product({offers: noTax})), 'https://shop.sa/p', when).products[0].offers[0].shipping.amountHalalas, null);
  const other = structuredClone(offer); other.shippingDetails.shippingDestination.addressCountry = 'AE';
  assert.equal(extractProducts(page(product({offers: other})), 'https://shop.sa/p', when).products[0].offers[0].shipping.amountHalalas, null);
});

test('cross-store advertised offers do not inherit merchant verification from this page', () => {
  const result = extractProducts(page(product({offers: {price: '50', priceCurrency: 'SAR', url: 'https://another.sa/p'}})), 'https://shop.sa/p', when);
  assert.equal(result.products[0].offers.length, 0);
  assert.ok(result.warnings.includes('cross-store-offer-unverified'));
});

test('broken JSON and unsafe image URLs do not crash parsing or become executable links', () => {
  const result = extractProducts('<script type="application/ld+json">bad</script>' + page(product({image: 'javascript:alert(1)'})), 'https://shop.sa/p', when);
  assert.ok(result.warnings.includes('invalid-structured-data'));
  assert.equal(result.products[0].imageUrl, undefined);
});

test('valid-through-today prices remain available; impossible expiry dates and zero GTINs do not', () => {
  const today = extractProducts(page(product({gtin13: '0000000000000', offers: {price: '120', priceCurrency: 'SAR', priceValidUntil: '2026-11-17'}})), 'https://shop.sa/p', when);
  assert.equal(today.products[0].offers[0].price.amountHalalas, 12000);
  assert.equal(today.products[0].offers[0].identity.gtin, undefined);
  const invalid = extractProducts(page(product({offers: {price: '120', priceCurrency: 'SAR', priceValidUntil: '2026-02-30'}})), 'https://shop.sa/p', when);
  assert.equal(invalid.products[0].offers[0].price.amountHalalas, null);
});

test('offer identity survives source reordering and price changes', () => {
  const a = {'@type': 'Offer', '@id': '#a', price: '100', priceCurrency: 'SAR'};
  const b = {'@type': 'Offer', '@id': '#b', price: '200', priceCurrency: 'SAR'};
  const first = extractProducts(page(product({offers: [a, b]})), 'https://shop.sa/p', when).products[0].offers;
  const second = extractProducts(page(product({offers: [b, {...a, price: '90'}]})), 'https://shop.sa/p', when).products[0].offers;
  assert.equal(first[0].id, second[1].id);
  assert.equal(first[1].id, second[0].id);
});

test('indistinguishable unnamed variants never become a precise price watch', () => {
  const result = extractProducts(page(product({offers: [{price: '100', priceCurrency: 'SAR'}, {price: '200', priceCurrency: 'SAR'}]})), 'https://shop.sa/p', when);
  assert.equal(result.products[0].offers.length, 1);
  assert.equal(result.products[0].offers[0].price.amountHalalas, null);
  assert.ok(result.warnings.includes('ambiguous-offer-variants'));
});

test('scalar product images remain backward compatible and preserve declared sizing', () => {
  const item = extractProducts(page(product({ image: '/photos/abaya.jpg?width=320' })), 'https://shop.sa/products/51', when).products[0];
  assert.equal(item.imageUrl, 'https://shop.sa/photos/abaya.jpg?width=320');
  assert.deepEqual(item.imageUrls, ['https://shop.sa/photos/abaya.jpg?width=320']);
  assert.equal(validateProduct(item), true);
  assert.deepEqual(productImageUrls(item), item.imageUrls);
});

test('invalid first images do not discard later safe declared photos or duplicate relative URLs', () => {
  const images = ['javascript:alert(1)', 'https://127.0.0.1/private.jpg', 'http://cdn.shop.sa/insecure.jpg',
    '../photos/front.jpg?utm_source=shop', 'https://shop.sa/photos/front.jpg',
    {'@type': 'ImageObject', contentUrl: 'https://cdn.shop.sa/back.jpg?width=480', url: 'https://shop.sa/photo-description'},
    {'@type': 'ImageObject', contentUrl: 'https://10.0.0.1/private.jpg', url: '//cdn.shop.sa/detail.jpg'},
    'https://user:secret@cdn.shop.sa/private.jpg', 'https://host.local/private.jpg'];
  const item = extractProducts(page(product({ image: images })), 'https://shop.sa/products/51', when).products[0];
  assert.deepEqual(item.imageUrls, ['https://shop.sa/photos/front.jpg', 'https://cdn.shop.sa/back.jpg?width=480',
    'https://cdn.shop.sa/detail.jpg']);
  assert.equal(item.imageUrl, item.imageUrls![0]);
  assert.equal(validateProduct(item), true);
});

test('ImageObject references and arrays retain their source order without borrowing variant images', () => {
  const value = { '@graph': [product({ image: [{ '@id': '#front' }, { '@type': 'ImageObject', url: '/side.jpg' }],
    offers: { price: '100', priceCurrency: 'SAR', itemOffered: { color: 'sage', image: '/variant-only.jpg' } } }),
    { '@id': '#front', '@type': 'ImageObject', contentUrl: '/front.jpg' },
    product({ sku: 'OTHER', name: 'Other garment', image: '/other-product.jpg' })] };
  const items = extractProducts(page(value), 'https://shop.sa/product', when).products;
  assert.equal(items.length, 2);
  assert.deepEqual(items[0].imageUrls, ['https://shop.sa/front.jpg', 'https://shop.sa/side.jpg']);
  assert.deepEqual(items[1].imageUrls, ['https://shop.sa/other-product.jpg']);
  assert.equal(items[0].offers[0].variant.color, 'sage');
});

test('photo extraction stops at eight unique valid source images and omits empty unsafe galleries', () => {
  const declared = Array.from({ length: 12 }, (_, i) => `/photo-${i}.jpg`);
  const item = extractProducts(page(product({ image: ['data:image/png;base64,AAAA', declared[0], ...declared] })), 'https://shop.sa/p', when).products[0];
  assert.deepEqual(item.imageUrls, declared.slice(0, 8).map(url => `https://shop.sa${url}`));
  assert.equal(validateProduct(item), true);
  const invalid = extractProducts(page(product({ image: ['https://192.168.1.1/p.jpg',
    { '@type': 'ImageObject', url: 'file:///private.jpg' }, 'https://[::1]/p.jpg'] })), 'https://shop.sa/p', when).products[0];
  assert.equal(invalid.imageUrl, undefined);
  assert.equal(invalid.imageUrls, undefined);
});

test('JSON-LD reference stubs never overwrite definitions declared earlier in the graph', () => {
  const definition = { '@id': '#offer', '@type': 'Offer', price: '120', priceCurrency: 'SAR',
    itemOffered: { '@id': '#variant' } };
  const variant = { '@id': '#variant', color: 'sage', size: '54', sku: 'SAGE-54' };
  const rating = { '@id': '#rating', ratingValue: '4.5', reviewCount: '12' };
  const item = product({ offers: { '@id': '#offer' }, aggregateRating: { '@id': '#rating' } });
  for (const graph of [[definition, variant, rating, item], [item, rating, variant, definition]]) {
    const result = extractProducts(page({ '@graph': graph }), 'https://shop.sa/p', when).products[0].offers[0];
    assert.equal(result.price.amountHalalas, 12000);
    assert.deepEqual(result.variant, { color: 'sage', size: '54' });
    assert.equal(result.identity.merchantSku, 'SAGE-54');
    assert.equal(result.review?.count, 12);
  }
});

test('an explicitly unsafe offer destination is not replaced with a verified product-page link', () => {
  for (const url of ['javascript:alert(1)', 'https://user:secret@shop.sa/p', 'https://127.0.0.1/p']) {
    const result = extractProducts(page(product({ offers: { price: '120', priceCurrency: 'SAR', url } })), 'https://shop.sa/p', when);
    assert.equal(result.products[0].offers.length, 0, url);
    assert.ok(result.warnings.includes('unsafe-offer-url'));
  }
});

test('unsafe declared product URLs cannot silently become an offer at the fetched page', () => {
  const unsafeProduct = product({ url: 'javascript:alert(1)' });
  const result = extractProducts(page(unsafeProduct), 'https://shop.sa/collection', when);
  assert.equal(result.products[0].offers.length, 0);
  assert.ok(result.warnings.includes('unsafe-product-url'));
  const explicitOffer = extractProducts(page({ ...unsafeProduct, offers: {
    price: '120', priceCurrency: 'SAR', url: 'https://shop.sa/actual-product' } }), 'https://shop.sa/collection', when);
  assert.equal(explicitOffer.products[0].offers[0].url, 'https://shop.sa/actual-product');
});

test('a JSON-LD image value keeps the declared photo', () => {
  const pictured = (image: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({image, offers: {price: '250.50', priceCurrency: 'SAR'}}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const typed = pictured({'@value': 'https://shop.sa/a.jpg'});
  assert.equal(typed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(typed.products[0].imageUrl, 'https://shop.sa/a.jpg');
  assert.equal(pictured({'@id': 'https://shop.sa/a.jpg'}).products[0].imageUrl, 'https://shop.sa/a.jpg');
  assert.equal(pictured({'@value': '/a.jpg'}).products[0].imageUrl, 'https://shop.sa/a.jpg');
  assert.equal(pictured({'@id': '/a.jpg'}).products[0].imageUrl, 'https://shop.sa/a.jpg');
  assert.equal(pictured({'@id': '#img'}, {'@id': '#img', '@value': 'https://shop.sa/a.jpg'}).products[0].imageUrl, 'https://shop.sa/a.jpg');
  assert.equal(pictured([{'@id': '#img'}], {'@id': '#img', '@value': 'https://shop.sa/b.jpg'}).products[0].imageUrl, 'https://shop.sa/b.jpg');
  const fragment = pictured({'@id': '#img'});
  assert.equal(fragment.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(fragment.products[0].imageUrl, undefined);
  const bare = pictured({value: 'https://shop.sa/a.jpg'});
  assert.equal(bare.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(bare.products[0].imageUrl, undefined);
  const example = pictured({'@value': 'https://shop.example/a.jpg'});
  assert.equal(example.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(example.products[0].imageUrl, undefined);
  const disagree = pictured({'@id': '#img', '@value': 'https://shop.sa/local.jpg'}, {'@id': '#img', '@value': 'https://shop.sa/node.jpg'});
  assert.equal(disagree.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(disagree.products[0].imageUrl, undefined);
  assert.ok(disagree.warnings.includes('ambiguous-structured-data'));
  const missing = pictured({'@id': '#missing'});
  assert.equal(missing.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(missing.products[0].imageUrl, undefined);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
});

test('a JSON-LD brand value keeps the declared brand', () => {
  const branded = (brand: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({brand, offers: {price: '250.50', priceCurrency: 'SAR'}}),
    ...nodes,
  ]}), 'https://shop.sa/p', when);
  const typed = branded({'@value': 'نولايا'});
  assert.equal(typed.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(typed.products[0].brand, 'نولايا');
  assert.equal(typed.products[0].offers[0].identity.brand, 'نولايا');
  assert.equal(branded('نولايا').products[0].brand, 'نولايا');
  assert.equal(branded({name: 'نولايا'}).products[0].brand, 'نولايا');
  assert.equal(branded({'@id': '#brand'}, {'@id': '#brand', name: 'نولايا'}).products[0].brand, 'نولايا');
  assert.equal(branded({'@id': '#brand'}, {'@id': '#brand', '@value': 'نولايا'}).products[0].brand, 'نولايا');
  const bare = branded({value: 'نولايا'});
  assert.equal(bare.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(bare.products[0].brand, undefined);
  const disagree = branded({'@id': '#brand', name: 'محلي'}, {'@id': '#brand', name: 'نولايا'});
  assert.equal(disagree.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(disagree.products[0].brand, undefined);
  assert.equal(disagree.products[0].offers[0].identity.brand, undefined);
  assert.ok(disagree.warnings.includes('ambiguous-structured-data'));
  const missing = branded({'@id': '#missing'});
  assert.equal(missing.products[0].offers[0].price.amountHalalas, 25050);
  assert.equal(missing.products[0].brand, undefined);
  assert.equal(missing.warnings.includes('ambiguous-structured-data'), false);
});

test('unresolved fragment image IDs cannot become product-page photos', () => {
  const source = 'https://shop.sa/p';
  const baseline = extractProducts(page(product()), source, when).products[0];
  const pictured = (image: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [product({image}), ...nodes]}), source, when);
  for (const id of ['#missing', '/p#missing', source + '#missing', '?color=black#missing', '//shop.sa/p#missing']) {
    const item = pictured({'@id': id}).products[0];
    assert.equal(item.imageUrl, undefined, id);
    assert.equal(item.imageUrls, undefined, id);
    assert.equal(item.id, baseline.id, id);
    assert.deepEqual(item.offers, baseline.offers, id);
  }
  for (const [reference, definition] of [[source + '#photo', '#photo'], ['#photo', source + '#photo'], ['/p#photo', '#photo']]) {
    const item = pictured({'@id': reference}, {'@id': definition, '@type': 'ImageObject', contentUrl: '/front.jpg'}).products[0];
    assert.deepEqual(item.imageUrls, ['https://shop.sa/front.jpg'], reference);
    assert.deepEqual(item.offers, baseline.offers, reference);
  }
  for (const image of [{'@id': '/front.jpg'}, {'@id': 'https://shop.sa/front.jpg'}, {'@value': '/front.jpg'}]) {
    const item = pictured(image).products[0];
    assert.equal(item.imageUrl, 'https://shop.sa/front.jpg', JSON.stringify(image));
    assert.deepEqual(item.offers, baseline.offers);
  }
  for (const url of ['javascript:alert(1)', 'http://shop.sa/a.jpg', 'https://127.0.0.1/a.jpg', 'https://host.local/a.jpg', 'https://shop.example/a.jpg', 'https://user:secret@shop.sa/a.jpg']) {
    for (const key of ['@id', '@value']) {
      const item = pictured({[key]: url}).products[0];
      assert.equal(item.imageUrl, undefined, key + ': ' + url);
      assert.deepEqual(item.offers, baseline.offers);
    }
  }
  const conflict = pictured({'@id': source + '#photo'}, {'@id': '#photo', contentUrl: '/one.jpg'}, {'@id': '#photo', contentUrl: '/two.jpg'});
  assert.equal(conflict.products[0].imageUrl, undefined);
  assert.deepEqual(conflict.products[0].offers, baseline.offers);
  assert.ok(conflict.warnings.includes('ambiguous-structured-data'));
});


test('explicit non-image entities cannot supply Product photos', () => {
  const source = 'https://shop.sa/p';
  const pictured = (image: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({image, brand: 'نولايا'}), ...nodes
  ]}), source, when).products[0];
  const types = ['Product', 'ProductGroup', 'ProductModel', 'IndividualProduct', 'Vehicle',
    'Offer', 'AggregateOffer', 'OfferCatalog', 'Person', 'Brand', 'Organization', 'WebPage'];
  for (const type of types) {
    for (const spelling of [type, `https://schema.org/${type}`, ` http://schema.org/${type}/ `, `https://schema.org#${type}`]) {
      for (const field of ['url', 'contentUrl', '@value']) {
        const node = {'@type': spelling, [field]: '/unrelated.jpg'};
        for (const item of [pictured(node), pictured({'@id': '#entity'}, {'@id': '#entity', ...node})]) {
          assert.equal(item.imageUrl, undefined, `${spelling} ${field}`);
          assert.equal(item.imageUrls, undefined, `${spelling} ${field}`);
          assert.equal(item.offers[0].price.amountHalalas, 25050);
          assert.equal(item.brand, 'نولايا');
          assert.equal(item.offers[0].identity.brand, 'نولايا');
        }
      }
    }
  }
});

test('contradictory image identities cannot fall back to a URL or win through graph order', () => {
  const source = 'https://shop.sa/p';
  const pictured = (image: unknown, ...nodes: unknown[]) => extractProducts(page({'@graph': [
    product({image}), ...nodes
  ]}), source, when).products[0];
  for (const type of ['Person', 'WebPage', 'Offer']) {
    const bare = pictured({'@id': '/entity.jpg', '@type': type});
    assert.equal(bare.imageUrl, undefined, type + ' non-fragment identity');
    const mixed = pictured({'@type': ['ImageObject', type], contentUrl: '/wrong.jpg'});
    assert.equal(mixed.imageUrl, undefined, type + ' mixed type');
    const definition = {'@id': '#entity', '@type': type};
    const address = {'@id': source + '#entity', '@type': 'ImageObject', contentUrl: '/wrong.jpg'};
    for (const nodes of [[definition, address], [address, definition]]) {
      const item = pictured([{'@id': '#entity'}, '/actual.jpg'], ...nodes);
      assert.deepEqual(item.imageUrls, ['https://shop.sa/actual.jpg'], type + ' split identity');
      assert.equal(item.offers[0].price.amountHalalas, 25050);
    }
  }
});

test('image type guards preserve scoped prefix resets and foreign namespaces', () => {
  const source = 'https://shop.sa/p';
  const schema = {schema: 'https://schema.org/'};
  const pictured = (type: unknown, rootContext: unknown, nodeContext?: unknown) => extractProducts(page({
    '@context': rootContext, '@graph': [product({image: {'@id': '#entity'}}),
      {'@id': '#entity', '@type': type, contentUrl: '/actual.jpg',
        ...(nodeContext === undefined ? {} : {'@context': nodeContext})}]
  }), source, when).products[0];
  for (const type of ['schema:Person', 'schema:WebPage', ' schema:Offer/ ']) {
    assert.equal(pictured(type, schema).imageUrl, undefined, String(type));
  }
  assert.equal(pictured('s:Person', {s: {'@id': 'https://schema.org/', '@prefix': true}}).imageUrl, undefined);
  assert.equal(pictured('schema:Person', ['https://schema.org', schema]).imageUrl, undefined);
  for (const nodeContext of [null, {schema: null}, {schema: 'https://merchant.sa/ns/'},
      {schema: {'@id': 'https://schema.org/', '@prefix': false}}, 'https://merchant.sa/context']) {
    assert.equal(pictured('schema:Person', schema, nodeContext).imageUrl, 'https://shop.sa/actual.jpg');
  }
  for (const type of ['https://merchant.sa/Person', 'https://merchant.sa/WebPage', 'unknown:Person']) {
    assert.equal(pictured(type, schema).imageUrl, 'https://shop.sa/actual.jpg', type);
  }
  assert.equal(pictured('schema:Person', {}).imageUrl, 'https://shop.sa/actual.jpg');
  assert.equal(pictured('https://schema.org/Person', schema, {schema: null}).imageUrl, undefined);
});

test('image guards retain supported declared photos without claiming MIME validation', () => {
  const source = 'https://shop.sa/p';
  const valid = ['/a', {'@value': '/a'}, {'@id': '/a'}, {contentUrl: '/a'}, {url: '/a'},
    {'@type': 'ImageObject', contentUrl: '/a'}, {'@type': 'https://schema.org/ImageObject', url: '/a'},
    {'@type': 'http://www.w3.org/2001/XMLSchema#anyURI', '@value': '/a'},
    {'@type': ['ImageObject', 'https://merchant.sa/Person'], contentUrl: '/a'}];
  for (const image of valid) {
    const item = extractProducts(page(product({image, brand: 'نولايا'})), source, when).products[0];
    assert.equal(item.imageUrl, 'https://shop.sa/a', JSON.stringify(image));
    assert.equal(item.offers[0].price.amountHalalas, 25050);
    assert.equal(item.brand, 'نولايا');
  }
  const referenced = extractProducts(page({'@context': {s: 'https://schema.org/'}, '@graph': [
    product({image: {'@id': '#image'}}),
    {'@id': '#image', '@type': 's:ImageObject', contentUrl: '/a'}
  ]}), source, when).products[0];
  assert.equal(referenced.imageUrl, 'https://shop.sa/a');
});

test('image type guards honor explicit bare aliases and null mappings', () => {
  const source = 'https://merchant.sa/abaya';
  for (const definition of ['https://merchant.sa/types/Person', {'@id': 'https://merchant.sa/types/Person'},
    'https://schema.org/ImageObject', {'@id': 'https://schema.org/ImageObject'}, null, {'@id': null}]) {
    const image = {'@context': {'@vocab': 'https://schema.org/', Person: definition},
      '@type': ['https://schema.org/ImageObject', 'Person'], contentUrl: '/actual.jpg'};
    const p = extractProducts(page(product({image, brand: 'نولايا'})), source, when).products[0];
    assert.equal(p.imageUrl, 'https://merchant.sa/actual.jpg', JSON.stringify(definition));
    assert.equal(p.offers[0].price.amountHalalas, 25050);
    assert.equal(p.brand, 'نولايا');
    assert.equal(p.offers[0].identity.brand, 'نولايا');
  }
});

test('arbitrary local aliases cannot conceal non-image entities and freeze their declared prefix meaning', () => {
  const source = 'https://merchant.sa/abaya';
  const contexts = [{human: 'https://schema.org/Person'}, {human: {'@id': 'http://schema.org#Person'}},
    {s: 'https://schema.org/', human: 's:Person'}, {human: 's:Person', s: 'https://schema.org/'},
    {s: 'https://schema.org#', human: 's:Person'}, {human: 's:Person', s: 'https://schema.org#'}];
  for (const context of contexts) for (const reverse of [false, true]) {
    const facts = [
      {'@id': '#entity', '@context': context, '@type': 'human'},
      {'@id': source + '?utm_source=review#entity', '@type': 'ImageObject', contentUrl: '/wrong.jpg'},
    ];
    const result = extractProducts(page({'@graph': [product({image: [{'@id': '#entity'}, '/actual.jpg']}),
      ...(reverse ? [...facts].reverse() : facts)]}), source, when);
    assert.deepEqual(result.products[0].imageUrls, ['https://merchant.sa/actual.jpg']);
    assert.equal(result.products[0].offers[0].price.amountHalalas, 25050);
  }
  const inherited = {s: 'https://schema.org/', human: 's:Person'};
  const image = {'@context': {s: 'https://merchant.sa/'}, '@type': 'human', contentUrl: '/wrong.jpg'};
  assert.equal(extractProducts(page({'@context': inherited, '@graph': [product({image})]}), source, when).products[0].imageUrl, undefined);
});

test('image type guards distinguish explicit vocabularies, null terms and whole-context resets', () => {
  const source = 'https://merchant.sa/abaya';
  const extract = (context: unknown, inherited: unknown = {}) => extractProducts(page({'@context': inherited,
    '@graph': [product({image: {'@context': context, '@type': ['https://schema.org/ImageObject', 'Person'], contentUrl: '/actual.jpg'}})]}), source, when).products[0];
  for (const vocab of ['https://merchant.sa/types/', null]) {
    assert.equal(extract({'@vocab': vocab}).imageUrl, 'https://merchant.sa/actual.jpg');
  }
  for (const vocab of ['https://schema.org/', 'http://schema.org/', 'https://schema.org#', 'http://schema.org#']) {
    assert.equal(extract({'@vocab': vocab}).imageUrl, undefined);
    assert.equal(extract({'@vocab': vocab, Person: null}).imageUrl, 'https://merchant.sa/actual.jpg');
  }
  const foreign = {Person: 'https://merchant.sa/types/Person'};
  assert.equal(extract(undefined, foreign).imageUrl, 'https://merchant.sa/actual.jpg');
  assert.equal(extract({}, foreign).imageUrl, 'https://merchant.sa/actual.jpg');
  assert.equal(extract(null, foreign).imageUrl, undefined); // Empty context restores legacy unbound-bare shorthand.
  assert.equal(extract([foreign, null]).imageUrl, undefined);
  assert.equal(extract([null, foreign]).imageUrl, 'https://merchant.sa/actual.jpg');
  assert.equal(extract({Person: null}, foreign).imageUrl, 'https://merchant.sa/actual.jpg');
  assert.equal(extract({'@vocab': null}, {'@vocab': 'https://schema.org/'}).imageUrl, 'https://merchant.sa/actual.jpg');
  assert.equal(extract({}, {'@vocab': 'https://merchant.sa/'}).imageUrl, 'https://merchant.sa/actual.jpg');
  assert.equal(extract(null, {'@vocab': 'https://merchant.sa/'}).imageUrl, undefined);
});

test('declared slash and hash prefixes reject non-image fallback while resets remain scoped', () => {
  const source = 'https://merchant.sa/abaya';
  for (const namespace of ['https://schema.org/', 'http://schema.org/', 'https://schema.org#', 'http://schema.org#']) {
    for (const definition of [namespace, {'@id': namespace, '@prefix': true}]) {
      const context = {s: definition};
      for (const image of [{'@type': 's:Person', contentUrl: '/wrong.jpg'}, {'@id': '/wrong.jpg', '@type': 's:Person'}]) {
        assert.equal(extractProducts(page({'@context': context, '@graph': [product({image})]}), source, when).products[0].imageUrl, undefined);
      }
      for (const reset of [null, {s: null}, {s: {'@id': null}}, {s: 'https://merchant.sa/'}, {s: {'@id': namespace, '@prefix': false}}]) {
        const image = {'@context': reset, '@type': 's:Person', contentUrl: '/actual.jpg'};
        assert.equal(extractProducts(page({'@context': context, '@graph': [product({image})]}), source, when).products[0].imageUrl, 'https://merchant.sa/actual.jpg');
      }
    }
  }
});

test('the same local namespace rules protect brand evidence without changing independent price or photos', () => {
  const source = 'https://merchant.sa/abaya';
  for (const context of [{Person: 'https://merchant.sa/Person'}, {Person: null}, {'@vocab': 'https://merchant.sa/'}]) {
    const brand = {'@context': context, '@type': 'Person', name: 'نولايا'};
    const p = extractProducts(page(product({brand, image: '/actual.jpg'})), source, when).products[0];
    assert.equal(p.brand, 'نولايا'); assert.equal(p.offers[0].identity.brand, 'نولايا');
    assert.equal(p.offers[0].price.amountHalalas, 25050); assert.equal(p.imageUrl, 'https://merchant.sa/actual.jpg');
  }
  for (const type of ['Person', 'ImageObject']) {
    const brand = {'@context': {entity: 'https://schema.org/' + type}, '@type': 'entity', name: 'Not a brand'};
    const p = extractProducts(page(product({brand, image: '/actual.jpg'})), source, when).products[0];
    assert.equal(p.brand, undefined); assert.equal(p.offers[0].identity.brand, undefined);
    assert.equal(p.offers[0].price.amountHalalas, 25050); assert.equal(p.imageUrl, 'https://merchant.sa/actual.jpg');
  }
});

test('referenced non-brand entity names cannot become product or offer brands', () => {
  const source = 'https://shop.sa/p';
  const baseline = extractProducts(page(product()), source, when).products[0];
  const branded = (brand: unknown, ...nodes: unknown[]) => {
    const result = extractProducts(page({'@graph': [product({brand}), ...nodes]}), source, when);
    return result.products.find(item => item.id === baseline.id)!;
  };
  for (const type of ['Product', 'ProductGroup', 'ProductModel', 'IndividualProduct', 'Vehicle', 'Offer', 'AggregateOffer', 'OfferCatalog', 'Person', 'ImageObject', 'WebPage']) {
    for (const spelling of [type, 'https://schema.org/' + type, ['Thing', 'http://schema.org/' + type], ' http://schema.org/' + type + '/ ']) {
      const item = branded({'@id': source + '#entity'}, {'@id': '#entity', '@type': spelling, name: 'Unrelated node name'});
      assert.equal(item.brand, undefined, JSON.stringify(spelling));
      assert.equal(item.offers[0].identity.brand, undefined, JSON.stringify(spelling));
      assert.deepEqual(item.offers, baseline.offers, JSON.stringify(spelling));
    }
  }
  for (const type of ['Brand', 'Organization', 'ClothingStore']) {
    const item = branded({'@id': '#brand'}, {'@id': source + '#brand', '@type': type, name: 'نولايا'});
    assert.equal(item.brand, 'نولايا', type);
    assert.equal(item.offers[0].identity.brand, 'نولايا', type);
    assert.equal(item.offers[0].price.amountHalalas, 25050, type);
    assert.equal(item.offers[0].id, baseline.offers[0].id, type);
  }
  for (const brand of ['نولايا', {name: 'نولايا'}, {'@value': 'نولايا', '@language': 'ar'}, {'@type': 'http://www.w3.org/2001/XMLSchema#string', '@value': 'نولايا'}]) {
    const item = branded(brand);
    assert.equal(item.brand, 'نولايا', JSON.stringify(brand));
    assert.equal(item.offers[0].identity.brand, 'نولايا', JSON.stringify(brand));
    assert.equal(item.offers[0].price.amountHalalas, 25050);
  }
  assert.equal(branded({'@id': '#brand'}, {'@id': '#brand', name: 'نولايا'}).brand, 'نولايا');
  assert.equal(branded({'@id': '#brand'}, {'@id': '#brand', '@value': 'نولايا'}).brand, 'نولايا');
});

test('brand compact types use only explicitly declared scoped Schema.org prefixes', () => {
  const source = 'https://shop.sa/p';
  const context = {'@vocab': 'https://schema.org/', schema: 'https://schema.org/'};
  const baseline = extractProducts(page(product()), source, when).products[0];
  const branded = (type: unknown, rootContext: unknown = context, nodeContext?: unknown) => {
    const node = {'@id': '#entity', '@type': type, name: 'Declared node name',
      ...(nodeContext === undefined ? {} : {'@context': nodeContext})};
    const result = extractProducts(page({'@context': rootContext, '@graph': [product({brand: {'@id': '#entity'}}), node]}), source, when);
    return result.products.find(item => item.id === baseline.id)!;
  };
  for (const type of ['schema:Person', 'schema:Vehicle', 'schema:WebPage', ' schema:OfferCatalog/ ']) {
    const item = branded(type);
    assert.equal(item.brand, undefined, String(type));
    assert.deepEqual(item.offers, baseline.offers, String(type));
  }
  for (const type of ['schema:Brand', 'schema:Organization', 'schema:ClothingStore', ' https://schema.org/Organization/ ']) {
    const item = branded(type);
    assert.equal(item.brand, 'Declared node name', type);
    assert.equal(item.offers[0].identity.brand, 'Declared node name', type);
    assert.equal(item.offers[0].price.amountHalalas, 25050, type);
  }
  // Unknown, shadowed and reset prefixes are not silently assumed to mean Schema.org.
  for (const [rootContext, nodeContext] of [
    [{'@vocab': 'https://schema.org/'}, undefined],
    [{schema: 'https://merchant.sa/vocabulary/'}, undefined],
    [context, {schema: 'https://merchant.sa/vocabulary/'}],
    [context, null],
    [context, {schema: {'@id': 'https://schema.org/', '@prefix': false}}],
  ]) {
    assert.equal(branded('schema:Person', rootContext, nodeContext).brand, 'Declared node name');
  }
  assert.equal(branded('schema:Person', {'@vocab': 'https://schema.org/'}, {schema: 'https://schema.org/'}).brand, undefined);
  assert.equal(branded('s:Person', {s: {'@id': 'https://schema.org/', '@prefix': true}}).brand, undefined);
  assert.equal(branded('schema:Person', ['https://schema.org', {schema: 'https://schema.org/'}]).brand, undefined);
  const inline = extractProducts(page({'@context': context, ...product({brand: {'@type': 'schema:Person', name: 'Person name'}})}), source, when).products[0];
  assert.equal(inline.brand, undefined);
  assert.deepEqual(inline.offers, baseline.offers);
});

test('relative and absolute JSON-LD IDs resolve to the same declared offer', () => {
  for (const [reference, definition] of [['#offer', 'https://shop.sa/p#offer'], ['https://shop.sa/p#offer', '#offer']]) {
    const result = extractProducts(page({ '@graph': [
      { '@id': definition, '@type': 'Offer', price: '120', priceCurrency: 'SAR' },
      product({ offers: { '@id': reference } }),
    ] }), 'https://shop.sa/p', when);
    assert.equal(result.products[0].offers[0]?.price.amountHalalas, 12000);
  }
});

test('typed references and split JSON-LD definitions preserve facts while conflicts fail closed', () => {
  const item = product({ offers: { '@id': '#offer', '@type': 'Offer' } });
  const price = { '@id': '#offer', '@type': 'Offer', price: '120' };
  const currency = { '@id': '#offer', priceCurrency: 'SAR' };
  for (const graph of [[price, currency, item], [item, currency, price]]) {
    const result = extractProducts(page({ '@graph': graph }), 'https://shop.sa/p', when);
    assert.equal(result.products[0].offers[0]?.price.amountHalalas, 12000);
  }
  const conflict = extractProducts(page({ '@graph': [item, price, currency,
    { '@id': '#offer', price: '150' }] }), 'https://shop.sa/p', when);
  assert.equal(conflict.products[0].offers.length, 0);
  assert.ok(conflict.warnings.includes('ambiguous-structured-data'));
});

test('aggregate parent eligibility is never lost when extracting exact child offers', () => {
  for (const condition of [{ validForMemberTier: { '@id': '#gold' } }, { eligibleQuantity: { minValue: 3 } }]) {
    const result = extractProducts(page(product({ offers: { '@type': 'AggregateOffer', ...condition, offers: [{
      '@type': 'Offer', price: '100', priceCurrency: 'SAR', priceSpecification: { valueAddedTaxIncluded: true },
      shippingDetails: { shippingDestination: { addressCountry: 'SA' }, shippingRate: { value: '0', currency: 'SAR' } },
    }] } })), 'https://shop.sa/p', when);
    assert.equal(result.products[0].offers[0].price.amountHalalas, null);
    assert.equal(result.products[0].offers[0].shipping.amountHalalas, null);
    assert.ok(result.warnings.includes('conditional-price-unverified'));
  }
});

test('conditional, instalment and reference prices do not become exact single-item prices', () => {
  const specifications = [
    { priceType: 'https://schema.org/ListPrice' },
    { billingDuration: 'P12M' },
    { billingIncrement: 1 },
    { referenceQuantity: { value: 10, unitCode: 'C62' } },
    { validForMemberTier: { '@id': '#members' } },
  ];
  for (const condition of specifications) {
    const result = extractProducts(page(product({ offers: { priceCurrency: 'SAR',
      priceSpecification: { '@type': 'UnitPriceSpecification', price: '20', valueAddedTaxIncluded: true, ...condition } } })), 'https://shop.sa/p', when);
    assert.equal(result.products[0].offers[0].price.amountHalalas, null, JSON.stringify(condition));
  }
  const quantity = extractProducts(page(product({ offers: { price: '20', priceCurrency: 'SAR',
    eligibleQuantity: { minValue: 3 } } })), 'https://shop.sa/p', when);
  assert.equal(quantity.products[0].offers[0].price.amountHalalas, null);
});

test('an explicit current offer price does not inherit VAT from a different reference price', () => {
  const result = extractProducts(page(product({ offers: { price: '100', priceCurrency: 'SAR',
    priceSpecification: { price: '200', priceCurrency: 'SAR', priceType: 'https://schema.org/ListPrice', valueAddedTaxIncluded: true } } })), 'https://shop.sa/p', when);
  assert.equal(result.products[0].offers[0].price.amountHalalas, 10000);
  assert.equal(result.products[0].offers[0].price.vat, 'unknown');
});

test('restricted shipping quotes never become nationwide Saudi delivery', () => {
  const base = { price: '120', priceCurrency: 'SAR', shippingDetails: {
    shippingDestination: { addressCountry: 'SA' }, shippingRate: { value: '0', currency: 'SAR' } } };
  for (const extra of [{ postalCodePrefix: '12' }, { postalCodeRange: { postalCodeBegin: '10000', postalCodeEnd: '19999' } }, { addressLocality: 'Riyadh' }]) {
    const input = { ...base, shippingDetails: { ...base.shippingDetails, shippingDestination: { addressCountry: 'SA', ...extra } } };
    const result = extractProducts(page(product({ offers: input })), 'https://shop.sa/p', when).products[0].offers[0];
    assert.equal(result.shipping.amountHalalas, null, JSON.stringify(extra));
  }
  for (const level of ['offer', 'detail', 'rate']) {
    const input = structuredClone(base);
    const target: Record<string, unknown> = level === 'offer' ? input : level === 'detail' ? input.shippingDetails : input.shippingDetails.shippingRate;
    target.eligibleTransactionVolume = { minPrice: '500', priceCurrency: 'SAR' };
    const result = extractProducts(page(product({ offers: input })), 'https://shop.sa/p', when).products[0].offers[0];
    assert.equal(result.shipping.amountHalalas, null, level);
  }
});

test('ratings and counts accept numeric evidence without coercing booleans or arrays', () => {
  for (const aggregateRating of [{ ratingValue: true, reviewCount: 12 }, { ratingValue: 4.5, reviewCount: true },
    { ratingValue: [4.5], reviewCount: [12] }, { ratingValue: 0, reviewCount: 12, worstRating: null }]) {
    const result = extractProducts(page(product({ aggregateRating })), 'https://shop.sa/p', when).products[0].offers[0];
    assert.equal(result.review, undefined);
  }
});


test('ambiguous aggregate-rating references never recover conflicting raw facts', () => {
  const conflictingRating = product({ aggregateRating: { '@id': '#rating', ratingValue: 5, reviewCount: 100 } });
  for (const graph of [
    [conflictingRating, { '@id': '#rating', ratingValue: 1, reviewCount: 100 }],
    [{ '@id': '#rating', ratingValue: 1, reviewCount: 100 }, conflictingRating],
  ]) {
    const result = extractProducts(page({ '@graph': graph }), 'https://shop.sa/p', when);
    assert.equal(result.products[0].offers[0].review, undefined);
    assert.ok(result.warnings.includes('ambiguous-structured-data'));
  }
});

test('unresolved offer-item references never inherit the parent product variant', () => {
  for (const itemOffered of [{ '@id': '#variant' }, { '@id': '#missing' }, null, 'https://shop.sa/variant']) {
    const item = product({ offers: { price: '100', priceCurrency: 'SAR', itemOffered } });
    const result = extractProducts(page({ '@graph': [item, { '@id': '#variant', size: 'M' }, { '@id': '#variant', size: 'S' }] }), 'https://shop.sa/p', when);
    assert.equal(result.products[0].offers.length, 0, JSON.stringify(itemOffered));
    assert.ok(result.warnings.includes('unresolved-offer-item'));
  }
  const inline = extractProducts(page(product({ offers: { price: '100', priceCurrency: 'SAR',
    itemOffered: { size: '54', color: 'sage', sku: 'SAGE-54' } } })), 'https://shop.sa/p', when);
  assert.deepEqual(inline.products[0].offers[0].variant, { size: '54', color: 'sage' });
});

test('equivalent graph references deduplicate without renumbering ordinary definitions', () => {
  const source = 'https://shop.sa/p';
  // Fixed pre-change IDs protect saved products and price watches from a blanket migration.
  for (const [prefix, productId, offerId] of [
    ['', 'product-d85cda18d26d03be4527c4f9', 'offer-64635d82305f26ffa0f20583'],
    [source, 'product-d87b0363776390ffe73f3c74', 'offer-8e736a4046aab0b014b82b10'],
  ]) {
    const definition = product({ '@id': prefix + '#product', offers: { '@id': prefix + '#offer', '@type': 'Offer', price: '100', priceCurrency: 'SAR' } });
    const original = extractProducts(page(definition), source, when).products[0];
    assert.equal(original.id, productId);
    assert.equal(original.offers[0].id, offerId);
    const productReference = { '@type': 'Product', '@id': (prefix ? '' : source) + '#product' };
    for (const graph of [[definition, productReference], [productReference, definition]]) {
      const result = extractProducts(page({ '@graph': graph }), source, when);
      assert.equal(result.products.length, 1);
      assert.equal(result.products[0].id, productId);
      assert.equal(result.products[0].offers[0].id, offerId);
    }
    const offerDefinition = { '@type': 'Offer', '@id': prefix + '#offer', price: '100', priceCurrency: 'SAR' };
    const linkedProduct = product({ '@id': prefix + '#product', offers: [{ '@id': '#offer' }, { '@id': source + '#offer' }] });
    for (const graph of [[offerDefinition, linkedProduct], [linkedProduct, offerDefinition]]) {
      const result = extractProducts(page({ '@graph': graph }), source, when).products[0];
      assert.equal(result.offers.length, 1);
      assert.equal(result.offers[0].id, offerId);
    }
  }
});

test('declared offer and current-price validity windows govern exact prices', () => {
  const base = { '@type': 'Offer', availability: 'https://schema.org/InStock',
    priceSpecification: { '@type': 'UnitPriceSpecification', price: '100', priceCurrency: 'SAR', valueAddedTaxIncluded: true } };
  const conditions = [
    { validThrough: '2026-01-01T00:00:00Z' },
    { validFrom: '2027-01-01T00:00:00Z' },
    { validThrough: 'not-a-date' },
    { validFrom: '2026-02-30' },
    { validThrough: false },
    { validFrom: null },
    { validFrom: '2026-11-17T09:00:00' },
    { validFrom: '2026-11-18', validThrough: '2026-11-17' },
  ];
  for (const condition of conditions) for (const level of ['offer', 'priceSpecification']) {
    const input = level === 'offer' ? { ...base, ...condition } : { ...base, priceSpecification: { ...base.priceSpecification, ...condition } };
    const result = extractProducts(page(product({ offers: input })), 'https://shop.sa/p', when).products[0].offers[0];
    assert.equal(result.price.amountHalalas, null, level + ' ' + JSON.stringify(condition));
  }
  const active = extractProducts(page(product({ offers: { ...base, validFrom: '2026-11-17',
    priceSpecification: { ...base.priceSpecification, validThrough: '2026-11-17' } } })), 'https://shop.sa/p', when).products[0].offers[0];
  assert.equal(active.price.amountHalalas, 10000);
  assert.equal(active.price.validUntil, '2026-11-17');
});

test('aggregate and child expiry are intersected and retained after inspection', () => {
  const child = { '@type': 'Offer', price: '100', priceCurrency: 'SAR', priceValidUntil: '2026-12-31',
    availability: 'https://schema.org/InStock',
    shippingDetails: { shippingDestination: { addressCountry: 'SA' }, shippingRate: { value: '0', currency: 'SAR' } } };
  for (const condition of [
    { priceValidUntil: '2026-01-01' }, { validFrom: '2027-01-01' }, { validThrough: 'invalid' },
    { priceSpecification: { price: '100', priceCurrency: 'SAR', validThrough: '2026-01-01' } },
  ]) {
    const result = extractProducts(page(product({ offers: { '@type': 'AggregateOffer', ...condition, offers: [child] } })), 'https://shop.sa/p', when);
    assert.equal(result.products[0].offers[0].price.amountHalalas, null, JSON.stringify(condition));
  }
  const result = extractProducts(page(product({ offers: { '@type': 'AggregateOffer', validThrough: '2026-11-18',
    offers: [{ ...child, priceSpecification: { valueAddedTaxIncluded: true, validThrough: '2026-11-17T10:00:00Z' } }] } })), 'https://shop.sa/p', when);
  const offer = result.products[0].offers[0];
  assert.equal(offer.price.amountHalalas, 10000);
  assert.equal(offer.price.validUntil, '2026-11-17T10:00:00Z');
  assert.equal(calculateTotal(offer, { now: Date.parse(when), destination: 'SA' }).totalHalalas, 10000);
  const later = calculateTotal(offer, { now: Date.parse('2026-11-17T10:00:00.001Z'), destination: 'SA' });
  assert.equal(later.totalHalalas, null);
  assert.ok(later.issues.includes('price-expired'));
});

test('unrelated price-specification dates do not invalidate an explicit current price', () => {
  for (const priceType of [undefined, 'https://schema.org/ListPrice']) {
    const priceSpecification = { price: '200', priceCurrency: 'SAR', priceType,
      valueAddedTaxIncluded: true, validThrough: '2020-01-01' };
    const current = { price: '100', priceCurrency: 'SAR' };
    for (const offers of [
      { ...current, priceSpecification },
      { '@type': 'AggregateOffer', priceSpecification, offers: [current] },
    ]) {
      const result = extractProducts(page(product({ offers })), 'https://shop.sa/p', when).products[0].offers[0];
      assert.equal(result.price.amountHalalas, 10000);
      assert.equal(result.price.vat, 'unknown');
      assert.equal(result.price.validUntil, undefined);
    }
  }
});

test('price windows include their exact endpoints and use Saudi midnight for date-only starts', () => {
  for (const [validFrom, validThrough, checks] of [
    ['2026-11-17T09:00:00Z', '2026-11-17T09:00:00Z', [
      ['2026-11-17T08:59:59.999Z', false], ['2026-11-17T09:00:00Z', true], ['2026-11-17T09:00:00.001Z', false],
    ]],
    ['2026-11-17', '2026-11-17', [
      ['2026-11-16T20:59:59.999Z', false], ['2026-11-16T21:00:00Z', true],
      ['2026-11-17T20:59:59.999Z', true], ['2026-11-17T21:00:00Z', false],
    ]],
  ] as const) {
    const input = page(product({ offers: { price: '100', priceCurrency: 'SAR', validFrom, validThrough } }));
    for (const [observedAt, active] of checks) {
      const result = extractProducts(input, 'https://shop.sa/p', observedAt).products[0].offers[0];
      assert.equal(result.price.amountHalalas, active ? 10000 : null, observedAt);
    }
  }
});

test('fallback product identities cannot hide conflicting exact offers behind first-wins deduplication', () => {
  const offer = { priceCurrency: 'SAR', availability: 'https://schema.org/InStock',
    priceSpecification: { valueAddedTaxIncluded: true },
    shippingDetails: { shippingDestination: { addressCountry: 'SA' }, shippingRate: { value: '0', currency: 'SAR' } } };
  for (const sku of ['SHARED-MODEL', undefined]) for (const prices of [['100', '200'], ['200', '100']]) {
    const records = prices.map(price => product({ sku, offers: { ...offer, price } }));
    const result = extractProducts(page({ '@graph': records }), 'https://shop.sa/p', when);
    assert.equal(result.products.length, 1);
    assert.equal(result.products[0].offers.length, 1);
    const extracted = result.products[0].offers[0];
    assert.equal(extracted.price.amountHalalas, null);
    assert.equal(extracted.shipping.amountHalalas, null);
    assert.equal(extracted.availability, 'unknown');
    assert.equal(calculateTotal(extracted, { now: Date.parse(when), destination: 'SA' }).totalHalalas, null);
    assert.ok(result.warnings.includes('ambiguous-offer-variants'));
  }
});

test('fallback product merging preserves identical IDs and distinct variants within the offer bound', () => {
  const first = product({ size: '54' });
  const original = extractProducts(page(first), 'https://shop.sa/p', when).products[0];
  const duplicate = extractProducts(page({ '@graph': [first, first] }), 'https://shop.sa/p', when);
  assert.deepEqual(duplicate.products, [original]);
  assert.equal(duplicate.warnings.includes('ambiguous-offer-variants'), false);
  const second = product({ size: '56' });
  for (const records of [[first, second], [second, first]]) {
    const result = extractProducts(page({ '@graph': records }), 'https://shop.sa/p', when);
    assert.equal(result.products.length, 1);
    assert.deepEqual(result.products[0].offers.map(offer => offer.variant.size).sort(), ['54', '56']);
    assert.equal(new Set(result.products[0].offers.map(offer => offer.id)).size, 2);
    assert.ok(result.products[0].offers.every(offer => offer.price.amountHalalas === 25050));
    assert.equal(result.warnings.includes('ambiguous-offer-variants'), false);
  }
  const bounded = extractProducts(page({ '@graph': Array.from({ length: 35 }, (_, i) => product({ size: String(i + 1) })) }), 'https://shop.sa/p', when);
  assert.equal(bounded.products.length, 1);
  assert.equal(bounded.products[0].offers.length, 30);
});

test('tracking-free source and offer URLs keep saved refresh identities stable without erasing variants', () => {
  const canonical = 'https://shop.sa/p?variant=56&affiliate=partner&ref=collection';
  const tracked = canonical + '&utm_source=discovery&gclid=click&SrsltId=search';
  const input = (url: string) => page(product({url, offers: {price: '250.50', priceCurrency: 'SAR', url}}));
  const clean = extractProducts(input(canonical), canonical, when).products[0];
  const first = extractProducts(input(tracked), tracked, when).products[0];
  assert.deepEqual(first, clean);
  assert.equal(first.sourceUrl, canonical);
  assert.equal(first.offers[0].url, canonical);
  const refreshed = extractProducts(input(canonical), first.sourceUrl, when).products[0];
  assert.equal(refreshed.id, first.id);
  assert.equal(refreshed.offers[0].id, first.offers[0].id);
  for (const changed of [canonical.replace('56', '58'), canonical.replace('partner', 'other'), canonical.replace('collection', 'other')]) {
    const other = extractProducts(input(changed), changed, when).products[0];
    assert.notEqual(other.id, first.id, changed);
    assert.equal(other.sourceUrl, changed);
  }
});

test('tracking in absolute and relative graph references does not renumber canonical definitions', () => {
  for (const prefix of ['https://shop.sa/p', '/p', '../p', '']) {
    const normal = prefix + '?variant=56#product';
    const tracked = prefix + '?variant=56&utm_campaign=sale#product';
    const normalOffer = prefix + '?variant=56#offer';
    const trackedOffer = prefix + '?variant=56&gclid=click#offer';
    const input = (productId: string, offerId: string) => page({'@graph': [
      product({'@id': productId, offers: {'@id': offerId}}),
      {'@type': 'Offer', '@id': offerId, price: '250.50', priceCurrency: 'SAR'},
    ]});
    const clean = extractProducts(input(normal, normalOffer), 'https://shop.sa/p', when).products[0];
    const tagged = extractProducts(input(tracked, trackedOffer), 'https://shop.sa/p', when).products[0];
    assert.deepEqual(tagged, clean, prefix);
  }
  const clean = extractProducts(page(product({'@id': '#product'})), 'https://shop.sa/p', when).products[0];
  const tracked = extractProducts(page(product({'@id': '?utm_source=discovery#product'})), 'https://shop.sa/p', when).products[0];
  assert.equal(tracked.id, clean.id);
});

test('classification budgets reject unvisited image objects before URL fallbacks', () => {
  const source = 'https://merchant.sa/abaya';
  const extract = (document: unknown) => extractProducts(page(document), source, when).products[0];
  const noise = () => Array.from({length: 2000}, () => ({}));
  const atDepthLimit = (document: unknown): unknown => {
    let nested = document;
    for (let depth = 0; depth < 16; depth++) nested = {child: nested};
    return nested;
  };
  for (const image of [
    {'@type': 'Person', contentUrl: '/wrong.jpg'},
    {'@type': 'Person', '@value': '/wrong.jpg'},
    {'@type': 'Person', '@id': '/wrong.jpg'},
  ]) {
    for (const document of [
      product({brand: 'Nulaya', noise: noise(), image}),
      product({brand: 'Nulaya', image, noise: noise()}),
      atDepthLimit(product({brand: 'Nulaya', image})),
    ]) {
      const p = extract(document);
      assert.equal(p.imageUrl, undefined);
      assert.equal(p.imageUrls, undefined);
      assert.equal(p.brand, 'Nulaya');
      assert.equal(p.offers[0].price.amountHalalas, 25050);
    }
  }
  // A literal address needs no object classification, even after the walk ends.
  const literal = extract(product({brand: 'Nulaya', noise: noise(), image: '/actual.jpg'}));
  assert.equal(literal.imageUrl, 'https://merchant.sa/actual.jpg');
  // Unsupported object evidence stays omitted; do not infer its type after the budget.
  const unvisited = extract(product({noise: noise(), image: {'@type': 'ImageObject', contentUrl: '/unclassified.jpg'}}));
  assert.equal(unvisited.imageUrl, undefined);
});

test('classification budgets reject the identical unvisited non-brand object bypass', () => {
  const source = 'https://merchant.sa/abaya';
  const extract = (document: unknown) => extractProducts(page(document), source, when).products[0];
  const noise = () => Array.from({length: 2000}, () => ({}));
  const brand = {'@type': 'Person', name: 'Not a brand'};
  let deep: unknown = product({image: '/actual.jpg', brand});
  for (let depth = 0; depth < 16; depth++) deep = {child: deep};
  for (const document of [
    product({image: '/actual.jpg', noise: noise(), brand}),
    product({image: '/actual.jpg', brand, noise: noise()}),
    deep,
  ]) {
    const p = extract(document);
    assert.equal(p.brand, undefined);
    assert.equal(p.offers[0].identity.brand, undefined);
    assert.equal(p.imageUrl, 'https://merchant.sa/actual.jpg');
    assert.equal(p.offers[0].price.amountHalalas, 25050);
  }
  const literal = extract(product({image: '/actual.jpg', noise: noise(), brand: 'Nulaya'}));
  assert.equal(literal.brand, 'Nulaya');
  assert.equal(literal.offers[0].identity.brand, 'Nulaya');
  const unvisited = extract(product({noise: noise(), brand: {'@type': 'Brand', name: 'Unclassified'}}));
  assert.equal(unvisited.brand, undefined);
});

test('classification budgets preserve visited objects and resolved image/brand clones', () => {
  const source = 'https://merchant.sa/abaya';
  for (const document of [
    product({image: {'@type': 'ImageObject', contentUrl: '/actual.jpg'}, brand: {'@type': 'Brand', name: 'Nulaya'}}),
    product({image: {url: '/actual.jpg'}, brand: {name: 'Nulaya'}}),
    {'@context': {s: 'https://schema.org/'}, '@graph': [
      product({image: {'@id': '#photo'}, brand: {'@id': '#brand'}}),
      {'@id': '#photo', '@type': 's:ImageObject', contentUrl: '/actual.jpg'},
      {'@id': '#brand', '@type': 's:Brand', name: 'Nulaya'},
    ]},
  ]) {
    const p = extractProducts(page(document), source, when).products[0];
    assert.equal(p.imageUrl, 'https://merchant.sa/actual.jpg');
    assert.equal(p.brand, 'Nulaya');
    assert.equal(p.offers[0].identity.brand, 'Nulaya');
    assert.equal(p.offers[0].price.amountHalalas, 25050);
  }
});

const pureReferenceDocument = (extra: Record<string, unknown>, definitions: unknown[], budget: 'nodes' | 'depth') => {
  if (budget === 'nodes') return page({'@graph': [...definitions,
    product({noise: Array.from({length: 2000}, () => ({})), ...extra})]});
  let nested: unknown = product(extra);
  for (let depth = 0; depth < 16; depth++) nested = {child: nested};
  return page({'@graph': definitions}) + page(nested);
};

for (const budget of ['nodes', 'depth'] as const) test(`pure unvisited references recover classified image and brand facts after the ${budget} budget`, () => {
  const source = 'https://merchant.sa/abaya';
  for (const imageId of ['#photo', source + '?utm_source=review#photo']) {
    const html = pureReferenceDocument({image: {'@id': imageId}, brand: {'@id': '#brand'}}, [
      {'@id': '#photo', '@type': 'ImageObject', contentUrl: '/actual.jpg'},
      {'@id': '#brand', '@type': 'Brand', name: 'Nulaya'},
    ], budget);
    const p = extractProducts(html, source, when).products[0];
    assert.deepEqual({imageUrl: p.imageUrl, brand: p.brand, offerBrand: p.offers[0].identity.brand},
      {imageUrl: 'https://merchant.sa/actual.jpg', brand: 'Nulaya', offerBrand: 'Nulaya'}, budget + ' ' + imageId);
    assert.equal(p.offers[0].price.amountHalalas, 25050);
  }
  // Split but fully classified facts remain one canonical identity.
  const split = pureReferenceDocument({image: {'@id': '#photo'}, brand: {'@id': '#brand'}}, [
    {'@id': '#photo', '@type': 'ImageObject'}, {'@id': source + '#photo', url: '/actual.jpg'},
    {'@id': '#brand', '@type': 'Brand'}, {'@id': source + '#brand', '@value': 'Nulaya'},
  ], budget);
  const p = extractProducts(split, source, when).products[0];
  assert.equal(p.imageUrl, 'https://merchant.sa/actual.jpg');
  assert.equal(p.brand, 'Nulaya');
});

test('pure reference exception rejects every unvisited stub carrying local type context or facts', () => {
  const source = 'https://merchant.sa/abaya';
  for (const budget of ['nodes', 'depth'] as const) {
    for (const extra of [{'@type': 'Person'}, {'@context': null}, {contentUrl: '/wrong.jpg'},
      {url: '/wrong.jpg'}, {'@value': '/wrong.jpg'}, {name: 'Wrong'}, {'@index': 'extra'}]) {
      const html = pureReferenceDocument({image: {'@id': '#photo', ...extra}, brand: 'Nulaya'},
        [{'@id': '#photo', '@type': 'ImageObject', contentUrl: '/actual.jpg'}], budget);
      const p = extractProducts(html, source, when).products[0];
      assert.equal(p.imageUrl, undefined, budget + ' ' + JSON.stringify(extra));
      assert.equal(p.brand, 'Nulaya'); assert.equal(p.offers[0].price.amountHalalas, 25050);
    }
    for (const extra of [{'@type': 'Person'}, {'@context': {}}, {name: 'Wrong'}, {'@value': 'Wrong'}, {'@index': 'extra'}]) {
      const html = pureReferenceDocument({image: '/actual.jpg', brand: {'@id': '#brand', ...extra}},
        [{'@id': '#brand', '@type': 'Brand', name: 'Nulaya'}], budget);
      const p = extractProducts(html, source, when).products[0];
      assert.equal(p.brand, undefined, budget + ' ' + JSON.stringify(extra));
      assert.equal(p.offers[0].identity.brand, undefined);
      assert.equal(p.imageUrl, 'https://merchant.sa/actual.jpg');
    }
  }
});

test('pure unvisited references cannot reopen missing ambiguous role-conflicting or ID-only fallbacks', () => {
  const source = 'https://merchant.sa/abaya';
  const imageCases: Array<{id: string; definitions: unknown[]}> = [
    {id: '#missing', definitions: []}, {id: '/missing.jpg', definitions: []},
    {id: '/photo.jpg', definitions: [{'@id': '/photo.jpg', '@type': 'ImageObject'}]},
    {id: '/photo.jpg', definitions: [{'@id': '/photo.jpg', '@type': 'ImageObject', name: 'Photo without an address'}]},
    {id: '#photo', definitions: [{'@id': '#photo', '@type': 'Person', contentUrl: '/wrong.jpg'}]},
    {id: '#photo', definitions: [{'@id': '#photo', contentUrl: '/one.jpg'}, {'@id': source + '#photo', contentUrl: '/two.jpg'}]},
  ];
  for (const budget of ['nodes', 'depth'] as const) {
    for (const fixture of imageCases) {
      const p = extractProducts(pureReferenceDocument({image: {'@id': fixture.id}, brand: 'Nulaya'}, fixture.definitions, budget), source, when).products[0];
      assert.equal(p.imageUrl, undefined, budget + ' ' + JSON.stringify(fixture));
      assert.equal(p.brand, 'Nulaya'); assert.equal(p.offers[0].price.amountHalalas, 25050);
    }
    for (const definitions of [[], [{'@id': '#brand', '@type': 'Brand'}],
      [{'@id': '#brand', '@type': 'Person', name: 'Wrong'}],
      [{'@id': '#brand', name: 'One'}, {'@id': source + '#brand', name: 'Two'}]]) {
      const p = extractProducts(pureReferenceDocument({image: '/actual.jpg', brand: {'@id': '#brand'}}, definitions, budget), source, when).products[0];
      assert.equal(p.brand, undefined); assert.equal(p.offers[0].identity.brand, undefined);
      assert.equal(p.imageUrl, 'https://merchant.sa/actual.jpg');
    }
  }
});

const rawBrandRoleDocument = (type: string, id: string, reference: string, budget: 'visited' | 'nodes' | 'depth') => {
  const definitions = [{'@id': id, '@type': type, name: type === 'Brand' ? 'Nulaya' : 'Wrong person'}];
  const extra = {brand: {'@id': reference}, image: '/actual.jpg'};
  return budget === 'visited' ? page({'@graph': [...definitions, product(extra)]})
    : pureReferenceDocument(extra, definitions, budget);
};

for (const budget of ['visited', 'nodes', 'depth'] as const) test(`raw canonical brand role rejects tracking-query Person references after ${budget} traversal`, () => {
  const source = 'https://merchant.sa/abaya';
  for (const reference of ['?utm_source=x', source]) {
    const html = rawBrandRoleDocument('Person', '?utm_source=x', reference, budget);
    const p = extractProducts(html, source, when).products[0];
    assert.deepEqual({brand: p.brand, offerBrand: p.offers[0].identity.brand},
      {brand: undefined, offerBrand: undefined}, reference);
    assert.equal(p.imageUrl, 'https://merchant.sa/actual.jpg');
    assert.equal(p.offers[0].price.amountHalalas, 25050);
  }
});

test('raw canonical brand check preserves genuine Brand facts and existing fragment rejection', () => {
  const source = 'https://merchant.sa/abaya';
  for (const budget of ['visited', 'nodes', 'depth'] as const) {
    const valid = extractProducts(rawBrandRoleDocument('Brand', '?utm_source=x', '?utm_source=x', budget), source, when).products[0];
    assert.equal(valid.brand, 'Nulaya'); assert.equal(valid.offers[0].identity.brand, 'Nulaya');
    assert.equal(valid.imageUrl, 'https://merchant.sa/actual.jpg'); assert.equal(valid.offers[0].price.amountHalalas, 25050);
    const invalid = extractProducts(rawBrandRoleDocument('Person', '#person', '#person', budget), source, when).products[0];
    assert.equal(invalid.brand, undefined); assert.equal(invalid.offers[0].identity.brand, undefined);
    assert.equal(invalid.imageUrl, 'https://merchant.sa/actual.jpg'); assert.equal(invalid.offers[0].price.amountHalalas, 25050);
  }
});

test('an expired, future, conditional or ambiguous shipping rate cannot supply free delivery', () => {
  const rate = { value: '0', currency: 'SAR' };
  const detail = { shippingDestination: { addressCountry: 'SA' }, shippingRate: rate };
  const read = (shippingDetails: unknown) => extractProducts(page(product({ offers: {
    price: '120', priceCurrency: 'SAR', priceSpecification: { valueAddedTaxIncluded: true }, shippingDetails,
  } })), 'https://shop.sa/p', when).products[0].offers[0];
  for (const shipping of [
    { ...detail, shippingRate: { ...rate, validThrough: '2026-11-16' } },
    { ...detail, shippingRate: { ...rate, validFrom: '2026-11-18' } },
    { ...detail, validThrough: '2026-02-31' },
    { ...detail, shippingRate: { ...rate, referenceQuantity: { value: 3 } } },
    [detail, '#other-method'],
  ]) {
    const offer = read(shipping);
    assert.equal(offer.price.amountHalalas, 12000);
    assert.equal(offer.shipping.amountHalalas, null, JSON.stringify(shipping));
  }
  const active = read({ ...detail, validThrough: '2026-11-20', shippingRate: { ...rate, validThrough: '2026-11-17' } });
  const now = Date.parse('2026-11-17T20:59:59.999Z');
  assert.equal(calculateTotal(active, { destination: 'Riyadh', now }).totalHalalas, 12000);
  assert.equal(calculateTotal(active, { destination: 'Riyadh', now: now + 1 }).totalHalalas, null);
});

test('a free delivery minimum leaves the item price intact and the checkout rate unknown', () => {
  const threshold = { freeShippingThreshold: { value: '500', currency: 'SAR' } };
  const read = (offers: unknown, extra = {}) => extractProducts(page(product({ offers, ...extra })),
    'https://shop.sa/p', when).products[0].offers[0];
  const options = { destination: 'Riyadh', now: Date.parse(when) };
  for (const value of ['0', '18']) {
    const rate = { value, currency: 'SAR', valueAddedTaxIncluded: true };
    const detail = { shippingDestination: { addressCountry: 'SA' }, shippingRate: rate };
    const priceSpecification = { valueAddedTaxIncluded: true };
    const offer = { '@type': 'Offer', price: '120', priceCurrency: 'SAR', priceSpecification, shippingDetails: detail };
    const aggregate = { '@type': 'AggregateOffer', offers: [offer] };
    const catalog = { '@type': 'OfferCatalog', itemListElement: [aggregate] };
    const wrapped = { '@type': 'ListItem', item: offer, ...threshold };
    const plain = read(catalog);
    assert.equal(calculateTotal(plain, options).totalHalalas, 12000 + Number(value) * 100);

    for (const [level, item] of Object.entries({
      rate: read({ ...offer, shippingDetails: { ...detail, shippingRate: { ...rate, ...threshold } } }),
      detail: read({ ...offer, shippingDetails: { ...detail, ...threshold } }),
      offer: read({ ...offer, ...threshold }),
      specification: read({ ...offer, priceSpecification: { ...priceSpecification, ...threshold } }),
      entry: read(wrapped),
      nested: read({ ...catalog, itemListElement: [wrapped] }),
      aggregate: read({ ...aggregate, ...threshold }),
      catalog: read({ ...catalog, ...threshold }),
      product: read(offer, threshold),
    })) {
      assert.equal(item.price.amountHalalas, 12000, level);
      assert.equal(item.shipping.amountHalalas, null, level);
      assert.equal(calculateTotal(item, options).totalHalalas, null, level);
    }
  }
});
