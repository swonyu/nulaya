import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../../../../packages/core/index.ts';
import { initialState, chooseProductOffer, resolveProductOffer, setProductCompared, type State } from './persistence.ts';
import { identicalComparisonFacts } from './comparison-differences.ts';
import { comparisonCompleteness, comparisonCompletenessCopy } from './comparison-completeness.ts';
import { comparisonShareCopy } from './comparison-share-copy.ts';
import { variantLengthText } from './product-detail-evidence.ts';
import { destinationName } from './ui-destination.ts';
import { compareOfferNoticeAfter, retainedNoticeText } from './compare-offer-notice.ts';
import { componentHooks, compileComponent, elements, type Element } from './component-state-test-harness.ts';

const NOW = Date.parse('2026-11-21T19:00:00Z');
const OBSERVED = '2026-11-21T18:30:00Z';
function fixture(language: 'ar' | 'en'): State {
  const state = initialState(); state.language = language; state.city = 'Riyadh';
  for (const id of ['a', 'b', 'private']) {
    const product: domain.Product = {
      id, title: { ar: 'عباية ' + id + ' M-143', en: 'Abaya ' + id + ' M-143' },
      sourceUrl: 'https://shop.example.org/' + id, observedAt: OBSERVED,
      offers: ['M', 'L'].map(size => ({
        id: id + '-' + size, productId: id, url: 'https://shop.example.org/' + id + '?variant=' + size,
        merchant: { id: 'shop-' + id, name: { ar: 'المتجر ' + id, en: 'Shop ' + id }, websiteUrl: 'https://shop.example.org/' },
        identity: {}, variant: { size, color: size === 'M' ? 'Black' : 'Brown', lengthCm: size === 'M' ? 143 : 145 },
        price: { amountHalalas: id === 'private' ? 30000 : 25000, currency: 'SAR', vat: 'included' },
        shipping: { amountHalalas: id === 'b' && size === 'M' ? null : 2000, destination: 'Riyadh' },
        availability: 'in-stock', observedAt: OBSERVED, verification: 'merchant-page',
        returnPolicy: { text: { ar: 'إرجاع خلال 14 يومًا', en: 'Returns within 14 days' },
          sourceUrl: 'https://shop.example.org/returns', observedAt: OBSERVED },
      })),
    };
    state.products[id] = product; state.selectedOfferIds[id] = id + '-M';
  }
  state.favoriteIds = ['a', 'b', 'private']; state.compareIds = ['b', 'a'];
  state.measurements.lengthCm = '140'; state.history = ['PRIVATE_SEARCH'];
  return state;
}
function harness(language: 'ar' | 'en' = 'en') {
  const hooks = componentHooks();
  let state = fixture(language), now = NOW, selectionWrites = 0;
  const routes: unknown[] = [];
  const select = (productId: string, offerId: string) => {
    const next = chooseProductOffer(state, productId, offerId);
    if (!next) return false;
    state = next; selectionWrites++; return true;
  };
  const setCompared = (productId: string, included: boolean, offerId?: string) => {
    const next = setProductCompared(state, productId, included, offerId);
    if (!next.ok) return false;
    state = next.state; return true;
  };
  const modules: Record<string, unknown> = {
    react: hooks.react,
    'react-native': { View: 'View', Pressable: 'Pressable', Image: 'Image', Platform: { OS: 'web' },
      AccessibilityInfo: { announceForAccessibility() {} }, useWindowDimensions: () => ({ width: 390, fontScale: 1 }) },
    'expo-router': { router: { push: (value: unknown) => routes.push(value) }, useFocusEffect() {} },
    '../../lib/store': { resolveProductOffer, useApp: () => ({
      state, theme: { positive: 'green', border: 'grey', brand: 'brown' }, rtl: state.language === 'ar',
      t: (ar: string, en: string) => state.language === 'ar' ? ar : en,
      setCompared, clearCompare: () => { state = { ...state, compareIds: [] }; return true; },
      setSelectedOffer: select, storageError: null,
    }) },
    '../../lib/clock': { useClock: () => now },
    '../../lib/product-detail-evidence': { variantLengthText },
    '../../lib/domain': domain,
    '../../lib/comparison-differences': { identicalComparisonFacts },
    '../../lib/comparison-completeness': { comparisonCompleteness, comparisonCompletenessCopy },
    '../../lib/ui-destination': { destinationName },
    '../../lib/compare-offer-notice': { compareOfferNoticeAfter, retainedNoticeText },
    '../../components/ui': Object.fromEntries(['Screen', 'PageHeader', 'Row', 'Txt', 'Icon', 'IconButton', 'Button', 'Card', 'Notice', 'EmptyState', 'Pill'].map(name => [name, name])),
    '../../components/product': { Price: 'Price', FreshnessLabel: 'FreshnessLabel', OfferCheckedAt: 'OfferCheckedAt',
      AvailabilityLabel: 'AvailabilityLabel', productTitle: (product: domain.Product, lang: 'ar' | 'en') => product.title[lang] },
    '../../components/search-copy': { SearchCopy: 'SearchCopy' },
    '../../components/action-notice-region': { ActionNoticeRegion: 'ActionNoticeRegion' },
    '../../components/comparison-share': { ComparisonShare: 'ComparisonShare' },
    '../../components/delivery-destination': { DeliveryDestination: 'DeliveryDestination' },
  };
  const component = compileComponent('../app/(tabs)/compare.tsx', modules).default;
  return {
    render: () => hooks.render(component), state: () => state, routes,
    get selectionWrites() { return selectionWrites; },
    select, setCompared,
    update(change: (value: State) => State) { state = change(state); },
    setNow(value: number) { now = value; },
  };
}
function find(tree: unknown, predicate: (element: Element) => boolean): Element {
  const value = elements(tree).find(predicate); assert.ok(value); return value;
}
function control(tree: unknown): Element {
  return find(tree, node => node.type === 'Pill' && ['Show differences', 'أظهري الاختلافات'].includes(node.props.label));
}
function fact(tree: unknown, name: string, id: string): Element {
  return find(tree, node => node.props.testID === 'comparison-fact-' + name + '-' + id);
}
const cards = (tree: unknown) => elements(tree).filter(node => node.type === 'Card').map(node => node.props.key);
const ofType = (tree: unknown, type: string) => elements(tree).filter(node => node.type === type);

test('repeating a displayed Remove action cannot put the item back in Compare', () => {
  const view = harness();
  const remove = find(view.render(), node => node.props.label === 'Remove Abaya b M-143 from comparison').props.onPress;
  remove();
  remove();
  assert.deepEqual(view.state().compareIds, ['a']);
});

for (const language of ['ar', 'en'] as const) {
  test('one-item Compare offers the next shopping action before the product: ' + language, () => {
    const h = harness(language);
    h.setCompared('b', false);
    const tree = h.render(), items = elements(tree);
    const action = find(tree, node => node.type === 'Button' && node.props.icon === 'Plus');
    assert.ok(items.indexOf(action) < items.findIndex(node => node.type === 'Card'));
    assert.equal(items.some(node => node.type === 'Notice' && node.props.icon === 'Info'), false);
    action.props.onPress();
    assert.deepEqual(h.routes, ['/search']);
    h.update(state => ({ ...state, selectedOfferIds: { ...state.selectedOfferIds, a: 'missing' } }));
    assert.ok(ofType(h.render(), 'Notice').some(node => node.props.icon === 'Info'));
  });

  test('actual Compare toggle keeps ordered identities, choices, actions, warnings and mounted prices: ' + language, () => {
    const h = harness(language), before = JSON.stringify(h.state()), sharedBefore = comparisonShareCopy(h.state())!.message;
    let tree = h.render();
    assert.deepEqual(cards(tree), ['b', 'a']); assert.equal(control(tree).props.selected, false);
    assert.equal(fact(tree, 'itemPrice', 'b').props.hidden, false);
    control(tree).props.onPress(); tree = h.render();
    assert.equal(control(tree).props.selected, true); assert.equal(control(tree).props.icon, 'Check');
    assert.deepEqual(cards(tree), ['b', 'a']);
    for (const id of ['b', 'a']) {
      assert.equal(fact(tree, 'itemPrice', id).props.hidden, true);
      assert.equal(fact(tree, 'total', id).props.hidden, false);
      assert.equal(fact(tree, 'shipping', id).props.hidden, false);
    }
    assert.equal(ofType(tree, 'Price').length, 2, 'Hidden Price elements stay mounted in their stable row positions.');
    assert.equal(ofType(tree, 'OfferCheckedAt').length, 2);
    assert.equal(ofType(tree, 'FreshnessLabel').length, 2);
    assert.equal(ofType(tree, 'AvailabilityLabel').length, 2);
    assert.equal(ofType(tree, 'Button').filter(node => ['View item details', 'تفاصيل القطعة'].includes(node.props.label)).length, 2);
    const hidden = fact(tree, 'itemPrice', 'b');
    const wrapper = hidden.type({ ...hidden.props, children: hidden.children });
    assert.equal(wrapper.props['aria-hidden'], true);
    assert.equal(wrapper.props.accessibilityElementsHidden, true);
    assert.equal(wrapper.props.importantForAccessibility, 'no-hide-descendants');
    assert.equal(wrapper.props.style[1].display, 'none');
    assert.equal(JSON.stringify(h.state()), before); assert.equal(h.selectionWrites, 0);
    assert.equal(comparisonShareCopy(h.state())!.message, sharedBefore); assert.deepEqual(h.routes, []);
    control(tree).props.onPress(); tree = h.render();
    assert.equal(fact(tree, 'itemPrice', 'b').props.hidden, false); assert.equal(ofType(tree, 'Price').length, 2);
  });
}

test('normal option disclosure and selection recompute rows without changing order or requesting a route', () => {
  const h = harness(); let tree = h.render(); control(tree).props.onPress(); tree = h.render();
  find(tree, node => node.type === 'Button' && node.props.accessibilityLabel === 'Options for Abaya b M-143').props.onPress();
  tree = h.render();
  find(tree, node => node.type === 'Pill' && node.props.label.startsWith('L · Brown')).props.onPress();
  tree = h.render();
  assert.equal(h.state().selectedOfferIds.b, 'b-L'); assert.equal(h.selectionWrites, 1);
  assert.deepEqual(h.state().compareIds, ['b', 'a']); assert.deepEqual(cards(tree), ['b', 'a']);
  assert.equal(fact(tree, 'itemPrice', 'b').props.hidden, true);
  assert.equal(fact(tree, 'shipping', 'b').props.hidden, true);
  assert.equal(fact(tree, 'total', 'b').props.hidden, true);
  assert.equal(fact(tree, 'length', 'b').props.hidden, false);
  assert.equal(ofType(tree, 'Price').length, 2); assert.deepEqual(h.routes, []);
});

test('the current city and clock alter the visible financial rows on the next render', () => {
  const h = harness(); h.select('b', 'b-L');
  let tree = h.render(); control(tree).props.onPress(); tree = h.render();
  assert.equal(fact(tree, 'total', 'a').props.hidden, true);
  h.update(state => ({ ...state, city: 'Jeddah' })); tree = h.render();
  assert.equal(fact(tree, 'shipping', 'a').props.hidden, false); assert.equal(fact(tree, 'total', 'a').props.hidden, false);
  assert.equal(fact(tree, 'itemPrice', 'a').props.hidden, true);
  h.setNow(NOW + 25 * 60 * 60 * 1000); tree = h.render();
  assert.equal(fact(tree, 'itemPrice', 'a').props.hidden, false); assert.deepEqual(cards(tree), ['b', 'a']);
});

test('a missing explicit option never falls back, and removing to one item restores all rows', () => {
  const h = harness(); let tree = h.render(); control(tree).props.onPress();
  h.update(state => ({ ...state, selectedOfferIds: { ...state.selectedOfferIds, b: 'removed' } }));
  tree = h.render();
  assert.equal(ofType(tree, 'Price')[0].props.offer, undefined);
  assert.equal(fact(tree, 'length', 'b').props.hidden, false);
  assert.equal(fact(tree, 'length', 'b').children[0].props.value, 'Choose an option');
  assert.equal(fact(tree, 'itemPrice', 'a').props.hidden, false);
  assert.equal(ofType(tree, 'Notice').some(node => node.props.title === 'Choose an option again'), true);
  find(tree, node => node.type === 'IconButton' && node.props.label === 'Remove Abaya b M-143 from comparison').props.onPress();
  tree = h.render(); assert.deepEqual(cards(tree), ['a']);
  assert.equal(elements(tree).some(node => node.props.testID === 'compare-differences-control'), false);
  assert.equal(fact(tree, 'itemPrice', 'a').props.hidden, false);
  h.update(state => ({ ...state, selectedOfferIds: { ...state.selectedOfferIds, b: 'b-M' } }));
  assert.equal(h.setCompared('b', true), true); tree = h.render();
  assert.equal(control(tree).props.selected, false, 'A later two-item view starts complete again.');
});

test('private reference/history changes neither the row mask nor comparison-share text', () => {
  const h = harness(); let tree = h.render(); control(tree).props.onPress(); tree = h.render();
  const before = elements(tree).filter(node => String(node.props.testID).startsWith('comparison-fact-')).map(node => [node.props.testID, node.props.hidden]);
  const shared = comparisonShareCopy(h.state())!.message;
  h.update(state => ({ ...state, history: ['NEW_PRIVATE'], measurements: { ...state.measurements, lengthCm: '219' } }));
  tree = h.render();
  assert.deepEqual(elements(tree).filter(node => String(node.props.testID).startsWith('comparison-fact-')).map(node => [node.props.testID, node.props.hidden]), before);
  assert.equal(comparisonShareCopy(h.state())!.message, shared); assert.deepEqual(h.routes, []);
});
