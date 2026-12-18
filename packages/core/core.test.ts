import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateTotal, parseMoneyToHalalas, normalizeSearch, normalizeDigits,
  normalizeGtin, matchOffers, offerEligibility, compareOffers, sourceFreshness,
  validReview, productRating, filterProducts, sortProducts, evaluatePriceAlert,
  updateFavoriteIds, updateCompareIds, sanitizeUrl, safeHostname, cleanQuery, shareDisplayText,
  buildWebQueries, externalSearchLinks, searchSourceForUrl, scopeSearchQuery, isSearchScope, inchesToCentimeters, centimetersToInches,
  localize, formatSar, priceValidity, destinationMatches, validateProduct, validateOffer, isSafeEntityId,
  projectProduct, productImageUrls, listedGarmentLength, garmentLengthDifferenceCm, MAX_PRODUCT_IMAGES, MAX_SEARCH_QUERY_LENGTH,
} from './index.ts';
import type { Offer, Product, PriceWatch, ReviewEvidence } from './index.ts';

const NOW = Date.parse('2026-11-17T09:00:00Z');
const OBSERVED = '2026-11-17T08:00:00Z';

function offer(overrides: Partial<Offer> = {}): Offer {
  return {
    id: 'offer-a', productId: 'classic-crepe',
    merchant: { id: 'merchant-a', name: { ar: 'المتجر الأول', en: 'Store A' }, websiteUrl: 'https://store-a.example.com/' },
    url: 'https://store-a.example.com/abaya?variant=54-black',
    identity: { brand: 'Dithar Sample', mpn: 'AB-101', gtin: '4006381333931', merchantSku: 'S-101-B54' },
    variant: { color: 'black', size: '54', lengthInches: 54 },
    price: { amountHalalas: 20000, currency: 'SAR', vat: 'included' },
    availability: 'in-stock', observedAt: OBSERVED, verification: 'merchant-page',
    ...overrides,
    shipping: { amountHalalas: 2500, destination: 'SA', ...overrides.shipping },
  };
}

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: 'classic-crepe', title: { ar: 'عباية سوداء عملية', en: 'Black work abaya' },
    category: 'work', fabric: 'crepe', color: 'black',
    sourceUrl: 'https://store-a.example.com/abaya', observedAt: OBSERVED,
    offers: [offer()], ...overrides,
  };
}

function otherMerchant(overrides: Partial<Offer> = {}): Offer {
  return offer({
    id: 'offer-b',
    merchant: { id: 'merchant-b', name: { ar: 'المتجر الثاني', en: 'Store B' }, websiteUrl: 'https://store-b.example.com/' },
    url: 'https://store-b.example.com/abaya?size=54&color=black',
    ...overrides,
  });
}

function review(overrides: Partial<ReviewEvidence> = {}): ReviewEvidence {
  return { value: 4.5, count: 12, scale: 5, scope: 'product', sourceUrl: 'https://store-a.example.com/reviews',
    observedAt: OBSERVED, ...overrides };
}

test('Arabic search is resilient to marks, presentation, Arabic and Persian numerals', () => {
  assert.equal(normalizeSearch(' عَبَاءَةٌ ـ أَسْوَد ٥٤ ۵۶ '), 'عباءه اسود 54 56');
  assert.equal(normalizeDigits('٠١٢٣٤٥٦٧٨٩ ۰۱۲۳۴۵۶۷۸۹'), '0123456789 0123456789');
  assert.equal(normalizeSearch(null), '');
  assert.equal(normalizeSearch('  CREPE\nAbaya  '), 'crepe abaya');
});

test('public share text requires visible content within the UTF-16 limit', () => {
  for (const blank of ['\u200b\u2060', '\u200c\u200d', '\u034f\ufe0f', '\u115f\u1160\u3164\uffa0',
    '\u{e0100}\u{e0067}', '\u064e\u0651', '\u0301\u20e3', '\u2800']) {
    assert.equal(shareDisplayText(blank, 100), '', JSON.stringify(blank));
    assert.equal(shareDisplayText(blank + 'A', blank.length), '', JSON.stringify(blank));
  }
  assert.equal(shareDisplayText('\ufff9\ufffa\ufffb', 100), '');
  assert.equal(shareDisplayText('A\ufff9B\ufffaC\ufffbD', 100), 'A B C D');
});

test('public share text preserves visible Arabic, other scripts and emoji sequences', () => {
  for (const title of ['عَبَاءَةٌ ٥٤', 'عبا\u200cية', 'عبا\u200dية', 'Cafe\u0301', '漢字\u{e0100}',
    '👩‍👩‍👧‍👧', '❤️', '🇸🇦', '©', '1️⃣']) {
    assert.equal(shareDisplayText(title, title.length), title);
  }
});

test('money parser converts structured Saudi amounts without float drift', () => {
  assert.equal(parseMoneyToHalalas('١٬٢٣٤٫٥٦'), 123456);
  assert.equal(parseMoneyToHalalas('1,234.56'), 123456);
  assert.equal(parseMoneyToHalalas('۲۴۹.۹۰'), 24990);
  assert.equal(parseMoneyToHalalas('0.05'), 5);
  assert.equal(parseMoneyToHalalas(0.29), 29);
  assert.equal(parseMoneyToHalalas(0), 0);
});

for (const invalid of [null, undefined, '', 'SAR 150', 'from 150', '100–200', '1,23', '1.234', '-1', -1, Infinity, NaN, 0.0000000001, '900719925474099.99']) {
  test(`money parser rejects ambiguous or unrepresentable value ${String(invalid)}`, () => {
    assert.equal(parseMoneyToHalalas(invalid), null);
  });
}

test('total adds final delivery charge and never charges VAT twice', () => {
  const total = calculateTotal(offer());
  assert.equal(total.totalHalalas, 22500);
  assert.equal(total.additionalVatHalalas, 0);
  assert.equal(total.status, 'complete');
});

test('VAT-exclusive item applies explicit rate with exact halala rounding', () => {
  const total = calculateTotal(offer({ price: { amountHalalas: 19990, currency: 'SAR', vat: 'excluded', vatRateBps: 1500 } }));
  assert.equal(total.additionalVatHalalas, 2999);
  assert.equal(total.totalHalalas, 25489);
});

test('unknown shipping does not become free shipping', () => {
  const total = calculateTotal(offer({ shipping: { amountHalalas: null } }));
  assert.equal(total.totalHalalas, null);
  assert.equal(total.shippingHalalas, null);
  assert.equal(total.status, 'partial');
  assert.ok(total.issues.includes('unknown-shipping'));
});

test('unknown VAT and missing VAT rate cannot produce a checkout total', () => {
  assert.equal(calculateTotal(offer({ price: { amountHalalas: 10000, currency: 'SAR', vat: 'unknown' } })).totalHalalas, null);
  const noRate = calculateTotal(offer({ price: { amountHalalas: 10000, currency: 'SAR', vat: 'excluded' } }));
  assert.ok(noRate.issues.includes('missing-vat-rate'));
  assert.equal(noRate.totalHalalas, null);
});

test('free-shipping threshold only applies when this item actually qualifies', () => {
  const low = calculateTotal(offer({ shipping: { amountHalalas: null, freeAboveHalalas: 25000 } }));
  const qualifies = calculateTotal(offer({ shipping: { amountHalalas: null, freeAboveHalalas: 20000 } }));
  assert.equal(low.totalHalalas, null);
  assert.equal(qualifies.totalHalalas, 20000);
  assert.equal(qualifies.freeShippingApplied, true);
});

test('an unknown item tax cannot establish a free-shipping threshold', () => {
  const total = calculateTotal(offer({ price: { amountHalalas: 20000, currency: 'SAR', vat: 'unknown' }, shipping: { amountHalalas: null, freeAboveHalalas: 20000 } }));
  assert.equal(total.shippingHalalas, null);
  assert.equal(total.freeShippingApplied, false);
});

test('foreign currency is not relabeled as Saudi riyals', () => {
  const total = calculateTotal(offer({ price: { amountHalalas: 20000, currency: 'AED', vat: 'included' } }));
  assert.equal(total.totalHalalas, null);
  assert.equal(total.itemHalalas, null);
  assert.equal(total.status, 'unavailable');
  assert.ok(total.issues.includes('unsupported-currency'));
});

test('malformed negative fractional and overflow amounts do not rank', () => {
  for (const amount of [-1, 0.5, NaN, Infinity]) {
    assert.equal(calculateTotal(offer({ price: { amountHalalas: amount, currency: 'SAR', vat: 'included' } })).totalHalalas, null);
  }
  assert.equal(calculateTotal(offer({ shipping: { amountHalalas: -1 } })).totalHalalas, null);
  assert.equal(calculateTotal(offer({ shipping: { amountHalalas: 200, freeAboveHalalas: -1 } })).totalHalalas, null);
  assert.equal(calculateTotal(offer({ price: { amountHalalas: Number.MAX_SAFE_INTEGER, currency: 'SAR', vat: 'included' } })).totalHalalas, null);
});

test('freshness rejects invalid calendar dates, timezone-less dates and excessive future time', () => {
  assert.equal(sourceFreshness(OBSERVED, NOW), 'fresh');
  assert.equal(sourceFreshness('2026-11-15T08:00:00Z', NOW), 'stale');
  assert.equal(sourceFreshness('2026-11-18T08:00:00Z', NOW), 'future');
  assert.equal(sourceFreshness('2026-02-31T08:00:00Z', NOW), 'unknown');
  assert.equal(sourceFreshness('2026-11-17T08:00:00', NOW), 'unknown');
  assert.equal(sourceFreshness('2026-11-17T24:00:00Z', NOW), 'unknown');
  assert.equal(sourceFreshness('', NOW), 'unknown');
  assert.equal(sourceFreshness(OBSERVED, NaN), 'unknown');
  assert.equal(sourceFreshness(OBSERVED, NOW, -1), 'unknown');
});

test('freshness accepts timezone offsets and exact freshness boundary', () => {
  assert.equal(sourceFreshness('2026-11-17T11:00:00+03:00', NOW), 'fresh');
  assert.equal(sourceFreshness('2026-11-16T09:00:00Z', NOW), 'fresh');
  assert.equal(sourceFreshness('2026-11-16T08:59:59Z', NOW), 'stale');
});

test('GTINs validate check digits and normalize padding', () => {
  assert.equal(normalizeGtin('4006381333931'), '04006381333931');
  assert.equal(normalizeGtin('04006381333931'), '04006381333931');
  assert.equal(normalizeGtin('٤٠٠٦٣٨١٣٣٣٩٣١'), '04006381333931');
  assert.equal(normalizeGtin('4006381333932'), null);
  assert.equal(normalizeGtin('0000000000000'), null);
});

test('same verified GTIN across retailers yields an exact match', () => {
  assert.equal(matchOffers(offer(), otherMerchant()).kind, 'exact');
  assert.equal(matchOffers(offer(), otherMerchant()).basis, 'gtin');
});

test('different selected sizes never compare as the same item even with same GTIN', () => {
  const changed = otherMerchant({ variant: { color: 'black', size: '56', lengthInches: 56 } });
  assert.equal(matchOffers(offer(), changed).kind, 'different');
});

test('product title or merchant SKU alone never proves a cross-store match', () => {
  const a = offer({ identity: { merchantSku: 'SHARED-SKU' } });
  const b = otherMerchant({ identity: { merchantSku: 'SHARED-SKU' } });
  assert.notEqual(matchOffers(a, b).kind, 'exact');
});

test('brand plus manufacturer code requires explicit matching size and color', () => {
  const a = offer({ identity: { brand: 'Brand', mpn: 'AB-10' } });
  const b = otherMerchant({ identity: { brand: 'Brand', mpn: 'AB-10' } });
  assert.equal(matchOffers(a, b).kind, 'exact');
  assert.notEqual(matchOffers(a, { ...b, variant: {} }).kind, 'exact');
  assert.notEqual(matchOffers(a, { ...b, identity: { brand: 'Brand', mpn: 'AB10' } }).kind, 'exact');
  assert.notEqual(matchOffers(a, { ...b, identity: { brand: 'Brand', mpn: 'ab-10' } }).kind, 'exact');
});

test('a size-only listing is not assumed to match an additional known length', () => {
  const a = offer({ identity: { brand: 'Brand', mpn: 'AB-10' } });
  const b = otherMerchant({ identity: { brand: 'Brand', mpn: 'AB-10' }, variant: { color: 'black', size: '54' } });
  assert.notEqual(matchOffers(a, b).kind, 'exact');
});

test('comparison selects the lowest complete same-variant total, not cheapest sticker price', () => {
  const a = offer({ price: { amountHalalas: 19000, currency: 'SAR', vat: 'included' }, shipping: { amountHalalas: 5000 } });
  const b = otherMerchant({ price: { amountHalalas: 21000, currency: 'SAR', vat: 'included' }, shipping: { amountHalalas: 0 } });
  const result = compareOffers([a, b], { now: NOW });
  assert.equal(result.hasTrueComparison, true);
  assert.equal(result.bestOfferId, 'offer-b');
  assert.equal(result.rows[0].total.totalHalalas, 21000);
});

test('single retailer and duplicated listings do not create a cheapest-store claim', () => {
  const first = offer();
  const duplicate = offer({ id: 'duplicate', url: 'https://store-a.example.com/second-page' });
  assert.equal(compareOffers([first, first, duplicate], { now: NOW }).bestOfferId, null);
  assert.equal(compareOffers([first], { now: NOW }).hasTrueComparison, false);
  assert.equal(compareOffers([], { now: NOW }).referenceId, null);
});

test('unknown delivery, stale data, unavailable and demo offers cannot win', () => {
  for (const overrides of [
    { shipping: { amountHalalas: null } },
    { observedAt: '2026-11-14T08:00:00Z' },
    { availability: 'out-of-stock' as const },
    { availability: 'unknown' as const },
    { verification: 'demo' as const },
  ]) {
    const result = compareOffers([offer(), otherMerchant(overrides)], { now: NOW });
    assert.equal(result.hasTrueComparison, false);
    assert.equal(result.bestOfferId, null);
    assert.equal(result.rows.filter(row => row.eligible).length, 1);
  }
});

test('equal totals identify ties without a dishonest unique winner', () => {
  const result = compareOffers([offer(), otherMerchant()], { now: NOW });
  assert.deepEqual(result.bestOfferIds, ['offer-a', 'offer-b']);
});

test('unsafe merchant sources cannot qualify for recommendations', () => {
  const item = offer({ url: 'http://store-a.example.com/abaya' });
  assert.ok(offerEligibility(item, { now: NOW }).includes('invalid-source-url'));
});

test('reviews require count, scale, source and exact scope', () => {
  assert.equal(validReview(review(), 'product', NOW), true);
  assert.equal(validReview(review({ scope: 'merchant' }), 'product', NOW), false);
  assert.equal(validReview(review({ count: 0 }), undefined, NOW), false);
  assert.equal(validReview(review({ value: 6 }), undefined, NOW), false);
  assert.equal(validReview(review({ value: NaN }), undefined, NOW), false);
  assert.equal(validReview(review({ sourceUrl: 'javascript:alert(1)' }), undefined, NOW), false);
});

test('store rating never becomes a product rating and sources are not pooled', () => {
  const item = product({ offers: [offer({ review: review({ scope: 'merchant', count: 1000, value: 5 }) })] });
  assert.equal(productRating(item, NOW), null);
  const mixed = product({ offers: [offer({ review: review({ count: 10, value: 5 }) }), otherMerchant({ review: review({ count: 20, value: 4 }) })] });
  assert.deepEqual(productRating(mixed, NOW), { value: 4, count: 20, sourceUrl: 'https://store-a.example.com/reviews', observedAt: OBSERVED, scope: 'product' });
});

test('Arabic and English search synonyms find bilingual listings', () => {
  const all = [product()];
  assert.equal(filterProducts(all, { query: 'عبايات سوداء' }, NOW).length, 1);
  assert.equal(filterProducts(all, { query: 'black abayas' }, NOW).length, 1);
  assert.equal(filterProducts(all, { query: 'كريب للدوام' }, NOW).length, 1);
  assert.equal(filterProducts(all, { query: 'linen' }, NOW).length, 0);
});

test('offer filters must hold together, not on different offers', () => {
  const item = product({ offers: [
    offer({ availability: 'out-of-stock', price: { amountHalalas: 10000, currency: 'SAR', vat: 'included' } }),
    otherMerchant({ price: { amountHalalas: 50000, currency: 'SAR', vat: 'included' } }),
  ] });
  assert.equal(filterProducts([item], { onlyInStock: true, maxPriceSar: 150 }, NOW).length, 0);
});

test('Arabic numeric size filters match merchant lengths without fabricating sizes', () => {
  assert.equal(filterProducts([product()], { sizes: ['٥٤'] }, NOW).length, 1);
  assert.equal(filterProducts([product()], { sizes: ['56'] }, NOW).length, 0);
  assert.equal(filterProducts([product({ offers: [offer({ variant: {} })] })], { sizes: ['undefined'] }, NOW).length, 0);
});

test('product discovery without offers remains visible except when offer facts are requested', () => {
  const item = product({ offers: [] });
  assert.equal(filterProducts([item], { query: 'abaya' }, NOW).length, 1);
  assert.equal(filterProducts([item], { onlyInStock: true }, NOW).length, 0);
});

test('total-budget and known-total filters exclude old or incomplete facts', () => {
  const unknown = product({ offers: [offer({ shipping: { amountHalalas: null } })] });
  const stale = product({ offers: [offer({ observedAt: '2026-11-12T08:00:00Z' })] });
  assert.equal(filterProducts([unknown, stale], { maxTotalHalalas: 30000 }, NOW).length, 0);
  assert.equal(filterProducts([unknown, stale, product()], { onlyKnownTotals: true }, NOW).length, 1);
});

test('sorting is stable, non-mutating and keeps unknown prices last in both directions', () => {
  const list = [product({ id: 'unknown', offers: [] }), product({ id: 'cheap' }), product({ id: 'expensive', offers: [offer({ price: { amountHalalas: 50000, currency: 'SAR', vat: 'included' } })] })];
  assert.deepEqual(sortProducts(list, 'price-asc', NOW).map(item => item.id), ['cheap', 'expensive', 'unknown']);
  assert.deepEqual(sortProducts(list, 'price-desc', NOW).map(item => item.id), ['expensive', 'cheap', 'unknown']);
  assert.deepEqual(list.map(item => item.id), ['unknown', 'cheap', 'expensive']);
});

test('total sorting excludes stale lower prices from ranking before fresh totals', () => {
  const stale = product({ id: 'stale', offers: [offer({ observedAt: '2026-11-12T08:00:00Z', price: { amountHalalas: 1000, currency: 'SAR', vat: 'included' } })] });
  assert.deepEqual(sortProducts([stale, product()], 'total-asc', NOW).map(item => item.id), ['classic-crepe', 'stale']);
});

function watch(): PriceWatch {
  const item = offer();
  return { id: 'watch-1', productId: item.productId, offerId: item.id, merchantId: item.merchant.id, sourceUrl: item.url,
    identity: item.identity, variant: item.variant, destination: 'Riyadh', targetTotalHalalas: 22500 };
}

test('target price includes delivery and triggers only for the exact watched variant', () => {
  assert.equal(evaluatePriceAlert(watch(), offer(), NOW).triggered, true);
  assert.equal(evaluatePriceAlert({ ...watch(), targetTotalHalalas: 20000 }, offer(), NOW).reason, 'above-target');
  assert.equal(evaluatePriceAlert(watch(), otherMerchant(), NOW).reason, 'different-offer');
  assert.equal(evaluatePriceAlert(watch(), offer({ variant: { color: 'black', size: '56', lengthInches: 56 } }), NOW).reason, 'different-variant');
  assert.equal(evaluatePriceAlert(watch(), offer({ shipping: { amountHalalas: null } }), NOW).reason, 'unverified-total');
});

test('removal of a known variant cannot satisfy an existing price watch', () => {
  assert.equal(evaluatePriceAlert(watch(), offer({ variant: {} }), NOW).reason, 'different-variant');
  assert.equal(evaluatePriceAlert({ ...watch(), targetTotalHalalas: NaN }, offer(), NOW).reason, 'invalid-target');
});

test('favorites toggle deterministically and do not mutate persisted inputs', () => {
  const saved = ['a', 'a', 'b'];
  assert.deepEqual(updateFavoriteIds(saved, 'c'), ['a', 'b', 'c']);
  assert.deepEqual(updateFavoriteIds(saved, 'a'), ['b']);
  assert.deepEqual(updateFavoriteIds(saved, 'a', true), ['a', 'b']);
  assert.deepEqual(saved, ['a', 'a', 'b']);
});

test('compare capacity rejects a fifth item without losing an existing choice', () => {
  const chosen = ['a', 'b', 'c', 'd'];
  assert.deepEqual(updateCompareIds(chosen, 'e'), { ids: chosen, limitReached: true });
  assert.deepEqual(updateCompareIds(chosen, 'c'), { ids: ['a', 'b', 'd'], limitReached: false });
  assert.deepEqual(updateCompareIds(['a', 'a'], 'b'), { ids: ['a', 'b'], limitReached: false });
});

for (const url of [
  'http://merchant.example.com/', 'javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd',
  'https://user:pass@merchant.example.com/', 'https://localhost/', 'https://localhost./',
  'https://127.0.0.1/', 'https://127.1/', 'https://2130706433/', 'https://0x7f000001/',
  'https://[::1]/', 'https://10.0.0.1/', 'https://metadata.google.internal/', 'https://shop.local/',
  'https://merchant.example.com:8443/', 'https://merchant..example.com/',
  'https://merchant.example.com/\nsecret', 'https://merchant.example.com/\u202eexe',
]) {
  test(`URL hygiene rejects ${JSON.stringify(url)}`, () => assert.equal(sanitizeUrl(url), null));
}

for (const url of [
  'https://home.arpa/product', 'https://router.home.arpa/product', 'https://router.HOME.ARPA./product',
  'https://resolver.arpa/product', 'https://service.arpa/product', 'https://shop.alt/product',
  'https://ads.localdomain/product', 'https://nested.ads.LOCALDOMAIN./product',
]) {
  test(`URL hygiene rejects non-public namespace ${JSON.stringify(url)}`, () => assert.equal(sanitizeUrl(url), null));
}

test('URL hostname boundaries preserve public lookalikes and ordinary HTTPS canonicalization', () => {
  for (const url of [
    'https://shop.localdomain.com/product', 'https://home.arpa.shop/product',
    'https://shop.alt.com/product', 'https://localhost.shop/product',
  ]) assert.equal(sanitizeUrl(url), url);
  assert.equal(sanitizeUrl('https://SHOP.NULAYA.APP.:443/product'), 'https://shop.nulaya.app/product');
});

test('URL cleaning preserves size, product, affiliate and fragment semantics while dropping tracking', () => {
  const result = sanitizeUrl('https://STORE-A.example.com/abaya?variant=54&utm_source=feed&gclid=abc&srsltid=first&SrsltId=second&ref=merchant#size');
  assert.equal(result, 'https://store-a.example.com/abaya?variant=54&ref=merchant#size');
  assert.equal(safeHostname('https://www.store-a.example.com/'), 'store-a.example.com');
});

test('web discovery expands both languages without restricting shops', () => {
  const queries = buildWebQueries('عباية كتان', 'ar');
  assert.equal(queries[0], 'عباية كتان');
  assert.ok(queries.some(query => query.includes('Saudi Arabia')));
  assert.ok(queries.every(query => !query.includes('site:')));
  assert.deepEqual(buildWebQueries('  '), []);
  assert.ok(cleanQuery('a'.repeat(300)).length <= 180);
});

test('search boundaries preserve whole code points and remain safe for URL encoding', () => {
  const exact = 'ع'.repeat(MAX_SEARCH_QUERY_LENGTH - 2) + '🧕';
  assert.equal(cleanQuery(exact), exact);
  assert.equal(cleanQuery(exact).length, MAX_SEARCH_QUERY_LENGTH);
  const crossing = 'ع'.repeat(MAX_SEARCH_QUERY_LENGTH - 1) + '🧕';
  const cleaned = cleanQuery(crossing);
  assert.equal(cleaned, 'ع'.repeat(MAX_SEARCH_QUERY_LENGTH - 1));
  assert.doesNotThrow(() => encodeURIComponent(cleaned));
  assert.equal(decodeURIComponent(encodeURIComponent(cleaned)), cleaned);
});

test('search removes isolated surrogate units without losing valid emoji or normalization', () => {
  const cleaned = cleanQuery('  ａｂａｙａ \ud83e \u0000 \uddd5 قطن 🧕  ');
  assert.equal(cleaned, 'abaya قطن 🧕');
  assert.equal(cleanQuery(cleaned), cleaned);
  assert.equal(cleanQuery('\ud83e🧕\uddd5'), '🧕');
  assert.equal(cleanQuery('\ud83e\uddd5'), '🧕');
  assert.equal(cleanQuery('\uddd5\ud83e'), '');
  assert.doesNotThrow(() => encodeURIComponent(cleaned));
});

test('search normalization remains stable when the limit falls on whitespace', () => {
  const cleaned = cleanQuery('ع'.repeat(MAX_SEARCH_QUERY_LENGTH - 1) + ' next');
  assert.equal(cleaned, 'ع'.repeat(MAX_SEARCH_QUERY_LENGTH - 1));
  assert.equal(cleanQuery(cleaned), cleaned);
  assert.deepEqual(['عباية', 'abaya'].map(cleanQuery), ['عباية', 'abaya']);
});

test('external search URLs encode user text as query data', () => {
  const links = externalSearchLinks('عباية &size=54 # black', 'ar');
  assert.equal(links.length, 3);
  for (const link of links) {
    const url = new URL(link.url);
    assert.ok(url.searchParams.get('q')!.includes('&size=54 # black'));
    assert.equal(url.searchParams.has('size'), false);
    assert.equal(url.hash, '');
  }
});

test('length guide provides unit conversion only, including decimal lengths', () => {
  assert.equal(inchesToCentimeters(54), 137.2);
  assert.equal(centimetersToInches(137.16), 54);
  assert.equal(inchesToCentimeters(54.5), 138.4);
  assert.equal(inchesToCentimeters(-1), null);
  assert.equal(centimetersToInches(NaN), null);
});

test('localized text falls back cleanly and unavailable prices never display zero', () => {
  assert.equal(localize({ ar: '', en: 'Abaya' }, 'ar'), 'Abaya');
  assert.equal(formatSar(null, 'en'), 'Price unavailable');
  assert.equal(formatSar(undefined), 'السعر غير متاح');
  assert.ok(formatSar(12345, 'en').includes('123.45'));
});

test('national delivery scope applies to Saudi cities but specific cities do not leak', () => {
  assert.equal(destinationMatches('SA', 'Riyadh'), true);
  assert.equal(destinationMatches('المملكة العربية السعودية', 'Jeddah'), true);
  assert.equal(destinationMatches('SA', 'Other'), true);
  assert.equal(destinationMatches('Riyadh', 'الرياض'), true);
  assert.equal(destinationMatches('Riyadh', 'Jeddah'), false);
  assert.equal(destinationMatches('Riyadh', 'SA'), false);
  assert.equal(destinationMatches(undefined, 'Riyadh'), false);
  assert.equal(destinationMatches('Other', 'Other'), false);
  assert.equal(destinationMatches('SA', 'London'), false);
});

test('checkout total cannot reuse a delivery quote for a different city', () => {
  const item = offer({ shipping: { amountHalalas: 1000, destination: 'Riyadh' } });
  assert.equal(calculateTotal(item, { destination: 'Riyadh' }).totalHalalas, 21000);
  assert.equal(calculateTotal(item, { destination: 'Jeddah' }).totalHalalas, null);
  assert.equal(calculateTotal(item, { destination: 'Jeddah' }).shippingHalalas, null);
  assert.ok(offerEligibility(item, { now: NOW, destination: 'Jeddah' }).includes('shipping-destination-unconfirmed'));
});

test('comparison and budget filters use the selected delivery destination', () => {
  const first = offer({ shipping: { amountHalalas: 1000, destination: 'Riyadh' } });
  const second = otherMerchant({ shipping: { amountHalalas: 1000, destination: 'Jeddah' } });
  assert.equal(compareOffers([first, second], { now: NOW, destination: 'Riyadh' }).hasTrueComparison, false);
  assert.equal(filterProducts([product({ offers: [first] })], { destination: 'Jeddah', maxTotalHalalas: 50000 }, NOW).length, 0);
});

test('a future validity deadline does not excuse an old source observation', () => {
  const item = offer({ observedAt: '2026-11-12T08:00:00Z', price: { amountHalalas: 20000, currency: 'SAR', vat: 'included', validUntil: '2027-01-01' } });
  assert.ok(offerEligibility(item, { now: NOW }).includes('stale-source'));
});

test('expiry is inclusive for the Saudi date and respects explicit timezone instants', () => {
  assert.equal(priceValidity('2026-11-17', Date.parse('2026-11-17T20:59:59Z')), 'valid');
  assert.equal(priceValidity('2026-11-17', Date.parse('2026-11-17T21:00:00Z')), 'expired');
  assert.equal(priceValidity('2026-11-17T08:30:00Z', NOW), 'expired');
  assert.equal(priceValidity('2026-02-31', NOW), 'unknown');
  assert.equal(priceValidity(undefined, NOW), 'valid');
});

test('an expired offer cannot win even if it was fetched seconds ago', () => {
  const item = otherMerchant({ price: { amountHalalas: 10000, currency: 'SAR', vat: 'included', validUntil: '2026-11-16' } });
  assert.ok(offerEligibility(item, { now: NOW }).includes('price-expired'));
  assert.equal(compareOffers([offer(), item], { now: NOW }).bestOfferId, null);
});

test('price watch detects repurposed product URLs and changed identifiers', () => {
  assert.equal(evaluatePriceAlert(watch(), offer({ productId: 'new-product' }), NOW).reason, 'different-offer');
  assert.equal(evaluatePriceAlert(watch(), offer({ identity: { merchantSku: 'DIFFERENT' } }), NOW).reason, 'different-offer');
  assert.equal(evaluatePriceAlert({ ...watch(), identity: {} }, offer(), NOW).reason, 'unverified-identity');
  assert.equal(evaluatePriceAlert(watch(), offer({ shipping: { amountHalalas: 0, destination: 'Jeddah' } }), NOW).reason, 'unverified-total');
});

test('demonstration reviews never participate in real product rating', () => {
  assert.equal(productRating(product({ offers: [offer({ verification: 'demo', review: review() })] }), NOW), null);
});

test('merchant label and purchase destination must agree before ranking', () => {
  const item = offer({ url: 'https://unrelated-store.example.com/abaya' });
  assert.ok(offerEligibility(item, { now: NOW }).includes('merchant-url-mismatch'));
});

test('runtime validator accepts valid products including unpriced discoveries', () => {
  assert.equal(validateProduct(product()), true);
  assert.equal(validateProduct(product({ offers: [] })), true);
  assert.equal(validateOffer(offer()), true);
});

for (const key of ['__proto__', 'constructor', 'prototype', '', '  product  ', 'bad\nkey']) {
  test(`runtime validator rejects unsafe entity key ${JSON.stringify(key)}`, () => {
    assert.equal(isSafeEntityId(key), false);
    assert.equal(validateProduct(product({ id: key })), false);
  });
}

test('runtime validator rejects malformed nested payloads before UI rendering', () => {
  const mutations: Array<(p: Record<string, any>) => void> = [
    p => { p.fabric = { injected: 'object' }; },
    p => { p.tags = [123]; },
    p => { p.imageUrl = 'file:///secret'; },
    p => { p.observedAt = 'bad'; },
    p => { p.offers[0].merchant.websiteUrl = undefined; },
    p => { p.offers[0].merchant.id = undefined; },
    p => { p.offers[0].productId = 'another-product'; },
    p => { p.offers[0].verification = undefined; },
    p => { p.offers[0].availability = ['in-stock']; },
    p => { p.offers[0].price.vat = ['included']; },
    p => { p.offers[0].price.currency = 'sar'; },
    p => { p.offers[0].variant.color = {}; },
    p => { p.offers[0].shipping.freeAboveHalalas = 'free'; },
    p => { p.offers[0].review = { value: '5' }; },
    p => { p.offers[0].returnPolicy = {}; },
  ];
  for (const mutate of mutations) {
    const item = JSON.parse(JSON.stringify(product()));
    mutate(item);
    assert.equal(validateProduct(item), false);
  }
});

test('runtime validator rejects own prototype keys without mutating Object.prototype', () => {
  const item = JSON.parse(JSON.stringify(product()));
  Object.defineProperty(item.offers[0].identity, '__proto__', { value: { polluted: true }, enumerable: true });
  assert.equal(validateProduct(item), false);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

for (const [english, arabic] of [
  ['sage', 'ساج'], ['sage', 'أخضر مريمي'], ['olive', 'زيتي'], ['beige', 'بيج'],
  ['brown', 'بني'], ['burgundy', 'عنابي'], ['blush', 'وردي'], ['lilac', 'ليلكي'],
  ['navy', 'كحلي'], ['blue', 'أزرق'], ['gray', 'رمادي'], ['white', 'أبيض'],
]) {
  test(`bilingual colored-abaya discovery supports ${english} / ${arabic}`, () => {
    const item = product({ title: { ar: 'عباية', en: `${english} abaya` }, color: english });
    assert.equal(filterProducts([item], { query: `عباية ${arabic}` }, NOW).length, 1);
    assert.equal(filterProducts([item], { color: arabic }, NOW).length, 1);
    assert.equal(filterProducts([item], { query: 'colored abayas' }, NOW).length, 1);
  });
}

test('colored filters include explicit colored garments without treating black or unknown as colored', () => {
  const options = [product(), product({ id: 'sage', color: 'sage' }), product({ id: 'unknown', color: undefined })];
  assert.deepEqual(filterProducts(options, { color: 'ملونة' }, NOW).map(item => item.id), ['sage']);
});

test('shade phrases stay specific while broad family search includes related shades', () => {
  const options = [product({ id: 'sage', color: 'sage', title: { ar: 'عباية', en: 'Sage abaya' } }),
    product({ id: 'olive', color: 'olive', title: { ar: 'عباية', en: 'Olive abaya' } })];
  assert.deepEqual(filterProducts(options, { color: 'أخضر مريمي' }, NOW).map(item => item.id), ['sage']);
  assert.equal(filterProducts(options, { color: 'أخضر' }, NOW).length, 2);
  assert.equal(filterProducts([product({ color: 'grey' })], { color: 'gray' }, NOW).length, 1);
});

test('broad color discovery never merges distinct selected shades for exact price comparison', () => {
  const sage = offer({ variant: { color: 'sage', size: '54', lengthInches: 54 } });
  const olive = otherMerchant({ variant: { color: 'olive', size: '54', lengthInches: 54 } });
  assert.equal(matchOffers(sage, olive).kind, 'different');
  assert.equal(compareOffers([sage, olive], { now: NOW }).hasTrueComparison, false);
  const navy = otherMerchant({ variant: { color: 'navy', size: '54', lengthInches: 54 } });
  const blue = offer({ variant: { color: 'blue', size: '54', lengthInches: 54 } });
  assert.equal(matchOffers(blue, navy).kind, 'different');
});

test('clock-aware UI totals suppress stale, expired, invalid and future observations', () => {
  assert.equal(calculateTotal(offer(), { destination: 'Riyadh', now: NOW }).totalHalalas, 22500);
  for (const observedAt of ['2026-11-12T08:00:00Z', '2026-11-19T08:00:00Z', 'invalid']) {
    assert.equal(calculateTotal(offer({ observedAt }), { destination: 'Riyadh', now: NOW }).totalHalalas, null);
  }
  const expired = offer({ price: { amountHalalas: 20000, currency: 'SAR', vat: 'included', validUntil: '2026-11-16' } });
  assert.equal(calculateTotal(expired, { destination: 'Riyadh', now: NOW }).totalHalalas, null);
});

test('a foreign-currency delivery amount cannot be displayed as a Saudi shipping quote', () => {
  const foreign = offer({ price: { amountHalalas: 20000, currency: 'AED', vat: 'included' }, shipping: { amountHalalas: 2500, destination: 'SA' } });
  const total = calculateTotal(foreign, { destination: 'Riyadh', now: NOW });
  assert.equal(total.shippingHalalas, null);
  assert.equal(total.additionalVatHalalas, null);
  assert.equal(total.freeShippingApplied, false);
});

test('source-image helper preserves scalar compatibility and does not manufacture photos', () => {
  assert.deepEqual(productImageUrls(product()), []);
  const legacy = product({ imageUrl: 'https://cdn.example.com/abaya.jpg?width=320' });
  assert.equal(validateProduct(legacy), true);
  assert.deepEqual(productImageUrls(legacy), ['https://cdn.example.com/abaya.jpg?width=320']);
  assert.deepEqual(productImageUrls(product({ imageUrls: ['https://cdn.example.com/second.jpg'] })),
    ['https://cdn.example.com/second.jpg']);
});

test('source-image helper returns safe unique primary-first URLs with a hard eight-photo cap', () => {
  const declared = Array.from({ length: 8 }, (_, i) => `https://cdn.example.com/photo-${i}.jpg`);
  const item = product({ imageUrl: 'https://cdn.example.com/primary.jpg', imageUrls: declared });
  assert.equal(validateProduct(item), true);
  const displayed = productImageUrls(item);
  assert.equal(MAX_PRODUCT_IMAGES, 8);
  assert.deepEqual(displayed, ['https://cdn.example.com/primary.jpg', ...declared.slice(0, 7)]);
  assert.deepEqual(item.imageUrls, declared);
  const duplicated = product({ imageUrl: 'https://cdn.example.com/a.jpg?utm_source=shop',
    imageUrls: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg?width=480'] });
  assert.deepEqual(productImageUrls(duplicated), ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg?width=480']);
});

test('runtime image-array validation rejects malformed, private, unsafe and oversized payloads', () => {
  const sparse: unknown[] = [];
  sparse.length = 1; // A hole differs from an explicit undefined element.
  const badArrays: unknown[] = [null, 'https://cdn.example.com/a.jpg', {}, [42], [undefined], sparse,
    ['http://cdn.example.com/a.jpg'], ['javascript:alert(1)'], ['file:///private/image.jpg'],
    ['https://127.0.0.1/a.jpg'], ['https://10.0.0.1/a.jpg'], ['https://[::1]/a.jpg'],
    ['https://server.local/a.jpg'], ['https://user:pass@cdn.example.com/a.jpg'], ['/relative.jpg'],
    Array.from({ length: 9 }, (_, i) => `https://cdn.example.com/${i}.jpg`)];
  for (const imageUrls of badArrays) {
    const payload = { ...product(), imageUrls };
    assert.equal(validateProduct(payload), false, JSON.stringify(imageUrls));
    assert.equal(projectProduct(payload), null);
  }
  assert.equal(validateProduct(product({ imageUrls: [] })), true);
  // The display helper is defensive even if a caller bypasses the payload validator.
  assert.deepEqual(productImageUrls({ imageUrl: 'https://127.0.0.1/a.jpg',
    imageUrls: ['javascript:alert(1)', 'https://cdn.example.com/valid.jpg'] }), ['https://cdn.example.com/valid.jpg']);
});

test('product projection normalizes and copies declared photos without retaining extra properties', () => {
  const declared = ['https://cdn.example.com/a.jpg?utm_source=shop', 'https://cdn.example.com/a.jpg',
    'https://cdn.example.com/b.jpg?width=320'];
  const payload = { ...product({ imageUrl: declared[0], imageUrls: declared }), inventedGallery: ['https://elsewhere.example.com/guess.jpg'] };
  const projected = projectProduct(payload)!;
  assert.equal(projected.imageUrl, 'https://cdn.example.com/a.jpg');
  assert.deepEqual(projected.imageUrls, ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg?width=320']);
  assert.notEqual(projected.imageUrls, declared);
  assert.equal(Object.hasOwn(projected, 'inventedGallery'), false);
  declared[0] = 'https://cdn.example.com/changed-after-projection.jpg';
  assert.equal(projected.imageUrls![0], 'https://cdn.example.com/a.jpg');
  const displayed = productImageUrls(projected);
  displayed[0] = 'https://cdn.example.com/changed-after-render.jpg';
  assert.equal(projected.imageUrls![0], 'https://cdn.example.com/a.jpg');
});

test('reused offer IDs cannot override conflicting product identifiers', () => {
  const original = offer();
  for (const identity of [
    { ...original.identity, gtin: '036000291452' },
    { ...original.identity, mpn: 'AB-999' },
    { ...original.identity, merchantSku: 'OTHER-54' },
  ]) {
    const reused = offer({ identity });
    assert.equal(matchOffers(original, reused).kind, 'different');
    assert.ok(offerEligibility(reused, { now: NOW, reference: original }).includes('different-variant'));
  }
  assert.equal(matchOffers(original, offer({ price: { ...original.price, amountHalalas: 18000 } })).kind, 'exact');
});


test('social source identity comes from safe exact hosts and their subdomains', () => {
  for (const url of ['https://instagram.com/p/abc/', 'https://WWW.Instagram.com./shop/?igshid=tracking', 'https://m.instagram.com/shop/']) assert.equal(searchSourceForUrl(url), 'instagram');
  for (const url of ['https://x.com/shop/status/123', 'https://twitter.com/shop', 'https://mobile.twitter.com/shop']) assert.equal(searchSourceForUrl(url), 'x');
  for (const url of ['https://instagram.com.example.org/p/abc', 'https://fakeinstagram.com/', 'https://x.com.example.org/', 'https://store.example.com/?next=https://instagram.com/shop']) assert.equal(searchSourceForUrl(url), 'web');
  for (const url of ['http://instagram.com/shop', 'https://user@instagram.com/shop', 'https://instagram.com:8443/', 'https://localhost/', 'javascript:alert(1)', null]) assert.equal(searchSourceForUrl(url), null);
});
test('source scopes are closed, source query suffixes are idempotent, and all stays broad', () => {
  for (const scope of ['all', 'web', 'instagram', 'x']) assert.equal(isSearchScope(scope), true);
  for (const scope of ['Instagram', 'twitter', 'ALL', '', null, {}, ['all']]) assert.equal(isSearchScope(scope), false);
  const query = 'عبايات كتان الرياض';
  assert.equal(scopeSearchQuery(query, 'all'), query);
  assert.equal(scopeSearchQuery(query, 'instagram'), query + ' site:instagram.com');
  assert.equal(scopeSearchQuery(query, 'x'), query + ' (site:x.com OR site:twitter.com)');
  assert.equal(scopeSearchQuery(query, 'web'), query + ' -site:instagram.com -site:x.com -site:twitter.com');
  for (const source of ['web', 'instagram', 'x'] as const) assert.equal(scopeSearchQuery(scopeSearchQuery(query, source), source), scopeSearchQuery(query, source));
  assert.throws(() => scopeSearchQuery(query, 'tiktok' as never), /INVALID_SOURCE/);
});
test('external search links preserve selected source and user text through safe query encoding', () => {
  for (const language of ['ar', 'en'] as const) for (const source of ['all', 'web', 'instagram', 'x'] as const) {
    const query = 'عباية &size=54 # black';
    const links = externalSearchLinks(query, language, source);
    assert.equal(links.length, 3);
    for (const link of links) {
      const url = new URL(link.url);const q = url.searchParams.get('q')!;
      assert.ok(['www.google.com', 'www.bing.com', 'duckduckgo.com'].includes(url.hostname));
      assert.ok(q.startsWith(query + ' '));assert.equal(url.searchParams.has('size'), false);
      if (source === 'instagram') assert.ok(q.endsWith('site:instagram.com'));
      if (source === 'x') assert.ok(q.endsWith('(site:x.com OR site:twitter.com)'));
      if (source === 'web') assert.ok(q.endsWith('-site:instagram.com -site:x.com -site:twitter.com'));
      if (source === 'all') assert.equal(q.includes('site:'), false);
    }
  }
  assert.deepEqual(externalSearchLinks('abaya', 'en', 'tiktok' as never), []);
});


test('a failed source confirmation preserves its snapshot but cannot establish a current total or target', () => {
  const original = offer({ price: { amountHalalas: 10000, currency: 'SAR', vat: 'included' } });
  const uncertain: Offer = { ...original, sourceConfirmation: 'unconfirmed' };
  const watch: PriceWatch = { id: 'watch-confirmation', productId: original.productId, offerId: original.id,
    merchantId: original.merchant.id, sourceUrl: original.url, identity: { ...original.identity },
    variant: { ...original.variant }, destination: 'SA', targetTotalHalalas: 15000 };
  assert.equal(evaluatePriceAlert(watch, original, NOW).triggered, true);
  for (const options of [{}, { now: NOW, destination: 'SA' }]) {
    const total = calculateTotal(uncertain, options);
    assert.equal(total.totalHalalas, null, 'no clock-free caller can bypass failed confirmation');
    assert.equal(total.itemHalalas, original.price.amountHalalas, 'the old price stays available as historical evidence');
    assert.ok(total.issues.includes('source-unconfirmed'));
  }
  assert.ok(offerEligibility(uncertain, { now: NOW }).includes('source-unconfirmed'));
  assert.deepEqual(filterProducts([product({ offers: [uncertain] })], { onlyInStock: true }, NOW), [], 'unconfirmed historical stock cannot satisfy a current in-stock filter');
  assert.equal(evaluatePriceAlert(watch, uncertain, NOW).triggered, false);
  assert.equal(evaluatePriceAlert(watch, uncertain, NOW).reason, 'unverified-total');
  const third = offer({ id: 'offer-c', merchant: { id: 'merchant-c', name: { ar: 'الثالث', en: 'Third' }, websiteUrl: 'https://store-c.example.com' },
    url: 'https://store-c.example.com/abaya?variant=54-black', price: { amountHalalas: 30000, currency: 'SAR', vat: 'included' } });
  const comparison = compareOffers([uncertain, otherMerchant(), third], { now: NOW });
  assert.equal(comparison.rows.find(row => row.offer.id === uncertain.id)!.eligible, false);
  assert.equal(comparison.hasTrueComparison, true);
  assert.equal(comparison.bestOfferIds.includes(uncertain.id), false, 'the cheapest unconfirmed snapshot cannot win');
  assert.deepEqual(uncertain.price, original.price);
  assert.equal(uncertain.observedAt, original.observedAt);
  assert.equal(uncertain.availability, original.availability);
});

test('source confirmation is a closed optional persisted field', () => {
  const value = product({ offers: [offer({ sourceConfirmation: 'unconfirmed' })] });
  const projected = projectProduct(JSON.parse(JSON.stringify(value)))!;
  assert.equal(projected.offers[0].sourceConfirmation, 'unconfirmed');
  assert.equal(projectProduct(product())!.offers[0].sourceConfirmation, undefined, 'old snapshots remain compatible');
  for (const invalid of ['confirmed', '', null, true, {}, 1]) {
    const bad = structuredClone(value) as unknown as { offers: Record<string, unknown>[] };
    bad.offers[0].sourceConfirmation = invalid;
    assert.equal(validateProduct(bad), false);
    assert.equal(projectProduct(bad), null);
  }
});


test('clear Arabic lilac wording keeps historical aliases and cannot select white or alter saved colours', () => {
  const lilac = product({ id: 'lilac', color: 'lilac', title: { ar: 'عباية', en: 'Lilac abaya' } });
  const white = product({ id: 'white', color: 'white', title: { ar: 'عباية بيضاء', en: 'White abaya' } });
  const options = [lilac, white];
  const before = structuredClone(options);
  for (const color of ['بنفسجي فاتح', 'ليلكي', 'ليلاك', 'lilac']) {
    assert.deepEqual(filterProducts(options, { color }, NOW).map(item => item.id), ['lilac']);
    assert.deepEqual(filterProducts(options, { query: `عباية ${color}` }, NOW).map(item => item.id), ['lilac']);
  }
  for (const color of ['white', 'أبيض', 'بيضاء']) {
    assert.deepEqual(filterProducts(options, { color }, NOW).map(item => item.id), ['white']);
  }
  assert.deepEqual(options, before, 'Search aliases never rewrite stored product colours.');
});


test('clear Arabic sage wording and historical aliases select sage separately from olive or grey', () => {
  const options = [
    product({ id: 'sage', color: 'sage', title: { ar: 'عباية', en: 'Sage abaya' } }),
    product({ id: 'olive', color: 'olive', title: { ar: 'عباية', en: 'Olive abaya' } }),
    product({ id: 'grey', color: 'grey', title: { ar: 'عباية', en: 'Grey abaya' } }),
  ];
  const before = structuredClone(options);
  for (const color of ['أخضر رمادي', 'أخضر مريمي', 'ساج', 'sage', 'sage green']) {
    assert.deepEqual(filterProducts(options, { color }, NOW).map(item => item.id), ['sage']);
    assert.deepEqual(filterProducts(options, { query: `عباية ${color}` }, NOW).map(item => item.id), ['sage']);
  }
  assert.deepEqual(filterProducts(options, { color: 'زيتي' }, NOW).map(item => item.id), ['olive']);
  assert.deepEqual(filterProducts(options, { color: 'رمادي' }, NOW).map(item => item.id), ['grey']);
  assert.deepEqual(options, before);
});

test('lowest-price identity distinguishes merchants sharing a local offer ID, including ties', () => {
  const a = offer(), b = otherMerchant({ id: a.id, price: { ...a.price, amountHalalas: 30000 } });
  const key = (o: Offer) => [o.merchant.id, o.id, o.url].join('\u0000');
  for (const order of [[a, b], [b, a]]) {
    const result = compareOffers(order, { now: NOW });
    assert.equal(result.hasTrueComparison, true);
    assert.deepEqual(result.bestOfferKeys, [key(a)]);
    assert.equal(result.bestOfferKeys.includes(key(b)), false);
  }
  const tie = { ...b, price: a.price };
  assert.deepEqual(new Set(compareOffers([a, tie], { now: NOW }).bestOfferKeys), new Set([key(a), key(tie)]));
});

test('a common barcode cannot bridge two mutually conflicting sizes into a price ranking', () => {
  const bridge = offer({ variant: {} });
  const small = otherMerchant({ variant: { size: '54', color: 'black' } });
  const large = otherMerchant({ id: 'large', merchant: { ...small.merchant, id: 'store-c', websiteUrl: 'https://store-c.example.com/' },
    url: 'https://store-c.example.com/large', variant: { size: '60', color: 'black' } });
  const rows = [bridge, small, large];
  for (const first of rows) for (const second of rows.filter(o => o !== first)) {
    const rest = rows.find(o => o !== first && o !== second)!;
    const result = compareOffers([first, second, rest], { now: NOW });
    assert.equal(result.rows.length, 3);
    assert.equal(result.hasTrueComparison, false);
    assert.equal(result.matchingCount, 0);
    assert.equal(result.bestOfferId, null);
  }
  const unrelated = { ...large, identity: { gtin: '036000291452' } };
  assert.equal(compareOffers([small, bridge, unrelated], { now: NOW }).hasTrueComparison, true);
});

test('retained aliases with conflicting prices cannot put a lowest badge on two unequal totals', () => {
  const a = offer(), b = otherMerchant({ price:{...a.price,amountHalalas:23000} });
  const alias = {...a, productId:'old-product-id',price:{...a.price,amountHalalas:26000}};
  for (const rows of [[a,alias,b],[alias,a,b],[b,a,alias]]) {
    const result = compareOffers(rows,{now:NOW});
    assert.equal(result.hasTrueComparison,false);
    assert.deepEqual(result.bestOfferKeys,[]);
  }
  const copy = {...a, productId:'old-product-id'};
  assert.equal(compareOffers([a,copy,b],{now:NOW}).hasTrueComparison,true);
  const c = otherMerchant({ id:'c', merchant:{...b.merchant,id:'store-c',websiteUrl:'https://store-c.example.com/'},url:'https://store-c.example.com/abaya' });
  assert.equal(compareOffers([a,alias,b,c],{now:NOW}).bestOfferId,c.id);
});


test('listed garment lengths preserve one explicit unit and never treat size as length', () => {
  assert.deepEqual(listedGarmentLength({ lengthCm: 143 }), { value: 143, unit: 'cm', centimeters: 143 });
  assert.deepEqual(listedGarmentLength({ lengthInches: 56 }), { value: 56, unit: 'in', centimeters: 142.24 });
  for (const variant of [{ size: '56' }, {}, { lengthInches: 56, lengthCm: 142.24 },
    { lengthCm: 0 }, { lengthCm: -1 }, { lengthCm: NaN }, { lengthCm: Infinity }, { lengthCm: '143' },
    { lengthCm: 2540.01 }, { lengthInches: 1000.01 }, [], null]) {
    assert.equal(listedGarmentLength(variant), null);
  }
  assert.equal(listedGarmentLength({ lengthCm: 2540 })?.value, 2540);
  assert.equal(listedGarmentLength({ lengthInches: 1000 })?.centimeters, 2540);
});

test('validated product projection retains centimetres alone and rejects dual-unit evidence', () => {
  const item = product({ offers: [offer({ variant: { size: 'M', color: 'black', lengthCm: 143 } })] });
  const projected = projectProduct(item);
  assert.ok(projected);
  assert.deepEqual(projected.offers[0].variant, { size: 'M', color: 'black', lengthCm: 143 });
  assert.equal('lengthInches' in projected.offers[0].variant, false);
  item.offers[0].variant.lengthInches = 56;
  assert.equal(validateOffer(item.offers[0]), false);
  assert.equal(projectProduct(item), null);
});

test('centimetre changes participate in offer identity, aliases and exact watched-option matching', () => {
  const cm = offer({ variant: { color: 'black', size: 'M', lengthCm: 143 } });
  const changed = { ...cm, variant: { ...cm.variant, lengthCm: 144 } };
  assert.equal(matchOffers(cm, changed).kind, 'different');
  const other = otherMerchant({ variant: { color: 'black', size: 'M', lengthCm: 143 } });
  assert.equal(matchOffers(cm, other).kind, 'exact');
  const missingLength = { ...other, variant: { color: 'black', size: 'M' } };
  assert.equal(matchOffers(cm, missingLength).basis, 'gtin',
    'An agreeing valid GTIN can establish identity without inventing a missing measurement.');
  assert.equal(listedGarmentLength(missingLength.variant), null);
  const weakerIdentity = { brand: 'Dithar Sample', mpn: 'AB-101' };
  assert.equal(matchOffers({ ...cm, identity: weakerIdentity }, { ...other, identity: weakerIdentity }).kind, 'exact');
  assert.notEqual(matchOffers({ ...cm, identity: weakerIdentity }, { ...missingLength, identity: weakerIdentity }).kind, 'exact',
    'Weaker manufacturer identity still requires agreeing explicit variant dimensions.');
  assert.equal(matchOffers(offer({ variant: { color: 'black', lengthInches: 56 } }),
    otherMerchant({ variant: { color: 'black', lengthCm: 142.24 } })).kind, 'exact');
  const duplicate = compareOffers([cm, changed], { now: NOW, destination: 'Riyadh' });
  assert.ok(duplicate.rows.every(row => row.issues.includes('ambiguous-match')));
  const target = { ...watch(), variant: cm.variant };
  assert.equal(evaluatePriceAlert(target, cm, NOW).triggered, true);
  assert.equal(evaluatePriceAlert(target, changed, NOW).reason, 'different-variant');
  assert.equal(evaluatePriceAlert(target, { ...cm, variant: { color: 'black', size: 'M' } }, NOW).reason, 'different-variant');
  assert.equal(filterProducts([product({ offers: [cm] })], { sizes: ['M'] }, NOW).length, 1);
  assert.equal(filterProducts([product({ offers: [cm] })], { sizes: ['143'] }, NOW).length, 0,
    'A centimetre measurement must not become a shop size code.');
});


test('physical cross-unit equality ignores machine error while genuine tiny lengths remain different', () => {
  const inch=listedGarmentLength({lengthInches:49})!,cm=listedGarmentLength({lengthCm:124.46})!;
  assert.notEqual(inch.centimeters,cm.centimeters,'Exercise the actual IEEE conversion remainder.');
  assert.equal(garmentLengthDifferenceCm(inch.centimeters,cm.centimeters),0);
  const left=offer({variant:{color:'black',lengthInches:49}});
  const right=otherMerchant({variant:{color:'black',lengthCm:124.46}});
  assert.equal(matchOffers(left,right).kind,'exact');
  assert.equal(matchOffers(left,{...right,variant:{color:'black',lengthCm:124.461}}).kind,'different');
  assert.notEqual(garmentLengthDifferenceCm(140.001,140),0);
  const original=offer({variant:{color:'black',lengthCm:143}});
  const adjacent={...original,variant:{color:'black',lengthCm:143+Number.EPSILON*143}};
  assert.equal(matchOffers(original,adjacent).kind,'different','Same-unit original evidence remains strict.');
  const watched={...watch(),variant:left.variant};
  assert.equal(evaluatePriceAlert(watched,{...left,variant:{color:'black',lengthCm:124.46}},NOW).reason,'different-variant',
    'A price target still requires the exact original-unit variant snapshot.');
});

test('a shared barcode cannot erase conflicting brand or manufacturer evidence', () => {
  const a = offer();
  for (const conflict of [{ brand: 'Different Brand' }, { mpn: 'AB-102' }]) {
    const b = otherMerchant({ identity: { ...a.identity, ...conflict } });
    for (const pair of [[a, b], [b, a]]) {
      assert.equal(matchOffers(pair[0], pair[1]).kind, 'different');
      assert.equal(compareOffers(pair, { now: NOW }).hasTrueComparison, false);
    }
  }
  const b = otherMerchant({ identity: { ...a.identity, brand: 'DITHAR SAMPLE', merchantSku: 'LOCAL-SKU' } });
  assert.equal(compareOffers([a, b], { now: NOW }).hasTrueComparison, true);
});

test('cached free delivery expires independently of the item price and cannot win or trigger an alert', () => {
  const validUntil = new Date(NOW).toISOString();
  const item = offer({ shipping: { amountHalalas: 0, destination: 'SA', validUntil } });
  const projected = projectProduct(product({ offers: [item] }))!.offers[0];
  assert.equal(projected.shipping.validUntil, validUntil);
  const options = { destination: 'Riyadh', now: NOW };
  assert.equal(calculateTotal(projected, options).totalHalalas, 20000);
  assert.equal(compareOffers([projected, otherMerchant()], options).bestOfferId, item.id);
  const expired = { ...options, now: NOW + 1 };
  const total = calculateTotal(projected, expired);
  assert.equal(total.itemHalalas, 20000);
  assert.equal(total.shippingHalalas, null);
  assert.equal(total.totalHalalas, null);
  assert.equal(compareOffers([projected, otherMerchant()], expired).bestOfferId, null);
  assert.equal(filterProducts([product({ offers: [projected] })], { onlyKnownTotals: true }, expired.now).length, 0);
  assert.equal(evaluatePriceAlert(watch(), projected, expired.now).triggered, false);
  assert.equal(validateOffer({ ...item, shipping: { ...item.shipping, validUntil: '2026-02-31' } }), false);
});

test('a blank checkout destination cannot activate a city-specific free shipping threshold', () => {
  const item = offer({ shipping: { amountHalalas: 1000, destination: 'Riyadh', freeAboveHalalas: 20000 } });
  for (const destination of ['', ' ', 'Jeddah']) {
    const total = calculateTotal(item, { destination, now: NOW });
    assert.equal(total.freeShippingApplied, false);
    assert.equal(total.totalHalalas, null);
  }
});

test('comparison reads one clock across the freshness boundary for eligibility and displayed totals', (t) => {
  let now = NOW;
  t.mock.method(Date, 'now', () => now++);
  const boundary = offer({ observedAt: '2026-11-16T09:00:00Z', shipping: { amountHalalas: 0 } });
  const result = compareOffers([boundary, otherMerchant()]);
  assert.equal(result.bestOfferId, boundary.id);
  assert.equal(result.rows[0].total.totalHalalas, 20000);
});
