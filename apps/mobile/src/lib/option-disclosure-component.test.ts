import test from 'node:test';
import assert from 'node:assert/strict';
import * as domain from '../../../../packages/core/index.ts';
import { initialState, chooseProductOffer, resolveProductOffer } from './persistence.ts';
import { productDetailEvidence, detailListedLengthText, variantLengthText } from './product-detail-evidence.ts';
import { compareOfferNoticeAfter, retainedNoticeText } from './compare-offer-notice.ts';
import { identicalComparisonFacts } from './comparison-differences.ts';
import { comparisonCompleteness, comparisonCompletenessCopy } from './comparison-completeness.ts';
import { favoriteUpdateErrors } from './ui-saved-search.ts';
import { formatObservationTime } from './ui-offer-status.ts';
import { componentHooks, compileComponent, elements, type Element } from './component-state-test-harness.ts';

type Surface = 'detail' | 'compare';
type Language = 'ar' | 'en';
const stamp = '2026-11-21T00:00:00Z';
function makeProduct(id: string): domain.Product {
  return {
    id, title: { ar: 'عباية ' + id, en: 'Abaya ' + id }, sourceUrl: 'https://shop.example.org/' + id,
    imageUrl: 'https://images.example.org/' + id + '.jpg', observedAt: stamp,
    offers: ['54', '56'].map(size => ({
      id: id + '-' + size, productId: id, url: 'https://shop.example.org/' + id + '?size=' + size,
      identity: { merchantSku: id }, variant: { size, color: size === '54' ? 'Black' : 'Olive' },
      merchant: { id: 'shop', name: { ar: 'المتجر', en: 'Shop' }, websiteUrl: 'https://shop.example.org/' },
      price: { amountHalalas: size === '54' ? 20000 : 23000, currency: 'SAR', vat: 'included' },
      shipping: { amountHalalas: 1000, destination: 'SA' }, availability: 'in-stock',
      verification: 'merchant-page', observedAt: stamp,
    })),
  };
}
/** Real screen/render/press code; only persistence outcome and platform boundaries are controlled. */
function harness(surface: Surface, language: Language) {
  const hooks = componentHooks();
  let state = initialState(), persist = true, storageError = false, epoch = 0;
  state.language = language;
  for (const id of ['p', 'q']) {
    state.products[id] = makeProduct(id);
    state.selectedOfferIds[id] = id + '-54';
  }
  state.compareIds = ['p', 'q'];
  const calls: [string, string][] = [], shared: [string, string][] = [], opened: string[] = [];
  const app = () => ({
    state, storageError, dataEpoch: epoch, theme: {}, rtl: state.language === 'ar',
    t: (ar: string, en: string) => state.language === 'ar' ? ar : en,
    setSelectedOffer: (id: string, offerId: string) => {
      calls.push([id, offerId]);
      const next = chooseProductOffer(state, id, offerId);
      if (!persist || !next) { storageError = true; return false; }
      state = next; storageError = false; return true;
    },
    getProductSelection: (id: string) => ({epoch, product: state.products[id],
      ...resolveProductOffer(state.products[id], state.selectedOfferIds[id])}),
    setFavorite: () => 'updated', setCompared: () => true, clearCompare: () => true,
    setTarget: () => true,
  });
  const ui = Object.fromEntries(['Screen', 'PageHeader', 'Row', 'Txt', 'Icon', 'IconButton', 'Button', 'Card',
    'Notice', 'EmptyState', 'SectionTitle', 'Field', 'Pill'].map(name => [name, name]));
  const modules: Record<string, any> = {
    react: hooks.react, 'react-native': {
      View: 'View', Image: 'Image', Pressable: 'Pressable', Platform: { OS: 'web' },
      useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      AccessibilityInfo: { announceForAccessibility() {} },
    },
    'expo-router': { router: { push() {}, replace() {} }, useFocusEffect() {}, useLocalSearchParams: () => ({ id: 'p' }) },
    '../../lib/store': { useApp: app, resolveProductOffer },
    '../../lib/ui-saved-search': { favoriteUpdateErrors },
    '../../lib/clock': { useClock: () => Date.parse(stamp) },
    '../../lib/domain': domain, '../../lib/api': {}, '../../lib/product-refresh': {},
    '../../lib/inspection-notice': {}, '../../lib/ui-offer-status': { formatObservationTime },
    '../../lib/use-sar-price': { useSarPrice: () => ({ amountText: 'SAR 200', originalAmountText: '', conversionNote: '' }) },
    '../../lib/actions': {
      openPage: async (url: string) => { opened.push(url); return true; },
      sharePage: async (title: string, url: string) => { shared.push([title, url]); return true; },
    },
    '../../lib/ui-destination': { destinationName: () => 'Riyadh' },
    '../../lib/product-detail-evidence': { productDetailEvidence, detailListedLengthText, variantLengthText },
    '../../lib/compare-offer-notice': { compareOfferNoticeAfter, retainedNoticeText },
    '../../lib/comparison-differences': { identicalComparisonFacts },
    '../../lib/comparison-completeness': { comparisonCompleteness, comparisonCompletenessCopy },
    '../../components/ui': ui,
    '../../components/product': {
      Price: 'Price', FreshnessLabel: 'FreshnessLabel', OfferCheckedAt: 'OfferCheckedAt', AvailabilityLabel: 'AvailabilityLabel',
      productTitle: (p: domain.Product, lang: Language) => p.title[lang],
    },
    '../../components/product-gallery': { ProductGallery: 'ProductGallery' },
    '../../components/search-copy': { SearchCopy: 'SearchCopy' },
    '../../components/action-notice-region': { ActionNoticeRegion: 'ActionNoticeRegion' },
    '../../components/comparison-share': { ComparisonShare: 'ComparisonShare' },
    '../../components/fit-notes': { FitNotes: 'FitNotes', GarmentLengthComparison: 'GarmentLengthComparison' },
    '../../components/delivery-destination': { DeliveryDestination: 'DeliveryDestination' },
  };
  const exported = compileComponent(surface === 'detail' ? '../app/product/[id].tsx' : '../app/(tabs)/compare.tsx', modules);
  const entry = surface === 'detail' ? exported.default() : null;
  const component = entry ? entry.type : exported.default;
  return {
    render: () => hooks.render(component, entry?.props),
    calls, opened, shared,
    variant(offerId: string, variant: domain.Offer['variant']) { state.products.p.offers.find(offer=>offer.id===offerId)!.variant=variant; },
    setPersistence(ok: boolean) { persist = ok; },
    advanceDataEpoch() {epoch++;},
    clearShoppingData() {
      const currentLanguage = state.language;
      state = initialState();
      state.language = currentLanguage;
      storageError = false;
      epoch++;
    },
    restoreComparedProducts() {
      for (const id of ['p', 'q']) {
        state.products[id] = makeProduct(id);
        state.selectedOfferIds[id] = id + '-54';
      }
      state.compareIds = ['p', 'q'];
    },
    language(next: Language) { state.language = next; },
    selected(id = 'p') { return state.selectedOfferIds[id]; },
    missing(id = 'p') { state.selectedOfferIds[id] = id + '-removed'; },
    sourceOnly(id = 'p') {
      state.products[id] = { ...state.products[id], offers: [] };
      delete state.selectedOfferIds[id];
    },
    retainLastOffer(id = 'p') { state.products[id] = { ...state.products[id], offers: state.products[id].offers.slice(-1) }; },
    replaceUrl(url: string) {
      const product = state.products.p, chosen = state.selectedOfferIds.p;
      state.products.p = { ...product, offers: product.offers.map(offer => offer.id === chosen ? { ...offer, url } : offer) };
    },
    replaceTitle(title: string) {
      const product = state.products.p;
      state.products.p = { ...product, title: { ...product.title, [language]: title } };
    },
  };
}
function optionContainer(tree: any, surface: Surface, id = 'p'): any {
  if (surface === 'detail') return tree;
  const card = elements(tree).find(node => node.type === 'Card' && node.props.key === id);
  assert.ok(card, 'Comparison should retain the requested product card.'); return card;
}
function picker(tree: any, surface: Surface, id = 'p'): Element[] {
  return elements(optionContainer(tree, surface, id)).filter(node => node.type === 'Pill');
}
function disclosure(tree: any, surface: Surface, id = 'p'): Element | undefined {
  return elements(optionContainer(tree, surface, id)).find(node =>
    node.type === 'Button' && typeof node.props.expanded === 'boolean');
}
function choose(tree: any, surface: Surface, id = 'p', offer = id + '-56') {
  const pill = picker(tree, surface, id).find(node => node.props.key === offer);
  assert.ok(pill, 'The intended option must be visible before selection.'); pill.props.onPress();
}
function hasFailure(tree: any, language: Language) {
  const message = language === 'ar' ? 'تعذّر حفظ اختيارك. حاولي مجددًا.' : 'Your choice could not be saved. Please try again.';
  return elements(tree).some(node => node.type === 'Notice' && node.props.body === message);
}
for (const surface of ['detail', 'compare'] as const) {
  for (const language of ['ar', 'en'] as const) {
    test(surface + ' keeps the picker and previous selection on save failure, then selects and closes on success: ' + language, () => {
      const h = harness(surface, language);
      assert.equal(picker(h.render(), surface).length, 0);
      disclosure(h.render(), surface)!.props.onPress();
      assert.equal(picker(h.render(), surface).length, 2);
      h.setPersistence(false); choose(h.render(), surface);
      let tree = h.render();
      assert.equal(h.selected(), 'p-54');
      assert.equal(picker(tree, surface).length, 2);
      assert.equal(disclosure(tree, surface)?.props.expanded, true);
      assert.equal(picker(tree, surface).find(node => node.props.selected)?.props.key, 'p-54');
      assert.ok(hasFailure(tree, language), 'A failed save must leave actionable feedback with the visible picker.');
      h.language(language === 'ar' ? 'en' : 'ar');
      assert.ok(hasFailure(h.render(), language === 'ar' ? 'en' : 'ar'), 'Retained failure follows the current UI language.');
      h.setPersistence(true); choose(h.render(), surface);
      tree = h.render();
      assert.equal(h.selected(), 'p-56');
      assert.equal(picker(tree, surface).length, 0);
      assert.equal(disclosure(tree, surface)?.props.expanded, false);
      assert.equal(hasFailure(tree, language === 'ar' ? 'en' : 'ar'), false);
      assert.deepEqual(h.calls, [['p', 'p-56'], ['p', 'p-56']]);
      const summary = elements(optionContainer(tree, surface)).find(node => node.type === 'Price');
      assert.equal(summary?.props.offer.id, 'p-56', 'The visible summary must use the newly selected offer.');
    });
    test(surface + ' forces a missing selection open even when only one replacement remains: ' + language, () => {
      const h = harness(surface, language);
      h.retainLastOffer(); h.missing();
      let tree = h.render();
      assert.equal(picker(tree, surface).length, 1);
      assert.equal(disclosure(tree, surface), undefined, 'A missing selection cannot be hidden behind a disclosure.');
      assert.equal(picker(tree, surface).some(node => node.props.selected), false);
      h.setPersistence(false); choose(tree, surface);
      tree = h.render();
      assert.equal(h.selected(), 'p-removed');
      assert.equal(picker(tree, surface).length, 1);
      assert.ok(hasFailure(tree, language));
      h.setPersistence(true); choose(tree, surface);
      assert.equal(h.selected(), 'p-56');
      assert.equal(picker(h.render(), surface).length, 0);
    });
  }
}
test('comparison option disclosures remain independent for two products', () => {
  const h = harness('compare', 'en');
  disclosure(h.render(), 'compare', 'p')!.props.onPress();
  assert.equal(picker(h.render(), 'compare', 'q').length, 0);
  disclosure(h.render(), 'compare', 'q')!.props.onPress();
  choose(h.render(), 'compare', 'p');
  assert.equal(picker(h.render(), 'compare', 'p').length, 0);
  assert.equal(picker(h.render(), 'compare', 'q').length, 2);
  assert.equal(h.selected('q'), 'q-54');
});
for (const language of ['ar', 'en'] as const) {
  test('Compare clears a failed choice and expanded controls when shopping data is deleted: ' + language, () => {
    const h = harness('compare', language);
    let tree = h.render();
    disclosure(tree, 'compare', 'p')!.props.onPress();
    h.setPersistence(false); choose(h.render(), 'compare');
    tree = h.render();
    assert.ok(hasFailure(tree, language));
    h.clearShoppingData();
    tree = h.render();
    assert.equal(hasFailure(tree, language), false, 'The first empty view must not expose the old failure.');
    assert.equal(elements(tree).find(node => node.props.testID === 'compare-action-notice')?.props.hasMessage, false);
    assert.ok(elements(tree).some(node => node.type === 'EmptyState'));
    h.restoreComparedProducts();
    tree = h.render();
    assert.equal(picker(tree, 'compare').length, 0, 'A later product with the same ID starts collapsed.');
    assert.equal(hasFailure(tree, language), false);
  });
}
test('Detail photo fallback opens the exact current selected URL and rejects stale closures', async () => {
  const h = harness('detail', 'en');
  function fallback(tree: any): Element {
    const gallery = elements(tree).find(node => node.type === 'ProductGallery');
    assert.ok(gallery?.props.fallbackAction); return gallery.props.fallbackAction;
  }
  const original = fallback(h.render());
  assert.equal(original.props.sourceUrl, 'https://shop.example.org/p?size=54');
  assert.equal(original.props.beforeSourceOpen(), true);
  await original.props.onPress();
  assert.deepEqual(h.opened, ['https://shop.example.org/p?size=54']);
  disclosure(h.render(), 'detail')!.props.onPress(); choose(h.render(), 'detail');
  assert.equal(original.props.beforeSourceOpen(), false);
  await original.props.onPress();
  assert.equal(h.opened.length, 1, 'An old fallback action must not open a previous option.');
  const selected = fallback(h.render());
  assert.equal(selected.props.sourceUrl, 'https://shop.example.org/p?size=56');
  h.replaceUrl('https://shop.example.org/p?size=56&source=new');
  assert.equal(selected.props.beforeSourceOpen(), false, 'Offer ID alone is not enough after a URL refresh.');
  await selected.props.onPress();
  assert.equal(h.opened.length, 1);
  const refreshed = fallback(h.render());
  assert.equal(refreshed.props.beforeSourceOpen(), true);
  await refreshed.props.onPress();
  assert.equal(h.opened.at(-1), 'https://shop.example.org/p?size=56&source=new');
  h.missing();
  assert.equal(elements(h.render()).find(node => node.type === 'ProductGallery')?.props.fallbackAction, undefined);
});

function detailShare(tree: unknown) {
  const header = elements(tree).find(node => node.type === 'PageHeader');
  const action = header?.props.action as Element | undefined;
  assert.equal(action?.props.name, 'Share2');
  return action!.props.onPress;
}

for (const language of ['ar', 'en'] as const) {
  test('Detail shares the displayed merchant option and refuses stale or removed options: ' + language, async () => {
    const h = harness('detail', language);
    const title = language === 'ar' ? 'عباية p' : 'Abaya p';
    const first = detailShare(h.render());
    await first();
    assert.deepEqual(h.shared, [[title, 'https://shop.example.org/p?size=54']]);
    disclosure(h.render(), 'detail')!.props.onPress();
    choose(h.render(), 'detail');
    await first();
    assert.equal(h.shared.length, 1, 'A stale event must not share the previous or the newly selected option.');
    const selected = detailShare(h.render());
    await selected();
    assert.deepEqual(h.shared.at(-1), [title, 'https://shop.example.org/p?size=56']);
    h.replaceUrl('https://shop.example.org/p?size=56&source=new');
    await selected();
    assert.equal(h.shared.length, 2, 'A retained event must not share an obsolete URL after a refresh.');
    const refreshed = detailShare(h.render());
    await refreshed();
    assert.deepEqual(h.shared.at(-1), [title, 'https://shop.example.org/p?size=56&source=new']);
    h.replaceTitle(title + ' 2');
    await refreshed();
    assert.equal(h.shared.length, 3, 'A retained event cannot share a title replaced by a newer observation.');
    await detailShare(h.render())();
    assert.deepEqual(h.shared.at(-1), [title + ' 2', 'https://shop.example.org/p?size=56&source=new']);
    h.missing();
    await detailShare(h.render())();
    assert.equal(h.shared.length, 4, 'A missing explicit option cannot silently fall back to the generic product URL.');
    const feedback = language === 'ar' ? 'راجعي تفاصيل القطعة والخيار قبل المشاركة.' : 'Review the item and its option before sharing.';
    assert.ok(elements(h.render()).some(node => node.type === 'Notice' && node.props.body === feedback));
  });
}

test('Detail shares the original page when only the product source is available', async () => {
  const h = harness('detail', 'en');
  h.sourceOnly();
  const share = detailShare(h.render());
  await share();
  assert.deepEqual(h.shared, [['Abaya p', 'https://shop.example.org/p']]);
  h.missing();
  await share();
  assert.equal(h.shared.length, 1, 'A retained product-only action must respect a later missing selection.');
});

test('Detail refuses an old share action after the shopping data epoch changes', async () => {
  const h = harness('detail', 'en');
  const share = detailShare(h.render());
  h.advanceDataEpoch();
  await share();
  assert.deepEqual(h.shared, []);
  await detailShare(h.render())();
  assert.deepEqual(h.shared, [['Abaya p', 'https://shop.example.org/p?size=54']]);
});


for(const surface of ['detail','compare'] as const)for(const language of ['ar','en'] as const) {
  test('public selected-option and picker labels retain explicit centimetres: '+surface+' '+language,()=>{
    const view=harness(surface,language);view.variant('p-54',{size:'M',color:'Black',lengthCm:143});
    const text=language==='ar'?'\u2067143\u00a0سم\u2069':'143 cm';
    let tree=view.render();
    assert.ok(elements(optionContainer(tree,surface)).some(node=>node.children.some(child=>typeof child==='string'&&child.includes(text))));
    const toggle=disclosure(tree,surface);assert.ok(toggle);toggle.props.onPress();tree=view.render();
    const choice=picker(tree,surface).find(node=>node.props.key==='p-54');assert.ok(choice);
    assert.equal(choice.props.label, surface === 'detail' ? 'M · ' + text + ' · Black' : 'M · Black · ' + text);
    const unknown=picker(tree,surface).find(node=>node.props.key==='p-56');assert.ok(unknown);
    assert.doesNotMatch(unknown.props.label,/cm|سم|inches|بوصة|″/,'Numeric shop size must stay a label.');
  });
}
