import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as domain from '../../../../packages/core/index.ts';
import { initialState, resolveProductOffer, restoreStateDetailed } from './persistence.ts';
import { filterSavedLinks, savedLinkRemovalFailure, savedProductIds } from './ui-saved-search.ts';
import { savedLinksCopy } from './saved-links-copy.ts';
import { inspectionNotice } from './inspection-notice.ts';

type Element = { type: unknown; props: Record<string, unknown>; children: unknown[] };
type ShareOutcome = 'shared' | 'dismissed' | 'unavailable';
const elements = (tree: unknown): Element[] => Array.isArray(tree) ? tree.flatMap(elements)
  : tree && typeof tree === 'object' && 'children' in tree ? [tree as Element, ...(tree as Element).children.flatMap(elements)] : [];

/** Actual Saved component and handlers; no native layout, speech, storage or sharing. */
function harness(language: 'ar' | 'en') {
  const state = initialState(); state.language = language;
  const stamp = '2026-11-21T00:00:00Z';
  for (let i = 0; i < 300; i++) {
    const id = 'saved-' + i, url = 'https://shop.example.org/' + id;
    const offer: domain.Offer = {
      id: id + '-offer', productId: id, url, identity: {}, variant: { size: '60' },
      merchant: { id: 'shop', name: { ar: 'متجر', en: 'Shop' }, websiteUrl: 'https://shop.example.org/' },
      price: { amountHalalas: 20000, currency: 'SAR', vat: 'included' },
      shipping: { amountHalalas: 1000, destination: 'SA' }, availability: 'in-stock',
      observedAt: stamp, verification: 'merchant-page',
    };
    state.products[id] = { id, title: { ar: 'قطعة ' + i, en: 'Item ' + i }, offers: [offer], sourceUrl: url, observedAt: stamp };
    state.selectedOfferIds[id] = offer.id;
    if (i < 200) state.favoriteIds.push(id);
    else state.targets[id] = { id: 'watch-' + id, productId: id, offerId: offer.id, merchantId: offer.merchant.id,
      sourceUrl: url, identity: {}, variant: offer.variant, destination: 'Riyadh', targetTotalHalalas: 19000, createdAt: stamp };
  }
  state.links = ['page-a', 'page-b'].map(id => ({
    id, title: id, url: 'https://shop.example.org/' + id,
    domain: 'shop.example.org', savedAt: stamp,
  }));
  const restored = restoreStateDetailed(JSON.stringify(state));
  assert.equal(restored.canPersist, true); assert.equal(restored.hadRejectedData, false);
  assert.equal(savedProductIds(restored.state).length, 300);
  const before = JSON.stringify(state);
  const hooks: unknown[] = []; let cursor = 0, outcome: ShareOutcome = 'unavailable';
  let shareCalls = 0, shareImpl: (() => Promise<ShareOutcome>) | undefined;
  let removalSucceeds = false;
  let inspectImpl: (() => Promise<unknown>) | undefined;
  const removalCalls: string[] = [], inspectionSignals: AbortSignal[] = [];
  const useState = (initial: unknown) => {
    const slot = cursor++;
    if (!(slot in hooks)) hooks[slot] = initial;
    return [hooks[slot], (value: unknown) => {
      hooks[slot] = typeof value === 'function' ? (value as (current: unknown) => unknown)(hooks[slot]) : value;
    }];
  };
  const element = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Element => ({ type, props: props ?? {}, children });
  const modules: Record<string, unknown> = {
    react: { __esModule: true, default: { createElement: element, Fragment: 'Fragment' }, useState,
      useRef: (value: unknown) => useState({ current: value })[0], useCallback: (value: unknown) => value, useEffect: () => {} },
    'react-native': { AccessibilityInfo: { announceForAccessibility: () => {} }, Modal: 'Modal', View: 'View', Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 390 }) },
    'expo-router': { router: { push: () => {} }, useFocusEffect: () => {} },
    '../../lib/store': { resolveProductOffer, useApp: () => ({ state, theme: {}, rtl: state.language === 'ar',
      t: (ar: string, en: string) => state.language === 'ar' ? ar : en, dataEpoch: 0,
      removeLink: (id: string) => {
        removalCalls.push(id);
        if (!removalSucceeds) return false;
        state.links = state.links.filter(link => link.id !== id);
        return true;
      },
      beginProductInspection: () => ({ products: state.products, epoch: 0 }) }) },
    '../../lib/clock': { useClock: () => Date.parse(stamp) }, '../../lib/domain': domain,
    '../../lib/api': { inspectProduct: (_url: string, signal: AbortSignal) => {
      inspectionSignals.push(signal);
      return inspectImpl ? inspectImpl() : new Promise(() => {});
    } },
    '../../lib/product-refresh': { captureProductInspection: () => [], unconfirmedInspectionProducts: () => [] },
    '../../lib/inspection-notice': { inspectionNotice },
    '../../lib/actions': { shareSavedLinks: async () => { shareCalls++; return shareImpl ? shareImpl() : outcome; } }, '../../lib/saved-links-copy': { savedLinksCopy },
    '../../components/ui': Object.fromEntries(['Screen', 'PageHeader', 'Row', 'Txt', 'Icon', 'IconButton', 'Button', 'Card', 'Notice', 'EmptyState', 'Field', 'Pill', 'SectionTitle'].map(name => [name, name])),
    '../../components/sort-filter': { SortFilterControl: 'SortFilterControl', SortFilterSheet: 'SortFilterSheet', SortFilterTile: 'SortFilterTile' },
    '../../components/product': { ProductCard: 'ProductCard', productTitle: (product: domain.Product, lang: 'ar' | 'en') => product.title[lang] },
    '../../components/search-copy': { SearchCopy: 'SearchCopy' }, '../../lib/ui-saved-search': { filterSavedLinks, savedLinkRemovalFailure, savedProductIds },
  };
  const source = readFileSync(new URL('../app/(tabs)/saved.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
  const exported: Record<string, unknown> = {};
  runInNewContext(compiled, { exports: exported, AbortController, require: (name: string) => {
    assert.ok(Object.hasOwn(modules, name), 'Unexpected dependency: ' + name); return modules[name];
  } });
  return {
    render() { cursor = 0; return (exported.default as () => unknown)(); },
    setOutcome(next: ShareOutcome) { outcome = next; },
    setShare(next: () => Promise<ShareOutcome>) { shareImpl = next; },
    setRemovalSucceeds(next: boolean) { removalSucceeds = next; },
    setInspect(next: () => Promise<unknown>) { inspectImpl = next; },
    removalCalls, inspectionSignals,
    links() { return state.links.map(link => link.id); },
    calls() { return shareCalls; },
    verifyUnchanged() { assert.equal(JSON.stringify(state), before); },
  };
}
async function share(tree: unknown) {
  const action = elements(tree).find(node => node.type === 'Button' && node.props.icon === 'Share2')?.props.onPress;
  assert.equal(typeof action, 'function'); await (action as () => Promise<void>)();
}
function linkCard(tree: unknown, id: string) {
  const card = elements(tree).find(node => node.type === 'Card' && node.props.testID === 'saved-link-' + id);
  assert.ok(card, 'Saved link ' + id + ' remains visible');
  return card;
}
function remove(tree: unknown, id: string) {
  const action = elements(linkCard(tree, id)).find(node => node.type === 'IconButton' && node.props.name === 'Trash2')?.props.onPress;
  assert.equal(typeof action, 'function');
  (action as () => void)();
}
function inspect(tree: unknown, id: string) {
  const action = elements(linkCard(tree, id)).find(node => node.type === 'Button')?.props.onPress;
  assert.equal(typeof action, 'function');
  return (action as () => Promise<void>)();
}
for (const language of ['ar', 'en'] as const) {
  test('Saved share failure stays beside its action before a full product collection: ' + language, async () => {
    const h = harness(language); await share(h.render());
    const nodes = elements(h.render());
    const message = language === 'ar' ? 'تعذّرت مشاركة الروابط. حاولي مجددًا.' : 'The links could not be shared. Please try again.';
    const noticeIndex = nodes.findIndex(node => node.type === 'Notice' && node.props.body === message);
    const firstProductIndex = nodes.findIndex(node => node.type === 'ProductCard');
    assert.ok(noticeIndex >= 0 && noticeIndex < firstProductIndex, 'Share failure belongs above the products, beside Share');
    assert.equal(nodes.filter(node => node.type === 'Notice').length, 1, 'Do not duplicate the failure below the collection');
    assert.equal(nodes.filter(node => node.type === 'ProductCard').length, 300);
    assert.ok(nodes.some(node => node.props.accessibilityRole === 'alert' && node.props.accessibilityLiveRegion === 'assertive'));
    h.verifyUnchanged();
  });
  test('A later completed or dismissed share clears stale failure feedback: ' + language, async () => {
    for (const outcome of ['shared', 'dismissed'] as const) {
      const h = harness(language); await share(h.render());
      assert.equal(elements(h.render()).filter(node => node.type === 'Notice').length, 1);
      h.setOutcome(outcome); await share(h.render());
      assert.equal(elements(h.render()).filter(node => node.type === 'Notice').length, 0);
      h.verifyUnchanged();
    }
  });
}

for (const language of ['ar', 'en'] as const) {
  test('Saved removal refusal keeps its link and active inspection, then retry clears notice: ' + language, () => {
    const h = harness(language); inspect(h.render(), 'page-a');
    assert.equal(h.inspectionSignals.length, 1);
    remove(h.render(), 'page-a');
    assert.deepEqual(h.links(), ['page-a', 'page-b']);
    assert.deepEqual(h.removalCalls, ['page-a']);
    assert.equal(h.inspectionSignals[0].aborted, false, 'Rejected removal cannot cancel its detail check');
    let tree = h.render();
    assert.equal(elements(linkCard(tree, 'page-a')).find(node => node.type === 'Button')?.props.loading, true);
    assert.ok(elements(linkCard(tree, 'page-a')).some(node => node.type === 'Notice' && node.props.body === savedLinkRemovalFailure[language]));
    assert.equal(elements(linkCard(tree, 'page-b')).filter(node => node.type === 'Notice').length, 0);
    assert.equal(elements(tree).filter(node => node.type === 'Notice').length, 1, 'Only the affected link shows the refusal');
    assert.ok(elements(linkCard(tree, 'page-a')).some(node => node.props.accessibilityRole === 'alert' && node.props.accessibilityLiveRegion === 'assertive'));

    h.setRemovalSucceeds(true); remove(tree, 'page-a'); tree = h.render();
    assert.deepEqual(h.removalCalls, ['page-a', 'page-a']);
    assert.deepEqual(h.links(), ['page-b']);
    assert.equal(h.inspectionSignals[0].aborted, true);
    assert.equal(elements(tree).filter(node => node.type === 'Notice').length, 0, 'Successful retry clears obsolete refusal');
  });

  test('Saved removal of another link does not cancel an unrelated detail check: ' + language, () => {
    const h = harness(language); inspect(h.render(), 'page-a');
    h.setRemovalSucceeds(true); remove(h.render(), 'page-b');
    assert.deepEqual(h.links(), ['page-a']);
    assert.equal(h.inspectionSignals[0].aborted, false);
    assert.equal(elements(linkCard(h.render(), 'page-a')).find(node => node.type === 'Button')?.props.loading, true);
  });

  test('Saved keeps a later removal refusal after its older inspection finishes: ' + language, async () => {
    const h = harness(language);
    let finish!: (value: unknown) => void;
    h.setInspect(() => new Promise(resolve => { finish = resolve; }));
    const completion = inspect(h.render(), 'page-a');
    remove(h.render(), 'page-a');
    finish({ status: 'unavailable', warnings: [], products: [] });
    await completion;
    assert.equal(h.inspectionSignals[0].aborted, false);
    assert.ok(elements(linkCard(h.render(), 'page-a')).some(node => node.type === 'Notice' && node.props.body === savedLinkRemovalFailure[language]));
    assert.equal(elements(linkCard(h.render(), 'page-a')).find(node => node.type === 'Button')?.props.loading, false);
  });

  test('Saved removal uses the current inspection ID even if its handler captured older state: ' + language, () => {
    const h = harness(language), initial = h.render();
    inspect(initial, 'page-a');
    const staleRemoval = h.render();
    inspect(initial, 'page-b');
    assert.equal(h.inspectionSignals[0].aborted, true);
    assert.equal(h.inspectionSignals[1].aborted, false);
    h.setRemovalSucceeds(true); remove(staleRemoval, 'page-a');
    assert.deepEqual(h.links(), ['page-b']);
    assert.equal(h.inspectionSignals[1].aborted, false, 'Removing A cannot abort the now-current B inspection');
    assert.equal(elements(linkCard(h.render(), 'page-b')).find(node => node.type === 'Button')?.props.loading, true);
  });
}

for (const language of ['ar', 'en'] as const) {
  test('Saved ignores rapid repeated taps and keeps the first share busy until settlement: ' + language, async () => {
    const h = harness(language);
    let finish!: (value: ShareOutcome) => void;
    const pending = new Promise<ShareOutcome>(resolve => { finish = resolve; });
    h.setShare(() => pending);
    const original = h.render();
    const first = share(original), second = share(original);
    const callsWhilePending = h.calls();
    finish('dismissed'); await Promise.all([first, second]);
    assert.equal(callsWhilePending, 1);
    assert.equal(elements(h.render()).find(node => node.type === 'Button' && node.props.icon === 'Share2')?.props.loading, false);
    assert.equal(elements(h.render()).filter(node => node.type === 'Notice').length, 0);
    h.setShare(async () => 'shared'); await share(h.render());
    assert.equal(h.calls(), 2); h.verifyUnchanged();
  });
}
