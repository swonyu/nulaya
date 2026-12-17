import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { projectProduct, type Product } from '../../../../packages/core/index.ts';
import { ayaCatalogDetailTarget, projectAyaCatalogDetail } from '../../../../services/search/src/aya-catalog-detail.ts';
import { parseInspectResponse } from './api.ts';
import { inspectionStore } from './inspection-store-test-harness.ts';
import { initialState, mergeProducts, resolveProductOffer, restoreState, type State } from './persistence.ts';
import * as refresh from './product-refresh.ts';
import type { ProductOfferObservation } from './product-refresh.ts';

const PAGE = 'https://www.aya.app/products/mwt5284';
const SIZE52 = PAGE + '?variant=67896256463068';
const SIZE60 = PAGE + '?variant=67896256594140';
const OLD = '2026-11-18T03:44:31.669Z';
const NEXT = '2026-11-18T04:44:31.669Z';
const fixture = JSON.parse(readFileSync(new URL('../../../../services/search/test/fixtures/aya-catalog-synthetic.json', import.meta.url), 'utf8'));

function response(url = PAGE, declared = false, observedAt = OLD) {
  const target = ayaCatalogDetailTarget(url);
  assert.ok(target);
  const projected = projectAyaCatalogDetail(structuredClone(fixture.result.structuredContent.products), target, observedAt);
  assert.equal(projected.status, 'ok');
  if (projected.status !== 'ok') throw new Error('Recorded fixture must project.');
  const provenance: any = structuredClone(projected.provenance);
  if (declared) provenance.offerObservation = {
    version: 1, scope: target.variantId ? 'selected-variant' : 'product',
    offerIds: projected.products[0].offers.map(offer => offer.id),
  };
  else delete provenance.offerObservation;
  return parseInspectResponse({ status: 'ok', sourceUrl: url, observedAt,
    products: projected.products, provenance, warnings: ['merchant-reported-snapshot'] }, url);
}

function scoped(product: Product, scope: 'selected-variant' | 'product' = 'selected-variant'): ProductOfferObservation[] {
  return [{ product, scope, basis: 'producer-declared' }];
}

function saved(product: Product): State {
  const state = initialState();
  state.products[product.id] = product;
  const selected = product.offers.at(-1)!;
  state.favoriteIds = [product.id];
  state.compareIds = [product.id];
  state.selectedOfferIds[product.id] = selected.id;
  state.targets[product.id] = {
    id: 'watch-recorded-size', productId: product.id, offerId: selected.id,
    merchantId: selected.merchant.id, sourceUrl: selected.url,
    identity: { ...selected.identity }, variant: { ...selected.variant },
    destination: 'Riyadh', targetTotalHalalas: 30000, createdAt: OLD,
  };
  return restoreState(JSON.stringify(state));
}

for (const declared of [false, true]) {
  test('actual parse → store → restore preserves size 60 through exact size 52 refresh: ' + (declared ? 'declared' : 'deployed legacy'), async () => {
    const full = response().products[0];
    full.offers.forEach(offer => { offer.sourceConfirmation = 'unconfirmed'; });
    const h = inspectionStore(saved(full));
    try {
      await h.settle();
      const before = h.current.state as State;
      const historical = before.products[full.id].offers.find(offer => offer.variant.size === '60')!;
      assert.equal(historical.url, SIZE60);
      const incoming = response(SIZE52, declared, NEXT);
      const accepted = await h.request().finish(incoming.products, incoming.offerObservations);
      assert.equal(accepted?.length, 1);
      const after = h.current.state as State;
      const current = after.products[full.id];
      const selected = resolveProductOffer(current, after.selectedOfferIds[full.id]);
      assert.equal(selected.selectionMissing, false, 'Partial inspection must not delete the selected size 60.');
      assert.equal(selected.offer?.variant.size, '60');
      assert.equal(current.offers.length, 6);
      assert.equal(current.offers[0].variant.size, '52', 'Observed offers lead the merged snapshot.');
      assert.equal(current.offers[0].observedAt, NEXT);
      assert.equal(current.offers[0].sourceConfirmation, undefined, 'Only the observed offer is reconfirmed.');
      assert.deepEqual(current.offers.filter(offer => offer.variant.size !== '52'), before.products[full.id].offers.filter(offer => offer.variant.size !== '52'));
      assert.deepEqual(after.selectedOfferIds, before.selectedOfferIds);
      assert.deepEqual(after.favoriteIds, before.favoriteIds);
      assert.deepEqual(after.compareIds, before.compareIds);
      assert.deepEqual(after.targets, before.targets);
      const cold = h.persisted;
      assert.deepEqual(cold.products[full.id], current);
      assert.deepEqual(cold.targets, before.targets);
      assert.equal(resolveProductOffer(cold.products[full.id], cold.selectedOfferIds[full.id]).offer?.variant.size, '60');
      assert.equal(JSON.stringify(cold).includes('offerObservation'), false);

      // A subsequent complete response has genuine removal semantics.
      const fullAgain = structuredClone(response(PAGE, true, NEXT).products[0]);
      fullAgain.offers = fullAgain.offers.filter(offer => offer.variant.size !== '60');
      const fullAccepted = await h.request().finish([fullAgain], scoped(fullAgain, 'product'));
      assert.equal(fullAccepted?.length, 1);
      const removed = h.persisted;
      assert.equal(removed.products[full.id].offers.length, 5);
      assert.equal(removed.selectedOfferIds[full.id], historical.id);
      assert.equal(resolveProductOffer(removed.products[full.id], historical.id).selectionMissing, true);
      assert.deepEqual(removed.targets, before.targets);
    } finally { h.dispose(); }
  });
}

test('an initial exact variant import remains one offer and defaults to that observed size', async () => {
  const h = inspectionStore();
  try {
    await h.settle();
    const incoming = response(SIZE52, false);
    const accepted = await h.request().finish(incoming.products, incoming.offerObservations);
    assert.equal(accepted?.length, 1);
    const restored = h.persisted;
    const product = restored.products[incoming.products[0].id];
    assert.equal(product.offers.length, 1);
    assert.equal(resolveProductOffer(product, restored.selectedOfferIds[product.id]).offer?.variant.size, '52');
  } finally { h.dispose(); }
});

// Synthetic offers exercise the domain limit without external requests.
function manyOffers(count: number): Product {
  const base = response().products[0];
  const template = base.offers[0];
  const product = { ...base, offers: Array.from({ length: count }, (_, index) => ({
    ...structuredClone(template), id: 'synthetic-offer-' + index,
    url: PAGE + '?variant=' + (800000 + index),
    identity: { ...template.identity, merchantSku: 'SYNTHETIC-' + index },
    variant: { ...template.variant, size: String(index + 1) },
  })) };
  assert.ok(projectProduct(product), 'Synthetic saved product must satisfy the real boundary.');
  return product;
}

function addedOffer(previous: Product): Product {
  const template = previous.offers[0];
  return { ...previous, observedAt: NEXT, offers: [{
    ...structuredClone(template), id: 'synthetic-added-offer', observedAt: NEXT,
    url: PAGE + '?variant=999999', identity: { ...template.identity, merchantSku: 'SYNTHETIC-NEW' },
    variant: { ...template.variant, size: 'new' },
  }] };
}

test('a partial union may reach exactly 100 offers without dropping a saved option', () => {
  const previous = manyOffers(99), state = saved(previous), incoming = addedOffer(previous);
  const result = mergeProducts(state, [incoming], scoped(incoming));
  assert.equal(result.ok, true);
  assert.equal(result.accepted[0].offers.length, 100);
  assert.equal(result.accepted[0].offers[0].id, incoming.offers[0].id);
  assert.deepEqual(result.accepted[0].offers.slice(1), previous.offers);
  const restored = restoreState(result.encoded);
  assert.equal(restored.products[previous.id].offers.length, 100);
  assert.equal(resolveProductOffer(restored.products[previous.id], restored.selectedOfferIds[previous.id]).selectionMissing, false);
});

test('a 101-offer union rejects atomically and never truncates historical or observed offers', async () => {
  const previous = manyOffers(100), state = saved(previous), incoming = addedOffer(previous);
  const before = JSON.stringify(state);
  const result = mergeProducts(state, [incoming], scoped(incoming));
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('A 101-offer union must not fit.');
  assert.equal(result.reason, 'capacity');
  assert.equal(result.state, state);
  assert.equal(JSON.stringify(state), before);
  const h = inspectionStore(state);
  try {
    await h.settle();
    const persisted = JSON.stringify(h.persisted);
    assert.equal(await h.request().finish([incoming], scoped(incoming)), null);
    assert.equal(JSON.stringify(h.persisted), persisted);
    assert.equal((h.current.state as State).products[previous.id].offers.length, 100);
    assert.equal(h.current.storageError, true);
  } finally { h.dispose(); }
});

test('unscoped or explicitly complete snapshots still remove genuinely absent options', () => {
  for (const complete of [false, true]) {
    const previous = response().products[0], state = saved(previous);
    const incoming = response(SIZE52).products[0];
    const result = mergeProducts(state, [incoming], complete ? scoped(incoming, 'product') : undefined);
    assert.equal(result.ok, true);
    assert.equal(result.state.products[previous.id].offers.length, 1);
    assert.equal(result.state.selectedOfferIds[previous.id], state.selectedOfferIds[previous.id]);
    assert.equal(resolveProductOffer(result.state.products[previous.id], state.selectedOfferIds[previous.id]).selectionMissing, true);
  }
});

test('detached, duplicate or invalid scope rejects the whole batch without mutating saved state', () => {
  const previous = response().products[0], state = saved(previous), incoming = response(SIZE52).products[0];
  const unrelated = structuredClone(incoming);
  unrelated.id = 'unrelated-valid-product';
  unrelated.sourceUrl = 'https://shop.example.org/unrelated';
  unrelated.offers = unrelated.offers.map(offer => ({ ...offer, id: 'unrelated-offer', productId: unrelated.id }));
  const valid = scoped(incoming)[0];
  const invalid: [string, unknown][] = [
    ['detached identical product clone', [{ ...valid, product: structuredClone(incoming) }]],
    ['duplicate observation', [valid, valid]],
    ['conflicting duplicate scope', [valid, { ...valid, scope: 'product' }]],
    ['unknown scope', [{ ...valid, scope: 'all' }]],
    ['unknown basis', [{ ...valid, basis: 'guess' }]],
    ['missing product', [{ scope: valid.scope, basis: valid.basis }]],
    ['null entry', [null]],
    ['non-array metadata', valid],
    ['observation attached to product outside batch', scoped(previous)],
  ];
  for (const [name, observations] of invalid) {
    const before = JSON.stringify(state);
    const result = mergeProducts(state, [incoming, unrelated], observations as readonly ProductOfferObservation[]);
    assert.equal(result.ok, false, name);
    if (result.ok) throw new Error('Invalid observation accepted: ' + name);
    assert.equal(result.reason, 'invalid-observation', name);
    assert.equal(result.state, state, name);
    assert.equal(JSON.stringify(state), before, name);
    assert.equal(Object.hasOwn(state.products, unrelated.id), false, name);
  }
});

function legacyIds(product: Product, id = 'saved-before-catalog-import'): Product {
  return { ...structuredClone(product), id, offers: product.offers.map((offer, index) => ({
    ...structuredClone(offer), id: id + '-offer-' + index, productId: id,
  })) };
}

test('detail selection remaps transient scope through safe historical product and offer IDs', async () => {
  const previous = legacyIds(response().products[0]), h = inspectionStore(saved(previous));
  try {
    await h.settle();
    const incoming = response(SIZE52, false, NEXT);
    const selected = refresh.selectProductRefreshWithObservation(
      h.current.state.products[previous.id], incoming.products, incoming.offerObservations);
    assert.ok(selected);
    assert.equal(selected.product.id, previous.id);
    assert.equal(selected.product.offers[0].id, previous.offers[1].id);
    assert.equal(selected.offerObservation?.product, selected.product);
    assert.equal(selected.offerObservation?.scope, 'selected-variant');
    assert.equal(selected.offerObservation?.basis, 'validated-legacy-aya-selector');
    assert.equal((await h.request().finish([selected.product], selected.offerObservation ? [selected.offerObservation] : undefined))?.length, 1);
    const cold = h.persisted;
    assert.deepEqual(Object.keys(cold.products), [previous.id]);
    assert.equal(cold.products[previous.id].offers.length, 6);
    assert.equal(resolveProductOffer(cold.products[previous.id], cold.selectedOfferIds[previous.id]).offer?.variant.size, '60');
    assert.equal(cold.targets[previous.id].offerId, previous.offers[5].id);
  } finally { h.dispose(); }
});

test('partial scope cannot resolve two saved identity anchors by taking the first match', () => {
  const old = legacyIds(response().products[0], 'anchor-one');
  const other = legacyIds(old, 'anchor-two');
  const state = saved(old);
  state.products[other.id] = other;
  const incoming = response(SIZE52).products[0];
  const result = mergeProducts(state, [incoming], scoped(incoming));
  assert.equal(result.ok, true);
  assert.deepEqual(result.state.products[old.id], old);
  assert.deepEqual(result.state.products[other.id], other);
  assert.equal(result.accepted.length, 1);
  assert.equal(result.accepted[0].id, incoming.id, 'Ambiguous new import keeps its own identity.');
  assert.equal(result.accepted[0].offers.length, 1, 'No historical offer can be borrowed from an ambiguous anchor.');
  assert.deepEqual(result.state.selectedOfferIds, state.selectedOfferIds);
});

test('scope preserves exact-ID reservations and cannot be donated to an accepted sibling', () => {
  const previous = legacyIds(response().products[0]), state = saved(previous);
  const alias = response(SIZE52).products[0];
  const conflictingExact = structuredClone(previous);
  conflictingExact.offers[0].variant.size = 'changed';
  const observations = scoped(alias);
  assert.equal(refresh.selectProductRefreshWithObservation(previous, [alias, conflictingExact], observations), undefined);
  const result = mergeProducts(state, [alias, conflictingExact], observations);
  assert.equal(result.ok, true);
  assert.deepEqual(result.state.products[previous.id], previous);
  assert.deepEqual(result.accepted.map(product => product.id), [alias.id]);
  assert.equal(result.accepted[0].offers.length, 1);

  // A rejected exact input cannot lend its declaration to another product with the same output ID.
  const detached = scoped(conflictingExact);
  const selection = refresh.selectProductRefreshWithObservation(previous, [alias], detached);
  assert.equal(selection, undefined);
});

test('partial refresh keeps a user choice made after request capture', async () => {
  const full = response().products[0], initial = saved(full);
  initial.selectedOfferIds[full.id] = full.offers[0].id;
  const h = inspectionStore(initial);
  try {
    await h.settle();
    const pending = h.request(), incoming = response(SIZE52, false, NEXT);
    assert.equal(h.current.setSelectedOffer(full.id, full.offers[5].id), true);
    await h.settle();
    assert.equal((await pending.finish(incoming.products, incoming.offerObservations))?.length, 1);
    const cold = h.persisted;
    assert.equal(cold.selectedOfferIds[full.id], full.offers[5].id);
    assert.equal(resolveProductOffer(cold.products[full.id], cold.selectedOfferIds[full.id]).offer?.variant.size, '60');
  } finally { h.dispose(); }
});

test('a deferred partial response cannot merge into a newer full generation even at equal timestamps', async () => {
  const full = response().products[0], h = inspectionStore(saved(full));
  try {
    await h.settle();
    const late = h.request(), partial = response(SIZE52, false, NEXT);
    const newer = structuredClone(response(PAGE, true, NEXT).products[0]);
    newer.offers[0].price.amountHalalas = 12345;
    assert.equal((await h.request().finish([newer], scoped(newer, 'product')))?.length, 1);
    const current = h.current.state as State, persisted = JSON.stringify(h.persisted);
    assert.equal(await late.finish(partial.products, partial.offerObservations), null);
    assert.equal(h.current.state, current);
    assert.equal(JSON.stringify(h.persisted), persisted);
    assert.equal(current.products[full.id].offers[0].price.amountHalalas, 12345);
  } finally { h.dispose(); }
});

test('clear-data epoch refuses a deferred partial response and persists the cleared state', async () => {
  const full = response().products[0], h = inspectionStore(saved(full));
  try {
    await h.settle();
    const late = h.request(), incoming = response(SIZE52, false, NEXT);
    await h.current.clearAll();
    await h.settle();
    assert.equal(await late.finish(incoming.products, incoming.offerObservations), null);
    assert.deepEqual(Object.keys(h.persisted.products), []);
    assert.deepEqual(h.persisted.favoriteIds, []);
    assert.deepEqual(h.persisted.compareIds, []);
    assert.deepEqual(Object.keys(h.persisted.targets), []);
    assert.deepEqual(Object.keys(h.persisted.selectedOfferIds), []);
  } finally { h.dispose(); }
});

test('detail narrowing cannot hide a rejected scoped sibling that makes the batch invalid', () => {
  const previous = response().products[0], exact = structuredClone(previous);
  const sibling = legacyIds(response(SIZE52).products[0], 'duplicate-sibling');
  const duplicate = structuredClone(sibling);
  const candidates = [exact, sibling, duplicate], observations = scoped(sibling);
  const batch = mergeProducts(saved(previous), candidates, observations);
  assert.equal(batch.ok, false);
  if (!batch.ok) assert.equal(batch.reason, 'invalid-observation');
  assert.equal(refresh.selectProductRefreshWithObservation(previous, candidates, observations), undefined,
    'Detail must preserve whole-batch scope rejection before narrowing to its route.');
});

test('an unselected browsing cache defaults to the observed variant and repeated partials preserve absent evidence', async () => {
  const full = response().products[0];
  full.offers.forEach(offer => { offer.sourceConfirmation = 'unconfirmed'; });
  const initial = initialState();
  initial.products[full.id] = full;
  const h = inspectionStore(initial);
  try {
    await h.settle();
    assert.equal(h.current.state.selectedOfferIds[full.id], undefined);
    const absent = (h.current.state as State).products[full.id].offers.filter(offer => offer.variant.size !== '52');
    for (let repeat = 0; repeat < 2; repeat++) {
      const incoming = response(SIZE52, false, NEXT);
      assert.equal((await h.request().finish(incoming.products, incoming.offerObservations))?.length, 1);
      const current = h.current.state as State, product = current.products[full.id];
      assert.equal(product.offers.length, 6);
      assert.equal(current.selectedOfferIds[full.id], undefined);
      assert.equal(resolveProductOffer(product).offer?.variant.size, '52');
      const retained = product.offers.filter(offer => offer.variant.size !== '52');
      assert.deepEqual(retained, absent);
      retained.forEach((offer, index) => assert.equal(offer, absent[index], 'Absent evidence objects are retained, not relabeled.'));
      assert.equal(product.offers[0].observedAt, NEXT);
      assert.equal(product.offers[0].sourceConfirmation, undefined);
      assert.deepEqual(h.persisted.products[full.id], product);
      assert.deepEqual(current.favoriteIds, []);
      assert.deepEqual(current.compareIds, []);
    }
  } finally { h.dispose(); }
});

test('overflow after an otherwise valid sibling rejects the whole batch and preserves exact storage bytes', async () => {
  const previous = manyOffers(100), initial = saved(previous), overflow = addedOffer(previous);
  const sibling = legacyIds(response(SIZE52).products[0], 'valid-independent-import');
  sibling.sourceUrl = 'https://shop.example.org/another-product';
  const snapshot = JSON.stringify(initial);
  const result = mergeProducts(initial, [sibling, overflow], scoped(overflow));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'capacity');
  assert.equal(result.state, initial);
  assert.equal(JSON.stringify(initial), snapshot);
  assert.equal(Object.hasOwn(initial.products, sibling.id), false);
  const h = inspectionStore(initial);
  try {
    await h.settle();
    const current = h.current.state, encoded = h.encoded;
    assert.equal(await h.request().finish([sibling, overflow], scoped(overflow)), null);
    assert.equal(h.current.state, current);
    assert.equal(h.encoded, encoded);
    assert.equal(Object.hasOwn(h.persisted.products, sibling.id), false);
    assert.equal(h.persisted.products[previous.id].offers.length, 100);
    assert.deepEqual(h.persisted.targets, initial.targets);
  } finally { h.dispose(); }
});
