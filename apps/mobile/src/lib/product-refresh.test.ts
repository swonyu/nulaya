import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectionStore as createInspectionStore } from './inspection-store-test-harness.ts';
import { calculateTotal, evaluatePriceAlert, projectProduct, type Product } from '../../../../packages/core/index.ts';
import { extractProducts } from '../../../../services/search/src/extract.ts';
import { initialState, mergeProducts, markProductSourceUnconfirmed, restoreState, resolveProductOffer, toggleProductComparison, chooseProductOffer, type State } from './persistence.ts';
import { captureProductInspection, reconcileProductBatch, selectProductRefresh, unconfirmedInspectionProducts } from './product-refresh.ts';

const observedAt = '2026-11-17T15:00:00Z';
const refreshedAt = '2026-11-17T16:00:00Z';
const sourceUrl = 'https://shop.example.com/abaya?ref=partner&variant=main';
const trackedSource = sourceUrl + '&utm_source=instagram&fbclid=click';
function page(options = [['black', '54', '200'], ['sage', '56', '300']]): string {
  return '<script type="application/ld+json">' + JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Product', '@id': '#abaya',
    name: 'Linen abaya', brand: { name: 'Noor' }, sku: 'AB-1',
    offers: options.map(([color, size, price]) => ({
      '@type': 'Offer', '@id': '#' + color + '-' + size,
      url: sourceUrl + '&option=' + color + size + '&utm_campaign=launch', price, priceCurrency: 'SAR',
      priceSpecification: { valueAddedTaxIncluded: true }, availability: 'https://schema.org/InStock',
      shippingDetails: { shippingDestination: { addressCountry: 'SA' }, shippingRate: { value: '0', currency: 'SAR' } },
      itemOffered: { sku: 'AB-1-' + color + '-' + size, mpn: 'AB-1', color, size },
    })),
  }) + '</script>';
}

// IDs and raw URLs were reproduced using the actual extract.ts from the recovered
// 10d2eb64 source archive, before source/offer tracking URLs were canonicalized.
function legacyProduct(): Product {
  const id = 'product-5c453928030de08c652dc645';
  return {
    id, title: { ar: 'Linen abaya', en: 'Linen abaya' }, brand: 'Noor',
    sourceUrl: trackedSource, observedAt,
    offers: [['black', '54', 'offer-1463ce95f5eaf5e9a8815431', 20000],
      ['sage', '56', 'offer-b3c5247dc2c2e04d2bc9e1c6', 30000]].map(([color, size, offerId, amount]) => ({
      id: String(offerId), productId: id,
      merchant: { id: 'shop.example.com', name: { ar: 'shop.example.com', en: 'shop.example.com' }, websiteUrl: 'https://shop.example.com' },
      url: sourceUrl + '&option=' + color + size + '&utm_campaign=launch',
      identity: { brand: 'Noor', mpn: 'AB-1', merchantSku: 'AB-1-' + color + '-' + size },
      variant: { color: String(color), size: String(size) },
      price: { amountHalalas: Number(amount), currency: 'SAR', vat: 'included' },
      shipping: { amountHalalas: 0, destination: 'SA' }, availability: 'in-stock', observedAt, verification: 'merchant-page',
    })),
  };
}
function renamed(product: Product, id = 'product-new'): Product {
  return { ...structuredClone(product), id, offers: product.offers.map((offer, index) => ({
    ...structuredClone(offer), id: 'offer-' + id + '-' + index, productId: id,
  })) };
}
function pinnedLegacy(): State {
  const raw = legacyProduct();
  const saved = mergeProducts(initialState(), [raw]);
  assert.equal(saved.ok, true);
  const state = toggleProductComparison(saved.state, raw.id, raw.offers[1].id).state;
  state.favoriteIds = [raw.id];
  const selected = state.products[raw.id].offers[1];
  state.targets[raw.id] = {
    id: 'watch-legacy', productId: raw.id, offerId: selected.id, merchantId: selected.merchant.id,
    sourceUrl: selected.url, identity: { ...selected.identity }, variant: { ...selected.variant },
    destination: 'Riyadh', targetTotalHalalas: 28000, createdAt: observedAt,
  };
  return restoreState(JSON.stringify(state));
}

test('actual structured source → canonical persistence → refresh keeps new extraction IDs stable', () => {
  const first = extractProducts(page(), trackedSource, observedAt).products[0];
  const stored = mergeProducts(initialState(), [first]);
  assert.equal(stored.ok, true);
  assert.equal(stored.state.products[first.id].sourceUrl, sourceUrl);
  const refreshed = extractProducts(page(), stored.state.products[first.id].sourceUrl, refreshedAt).products;
  assert.equal(refreshed[0].id, first.id);
  assert.deepEqual(refreshed[0].offers.map(offer => offer.id), first.offers.map(offer => offer.id));
  assert.equal(selectProductRefresh(stored.state.products[first.id], refreshed)?.id, first.id);
});

test('legacy tracked source refresh preserves saved IDs, selected option, comparison and price watch', () => {
  const state = pinnedLegacy();
  const old = state.products[legacyProduct().id];
  const snapshot = JSON.stringify(state);
  const fresh = extractProducts(page([['sage', '56', '260'], ['black', '54', '180'], ['navy', '60', '400']]), old.sourceUrl, refreshedAt).products;
  assert.equal(fresh[0].id, 'product-4fba62236f4191ae5619079a');
  assert.notEqual(fresh[0].id, old.id, 'fixture exercises the historical product ID change');
  assert.notEqual(fresh[0].offers[0].id, old.offers[1].id);
  const refreshed = selectProductRefresh(old, fresh)!;
  assert.equal(refreshed.id, old.id);
  assert.equal(refreshed.offers[0].id, old.offers[1].id);
  assert.equal(refreshed.offers[1].id, old.offers[0].id);
  assert.equal(refreshed.offers[2].id, fresh[0].offers[2].id, 'a new option keeps its own new ID');
  assert.ok(refreshed.offers.every(offer => offer.productId === old.id));

  const batch = reconcileProductBatch(Object.values(state.products), fresh);
  assert.deepEqual(batch, [refreshed], 'single-result routing and multi-result choosers receive stored IDs');
  const result = mergeProducts(state, fresh);
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result.state.products), [old.id], 'the refreshed source does not create a duplicate');
  assert.deepEqual(result.state.favoriteIds, state.favoriteIds);
  assert.deepEqual(result.state.compareIds, state.compareIds);
  assert.deepEqual(result.state.targets, state.targets);
  assert.deepEqual(result.state.selectedOfferIds, state.selectedOfferIds);
  const restored = restoreState(JSON.stringify(result.state));
  const choice = resolveProductOffer(restored.products[old.id], restored.selectedOfferIds[old.id]);
  assert.equal(choice.offer?.variant.color, 'sage');
  assert.equal(choice.offer?.price.amountHalalas, 26000);
  assert.equal(evaluatePriceAlert(restored.targets[old.id], choice.offer!, Date.parse(refreshedAt)).triggered, true);
  assert.equal(JSON.stringify(state), snapshot, 'reconciliation never mutates the prior saved state');
});

test('a disappeared selected option remains missing after legacy migration and reload', () => {
  const state = pinnedLegacy();
  const old = state.products[legacyProduct().id];
  const fresh = extractProducts(page([['black', '54', '100']]), old.sourceUrl, refreshedAt).products;
  const result = mergeProducts(state, fresh);
  assert.equal(result.ok, true);
  const restored = restoreState(JSON.stringify(result.state));
  assert.deepEqual(Object.keys(restored.products), [old.id]);
  assert.equal(restored.selectedOfferIds[old.id], old.offers[1].id);
  assert.equal(resolveProductOffer(restored.products[old.id], restored.selectedOfferIds[old.id]).selectionMissing, true);
  assert.equal(resolveProductOffer(restored.products[old.id], restored.selectedOfferIds[old.id]).offer, undefined);
  assert.deepEqual(restored.targets[old.id], state.targets[old.id]);
});

test('offer-only tracking ID changes are reconciled even when the product ID is unchanged', () => {
  const old = projectProduct(legacyProduct())!;
  const fresh = renamed(old, old.id);
  fresh.offers[1].price.amountHalalas = 27000;
  const updated = selectProductRefresh(old, [fresh])!;
  assert.equal(updated.offers[1].id, old.offers[1].id);
  assert.equal(updated.offers[1].price.amountHalalas, 27000);
});

test('unchanged valid GTIN, merchant SKU or brand plus MPN can anchor a unique migration', () => {
  for (const identity of [{ gtin: '4006381333931' }, { merchantSku: 'AB-1-black-54' }, { brand: 'Noor', mpn: 'AB-1' }]) {
    const old = projectProduct(legacyProduct())!;
    old.offers = [old.offers[0]];
    old.offers[0].identity = identity;
    const fresh = renamed(old);
    assert.equal(selectProductRefresh(old, [fresh])?.id, old.id, JSON.stringify(identity));
  }
});

test('canonical URL and title alone, invalid GTIN or incomplete brand/MPN never migrate IDs', () => {
  for (const identity of [{}, { gtin: '4006381333932' }, { brand: 'Noor' }, { mpn: 'AB-1' }, { merchantSku: '  ' }]) {
    const old = projectProduct(legacyProduct())!;
    old.offers = [old.offers[0]];
    old.offers[0].identity = identity;
    const fresh = renamed(old);
    assert.equal(selectProductRefresh(old, [fresh]), undefined, JSON.stringify(identity));
    assert.equal(reconcileProductBatch([old], [fresh])[0].id, fresh.id);
  }
});

test('identifier, merchant, meaningful URL or variant differences cannot be reconciled', () => {
  const changes: [string, (product: Product) => void][] = [
    ['SKU changed', p => { p.offers[0].identity.merchantSku = 'OTHER'; }],
    ['SKU case changed', p => { p.offers[0].identity.merchantSku = 'ab-1-black-54'; }],
    ['MPN changed', p => { p.offers[0].identity.mpn = 'AB-2'; }],
    ['brand changed', p => { p.offers[0].identity.brand = 'Other'; }],
    ['GTIN added on only one side', p => { p.offers[0].identity.gtin = '4006381333931'; }],
    ['SKU disappeared', p => { delete p.offers[0].identity.merchantSku; }],
    ['merchant ID changed', p => { p.offers[0].merchant.id = 'different.example.com'; }],
    ['merchant site changed', p => { p.offers[0].merchant.websiteUrl = 'https://different.example.com'; }],
    ['source variant changed', p => { p.sourceUrl = sourceUrl.replace('variant=main', 'variant=other'); }],
    ['source referral changed', p => { p.sourceUrl = sourceUrl.replace('ref=partner', 'ref=other'); }],
    ['offer affiliate changed', p => { p.offers[0].url += '&affiliate=other'; }],
    ['offer variant URL changed', p => { p.offers[0].url = p.offers[0].url.replace('option=black54', 'option=black56'); }],
    ['color changed', p => { p.offers[0].variant.color = 'sage'; }],
    ['size changed', p => { p.offers[0].variant.size = '56'; }],
    ['color presence changed', p => { delete p.offers[0].variant.color; }],
    ['size presence changed', p => { delete p.offers[0].variant.size; }],
    ['length presence changed', p => { p.offers[0].variant.lengthInches = 54; }],
    ['centimetre length presence changed', p => { p.offers[0].variant.lengthCm = 143; }],
  ];
  for (const [label, change] of changes) {
    const old = projectProduct(legacyProduct())!;
    old.offers = [old.offers[0]];
    const fresh = renamed(old);
    change(fresh);
    assert.equal(selectProductRefresh(old, [fresh]), undefined, label);
    assert.equal(reconcileProductBatch([old], [fresh])[0].id, fresh.id, label);
  }
});

test('a conflicting GTIN cannot be overridden by an unchanged SKU or manufacturer identity', () => {
  const old = projectProduct(legacyProduct())!;
  old.offers = [old.offers[0]];
  old.offers[0].identity.gtin = '4006381333931';
  const fresh = renamed(old);
  fresh.offers[0].identity.gtin = '5012345678900';
  assert.equal(selectProductRefresh(old, [fresh]), undefined);
});

test('several matching incoming products or saved products remain ambiguous in either direction', () => {
  const old = projectProduct(legacyProduct())!;
  const one = renamed(old, 'new-one');
  const two = renamed(old, 'new-two');
  assert.equal(selectProductRefresh(old, [one, two]), undefined);
  assert.deepEqual(reconcileProductBatch([old], [one, two]).map(product => product.id), [one.id, two.id]);
  const anotherSaved = renamed(old, 'another-saved');
  assert.deepEqual(reconcileProductBatch([old, anotherSaved], [one]).map(product => product.id), [one.id]);
  assert.equal(selectProductRefresh(old, [one, one]), undefined);
  assert.deepEqual(reconcileProductBatch([old], [one, one]), [], 'duplicate incoming IDs are not last-wins');
});

test('multiple indistinguishable offers never get an arbitrary historical ID', () => {
  for (const side of ['previous', 'incoming']) {
    const old = projectProduct(legacyProduct())!;
    old.offers = [old.offers[0]];
    const fresh = renamed(old);
    const target = side === 'previous' ? old : fresh;
    target.offers.push({ ...structuredClone(target.offers[0]), id: 'duplicate-option' });
    assert.equal(selectProductRefresh(old, [fresh]), undefined, side);
  }
});

test('reused product and offer IDs cannot overwrite a changed variant or identity', () => {
  const old = projectProduct(legacyProduct())!;
  for (const change of [
    (p: Product) => { p.offers[0].variant.size = '60'; },
    (p: Product) => { p.offers[0].identity.merchantSku = 'OTHER'; },
    (p: Product) => { p.sourceUrl = 'https://another.example.com/abaya'; },
  ]) {
    const fresh = structuredClone(old);
    change(fresh);
    assert.equal(selectProductRefresh(old, [fresh]), undefined);
    assert.deepEqual(reconcileProductBatch([old], [fresh]), []);
    const state = initialState();
    state.products[old.id] = old;
    const result = mergeProducts(state, [fresh]);
    assert.deepEqual(result.state.products[old.id], old);
  }
});

test('a mixed source batch preserves old route IDs and leaves unrelated new products intact', () => {
  const old = projectProduct(legacyProduct())!;
  const fresh = renamed(old);
  const unrelated = renamed(old, 'unrelated');
  unrelated.sourceUrl = 'https://shop.example.com/different-product';
  const batch = reconcileProductBatch([old], [fresh, unrelated]);
  assert.deepEqual(batch.map(product => product.id), [old.id, unrelated.id]);
  const state = initialState();
  state.products[old.id] = old;
  const result = mergeProducts(state, batch);
  assert.ok(batch.every(product => Object.hasOwn(result.state.products, product.id)));
});

test('an explicit stored ID refreshes despite an existing duplicate without merging saved choices', () => {
  const old = projectProduct(legacyProduct())!;
  const duplicate = renamed(old, 'previously-saved-duplicate');
  const fresh = renamed(old);
  fresh.offers[1].price.amountHalalas = 27000;
  const selected = selectProductRefresh(old, [fresh])!;
  const state = initialState();
  state.products[old.id] = old;
  state.products[duplicate.id] = duplicate;
  state.favoriteIds = [old.id, duplicate.id];
  const result = mergeProducts(state, [selected]);
  assert.equal(result.ok, true);
  assert.equal(result.state.products[old.id].offers[1].price.amountHalalas, 27000);
  assert.deepEqual(result.state.products[duplicate.id], duplicate);
  assert.deepEqual(result.state.favoriteIds, state.favoriteIds);
  assert.deepEqual(Object.keys(result.state.products).sort(), [old.id, duplicate.id].sort());
  assert.deepEqual(reconcileProductBatch(Object.values(result.state.products), [selected]), [selected],
    'route pre-reconciliation followed by persistence is idempotent');
  const mixed = reconcileProductBatch([old], [selected, fresh]);
  assert.deepEqual(mixed.map(product => product.id), [old.id, fresh.id],
    'a different-ID fallback cannot absorb the explicit current ID in the same batch');
});

for (const exactFirst of [true, false]) {
  const order = exactFirst ? 'exact ID first' : 'alias first';
  test(`detail refresh rejects a conflicting exact ID even with a compatible alias (${order})`, () => {
    const state = pinnedLegacy();
    const old = state.products[legacyProduct().id];
    const conflict = structuredClone(old);
    conflict.offers[1].identity.merchantSku = 'OTHER';
    const alias = renamed(old, 'compatible-alias');
    alias.offers[1].price.amountHalalas = 26000;
    const candidates = exactFirst ? [conflict, alias] : [alias, conflict];

    assert.equal(selectProductRefresh(old, candidates), undefined,
      'a renamed alias cannot bypass the conflicting explicit saved ID');
    assert.deepEqual(unconfirmedInspectionProducts([old], { status: 'ok', products: candidates, warnings: [] }), [old]);
  });

  test(`detail refresh selects the valid exact ID and retains the second offer through reload (${order})`, () => {
    const state = pinnedLegacy();
    const old = state.products[legacyProduct().id];
    const exact = structuredClone(old);
    exact.observedAt = refreshedAt;
    exact.offers[1].price.amountHalalas = 27000;
    exact.offers.forEach(offer => { offer.observedAt = refreshedAt; });
    exact.offers.reverse();
    const alias = renamed(old, 'compatible-alias');
    const candidates = exactFirst ? [exact, alias] : [alias, exact];
    const selected = selectProductRefresh(old, candidates);

    assert.ok(selected, 'the explicit saved ID is not ambiguous with a renamed alias');
    assert.deepEqual(selected, exact, 'the detail route receives the exact-ID snapshot');
    const merged = mergeProducts(state, [selected]);
    assert.equal(merged.ok, true);
    if (!merged.ok) throw new Error('fixture must fit');
    const restored = restoreState(JSON.stringify(merged.state));
    assert.deepEqual(restored.favoriteIds, state.favoriteIds);
    assert.deepEqual(restored.compareIds, state.compareIds);
    assert.deepEqual(restored.targets, state.targets);
    assert.deepEqual(restored.selectedOfferIds, state.selectedOfferIds);
    const choice = resolveProductOffer(restored.products[old.id], restored.selectedOfferIds[old.id]);
    assert.equal(choice.selectionMissing, false);
    assert.equal(choice.offer?.id, old.offers[1].id);
    assert.equal(choice.offer?.price.amountHalalas, 27000);
  });

  test(`duplicate exact IDs cannot be rescued by a compatible alias (${order})`, () => {
    const old = projectProduct(legacyProduct())!;
    const exact = structuredClone(old);
    const duplicate = structuredClone(old);
    duplicate.offers[1].price.amountHalalas = 27000;
    const alias = renamed(old, 'compatible-alias');
    const candidates = exactFirst ? [exact, duplicate, alias] : [alias, exact, duplicate];
    assert.equal(selectProductRefresh(old, candidates), undefined);
  });
}


test('atomic persistence returns only the actual stored route IDs after filtering conflicts or duplicate input', () => {
  const old = projectProduct(legacyProduct())!;
  const conflict = structuredClone(old);
  conflict.offers[0].variant.size = '58';
  for (const [label, incoming] of [
    ['exact-ID conflict', [conflict, renamed(old, 'new-valid')]],
    ['duplicate incoming IDs', [renamed(old, 'duplicate'), renamed(old, 'duplicate'), renamed(old, 'unique')]],
  ] as const) {
    const state = initialState();
    state.products[old.id] = old;
    state.favoriteIds = [old.id];
    const result = mergeProducts(state, [...incoming]);
    assert.equal(result.ok, true, label);
    if (!result.ok) throw new Error(label);
    assert.equal(result.accepted.length, 1, label);
    assert.notEqual(result.accepted[0].id, old.id, label);
    assert.ok(result.accepted.every(product => result.state.products[product.id] === product), label);
    assert.deepEqual(result.state.products[old.id], old, label);
    assert.deepEqual(result.state.favoriteIds, state.favoriteIds, label);
  }
  const state = initialState();
  state.products[old.id] = old;
  const rejected = mergeProducts(state, [conflict]);
  assert.equal(rejected.ok, true);
  if (rejected.ok) assert.deepEqual(rejected.accepted, [], 'store must not report a successful accepted product for a fully rejected batch');
});

test('failed confirmation survives reload without changing saved evidence, choices or the watch', () => {
  const state = pinnedLegacy();
  const old = state.products[legacyProduct().id];
  old.offers[1].price.amountHalalas = 26000;
  const snapshot = JSON.stringify(state);
  const watch = state.targets[old.id];
  assert.equal(evaluatePriceAlert(watch, old.offers[1], Date.parse(refreshedAt)).triggered, true);
  const marked = markProductSourceUnconfirmed(state, old)!;
  assert.equal(JSON.stringify(state), snapshot, 'the original state is immutable');
  const restored = restoreState(JSON.stringify(marked));
  const current = restored.products[old.id];
  assert.deepEqual(current.offers.map(({ sourceConfirmation: _confirmation, ...offer }) => offer), old.offers);
  assert.ok(current.offers.every(offer => offer.sourceConfirmation === 'unconfirmed'));
  assert.equal(current.observedAt, old.observedAt);
  assert.deepEqual(restored.favoriteIds, state.favoriteIds);
  assert.deepEqual(restored.compareIds, state.compareIds);
  assert.deepEqual(restored.selectedOfferIds, state.selectedOfferIds);
  assert.deepEqual(restored.targets, state.targets);
  const selected = resolveProductOffer(current, restored.selectedOfferIds[old.id]).offer!;
  assert.equal(calculateTotal(selected).totalHalalas, null);
  assert.equal(evaluatePriceAlert(watch, selected, Date.parse(refreshedAt)).triggered, false);
  const switched = chooseProductOffer(restored, old.id, old.offers[0].id)!;
  assert.ok(switched.products[old.id].offers.every(offer => offer.sourceConfirmation === 'unconfirmed'), 'changing an option is not a source confirmation');
});

test('compatible source refresh clears uncertainty through both detail and atomic batch paths', () => {
  for (const path of ['detail', 'batch']) {
    const state = pinnedLegacy();
    const old = state.products[legacyProduct().id];
    const marked = restoreState(JSON.stringify(markProductSourceUnconfirmed(state, old)));
    const fresh = extractProducts(page([['sage', '56', '260'], ['black', '54', '180']]), old.sourceUrl, refreshedAt).products;
    const incoming = path === 'detail' ? [selectProductRefresh(marked.products[old.id], fresh)!] : fresh;
    const result = mergeProducts(marked, incoming);
    assert.equal(result.ok, true, path);
    if (!result.ok) throw new Error(path);
    assert.equal(result.accepted[0].id, old.id, path);
    const restored = restoreState(JSON.stringify(result.state));
    const updated = restored.products[old.id];
    assert.ok(updated.offers.every(offer => offer.sourceConfirmation === undefined), path);
    assert.equal(updated.observedAt, refreshedAt, path);
    const selected = resolveProductOffer(updated, restored.selectedOfferIds[old.id]).offer!;
    assert.equal(evaluatePriceAlert(restored.targets[old.id], selected, Date.parse(refreshedAt)).triggered, true, path);
    assert.deepEqual(restored.targets, state.targets, path);
  }
});

test('a stale failed reply cannot mark a newer snapshot or data restored after a clear', () => {
  const state = pinnedLegacy();
  const old = state.products[legacyProduct().id];
  const fresh = extractProducts(page(), old.sourceUrl, refreshedAt).products;
  const newer = mergeProducts(state, fresh).state;
  const snapshot = JSON.stringify(newer);
  assert.equal(markProductSourceUnconfirmed(newer, old), null);
  assert.equal(JSON.stringify(newer), snapshot);
  assert.equal(markProductSourceUnconfirmed(initialState(), old), null);
  const reinserted = initialState();
  reinserted.products[old.id] = structuredClone(old);
  assert.equal(markProductSourceUnconfirmed(reinserted, old), null, 'even equal JSON is a different saved generation');
  assert.ok(markProductSourceUnconfirmed({ ...state, city: 'Jeddah' }, old), 'unrelated preferences do not invalidate the captured product');
});


test('all inspection entries distinguish contradictory parsed evidence from access, network and storage failures', () => {
  const old = projectProduct(legacyProduct())!;
  const unrelated = renamed(old, 'unrelated-source');
  unrelated.sourceUrl += '&variant=another';
  const captured = captureProductInspection([old, unrelated], trackedSource);
  assert.deepEqual(captured, [old], 'only the canonical requested source is captured');
  assert.equal(captured[0], old, 'the exact object is retained for the late-response guard');
  assert.deepEqual(captureProductInspection([old], 'javascript:alert(1)'), []);
  const conflict = structuredClone(old);
  conflict.offers[0].variant.size = '58';
  assert.deepEqual(unconfirmedInspectionProducts(captured, { status: 'ok', products: [conflict], warnings: [] }), [old]);
  assert.deepEqual(unconfirmedInspectionProducts(captured, { status: 'unsupported', products: [], warnings: ['merchant-reported-snapshot'] }), [old]);
  for (const response of [
    { status: 'unavailable' as const, products: [], warnings: ['source-network-error'] },
    { status: 'blocked' as const, products: [], warnings: ['robots-blocked'] },
    { status: 'unsupported' as const, products: [], warnings: ['unsupported-content-type'] },
    { status: 'unavailable' as const, products: [], warnings: ['source-http-error'] },
    { status: 'ok' as const, products: [renamed(old)], warnings: [] },
  ]) assert.deepEqual(unconfirmedInspectionProducts(captured, response), [], JSON.stringify(response.warnings));
  assert.equal(old.offers[0].sourceConfirmation, undefined, 'selection of failures never mutates a snapshot');
});

test('same-source import marks only incompatible captured snapshots and a later compatible import clears them', () => {
  const state = pinnedLegacy();
  const old = state.products[legacyProduct().id];
  const unrelated = renamed(old, 'different-source');
  unrelated.sourceUrl = 'https://shop.example.com/another';
  state.products[unrelated.id] = unrelated;
  const captured = captureProductInspection(Object.values(state.products), trackedSource);
  const conflict = structuredClone(old);
  conflict.offers[0].variant.size = '58';
  const response = { status: 'ok' as const, products: [conflict], warnings: [] };
  let updated = state;
  for (const previous of unconfirmedInspectionProducts(captured, response)) updated = markProductSourceUnconfirmed(updated, previous) ?? updated;
  const rejected = mergeProducts(updated, response.products);
  assert.equal(rejected.ok, true);
  if (rejected.ok) assert.deepEqual(rejected.accepted, []);
  const restored = restoreState(JSON.stringify(rejected.state));
  assert.ok(restored.products[old.id].offers.every(offer => offer.sourceConfirmation === 'unconfirmed'));
  assert.deepEqual(restored.products[unrelated.id], unrelated);
  assert.deepEqual(restored.targets, state.targets);
  const compatible = extractProducts(page(), old.sourceUrl, refreshedAt).products;
  const pending = captureProductInspection(Object.values(restored.products), trackedSource);
  assert.deepEqual(unconfirmedInspectionProducts(pending, { status: 'ok', products: compatible, warnings: [] }), [], 'a compatible result cannot invalidate evidence if storage later fails');
  const accepted = mergeProducts(restored, compatible);
  assert.equal(accepted.ok, true);
  if (accepted.ok) {
    assert.equal(accepted.accepted[0].id, old.id);
    assert.ok(accepted.state.products[old.id].offers.every(offer => offer.sourceConfirmation === undefined));
  }
});


test('whole-batch ambiguity cannot leave a previously reached saved target confirmed', () => {
  const state = pinnedLegacy();
  const old = state.products[legacyProduct().id];
  old.offers[1].price.amountHalalas = 18000;
  state.targets[old.id].targetTotalHalalas = 21000;
  const conflict = structuredClone(old);
  conflict.offers[0].variant.size = '58';
  const alias = renamed(old, 'new-valid');
  alias.offers[1].price.amountHalalas = 30000;
  const response = { status: 'ok' as const, products: [conflict, alias], warnings: [] };
  assert.equal(evaluatePriceAlert(state.targets[old.id], old.offers[1], Date.parse(refreshedAt)).triggered, true);
  assert.deepEqual(unconfirmedInspectionProducts([old], response), [old], 'an alias cannot override the rejected exact-ID reservation');
  const marked = markProductSourceUnconfirmed(state, old)!;
  const merged = mergeProducts(marked, response.products);
  assert.equal(merged.ok, true);
  if (!merged.ok) throw new Error('fixture must fit');
  assert.deepEqual(merged.accepted.map(product => product.id), [alias.id]);
  assert.ok(merged.accepted.every(product => merged.state.products[product.id] === product), 'routes use actual accepted IDs');
  const restored = restoreState(JSON.stringify(merged.state));
  const saved = restored.products[old.id];
  assert.equal(saved.offers[1].price.amountHalalas, 18000, 'the old snapshot is retained');
  assert.equal(saved.offers[1].sourceConfirmation, 'unconfirmed');
  assert.equal(evaluatePriceAlert(restored.targets[old.id], saved.offers[1], Date.parse(refreshedAt)).triggered, false);
  const duplicate = renamed(old, 'other-saved');
  assert.deepEqual(unconfirmedInspectionProducts([old, duplicate], { status: 'ok', products: [alias], warnings: [] }), [old, duplicate],
    'one ambiguous alias cannot confirm two different saved IDs');
});


const inspectionStore = (initial: State = pinnedLegacy()) => createInspectionStore(initial);

test('repeating a Remove from saved action leaves the garment unhearted and keeps its target', async () => {
  const h = inspectionStore();
  try {
    await h.settle();
    const id = legacyProduct().id;
    const saved = h.current;
    assert.equal(saved.setFavorite(id, false), 'updated');
    assert.equal(saved.setFavorite(id, false), 'updated');
    await h.settle();
    assert.deepEqual(h.persisted.favoriteIds, []);
    assert.ok(h.persisted.targets[id]);
    assert.equal(saved.setFavorite(id, true), 'updated');
    assert.equal(saved.setFavorite(id, true), 'updated');
    await h.settle();
    assert.deepEqual(h.persisted.favoriteIds, [id]);
    await h.current.clearAll();
    assert.equal(saved.setFavorite(id, true), 'unavailable');
    await h.settle();
    assert.deepEqual(h.persisted.favoriteIds, []);
  } finally { h.dispose(); }
});

test('a full saved list can still remove a garment and use the freed space', async () => {
  const initial = initialState();
  const sample = legacyProduct();
  for (let index = 0; index <= 200; index++) {
    const product = renamed(sample, 'garment-' + index);
    initial.products[product.id] = product;
    if (index < 200) initial.favoriteIds.push(product.id);
  }
  const h = inspectionStore(initial);
  try {
    await h.settle();
    assert.equal(h.current.state.favoriteIds.length, 200);
    assert.equal(h.current.setFavorite('garment-200', true), 'full');
    assert.equal(h.current.storageError, false);
    assert.equal(h.current.setFavorite('garment-0', false), 'updated');
    assert.equal(h.current.setFavorite('garment-200', true), 'updated');
    await h.settle();
    assert.equal(h.persisted.favoriteIds.length, 200);
    assert.ok(h.persisted.favoriteIds.includes('garment-200'));
    assert.ok(!h.persisted.favoriteIds.includes('garment-0'));
  } finally { h.dispose(); }
});

test('controls retained across a shopping reset cannot restore private notes or remove new shopping data', async () => {
  const h = inspectionStore();
  try {
    await h.settle();
    const previous = h.current;
    const notes = { ...previous.state.measurements, lengthCm: '144' };
    const link = { id: 'page', title: 'Abaya', url: 'https://shop.example.org/abaya' };
    assert.ok(previous.setMeasurements(notes));
    assert.ok(previous.saveLink(link));
    await h.settle();
    const storedId = h.persisted.links[0].id;
    await previous.clearAll();
    await h.settle();
    assert.ok(h.current.saveLink(link));
    h.current.addHistory('linen');
    await h.settle();
    assert.equal(previous.setMeasurements(notes), false);
    assert.equal(previous.removeLink(storedId), false);
    const expired = previous.beginProductInspection();
    assert.equal(h.current.addProducts([legacyProduct()], expired), null);
    assert.equal(await previous.clearHistory(), false);
    assert.equal(previous.saveLink({ ...link, url: 'https://shop.example.org/old' }), false);
    assert.equal(await previous.clearAll(), false);
    await h.settle();
    assert.equal(h.persisted.measurements.lengthCm, '');
    assert.deepEqual(h.persisted.links.map(item => item.url), [link.url]);
    assert.deepEqual(h.persisted.history, ['linen']);
  } finally { h.dispose(); }
});

test('comparison actions retain their direction and expire when shopping data is cleared', async () => {
  const h = inspectionStore();
  try {
    await h.settle();
    const item = legacyProduct();
    const original = h.current;
    assert.equal(original.setCompared(item.id, false), true);
    assert.equal(original.setCompared(item.id, false), true);
    await h.settle();
    assert.deepEqual(h.persisted.compareIds, []);

    const offer = item.offers[0];
    assert.equal(original.setCompared(item.id, true, offer.id), true);
    assert.equal(original.setCompared(item.id, true, offer.id), true);
    await h.settle();
    assert.deepEqual(h.persisted.compareIds, [item.id]);
    assert.equal(h.persisted.selectedOfferIds[item.id], offer.id);

    await h.current.clearAll();
    await h.settle();
    assert.ok(await h.request().finish([item]));
    assert.equal(h.current.setCompared(item.id, true, offer.id), true);
    assert.equal(original.setCompared(item.id, false), false);
    assert.equal(original.clearCompare(), false);
    await h.settle();
    assert.deepEqual(h.persisted.compareIds, [item.id]);
  } finally { h.dispose(); }
});

function freshSnapshot(product: Product, at = refreshedAt, amount = 25000): Product {
  return { ...structuredClone(product), observedAt: at, offers: product.offers.map(offer => ({
    ...structuredClone(offer), observedAt: at, price: { ...offer.price, amountHalalas: amount },
  })) };
}

for (const responseTime of [observedAt, refreshedAt]) {
  test('a deferred success cannot replace a newer saved generation even at equal timestamps: ' + responseTime, async () => {
    const h = inspectionStore();
    try {
      await h.settle();
      const id = legacyProduct().id, old = h.current.state.products[id] as Product;
      const slow = h.request(), fast = h.request();
      const newest = freshSnapshot(old);
      assert.ok(await fast.finish([newest]));
      assert.equal(h.current.setSelectedOffer(id, old.offers[1].id), true);
      await h.settle();
      const before = JSON.stringify(h.current.state);
      const late = freshSnapshot(old, responseTime, 11000);
      late.offers = [late.offers[0]];
      assert.equal(await slow.finish([late]), null, 'The older request must be refused before mutating the store.');
      assert.equal(JSON.stringify(h.current.state), before);
      assert.equal(resolveProductOffer(h.persisted.products[id], h.persisted.selectedOfferIds[id]).offer?.id, old.offers[1].id);
      assert.equal(h.persisted.products[id].observedAt, refreshedAt);
      assert.deepEqual(h.persisted.favoriteIds, [id]);
      assert.deepEqual(h.persisted.compareIds, [id]);
      assert.equal(h.persisted.targets[id].offerId, old.offers[1].id);
    } finally { h.dispose(); }
  });
}

test('a deferred aliased product cannot bypass the saved product generation check', async () => {
  const h = inspectionStore();
  try {
    await h.settle();
    const id = legacyProduct().id, old = h.current.state.products[id] as Product;
    const slow = h.request(), fast = h.request();
    assert.ok(await fast.finish([freshSnapshot(old)]));
    const before = JSON.stringify(h.current.state);
    assert.equal(await slow.finish([renamed(freshSnapshot(old, observedAt, 10000), 'late-alias')]), null);
    assert.equal(JSON.stringify(h.current.state), before);
    assert.equal(Object.hasOwn(h.current.state.products, 'late-alias'), false);
  } finally { h.dispose(); }
});

test('a request started before a product existed cannot overwrite a product another inspection added', async () => {
  const h = inspectionStore(initialState());
  try {
    await h.settle();
    const slow = h.request(), fast = h.request();
    const fresh = freshSnapshot(projectProduct(legacyProduct())!);
    assert.ok(await fast.finish([fresh]));
    const before = JSON.stringify(h.current.state);
    assert.equal(await slow.finish([freshSnapshot(fresh, observedAt, 10000)]), null);
    assert.equal(JSON.stringify(h.current.state), before);
  } finally { h.dispose(); }
});

test('selection, saved membership and unrelated product updates do not invalidate a current inspection', async () => {
  const h = inspectionStore();
  try {
    await h.settle();
    const id = legacyProduct().id, old = h.current.state.products[id] as Product;
    const pending = h.request();
    assert.equal(h.current.setSelectedOffer(id, old.offers[0].id), true);
    assert.equal(h.current.setFavorite(id, false), 'updated');
    h.current.setPreferences({ city: 'Jeddah' });
    await h.settle();
    const other = renamed(old, 'unrelated');
    other.sourceUrl = 'https://shop.example.com/other-product';
    const another = h.request();
    assert.ok(await another.finish([other]));
    assert.ok(await pending.finish([freshSnapshot(old)]), 'Only affected product generations should be checked.');
    assert.equal(h.current.state.selectedOfferIds[id], old.offers[0].id);
    assert.deepEqual(h.current.state.favoriteIds, []);
    assert.deepEqual(h.current.state.compareIds, [id]);
    assert.equal(h.current.state.city, 'Jeddah');
    assert.ok(h.current.state.products.unrelated);
    assert.equal(h.persisted.selectedOfferIds[id], old.offers[0].id);
  } finally { h.dispose(); }
});

test('a current alias migration and exact-ID reservation batch keep their existing acceptance rules', async () => {
  for (const mode of ['alias', 'reserved-exact'] as const) {
    const h = inspectionStore();
    try {
      await h.settle();
      const id = legacyProduct().id, old = h.current.state.products[id] as Product;
      const fresh = freshSnapshot(old), alias = renamed(fresh, 'compatible-alias');
      const incoming = mode === 'alias' ? [alias] : [fresh, alias];
      const expected = mergeProducts(h.current.state, incoming);
      assert.ok(expected.ok);
      const request = h.request();
      const accepted = await request.finish(incoming);
      assert.deepEqual(accepted, expected.accepted);
      assert.deepEqual(h.current.state, expected.state);
      assert.equal(h.persisted.selectedOfferIds[id], old.offers[1].id);
    } finally { h.dispose(); }
  }
});

test('clear-data epoch still refuses a late inspection and cannot resurrect saved data', async () => {
  const h = inspectionStore();
  try {
    await h.settle();
    const pending = h.request(), old = h.current.state.products[legacyProduct().id] as Product;
    await h.current.clearAll();
    await h.settle();
    assert.equal(await pending.finish([freshSnapshot(old)]), null);
    assert.deepEqual(Object.keys(h.current.state.products), []);
    assert.deepEqual(Object.keys(h.persisted.products), []);
    assert.deepEqual(h.persisted.favoriteIds, []);
  } finally { h.dispose(); }
});

test('a new inspection can correct future-dated stored evidence without a timestamp lockout', async () => {
  const initial = pinnedLegacy(), id = legacyProduct().id;
  initial.products[id] = freshSnapshot(initial.products[id], '2099-01-01T00:00:00Z');
  const h = inspectionStore(initial);
  try {
    await h.settle();
    const request = h.request();
    assert.ok(await request.finish([freshSnapshot(h.current.state.products[id], refreshedAt)]));
    assert.equal(h.persisted.products[id].observedAt, refreshedAt);
    assert.equal(h.persisted.selectedOfferIds[id], initial.selectedOfferIds[id]);
  } finally { h.dispose(); }
});

test('a changed alias anchor cannot turn a late response into a new duplicate product', async () => {
  const h = inspectionStore();
  try {
    await h.settle();
    const id = legacyProduct().id, old = h.current.state.products[id] as Product;
    const slow = h.request(), fast = h.request();
    const noOffers = freshSnapshot(old); noOffers.offers = [];
    assert.ok(await fast.finish([noOffers]));
    const before = JSON.stringify(h.current.state);
    assert.equal(await slow.finish([renamed(old, 'late-duplicate')]), null);
    assert.equal(JSON.stringify(h.current.state), before);
    assert.equal(Object.hasOwn(h.persisted.products, 'late-duplicate'), false);
  } finally { h.dispose(); }
});

test('a retained capture callback reads the authoritative current product generation', async () => {
  const h = inspectionStore();
  try {
    await h.settle();
    const id = legacyProduct().id, old = h.current.state.products[id] as Product;
    const begin = h.current.beginProductInspection;
    const request = h.request();
    assert.ok(await request.finish([freshSnapshot(old)]));
    const captured = begin();
    assert.equal(captured.products[id], h.current.state.products[id]);
    assert.notEqual(captured.products[id], old);
    assert.equal(captured.epoch, h.current.dataEpoch);
  } finally { h.dispose(); }
});


test('a reused selected offer ID cannot silently change or remove its explicit centimetre length', () => {
  const old=projectProduct(legacyProduct())!;
  old.offers[0].variant.lengthCm=143;
  const same=structuredClone(old);same.observedAt=refreshedAt;
  assert.ok(selectProductRefresh(old,[same]));
  for(const nextLength of [144,undefined]) {
    const fresh=structuredClone(same);
    if(nextLength===undefined)delete fresh.offers[0].variant.lengthCm;else fresh.offers[0].variant.lengthCm=nextLength;
    assert.equal(selectProductRefresh(old,[fresh]),undefined);
    assert.deepEqual(reconcileProductBatch([old],[fresh]),[]);
  }
  const single={...old,offers:[old.offers[0]]};
  const foreign=renamed(single);foreign.offers[0].variant.lengthCm=144;
  assert.equal(selectProductRefresh(single,[foreign]),undefined,'No unchanged option can anchor this renamed product.');
});

test('a partial product refresh never maps the watched centimetre option onto a new changed or unmeasured option', () => {
  for(const nextLength of [144,undefined]) {
    const old=projectProduct(legacyProduct())!;
    old.offers[0].variant.lengthCm=143;
    const chosen=old.offers[0],state=initialState();
    state.products[old.id]=old;state.favoriteIds=[old.id];state.compareIds=[old.id];
    state.selectedOfferIds[old.id]=chosen.id;
    const target={id:'cm-continuity-target',productId:old.id,offerId:chosen.id,merchantId:chosen.merchant.id,
      sourceUrl:chosen.url,identity:chosen.identity,variant:chosen.variant,destination:'SA',
      targetTotalHalalas:100000,createdAt:observedAt};
    state.targets[old.id]=target;
    const incoming=renamed(old);
    if(nextLength===undefined)delete incoming.offers[0].variant.lengthCm;
    else incoming.offers[0].variant.lengthCm=nextLength;
    const refreshed=selectProductRefresh(old,[incoming]);
    assert.ok(refreshed,'The unchanged second option legitimately anchors this product-level refresh.');
    assert.equal(refreshed.id,old.id);
    assert.equal(refreshed.offers[1].id,old.offers[1].id,'Only the unchanged option keeps its historical identity.');
    assert.equal(refreshed.offers[0].id,incoming.offers[0].id);
    assert.notEqual(refreshed.offers[0].id,chosen.id,'Changed or unknown length is not silently mapped to the chosen option.');
    const merged=mergeProducts(state,[incoming]);
    assert.equal(merged.ok,true);if(!merged.ok)throw new Error('Expected bounded partial refresh');
    const restored=restoreState(JSON.stringify(merged.state));
    assert.equal(restored.selectedOfferIds[old.id],chosen.id);
    const selection=resolveProductOffer(restored.products[old.id],restored.selectedOfferIds[old.id]);
    assert.equal(selection.selectionMissing,true);assert.equal(selection.offer,undefined);
    assert.deepEqual(restored.targets[old.id],target,'The saved target remains on its original exact option.');
    assert.equal(evaluatePriceAlert(restored.targets[old.id],restored.products[old.id].offers[0],Date.parse(refreshedAt)).reason,'different-offer');
    assert.equal(state.products[old.id].offers[0].variant.lengthCm,143,'The original snapshot is not changed.');
  }
});
