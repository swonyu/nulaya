import test from 'node:test';
import assert from 'node:assert/strict';
import type { Product } from '../../../../packages/core/index.ts';
import { initialState, chooseProductOffer, type State } from './persistence.ts';
import { comparisonShareCopy, type ComparisonShareCopy } from './comparison-share-copy.ts';
import { componentHooks, compileComponent, visibleElements, type Element } from './component-state-test-harness.ts';

type Outcome = 'shared' | 'dismissed' | 'unavailable';
function fixture(language: 'ar' | 'en'): State {
  const state = initialState(); state.language = language;
  for (const id of ['p', 'q', 'PRIVATE_THIRD']) {
    const product: Product = {
      id, title: { ar: 'عباية ' + id + ' MWT5284', en: 'Abaya ' + id + ' MWT5284' },
      sourceUrl: 'https://shop.example.org/' + id, observedAt: '2026-11-18T03:44:31.669Z',
      offers: ['54', '60'].map(size => ({
        id: id + '-' + size, productId: id, url: 'https://shop.example.org/' + id + '?variant=' + size,
        merchant: { id: 'shop', name: { ar: 'المتجر', en: 'Shop' }, websiteUrl: 'https://shop.example.org/' },
        identity: {}, variant: { size, color: size === '60' ? 'Brown' : 'Black' },
        price: { amountHalalas: 30435, currency: 'SAR', vat: 'included' },
        shipping: { amountHalalas: null }, availability: 'unknown',
        observedAt: '2026-11-18T03:44:31.669Z', verification: 'merchant-page',
      })),
    };
    state.products[id] = product;
  }
  state.favoriteIds = ['p', 'q', 'PRIVATE_THIRD']; state.compareIds = ['q', 'p'];
  state.selectedOfferIds = { p: 'p-60', q: 'q-54' };
  state.history = ['PRIVATE_SEARCH']; state.measurements.lengthCm = 'PRIVATE_LENGTH';
  return state;
}
function harness(language: 'ar' | 'en' = 'en') {
  const hooks = componentHooks();
  let state = fixture(language), epoch = 0;
  let outcome: () => Promise<Outcome> = async () => 'dismissed';
  const calls: ComparisonShareCopy[] = [], announcements: string[] = [];
  const modules: Record<string, unknown> = {
    react: hooks.react,
    'react-native': { Modal: 'Modal', View: 'View', Platform: { OS: 'ios' },
      AccessibilityInfo: { announceForAccessibility: (text: string) => { announcements.push(text); } } },
    '../lib/store': { useApp: () => ({
      state, dataEpoch: epoch, t: (ar: string, en: string) => state.language === 'ar' ? ar : en,
    }) },
    '../lib/actions': { shareComparison: async (copy: ComparisonShareCopy) => { calls.push(copy); return outcome(); } },
    '../lib/comparison-share-copy': { comparisonShareCopy },
    './ui': Object.fromEntries(['Button', 'Card', 'IconButton', 'Notice', 'PageHeader', 'Screen', 'Txt'].map(name => [name, name])),
    './search-copy': { SearchCopy: 'SearchCopy' },
    './action-notice-region': { ActionNoticeRegion: 'ActionNoticeRegion' },
  };
  const component = compileComponent('../components/comparison-share.tsx', modules).ComparisonShare;
  const render = () => hooks.render(component);
  return {
    render, calls, announcements,
    state: () => state,
    update(change: (state: State) => State) { state = change(state); },
    select(id: string) { state = chooseProductOffer(state, 'p', id)!; },
    reset() { state = initialState(); epoch++; },
    bumpEpoch() { epoch++; },
    outcome(next: () => Promise<Outcome>) { outcome = next; },
    unmount: () => hooks.unmount(),
  };
}
function button(tree: unknown, id: string): Element {
  const item = visibleElements(tree).find(node => node.type === 'Button' && node.props.testID === id);
  assert.ok(item, 'Missing button ' + id); return item;
}
function modal(tree: unknown): Element | undefined {
  return visibleElements(tree).find(node => node.type === 'Modal');
}
function open(h: ReturnType<typeof harness>) {
  button(h.render(), 'compare-share-preview').props.onPress();
  const tree = h.render(); assert.ok(modal(tree)); return tree;
}
function message(tree: unknown): string {
  const copy = visibleElements(tree).find(node => node.type === 'SearchCopy');
  assert.ok(copy); return copy.children.join('');
}
function failure(tree: unknown): boolean {
  return visibleElements(tree).some(node => node.type === 'Notice' &&
    /could not be shared|تعذّرت مشاركة المقارنة/.test(node.props.body));
}
function deferred() {
  let resolve!: (value: Outcome) => void;
  const promise = new Promise<Outcome>(done => { resolve = done; });
  return { promise, resolve };
}

for (const language of ['ar', 'en'] as const) {
  test('actual preview and confirm use the same two-item text without private state: ' + language, async () => {
    const h = harness(language), before = JSON.stringify(h.state());
    const tree = open(h), preview = message(tree);
    assert.equal(preview, comparisonShareCopy(h.state())!.message);
    assert.ok(!preview.includes('PRIVATE_'));
    assert.ok(preview.includes('MWT5284'));
    assert.ok(preview.indexOf('q MWT5284') < preview.indexOf('p MWT5284'));
    await button(tree, 'compare-share-confirm').props.onPress();
    assert.equal(h.calls.length, 1); assert.equal(h.calls[0].message, preview);
    assert.equal(modal(h.render()), undefined, 'Cancellation closes the preview without an error.');
    assert.equal(failure(h.render()), false); assert.deepEqual(h.announcements, []);
    assert.equal(JSON.stringify(h.state()), before);
  });
}

test('closing preview never invokes the platform, and an old confirmation is rejected after close', async () => {
  const h = harness(), tree = open(h), old = button(tree, 'compare-share-confirm').props.onPress;
  modal(tree)!.props.onRequestClose(); h.render();
  await old(); assert.equal(h.calls.length, 0); assert.equal(modal(h.render()), undefined);
});

test('operational failure stays with the preview and a later retry clears it', async () => {
  const h = harness(); h.outcome(async () => 'unavailable');
  await button(open(h), 'compare-share-confirm').props.onPress();
  let tree = h.render(); assert.ok(modal(tree)); assert.ok(failure(tree));
  assert.deepEqual(h.announcements, ['The comparison could not be shared. Please try again.']);
  h.outcome(async () => 'shared');
  await button(tree, 'compare-share-confirm').props.onPress();
  tree = h.render(); assert.equal(h.calls.length, 2); assert.equal(modal(tree), undefined); assert.equal(failure(tree), false);
});

test('one pending OS operation survives repeated presses and preview close/reopen; late error does not affect the new preview', async () => {
  const h = harness(), pending = deferred(); h.outcome(() => pending.promise);
  const firstTree = open(h), first = button(firstTree, 'compare-share-confirm').props.onPress;
  const completion = first(); await first(); assert.equal(h.calls.length, 1);
  modal(h.render())!.props.onRequestClose(); h.render();
  const reopened = open(h);
  await button(reopened, 'compare-share-confirm').props.onPress();
  assert.equal(h.calls.length, 1, 'Closing the preview cannot release the pending sheet guard.');
  pending.resolve('unavailable'); await completion;
  let tree = h.render(); assert.ok(modal(tree)); assert.equal(failure(tree), false);
  assert.deepEqual(h.announcements, [], 'A late outcome must not announce stale feedback.');
  h.outcome(async () => 'dismissed');
  await button(tree, 'compare-share-confirm').props.onPress();
  tree = h.render(); assert.equal(h.calls.length, 2); assert.equal(modal(tree), undefined);
});

test('changed public selection, order, URL, language, epoch and cleared data refuse captured preview handlers', async () => {
  for (const change of ['same-text-new-offer', 'order', 'url', 'language', 'epoch', 'reset'] as const) {
    const h = harness(), tree = open(h), old = button(tree, 'compare-share-confirm').props.onPress;
    const original = message(tree);
    if (change === 'same-text-new-offer') {
      h.update(state => {
        const item = state.products.p, next = { ...item.offers[1], id: 'p-same-visible-option' };
        return { ...state, products: { ...state.products, p: { ...item, offers: [...item.offers, next] } },
          selectedOfferIds: { ...state.selectedOfferIds, p: next.id } };
      });
      assert.equal(comparisonShareCopy(h.state())!.message, original);
    } else if (change === 'order') h.update(state => ({ ...state, compareIds: [...state.compareIds].reverse() }));
    else if (change === 'url') h.update(state => ({ ...state, products: { ...state.products,
      p: { ...state.products.p, offers: state.products.p.offers.map(offer => offer.id === 'p-60'
        ? { ...offer, url: 'https://shop.example.org/p?variant=60&source=new' } : offer) } } }));
    else if (change === 'language') h.update(state => ({ ...state, language: 'ar' }));
    else if (change === 'epoch') h.bumpEpoch(); else h.reset();
    assert.equal(modal(h.render()), undefined);
    await old(); assert.equal(h.calls.length, 0, change);
  }
});

test('private-only state changes do not invalidate an unchanged public preview', async () => {
  const h = harness(), tree = open(h), preview = message(tree);
  h.update(state => ({ ...state, history: ['NEW_PRIVATE_QUERY'], measurements: { ...state.measurements, lengthCm: '888' } }));
  const updated = h.render(); assert.equal(message(updated), preview);
  await button(updated, 'compare-share-confirm').props.onPress();
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0].message, preview);
});

test('restoring a previous public selection does not reopen its invalidated preview', async () => {
  for (const language of ['ar', 'en'] as const) {
    const h = harness(language), first = open(h), original = message(first);
    const oldConfirm = button(first, 'compare-share-confirm').props.onPress;
    h.select('p-54'); assert.equal(modal(h.render()), undefined);
    h.select('p-60');
    const restored = h.render();
    assert.equal(comparisonShareCopy(h.state())!.message, original);
    assert.equal(modal(restored), undefined, 'Returning to the old copy must still require a new preview.');
    assert.ok(visibleElements(restored).some(node => node.type === 'Notice' &&
      /Your comparison changed|تغيّرت المقارنة/.test(node.props.body)));
    await oldConfirm(); assert.equal(h.calls.length, 0);
    const reopened = open(h);
    await oldConfirm(); assert.equal(h.calls.length, 0, 'A fresh preview cannot reactivate its old handler.');
    await button(reopened, 'compare-share-confirm').props.onPress();
    assert.equal(h.calls.length, 1); assert.equal(h.calls[0].message, original);
    assert.equal(modal(h.render()), undefined);
  }
});

test('a pending sheet cannot revive an invalidated preview when the public selection returns', async () => {
  for (const language of ['ar', 'en'] as const) {
    for (const outcome of ['dismissed', 'unavailable'] as const) {
      const h = harness(language), pending = deferred(); h.outcome(() => pending.promise);
      const first = open(h), original = message(first);
      const oldConfirm = button(first, 'compare-share-confirm').props.onPress;
      const completion = oldConfirm(); assert.equal(h.calls.length, 1);
      h.select('p-54'); assert.equal(modal(h.render()), undefined);
      h.select('p-60');
      assert.equal(modal(h.render()), undefined, 'The old OS operation does not restore preview validity.');
      await oldConfirm(); assert.equal(h.calls.length, 1);
      pending.resolve(outcome); await completion;
      const settled = h.render();
      assert.equal(modal(settled), undefined); assert.equal(failure(settled), false);
      assert.deepEqual(h.announcements, [], 'An invalidated sheet outcome must not announce stale feedback.');
      h.outcome(async () => 'dismissed');
      await button(open(h), 'compare-share-confirm').props.onPress();
      assert.equal(h.calls.length, 2); assert.equal(h.calls[1].message, original);
    }
  }
});

test('restoring the same public copy after a data reset still requires a fresh preview', async () => {
  for (const language of ['ar', 'en'] as const) {
    const h = harness(language), saved = h.state(), first = open(h), original = message(first);
    const oldConfirm = button(first, 'compare-share-confirm').props.onPress;
    h.reset(); assert.equal(modal(h.render()), undefined);
    h.update(() => saved); assert.equal(modal(h.render()), undefined);
    assert.equal(comparisonShareCopy(h.state())!.message, original);
    await oldConfirm(); assert.equal(h.calls.length, 0);
    await button(open(h), 'compare-share-confirm').props.onPress();
    assert.equal(h.calls.length, 1); assert.equal(h.calls[0].message, original);
  }
});

test('missing selected offer disables opening instead of substituting the default', () => {
  const h = harness();
  h.update(state => ({ ...state, selectedOfferIds: { ...state.selectedOfferIds, p: 'removed' } }));
  const tree = h.render(), action = button(tree, 'compare-share-preview');
  assert.equal(action.props.disabled, true); action.props.onPress();
  assert.equal(modal(h.render()), undefined); assert.equal(h.calls.length, 0);
});

test('unmount rejects captured handlers and ignores completion of a previously opened sheet', async () => {
  const h = harness(), pending = deferred(); h.outcome(() => pending.promise);
  const tree = open(h), old = button(tree, 'compare-share-confirm').props.onPress, completion = old();
  assert.equal(h.calls.length, 1); h.unmount(); await old();
  pending.resolve('unavailable'); await completion;
  assert.equal(h.calls.length, 1);
});
