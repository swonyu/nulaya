import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as domain from '../../../../packages/core/index.ts';
import { initialState, resolveProductOffer } from './persistence.ts';
import { filterSavedLinks, savedLinkRemovalFailure, savedProductIds } from './ui-saved-search.ts';
import * as preferences from './search-preferences.ts';
import * as presentation from './search-presentation.ts';
import * as catalog from './catalog-presentation.ts';
import { searchFailureNotice } from './search-failure-notice.ts';
import { createEarlierSearchPreviewLookup } from './search-result-preview.ts';
import { parseSearchResponse, type InspectResponse, type SearchResponse, type WebResult } from './api.ts';
import { captureProductInspection, unconfirmedInspectionProducts } from './product-refresh.ts';
import { moneyTextForSpeech, RIYAL_SIGN } from './money-text.ts';

type Element = { type: unknown; props: Record<string, unknown>; children: unknown[] };
type Language = 'ar' | 'en';
const element = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Element =>
  ({ type, props: props ?? {}, children });
const primitives = Object.fromEntries(['Screen', 'PageHeader', 'Row', 'Txt', 'Icon', 'IconButton', 'Button',
  'Card', 'Notice', 'EmptyState', 'Field', 'Pill', 'SectionTitle'].map(name => [name, name]));
const panels = { SortFilterControl: 'SortFilterControl', SortFilterSheet: 'SortFilterSheet', SortFilterTile: 'SortFilterTile' };
const theme = { brand: '#734a61', onBrand: '#ffffff', surface: '#ffffff', border: '#ddd', text: '#222', muted: '#666', tint: '#f5edf2' };
const NOW = Date.parse('2026-11-21T13:00:00.000Z');

function compile(file: string, modules: Record<string, unknown>) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React,
  } }).outputText;
  const exported: Record<string, (props?: Record<string, unknown>) => unknown> = {};
  runInNewContext(code, { exports: exported, URL, AbortController, Date, setTimeout, clearTimeout,
    require: (name: string) => { assert.ok(name in modules, 'Unexpected dependency: ' + name); return modules[name]; } });
  return exported;
}
function nodes(tree: unknown): Element[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object' || !('children' in tree)) return [];
  const node = tree as Element;
  if (node.type === 'Modal' && node.props.visible === false) return [];
  return [node, ...node.children.flatMap(nodes)];
}
function byId(tree: unknown, id: string) {
  const node = nodes(tree).find(item => item.props.testID === id);
  assert.ok(node, id); return node;
}
function call(node: Element, property = 'onPress', ...args: unknown[]) {
  const fn = node.props[property]; assert.equal(typeof fn, 'function');
  return (fn as (...values: unknown[]) => unknown)(...args);
}
function hookState() {
  const values: unknown[] = []; let cursor = 0;
  const useState = (initial: unknown) => {
    const index = cursor++;
    if (!(index in values)) values[index] = typeof initial === 'function' ? initial() : initial;
    return [values[index], (value: unknown) => {
      values[index] = typeof value === 'function' ? value(values[index]) : value;
    }];
  };
  return { reset: () => { cursor = 0; }, react: { __esModule: true,
    default: { createElement: element, Fragment: 'Fragment' }, useState,
    useRef: (value: unknown) => useState({ current: value })[0],
    useMemo: (fn: () => unknown) => fn(), useCallback: (fn: unknown) => fn,
    useEffect: () => {}, useEffectEvent: (fn: unknown) => fn } };
}

for (const language of ['ar', 'en'] as const) {
  test('closed controls expose current choice/count; only the selected tile has fill/check: ' + language, () => {
    let pressed = 0;
    const controls = compile('../components/sort-filter.tsx', {
      react: { __esModule: true, default: { createElement: element } },
      'react-native': { Modal: 'Modal', Pressable: 'Pressable', View: 'View', Platform: { OS: 'web' },
        useWindowDimensions: () => ({ width: 320, fontScale: 2 }) },
      '../lib/store': { useApp: () => ({ theme, state: { language },
        t: (ar: string, en: string) => language === 'ar' ? ar : en }) },
      './ui': primitives,
    });
    assert.equal(controls.SortFilterSheet({ open: false, children: 'hidden', onClose() {}, onApply() {}, onReset() {} }), null);
    const summary = language === 'ar' ? 'السعر: من الأعلى إلى الأقل' : 'Price: high to low';
    const closed = controls.SortFilterControl({ summary, activeCount: 2, open: false, testID: 'control', onPress() { pressed++; } });
    const trigger = byId(closed, 'control');
    assert.match(String(trigger.props.accessibilityLabel), /2/);
    assert.ok(String(trigger.props.accessibilityLabel).includes(summary));
    assert.equal((trigger.props.accessibilityState as { expanded: boolean }).expanded, false);
    assert.equal(trigger.props['aria-expanded'], false); call(trigger); assert.equal(pressed, 1);
    for (const selected of [false, true]) {
      const tile = controls.SortFilterTile({ label: summary, selected, onPress() { pressed++; }, testID: 'choice' });
      const button = byId(tile, 'choice');
      assert.equal((button.props.accessibilityState as { selected: boolean }).selected, selected);
      assert.equal(button.props['aria-pressed'], selected);
      const style = (button.props.style as (state: { pressed: boolean }) => Record<string, unknown>)({ pressed: false });
      assert.equal(style.flexBasis, '100%', 'Small width/large text uses one column without truncation.');
      assert.equal(style.backgroundColor, selected ? theme.brand : theme.surface);
      assert.equal(nodes(tile).filter(node => node.type === 'Icon' && node.props.name === 'Check').length, Number(selected));
    }
  });
}

function product(id: string, amounts: (number | null)[], shipping = 0, observedAt = '2026-11-21T12:00:00.000Z'): domain.Product {
  return {
    id, title: { ar: 'قطعة ' + id, en: 'Product ' + id }, observedAt,
    sourceUrl: 'https://shop.example.org/products/' + id,
    offers: amounts.map((amount, index) => ({
      id: id + '-' + index, productId: id,
      merchant: { id: 'fixture-shop', name: { ar: 'متجر', en: 'Shop' }, websiteUrl: 'https://shop.example.org/' },
      url: 'https://shop.example.org/products/' + id + '?variant=' + index,
      identity: { merchantSku: id + '-' + index }, variant: { size: '60', color: 'Brown' },
      price: { amountHalalas: amount, currency: 'SAR', vat: 'included' },
      shipping: { amountHalalas: shipping, destination: 'Riyadh' },
      observedAt, availability: 'in-stock', verification: 'merchant-page',
    })),
  };
}
function savedHarness(language: Language) {
  const hook = hookState(), state = initialState(); state.language = language;
  const products = [product('unknown', [null]), product('a', [10000, 30000]),
    product('b', [20000], 20000), product('missing', [5000])];
  state.products = Object.fromEntries(products.map(item => [item.id, item]));
  state.favoriteIds = products.map(item => item.id);
  state.selectedOfferIds = { a: 'a-1', missing: 'removed-option' };
  state.links = [{ id: 'page', title: 'Kept link', domain: 'shop.example.org', url: 'https://shop.example.org/help',
    savedAt: '2026-11-20T12:00:00.000Z' }];
  const original = JSON.stringify(state); let unexpected = 0;
  const forbidden = () => { unexpected++; throw new Error('Unexpected transport/storage action'); };
  const modules = {
    react: hook.react,
    'react-native': { Modal: 'Modal', View: 'View', Platform: { OS: 'web' },
      AccessibilityInfo: { announceForAccessibility() {} }, useWindowDimensions: () => ({ width: 390, fontScale: 1 }) },
    'expo-router': { router: { push: forbidden }, useFocusEffect() {} },
    '../../lib/store': { resolveProductOffer, useApp: () => ({ state, theme, rtl: language === 'ar',
      t: (ar: string, en: string) => language === 'ar' ? ar : en, dataEpoch: 0,
      removeLink: forbidden, addProducts: forbidden, setTarget: forbidden }) },
    '../../lib/clock': { useClock: () => NOW }, '../../lib/domain': domain,
    '../../lib/api': { inspectProduct: forbidden }, '../../lib/product-refresh': {}, '../../lib/inspection-notice': {},
    '../../lib/actions': { openPage: forbidden, shareSavedLinks: forbidden }, '../../lib/saved-links-copy': {},
    '../../components/ui': primitives, '../../components/sort-filter': panels,
    '../../components/product': { ProductCard: 'ProductCard', productTitle: (item: domain.Product, lang: Language) => item.title[lang] },
    '../../components/search-copy': { SearchCopy: 'SearchCopy' }, '../../lib/ui-saved-search': { filterSavedLinks, savedProductIds },
  };
  const component = compile('../app/(tabs)/saved.tsx', modules).default;
  return {
    render() { hook.reset(); return component(); },
    verify() { assert.equal(unexpected, 0); assert.equal(JSON.stringify(state), original); },
  };
}
const productOrder = (tree: unknown) => nodes(tree).filter(node => node.type === 'ProductCard')
  .map(node => (node.props.product as domain.Product).id);
function panel(tree: unknown) {
  const found = nodes(tree).find(node => node.type === 'SortFilterSheet'); assert.ok(found); return found;
}

for (const language of ['ar', 'en'] as const) {
  test('Saved sort applies explicit selected-option price in both directions; missing/unknown stay last: ' + language, () => {
    const h = savedHarness(language); let tree = h.render();
    assert.equal(nodes(tree).some(node => node.type === 'SortFilterTile'), false);
    const initial = productOrder(tree);
    call(byId(tree, 'saved-sort-filter')); tree = h.render();
    const sortExplanation = String(nodes(panel(tree)).find(node => node.type === 'Notice')?.props.body);
    assert.match(sortExplanation, language === 'ar'
      ? /الخيار الظاهر.*بعملات أخرى.*تقدير.*الأسعار غير المعروفة.*الشحن والضريبة/
      : /option shown.*other currencies.*SAR estimate.*unknown prices.*delivery and tax/);
    call(byId(tree, 'saved-sort-price-desc')); tree = h.render();
    assert.equal(byId(tree, 'saved-sort-price-desc').props.selected, true);
    assert.equal(nodes(tree).filter(node => node.type === 'SortFilterTile' && node.props.selected).length, 1);
    assert.deepEqual(productOrder(tree), initial, 'A draft choice does not rearrange products.');
    call(panel(tree), 'onClose'); tree = h.render();
    assert.deepEqual(productOrder(tree), initial, 'Closing discards the draft.');
    call(byId(tree, 'saved-sort-filter')); tree = h.render();
    assert.equal(byId(tree, 'saved-sort-newest').props.selected, true);
    call(byId(tree, 'saved-sort-price-asc')); call(panel(h.render()), 'onApply'); tree = h.render();
    assert.deepEqual(productOrder(tree), ['b', 'a', 'unknown', 'missing'],
      'The selected 300 SAR offer of a, not its cheaper unselected offer, determines order.');
    assert.equal(nodes(tree).some(node => node.type === 'SortFilterTile'), false);
    call(byId(tree, 'saved-sort-filter')); tree = h.render();
    call(byId(tree, 'saved-sort-price-desc')); call(panel(h.render()), 'onApply'); tree = h.render();
    assert.deepEqual(productOrder(tree), ['a', 'b', 'unknown', 'missing']);
    assert.ok(nodes(tree).some(node => node.props.testID === 'saved-link-page'));
    h.verify();
  });

  test('Saved retains valid known-total sorting and applies/resets only draft word filters: ' + language, () => {
    const h = savedHarness(language); let tree = h.render();
    call(byId(tree, 'saved-sort-filter')); tree = h.render();
    call(byId(tree, 'saved-sort-total-asc')); call(panel(h.render()), 'onApply'); tree = h.render();
    assert.deepEqual(productOrder(tree), ['a', 'b', 'unknown', 'missing'],
      '300 SAR known total comes before 200 SAR plus 200 SAR delivery.');
    call(byId(tree, 'saved-sort-filter')); tree = h.render();
    const words = nodes(tree).find(node => node.type === 'Field' &&
      node.props.accessibilityLabel === (language === 'ar' ? 'كلمات تصفية المحفوظات' : 'Saved filter words'))!;
    call(words, 'onChangeText', 'missing'); call(panel(h.render()), 'onApply'); tree = h.render();
    assert.deepEqual(productOrder(tree), ['missing']);
    assert.equal(byId(tree, 'saved-sort-filter').props.activeCount, 1);
    call(byId(tree, 'saved-sort-filter')); tree = h.render(); call(panel(tree), 'onReset'); tree = h.render();
    assert.equal(byId(tree, 'saved-sort-newest').props.selected, true);
    assert.deepEqual(productOrder(tree), ['missing'], 'Reset is a draft until Apply.');
    call(panel(tree), 'onApply'); tree = h.render();
    assert.equal(productOrder(tree).length, 4); assert.equal(byId(tree, 'saved-sort-filter').props.activeCount, 0);
    h.verify();
  });
}

function searchHarness(language: Language, response?: SearchResponse, inspection?: Promise<InspectResponse>, actions: {
  openPage?: (url: string) => Promise<boolean>; saveSucceeds?: () => boolean; removeSucceeds?: () => boolean;
  pageResponse?: (page: number) => SearchResponse;
  addProducts?: (items: domain.Product[]) => domain.Product[]; push?: (destination: unknown) => void;
} = {}) {
  const hook = hookState(), state = initialState(); state.language = language;
  const requests: unknown[][] = [], history: string[] = [], inspections: unknown[][] = [];
  const forbidden = () => { throw new Error('Unexpected inspection/open'); };
  const modules = {
    react: hook.react,
    'react-native': { View: 'View', Pressable: 'Pressable', Modal: 'Modal', ActivityIndicator: 'ActivityIndicator',
      Platform: { OS: 'web' }, Keyboard: { dismiss() {} }, AccessibilityInfo: { announceForAccessibility() {} } },
    'expo-router': { router: { push: actions.push ?? forbidden }, useFocusEffect() {}, useLocalSearchParams: () => ({}) },
    '../../lib/store': { useApp: () => ({ state, theme, rtl: language === 'ar',
      t: (ar: string, en: string) => language === 'ar' ? ar : en, dataEpoch: 0,
      addHistory: (q: string) => history.push(q), addProducts: actions.addProducts ?? forbidden,
      beginProductInspection: () => ({ products: state.products, epoch: 0 }),
      saveLink: response ? (result: WebResult) => {
        if (actions.saveSucceeds && !actions.saveSucceeds()) return false;
        state.links.push({ id: result.id, title: result.title, url: result.url, domain: result.domain,
          savedAt: new Date(NOW).toISOString() });
        return true;
      } : forbidden,
      removeLink: response ? (id: string) => {
        if (actions.removeSucceeds && !actions.removeSucceeds()) return false;
        state.links = state.links.filter(link => link.id !== id);
        return true;
      } : forbidden }) },
    '../../lib/domain': domain,
    '../../lib/api': { searchWeb: (...args: unknown[]) => { requests.push(args); return actions.pageResponse ? Promise.resolve(actions.pageResponse(Number(args[2]))) : response ? Promise.resolve(response) : new Promise(() => {}); },
      inspectProduct: inspection ? (...args: unknown[]) => { inspections.push(args); return inspection; } : forbidden, externalLinks: () => [] },
    '../../lib/actions': { openPage: actions.openPage ?? forbidden }, '../../components/source-pressable': { SourcePressable: 'SourcePressable' },
    '../../lib/product-refresh': { captureProductInspection, unconfirmedInspectionProducts },
    '../../lib/inspection-notice': {}, '../../lib/search-failure-notice': { searchFailureNotice },
    '../../lib/catalog-presentation': catalog, '../../lib/search-preferences': preferences, '../../lib/search-presentation': presentation,
    '../../lib/search-result-preview': { createEarlierSearchPreviewLookup },
    '../../lib/ui-saved-search': { savedLinkRemovalFailure },
    '../../components/ui': primitives, '../../components/sort-filter': panels,
    '../../components/product': { productTitle: (item: domain.Product, lang: Language) => item.title[lang] },
    '../../components/search-copy': { SearchCopy: 'SearchCopy' }, '../../components/shop-list-search': { ShopListSearch: 'ShopListSearch' },
    '../../components/search-result-preview': { SearchResultPreview: 'SearchResultPreview' },
    '../../components/delivery-destination': { DeliveryDestination: 'DeliveryDestination' },
  };
  const component = compile('../app/(tabs)/search.tsx', modules).default;
  return { requests, history, inspections, render() { hook.reset(); return component(); } };
}
for (const language of ['ar', 'en'] as const) {
  test('Search keeps drafts/validation and only explicit Show results dispatches: ' + language, () => {
    const h = searchHarness(language); let tree = h.render();
    assert.equal(nodes(tree).some(node => node.type === 'SortFilterTile'), false);
    const terms = nodes(tree).find(node => node.type === 'Field')!;
    call(terms, 'onChangeText', language === 'ar' ? 'عباية كتان' : 'linen abaya');
    call(byId(h.render(), 'search-sort-filter')); tree = h.render();
    call(byId(tree, 'search-preference-fabric-linen'));
    call(byId(tree, 'search-source-instagram')); tree = h.render();
    const budget = nodes(tree).find(node => node.type === 'Field' &&
      node.props.accessibilityLabel === (language === 'ar' ? 'حد الميزانية بالريال' : 'Budget limit in SAR'))!;
    call(budget, 'onChangeText', '0'); tree = h.render();
    assert.equal(byId(tree, 'search-filter-apply').props.disabled, true);
    call(byId(tree, 'search-filter-apply')); assert.equal(h.requests.length, 0); assert.equal(h.history.length, 0);
    call(budget, 'onChangeText', '٥٠٠'); tree = h.render();
    assert.equal(byId(tree, 'search-filter-apply').props.disabled, false);
    assert.equal(byId(tree, 'search-source-instagram').props.selected, true);
    call(byId(tree, 'search-filter-apply')); tree = h.render();
    assert.equal(h.requests.length, 1); assert.equal(h.history.length, 1);
    assert.equal(h.requests[0][4], 'instagram');
    assert.ok(String(h.requests[0][0]).includes('500'));
    assert.equal(byId(tree, 'search-sort-filter').props.activeCount, 3);
  });

  test('Search shop-list choice is explicit, preserves words and makes no indexed/history request: ' + language, () => {
    const h = searchHarness(language); let tree = h.render();
    const words = language === 'ar' ? 'S٦٣٨ عباية' : 'S638 abaya';
    call(nodes(tree).find(node => node.type === 'Field')!, 'onChangeText', words);
    call(byId(h.render(), 'search-sort-filter')); tree = h.render();
    call(byId(tree, 'search-view-shop-lists')); tree = h.render();
    assert.equal(byId(tree, 'search-view-shop-lists').props.selected, true);
    assert.equal(byId(tree, 'search-view-results').props.selected, false);
    assert.equal(h.requests.length, 0); assert.equal(h.history.length, 0);
    call(byId(tree, 'search-filter-apply')); tree = h.render();
    const local = nodes(tree).find(node => node.type === 'ShopListSearch'); assert.ok(local);
    assert.equal(local.props.query, words);
    assert.equal(h.requests.length, 0); assert.equal(h.history.length, 0);
    call(local, 'onBack'); tree = h.render();
    assert.equal((nodes(tree).find(node => node.type === 'Field')!).props.value, words);
  });
}


function resultActionsFixture(language: Language) {
  const title = language === 'ar' ? 'عباية سوداء' : 'Black abaya';
  // Go through the real boundary parser; accessible names must reuse the shown title and safe host.
  return parseSearchResponse({ status: 'ok', results: [
    { id: 'first', url: 'https://first.example.org/products/abaya' },
    { id: 'second', url: 'https://second.example.org/products/abaya' },
    { id: 'social', url: 'https://www.instagram.com/p/fixture-abaya/' },
  ].map(result => ({ ...result, title, snippet: 'Synthetic result', verification: 'search-result',
    observedAt: new Date(NOW).toISOString(), engines: [] })),
  coverage: { sources: [{ source: 'web', status: 'ok' }, { source: 'instagram', status: 'ok' }] },
  }, 'abaya', language);
}
function actualControls(language: Language) {
  return compile('../components/ui.tsx', {
    react: { __esModule: true, default: { createElement: element, createContext: () => ({}) } },
    'react-native': { Platform: { OS: 'ios' }, TextInput: 'TextInput', StyleSheet: { create: (value: unknown) => value } },
    'react-native-safe-area-context': {}, 'expo-router': {}, 'lucide-react-native': {},
    '../lib/store': { useApp: () => ({ theme, state: { language } }) },
    './source-pressable': { SourcePressable: 'SourcePressable' },
    '../lib/money-text': { moneyTextForSpeech, RIYAL_SIGN },
  });
}
function accessibleControl(control: Element, controls: ReturnType<typeof actualControls>) {
  const render = controls[String(control.type)]; assert.equal(typeof render, 'function');
  const source = nodes(render(control.props)).find(node => node.type === 'SourcePressable');
  assert.ok(source); return source;
}
async function loadResultActions(language: Language, inspection?: Promise<InspectResponse>) {
  const response = resultActionsFixture(language), h = searchHarness(language, response, inspection);
  call(nodes(h.render()).find(node => node.type === 'Field')!, 'onChangeText', 'abaya');
  await call(nodes(h.render()).find(node => node.type === 'IconButton' && node.props.name === 'Search')!);
  assert.equal(h.requests.length, 1);
  return { ...h, response };
}
for (const language of ['ar', 'en'] as const) {
  test('Search actions name the result and source, including equal titles and saved/social states: ' + language, async () => {
    const h = await loadResultActions(language), controls = actualControls(language);
    const tree = h.render(), names = new Set<string>();
    for (const result of h.response.results) {
      const card = byId(tree, 'search-result-' + result.id);
      const actions = nodes(card).filter(node => node.type === 'Button' || node.type === 'IconButton');
      for (const action of actions) {
        const actual = accessibleControl(action, controls);
        const label = String(actual.props.accessibilityLabel);
        assert.ok(label.includes(result.title), 'Action retains the sanitized title shown in its card.');
        assert.ok(label.includes(result.domain), 'Equal titles remain distinguishable by source.');
        assert.equal(names.has(label), false, 'No two result actions share a context-free name.');
        names.add(label);
        assert.equal(actual.props.accessibilityLanguage, language === 'ar' ? 'ar-SA' : 'en');
      }
      const open = byId(card, 'open-result-' + result.id);
      assert.equal(open.props.sourceUrl, result.url, 'Naming does not change the destination.');
    }
    const saved = h.response.results[0];
    assert.equal(byId(tree, 'save-result-first').props.label, language === 'ar' ? 'احفظي الرابط' : 'Save link');
    call(byId(tree, 'save-result-first'));
    const remove = byId(h.render(), 'save-result-first');
    assert.equal(remove.props.label, language === 'ar' ? 'أزيلي الرابط من المحفوظات' : 'Remove saved link');
    assert.equal(remove.props.selected, true);
    const removeName = String(accessibleControl(remove, controls).props.accessibilityLabel);
    assert.ok(removeName.includes(saved.title) && removeName.includes(saved.domain));
    assert.ok(removeName.startsWith(language === 'ar' ? 'أزيلي رابط' : 'Remove saved link for'));
    call(remove);
    assert.equal(byId(h.render(), 'save-result-first').props.selected, false);
    assert.equal(byId(tree, 'open-result-first').props.label, language === 'ar' ? 'افتحي المصدر' : 'Open source');
    assert.equal(byId(tree, 'open-result-social').props.label, language === 'ar' ? 'افتحي في إنستغرام' : 'Open on Instagram');
    const fallback = nodes(controls.IconButton({ name: 'X', label: 'Existing label', onPress() {} }))[0];
    assert.equal(fallback.props.accessibilityLabel, 'Existing label', 'Unchanged callers keep their label.');
  });

  test('Search inspection retains result context while busy, disabled, failed and ready to retry: ' + language, async () => {
    let rejectInspection!: (error: Error) => void;
    const inspection = new Promise<InspectResponse>((_resolve, reject) => { rejectInspection = reject; });
    const h = await loadResultActions(language, inspection), controls = actualControls(language);
    const inspect = (id: string) => {
      const action = nodes(byId(h.render(), 'search-result-' + id)).find(node => node.type === 'Button' && node.props.icon === 'Search');
      assert.ok(action); return action;
    };
    const before = accessibleControl(inspect('first'), controls);
    assert.equal(inspect('first').props.label, language === 'ar' ? 'افحصي التفاصيل' : 'Check details');
    const task = call(inspect('first'));
    const busy = accessibleControl(inspect('first'), controls);
    assert.equal(busy.props.accessibilityLabel, before.props.accessibilityLabel);
    assert.equal((busy.props.accessibilityState as { busy: boolean }).busy, true);
    const other = accessibleControl(inspect('second'), controls);
    assert.equal((other.props.accessibilityState as { disabled: boolean }).disabled, true);
    assert.ok(String(other.props.accessibilityLabel).includes('second.example.org'));
    rejectInspection(new Error('Synthetic inspection failure')); await task;
    const after = accessibleControl(inspect('first'), controls);
    assert.equal(after.props.accessibilityLabel, before.props.accessibilityLabel);
    assert.equal((after.props.accessibilityState as { busy: boolean }).busy, false);
    assert.equal(after.props.disabled, false);
    assert.ok(nodes(h.render()).some(node => node.type === 'Notice' && node.props.body === (language === 'ar'
      ? 'تعذّر فحص الصفحة الآن. افتحي المصدر أو حاولي لاحقًا.'
      : 'This page could not be checked now. Open the source or try again later.')));
  });
}

for (const language of ['ar', 'en'] as const) {
  test('Search input controls retain stable native IDs and localized accessible names: ' + language, () => {
    const h = searchHarness(language), controls = actualControls(language);
    const labels = language === 'ar' ? ['كلمات البحث', 'مسح البحث', 'ابدئي البحث'] : ['Search terms', 'Clear search', 'Run search'];
    const words = language === 'ar' ? 'عباية كريب' : 'crepe abaya';
    function queryField(tree: unknown, value: string) {
      const field = byId(tree, 'search-query-field');
      const actual = byId(controls.Field(field.props), 'search-query-field');
      assert.equal(actual.type, 'TextInput');
      assert.equal(actual.props.accessibilityLabel, labels[0]);
      assert.equal(actual.props.accessibilityLanguage, language === 'ar' ? 'ar-SA' : 'en');
      assert.equal(actual.props.value, value);
      assert.equal(nodes(tree).filter(node => node.props.testID === 'search-query-field').length, 1);
      return field;
    }
    function action(tree: unknown, id: string, label: string) {
      const button = byId(tree, id), actual = accessibleControl(button, controls);
      assert.equal(actual.props.testID, id);
      assert.equal(actual.props.accessibilityLabel, label);
      assert.equal(actual.props.accessibilityRole, 'button');
      assert.equal(actual.props.accessibilityLanguage, language === 'ar' ? 'ar-SA' : 'en');
      return button;
    }
    let tree = h.render();
    assert.equal(nodes(tree).some(node => node.props.testID === 'search-clear-query'), false);
    action(tree, 'search-submit-query', labels[2]);
    call(queryField(tree, ''), 'onChangeText', words);
    tree = h.render();
    queryField(tree, words);
    assert.equal(h.requests.length, 0); assert.equal(h.history.length, 0);
    call(action(tree, 'search-clear-query', labels[1]));
    tree = h.render();
    assert.equal(nodes(tree).some(node => node.props.testID === 'search-clear-query'), false);
    assert.equal(h.requests.length, 0); assert.equal(h.history.length, 0);
    call(queryField(tree, ''), 'onChangeText', words);
    tree = h.render();
    call(action(tree, 'search-submit-query', labels[2]));
    assert.equal(h.requests.length, 1); assert.deepEqual(h.history, [words]);
  });
}

for (const language of ['ar', 'en'] as const) {
  test('Search title links distinguish equal titles by source and preserve the price disclaimer: ' + language, async () => {
    const h = await loadResultActions(language), tree = h.render(), seen = new Set<string>();
    for (const result of h.response.results) {
      const card = byId(tree, 'search-result-' + result.id);
      const title = nodes(card).find(node => node.type === 'SourcePressable' && node.props.accessibilityRole === 'link');
      assert.ok(title);
      const name = String(title.props.accessibilityLabel);
      assert.ok(name.includes(result.title));
      assert.ok(name.includes(result.domain), 'The primary link must distinguish identical titles at different sources.');
      assert.ok(!seen.has(name), 'Primary links cannot share an ambiguous accessible name.');
      seen.add(name);
      assert.equal(title.props.sourceUrl, result.url);
      assert.equal(title.props.testID, 'search-title-' + result.id);
      assert.equal(title.props.accessibilityLanguage, language === 'ar' ? 'ar-SA' : 'en');
      const disclaimer = nodes(card).filter(node => node.type === 'Txt').map(node => node.children.join('')).find(label =>
        label.includes(language === 'ar' ? 'السعر والتوفر' : 'price and stock'));
      if (disclaimer) assert.ok(name.includes(disclaimer), 'Keep the visible price/stock qualification in the spoken label.');
    }
    assert.equal(seen.size, h.response.results.length);
    assert.equal(h.requests.length, 1);
  });
}

for (const language of ['ar', 'en'] as const) {
  const openFailure = language === 'ar' ? 'تعذّر فتح الرابط. حاولي مجددًا.' : 'The link could not be opened. Please try again.';
  const saveFailure = language === 'ar' ? 'تعذّر حفظ الرابط. قد تكون المحفوظات ممتلئة.' : 'The link could not be saved. Saved links may be full.';
  const hasNotice = (tree: unknown, body: string) => nodes(tree).some(node => node.type === 'Notice' && node.props.body === body);
  async function setup(actions: Parameters<typeof searchHarness>[3]) {
    const h = searchHarness(language, resultActionsFixture(language), undefined, actions);
    call(byId(h.render(), 'search-query-field'), 'onChangeText', 'abaya');
    await call(byId(h.render(), 'search-submit-query'));
    return h;
  }
  test('Search clears obsolete open error when a new merchant open begins: ' + language, async () => {
    let resolve!: (value: boolean) => void;
    const next = new Promise<boolean>(done => { resolve = done; });
    const visited: string[] = [];
    const h = await setup({openPage: async url => { visited.push(url); return visited.length === 1 ? false : next; }});
    await call(byId(h.render(), 'open-result-first'));
    assert.ok(hasNotice(h.render(), openFailure));
    const retry = call(byId(h.render(), 'open-result-second'));
    const clearedWhilePending = !hasNotice(h.render(), openFailure);
    resolve(true); await retry;
    assert.ok(clearedWhilePending, 'A new open must clear obsolete error before completion');
    assert.ok(!hasNotice(h.render(), openFailure));
    assert.deepEqual(visited, resultActionsFixture(language).results.slice(0, 2).map(result => result.url));
  });
  test('Search clears save failure after successful save and preserves exact row: ' + language, async () => {
    let saveAttempts = 0;
    const h = await setup({saveSucceeds: () => ++saveAttempts > 1});
    call(byId(h.render(), 'save-result-first'));
    assert.ok(hasNotice(h.render(), saveFailure));
    assert.equal(byId(h.render(), 'save-result-first').props.selected, false);
    call(byId(h.render(), 'save-result-first'));
    const tree = h.render();
    assert.equal(byId(tree, 'save-result-first').props.selected, true);
    assert.equal(byId(tree, 'save-result-second').props.selected, false);
    assert.ok(!hasNotice(tree, saveFailure), 'A successful save must clear obsolete save error');
    assert.equal(saveAttempts, 2);
  });
  test('A rejected Search result removal keeps its saved status and explains the failed action: ' + language, async () => {
    let removeAttempts = 0;
    const h = await setup({removeSucceeds: () => ++removeAttempts > 1});
    const button = () => byId(h.render(), 'save-result-first');
    call(button());
    assert.equal(button().props.selected, true);
    call(button());
    assert.equal(button().props.selected, true);
    assert.ok(hasNotice(h.render(), savedLinkRemovalFailure[language]));
    call(button());
    assert.equal(button().props.selected, false);
    assert.ok(!hasNotice(h.render(), savedLinkRemovalFailure[language]));
    assert.equal(removeAttempts, 2);
  });
  test('Search newer save action supersedes a late failed merchant open: ' + language, async () => {
    let resolve!: (value: boolean) => void;
    const pending = new Promise<boolean>(done => { resolve = done; });
    const h = await setup({openPage: () => pending});
    const earlier = call(byId(h.render(), 'open-result-first'));
    call(byId(h.render(), 'save-result-second'));
    resolve(false); await earlier;
    const tree = h.render();
    assert.equal(byId(tree, 'save-result-second').props.selected, true);
    assert.ok(!hasNotice(tree, openFailure), 'An older browser callback must not overwrite the newer action feedback');
  });
  test('Editing Search terms suppresses a delayed failure from opening an earlier merchant link: ' + language, async () => {
    let resolve!: (value: boolean) => void;
    const pending = new Promise<boolean>(done => { resolve = done; });
    const h = await setup({openPage: () => pending});
    const earlier = call(byId(h.render(), 'open-result-first'));
    call(byId(h.render(), 'search-query-field'), 'onChangeText', 'linen abaya');
    resolve(false); await earlier;
    assert.ok(!hasNotice(h.render(), openFailure));
    assert.equal(h.requests.length, 1);
    assert.deepEqual(h.history, ['abaya']);
  });
}

for (const language of ['ar', 'en'] as const) {
  const openFailure = language === 'ar' ? 'تعذّر فتح الرابط. حاولي مجددًا.' : 'The link could not be opened. Please try again.';
  const inspectionFailure = language === 'ar' ? 'تعذّر فحص الصفحة الآن. افتحي المصدر أو حاولي لاحقًا.' : 'This page could not be checked now. Open the source or try again later.';
  const saveFailure = language === 'ar' ? 'تعذّر حفظ الرابط. قد تكون المحفوظات ممتلئة.' : 'The link could not be saved. Saved links may be full.';
  const hasNotice = (tree: unknown, body: string) => nodes(tree).some(node => node.type === 'Notice' && node.props.body === body);
  function inspectButton(tree: unknown) {
    const button = nodes(byId(tree, 'search-result-first')).find(node => node.type === 'Button' && node.props.icon === 'Search');
    assert.ok(button); return button;
  }
  async function setup(inspection: Promise<InspectResponse>, actions: Parameters<typeof searchHarness>[3]) {
    const h = searchHarness(language, resultActionsFixture(language), inspection, actions);
    call(byId(h.render(), 'search-query-field'), 'onChangeText', 'abaya');
    await call(byId(h.render(), 'search-submit-query'));
    return h;
  }
  test('Editing Search terms cancels the earlier row inspection before it can save or navigate: ' + language, async () => {
    let resolve!: (value: InspectResponse) => void;
    const inspection = new Promise<InspectResponse>(done => { resolve = done; });
    const committed: domain.Product[][] = [], routes: unknown[] = [];
    const h = await setup(inspection, {
      addProducts: items => { committed.push(items); return items; },
      push: route => { routes.push(route); },
    });
    const earlier = call(inspectButton(h.render()));
    const [url, signal] = h.inspections[0] as [string, AbortSignal];
    assert.equal(signal.aborted, false);
    call(byId(h.render(), 'search-query-field'), 'onChangeText', 'linen abaya');
    resolve({status: 'ok', sourceUrl: url, observedAt: new Date(NOW).toISOString(),
      products: [product('inspected', [10000])], warnings: []});
    await earlier;
    assert.deepEqual(routes, [], 'The earlier result must not replace the search the shopper is editing.');
    assert.deepEqual(committed, []);
    assert.equal(signal.aborted, true);
    const tree = h.render();
    assert.equal(inspectButton(tree).props.loading, false);
    assert.equal(byId(tree, 'search-query-field').props.value, 'linen abaya');
    assert.equal(h.requests.length, 1);
    assert.deepEqual(h.history, ['abaya']);
  });
  test('A Search-field edit leaves a separate product-link inspection running: ' + language, async () => {
    let resolve!: (value: InspectResponse) => void;
    const inspection = new Promise<InspectResponse>(done => { resolve = done; });
    const routes: unknown[] = [];
    const h = await setup(inspection, {addProducts: items => items, push: route => {routes.push(route);}});
    const initial = h.render();
    const terms = byId(initial, 'search-query-field');
    const header = nodes(initial).find(n => n.type === 'PageHeader' && (n.props.action as Element | undefined)?.props.name === 'Link');
    assert.ok(header); call(header.props.action as Element);
    const urlField = nodes(h.render()).find(n => n.type === 'Field' && n.props.keyboardType === 'url');
    assert.ok(urlField);
    const url = 'https://first.example.org/product';
    call(urlField, 'onChangeText', url);
    const check = nodes(h.render()).find(n => n.type === 'Button' && n.props.icon === 'Search' &&
      n.props.label === (language === 'ar' ? 'افحصي الرابط' : 'Check link'));
    assert.ok(check);
    const running = call(check);
    call(terms, 'onChangeText', 'linen abaya');
    assert.equal((h.inspections[0][1] as AbortSignal).aborted, false);
    resolve({status: 'ok', sourceUrl: url, observedAt: new Date(NOW).toISOString(),
      products: [product('imported', [10000])], warnings: []});
    await running;
    assert.deepEqual(JSON.parse(JSON.stringify(routes)), [{pathname: '/product/[id]', params: {id: 'imported'}}]);
  });
  test('Search inspection feedback survives an older delayed browser failure: ' + language, async () => {
    let opened!: (value: boolean) => void, fail!: (error: Error) => void;
    const browser = new Promise<boolean>(done => { opened = done; });
    const inspection = new Promise<InspectResponse>((_done, reject) => { fail = reject; });
    const h = await setup(inspection, {openPage: () => browser});
    const earlier = call(byId(h.render(), 'open-result-second'));
    const checking = call(inspectButton(h.render()));
    fail(new Error('Synthetic inspection failure')); await checking;
    assert.ok(hasNotice(h.render(), inspectionFailure));
    opened(false); await earlier;
    const tree = h.render();
    assert.ok(hasNotice(tree, inspectionFailure), 'A delayed browser failure must not replace newer inspection feedback.');
    assert.ok(!hasNotice(tree, openFailure));
    assert.equal(inspectButton(tree).props.loading, false);
    assert.equal(h.requests.length, 1);
  });
  test('Search later save feedback survives an older inspection failure: ' + language, async () => {
    let fail!: (error: Error) => void;
    const inspection = new Promise<InspectResponse>((_done, reject) => { fail = reject; });
    const h = await setup(inspection, {saveSucceeds: () => false});
    const checking = call(inspectButton(h.render()));
    call(byId(h.render(), 'save-result-second'));
    assert.ok(hasNotice(h.render(), saveFailure));
    fail(new Error('Synthetic inspection failure')); await checking;
    const tree = h.render();
    assert.ok(hasNotice(tree, saveFailure), 'A delayed inspection failure must not replace newer save feedback.');
    assert.ok(!hasNotice(tree, inspectionFailure));
    assert.equal(inspectButton(tree).props.loading, false, 'The earlier inspection must still release its busy state.');
    assert.equal(byId(tree, 'save-result-second').props.selected, false);
    assert.equal(h.requests.length, 1);
  });
  test('Link import keeps a newer saved-link acknowledgment despite an older inspection failure: ' + language, async () => {
    let fail!: (error: Error) => void;
    const inspection = new Promise<InspectResponse>((_done, reject) => { fail = reject; });
    const h = await setup(inspection, {saveSucceeds: () => true});
    const find = (tree: unknown, type: string, label: string) => {
      const node = nodes(tree).find(n => n.type === type && n.props.label === label); assert.ok(node, label); return node;
    };
    const header = nodes(h.render()).find(n => n.type === 'PageHeader' && (n.props.action as Element | undefined)?.props.name === 'Link');
    assert.ok(header); call(header.props.action as Element);
    const entry = nodes(h.render()).find(n => n.type === 'Field' && n.props.keyboardType === 'url'); assert.ok(entry);
    call(entry, 'onChangeText', 'https://first.example.org/product');
    const checking = call(find(h.render(), 'Button', language === 'ar' ? 'افحصي الرابط' : 'Check link'));
    const save = nodes(h.render()).find(n => n.type === 'Button' && n.props.icon === 'Bookmark' && n.props.label === (language === 'ar' ? 'احفظي الرابط' : 'Save link')); assert.ok(save);
    call(save);
    const saved = language === 'ar' ? 'تم حفظ الرابط.' : 'Link saved.';
    assert.ok(hasNotice(h.render(), saved));
    fail(new Error('Synthetic import failure')); await checking;
    const tree = h.render();
    assert.ok(hasNotice(tree, saved), 'A delayed inspection must not erase the newer import acknowledgment.');
    assert.ok(!hasNotice(tree, inspectionFailure));
    assert.equal(find(tree, 'Button', language === 'ar' ? 'افحصي الرابط' : 'Check link').props.loading, false);
  });
}

for (const language of ['ar', 'en'] as const) {
  test(`Search validates cleaned terms before sending a request or saving history: ${language}`, async () => {
    const h = searchHarness(language, resultActionsFixture(language));
    const letter = language === 'ar' ? 'ب' : 'a';
    const validation = language === 'ar' ? 'اكتبي حرفين على الأقل للبحث.' : 'Enter at least two characters to search.';
    for (const term of ['\u0000\u0001', '\ud800' + letter, '\u0000' + letter]) {
      call(byId(h.render(), 'search-query-field'), 'onChangeText', term);
      await call(byId(h.render(), 'search-submit-query'));
      assert.ok(nodes(h.render()).some(node => node.type === 'Notice' && node.props.body === validation));
      assert.deepEqual(h.requests, []);
      assert.deepEqual(h.history, []);
    }
  });

  for (const earlierAction of ['open', 'inspect'] as const) {
    test(`Search invalid input feedback survives delayed ${earlierAction} failure: ${language}`, async () => {
      let opened!: (value: boolean) => void, failed!: (error: Error) => void;
      const browser = new Promise<boolean>(done => { opened = done; });
      const inspection = new Promise<InspectResponse>((_done, reject) => { failed = reject; });
      const h = searchHarness(language, resultActionsFixture(language), inspection, {openPage: () => browser});
      call(byId(h.render(), 'search-query-field'), 'onChangeText', 'abaya');
      await call(byId(h.render(), 'search-submit-query'));
      const check = (tree: unknown) => {
        const button = nodes(byId(tree, 'search-result-first')).find(node => node.type === 'Button' && node.props.icon === 'Search');
        assert.ok(button); return button;
      };
      const pending = earlierAction === 'open' ? call(byId(h.render(), 'open-result-second')) : call(check(h.render()));
      call(byId(h.render(), 'search-query-field'), 'onChangeText', 'a');
      await call(byId(h.render(), 'search-submit-query'));
      const validation = language === 'ar' ? 'اكتبي حرفين على الأقل للبحث.' : 'Enter at least two characters to search.';
      const hasValidation = (tree: unknown) => nodes(tree).some(node => node.type === 'Notice' && node.props.body === validation);
      assert.ok(hasValidation(h.render()));
      if (earlierAction === 'open') opened(false); else failed(new Error('Synthetic earlier inspection failure'));
      await pending;
      const tree = h.render();
      assert.ok(hasValidation(tree), 'An earlier action must not replace newer input validation feedback.');
      assert.equal(check(tree).props.loading, false);
      assert.equal(h.requests.length, 1);
      assert.deepEqual(h.history, ['abaya']);
      assert.ok(byId(tree, 'search-result-first'));
    });
  }
}

for (const language of ['ar', 'en'] as const) {
  test(`Search result control identity remains exact across pages with reused provider IDs: ${language}`, async () => {
    let fail!: (reason: Error) => void;
    const pending = new Promise<InspectResponse>((_done, reject) => { fail = reject; });
    const original = resultActionsFixture(language);
    const url = 'https://another.example.org/products/abaya';
    const second = parseSearchResponse({ status: 'ok', results: [{...original.results[0], url},
      {...original.results[0], id: 'local-result-1', url: 'https://reserved.example.org/products/abaya'}] }, 'abaya', language, 2);
    assert.equal(second.results.length, 2);
    const h = searchHarness(language, original, pending, { pageResponse: page => page === 1 ? {...original, nextPage: 2} : second });
    call(byId(h.render(), 'search-query-field'), 'onChangeText', 'abaya');
    await call(byId(h.render(), 'search-submit-query'));
    const more = nodes(h.render()).find(n => n.type === 'Button' && n.props.label === (language === 'ar' ? 'ابحثي في صفحة أخرى' : 'Check another page'));
    assert.ok(more); await call(more);
    const cards = (tree: unknown) => nodes(tree).filter(n => n.type === 'Card' && String(n.props.testID).startsWith('search-result-'));
    const cardFor = (tree: unknown, target: string) => { const card = cards(tree).find(n => nodes(n).some(child => child.type === 'SourcePressable' && child.props.sourceUrl === target)); assert.ok(card); return card; };
    const checkFor = (tree: unknown, target: string) => { const button = nodes(cardFor(tree, target)).find(n => n.type === 'Button' && n.props.icon === 'Search'); assert.ok(button); return button; };
    let tree = h.render();
    assert.equal(cards(tree).length, 5, 'No distinct URL is silently dropped.');
    const ids = cards(tree).map(n => n.props.testID);
    assert.equal(new Set(ids).size, ids.length, 'Every card must have a unique native control identity across pages.');
    assert.equal(cardFor(tree, original.results[0].url).props.testID, 'search-result-first');
    assert.equal(cardFor(tree, 'https://reserved.example.org/products/abaya').props.testID, 'search-result-local-result-1');
    const checking = call(checkFor(tree, url)); tree = h.render();
    assert.equal(checkFor(tree, url).props.loading, true);
    assert.equal(checkFor(tree, original.results[0].url).props.loading, false, 'Reused provider ID cannot mark a different URL as checking.');
    assert.equal(checkFor(tree, original.results[0].url).props.disabled, true);
    assert.equal(h.inspections.length, 1); assert.equal(h.inspections[0][0], url);
    fail(new Error('Synthetic inspection failure')); await checking;
    assert.equal(checkFor(h.render(), url).props.loading, false);
    assert.equal(h.requests.length, 2);
  });
  test(`Search provider ID named import never routes result feedback to the import modal: ${language}`, async () => {
    let fail!: (reason: Error) => void;
    const pending = new Promise<InspectResponse>((_done, reject) => { fail = reject; });
    const base = resultActionsFixture(language); const result = {...base.results[0], id: 'import'};
    const h = searchHarness(language, {...base, results: [result]}, pending);
    call(byId(h.render(), 'search-query-field'), 'onChangeText', 'abaya'); await call(byId(h.render(), 'search-submit-query'));
    const check = nodes(byId(h.render(), 'search-result-import')).find(n => n.type === 'Button' && n.props.icon === 'Search');
    assert.ok(check); const checking = call(check); fail(new Error('Synthetic inspection failure')); await checking;
    const message = language === 'ar' ? 'تعذّر فحص الصفحة الآن. افتحي المصدر أو حاولي لاحقًا.' : 'This page could not be checked now. Open the source or try again later.';
    assert.ok(nodes(h.render()).some(n => n.type === 'Notice' && n.props.body === message), 'Result inspection failure belongs to the visible search surface.');
    assert.equal(h.inspections[0][0], result.url);
  });
}

for (const language of ['ar', 'en'] as const) {
  test(`Same-title same-shop search results have distinct accessible action names: ${language}`, async () => {
    const base = resultActionsFixture(language);
    const duplicate = {...base.results[0], id: 'same-shop', url: 'https://first.example.org/products/another-abaya'};
    const response = parseSearchResponse({status: 'ok', results: [base.results[0], duplicate, base.results[1]]}, 'abaya', language);
    assert.equal(response.results.length, 3);
    const opened: string[] = [];
    const h = searchHarness(language, response, undefined, {openPage: async url => {opened.push(url); return true;}});
    call(byId(h.render(), 'search-query-field'), 'onChangeText', 'abaya');
    await call(byId(h.render(), 'search-submit-query'));
    const controls = actualControls(language);
    const labels = new Set<string>();
    for (const result of response.results) {
      const card = byId(h.render(), 'search-result-' + result.id);
      for (const action of nodes(card).filter(n => n.type === 'Button' || n.type === 'IconButton' || n.type === 'SourcePressable')) {
        const label = String(action.type === 'SourcePressable' ? action.props.accessibilityLabel : accessibleControl(action, controls).props.accessibilityLabel);
        assert.ok(label.includes(result.title) && label.includes(result.domain));
        assert.ok(!labels.has(label), 'Distinct products at the same shop cannot have identical spoken action names.');
        labels.add(label);
        assert.ok(!label.includes('https://'), 'Do not speak raw merchant URLs.');
      }
      await call(byId(card, 'open-result-' + result.id));
    }
    assert.deepEqual(opened, response.results.map(result => result.url));
    const first = byId(h.render(), 'search-result-first'), second = byId(h.render(), 'search-result-same-shop');
    call(byId(second, 'save-result-same-shop'));
    assert.equal(byId(h.render(), 'save-result-first').props.selected, false);
    assert.equal(byId(h.render(), 'save-result-same-shop').props.selected, true);
    assert.notEqual(byId(first, 'search-title-first').props.accessibilityLabel, byId(second, 'search-title-same-shop').props.accessibilityLabel);
    const ordinary = String(byId(h.render(), 'search-title-second').props.accessibilityLabel);
    assert.equal(ordinary, presentation.searchResultAccessibleName(language === 'ar' ? `${base.results[1].title} من ${base.results[1].domain}` : `${base.results[1].title} from ${base.results[1].domain}`, catalog.searchResultDisclaimer('search-result', 'web', language)), 'Non-ambiguous results preserve their existing names.');
  });
}
