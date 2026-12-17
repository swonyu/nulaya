import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { searchCopyAccessibilityLanguage, searchResultTextRuns } from './search-presentation.ts';
import type { Offer, Product } from '../../../../packages/core/index.ts';
import { resolveProductOffer } from './persistence.ts';
import { favoriteUpdateErrors } from './ui-saved-search.ts';
import { formatObservationTime } from './ui-offer-status.ts';
import { variantLengthText } from './product-detail-evidence.ts';

type Element = { type: unknown; props: Record<string, unknown>; children: unknown[] };
type Component = (props: Record<string, unknown>) => unknown;
type Language = 'ar' | 'en';
const element = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Element => ({
  type, props: props ?? {}, children,
});

/** Execute real component render/event code. Native speech, focus and layout remain separate acceptance work. */
function compileComponent(file: string, name: string, modules: Record<string, unknown>): Component {
  const compiled = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const exported: Record<string, unknown> = {};
  runInNewContext(compiled, { exports: exported, URL, require: (dependency: string) => {
    assert.ok(Object.hasOwn(modules, dependency), 'Unexpected dependency: ' + dependency);
    return modules[dependency];
  } });
  assert.equal(typeof exported[name], 'function');
  return exported[name] as Component;
}
function elements(tree: unknown): Element[] {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!tree || typeof tree !== 'object' || !('children' in tree)) return [];
  const node = tree as Element;
  return [node, ...node.children.flatMap(elements)];
}

function searchCopy(language: Language, content: string, override?: string) {
  const component = compileComponent('../components/search-copy.tsx', 'SearchCopy', {
    react: { __esModule: true, default: { createElement: element } },
    'react-native': { Platform: { OS: 'ios' } },
    '../lib/store': { useApp: () => ({ rtl: language === 'ar', state: { language } }) },
    '../lib/search-presentation': { searchCopyAccessibilityLanguage, searchResultTextRuns },
    './ui': { Txt: 'Txt' },
  });
  return component({ children: content, size: 25, accessibilityLanguage: override, accessibilityRole: 'header' });
}

test('actual merchant headings choose the content voice and retain header semantics and Arabic leading', () => {
  for (const ui of ['ar', 'en'] as const) {
    const node = elements(searchCopy(ui, 'عباية تجريبية بنية - MWT5284'))[0];
    assert.equal(node.props.accessibilityLanguage, 'ar-SA');
    assert.equal(node.props.accessibilityRole, 'header');
    assert.equal((node.props.style as { lineHeight: number }[])[0].lineHeight, 41);
    const english = elements(searchCopy(ui, 'Black embroidered abaya'))[0];
    assert.equal(english.props.accessibilityLanguage, 'en');
  }
});

test('explicit speech language wins for the whole heading and isolated inline runs', () => {
  const content = 'عباية طويلة. Soft fabric. تعليمات العناية';
  const nodes = elements(searchCopy('ar', content, 'en-GB'));
  assert.ok(nodes.length > 1, 'Exercise an actual isolated Latin text run.');
  for (const node of nodes) assert.equal(node.props.accessibilityLanguage, 'en-GB');
  const automatic = elements(searchCopy('ar', content));
  const latinRun = automatic.find(node => node.children.some(child => typeof child === 'string' && child.includes('Soft fabric.')));
  assert.equal(latinRun?.props.accessibilityLanguage, 'en');
});

function productCard(firstLanguage: Language, platform: 'ios' | 'web') {
  let language = firstLanguage;
  let succeeds = false;
  let favoriteResult: 'updated' | keyof typeof favoriteUpdateErrors = 'updated';
  let favoriteIds = ['saved-1'];
  const announcements: string[] = [];
  const calls: unknown[][] = [];
  const hooks: unknown[] = [];
  let cursor = 0;
  const stateHook = (initial: unknown) => {
    const slot = cursor++;
    if (!(slot in hooks)) hooks[slot] = initial;
    return [hooks[slot], (value: unknown) => { hooks[slot] = value; }];
  };
  const offer: Offer = {
    id: 'offer-54', productId: 'saved-1',
    merchant: { id: 'shop.example.org', name: { ar: 'متجر', en: 'Shop' }, websiteUrl: 'https://shop.example.org/' },
    url: 'https://shop.example.org/item?size=54', identity: { merchantSku: 'item-54' }, variant: { size: '54' },
    price: { amountHalalas: 10000, currency: 'SAR', vat: 'included' },
    shipping: { amountHalalas: 0, destination: 'Riyadh' }, availability: 'in-stock',
    observedAt: '2026-11-20T00:00:00Z', verification: 'merchant-page',
  };
  const product: Product = {
    id: 'saved-1', title: { ar: 'قطعة محفوظة', en: 'Saved item' }, sourceUrl: 'https://shop.example.org/item',
    offers: [offer], observedAt: offer.observedAt,
  };
  let selectedOfferId = offer.id;
  const component = compileComponent('../components/product.tsx', 'ProductCard', {
    react: { __esModule: true, default: { createElement: element }, useState: stateHook },
    'react-native': {
      AccessibilityInfo: { announceForAccessibility: (message: string) => announcements.push(message) },
      Platform: { OS: platform }, Image: 'Image', Pressable: 'Pressable', View: 'View',
    },
    'expo-router': { router: { push: () => {} } },
    '../lib/store': {
      useApp: () => ({
        state: { language, selectedOfferIds: { [product.id]: selectedOfferId }, compareIds: [], favoriteIds, city: 'Riyadh' },
        theme: {}, t: (ar: string, en: string) => language === 'ar' ? ar : en,
        setCompared: (...args: unknown[]) => { calls.push(args); return succeeds; },
        setFavorite: (id: string, included: boolean) => { calls.push([id, included]); return favoriteResult; },
      }),
      resolveProductOffer,
    },
    '../lib/ui-saved-search': { favoriteUpdateErrors },
    '../lib/clock': { useClock: () => Date.parse('2026-11-20T00:00:00Z') },
    '../lib/ui-offer-status': { offerSummaryText: () => 'Known offer', offerObservationState: () => 'recent', formatObservationTime },
    '../lib/domain': { calculateTotal: () => ({ totalHalalas: null }), formatSar: () => '', sanitizeUrl: (value: string) => value },
    '../lib/use-sar-price': { useSarPrice: () => ({ amountText: 'SAR 100', originalAmountText: '', conversionNote: '' }) },
    '../lib/money-text': { moneyTextForSpeech: (value: string) => value },
    '../lib/product-detail-evidence': { variantLengthText },
    './ui': Object.fromEntries(['Card', 'Row', 'Txt', 'Icon', 'IconButton', 'Button'].map(name => [name, name])),
    './search-copy': { SearchCopy: 'SearchCopy' },
    './action-notice-region': { ActionNoticeRegion: 'ActionNoticeRegion' },
  });
  return {
    announcements, calls, product, offer,
    setFavoriteResponse(result: typeof favoriteResult, saved: boolean) { favoriteResult = result; favoriteIds = saved ? ['saved-1'] : []; },
    selectOffer(id: string) { selectedOfferId = id; },
    render(nextLanguage = language) { language = nextLanguage; cursor = 0; return component({ product }); },
    allowNextAttempt() { succeeds = true; },
  };
}
function compare(tree: unknown) {
  const action = elements(tree).find(node => node.type === 'Button' && node.props.icon === 'Scale')?.props.onPress;
  assert.equal(typeof action, 'function');
  (action as () => void)();
}
const failures = {
  ar: 'تعذّر تحديث المقارنة. راجعي الخيار، واختاري أربع قطع كحد أقصى.',
  en: 'Comparison could not be updated. Check the option and keep at most four items.',
};

for (const language of ['ar', 'en'] as const) {
  test('Saved heart keeps its intended direction and explains a rejected action: ' + language, () => {
    const card = productCard(language, 'ios');
    for (const [result, saved] of [['full', false], ['unavailable', true], ['updated', true]] as const) {
      card.setFavoriteResponse(result, saved);
      const heart = elements(card.render()).find(node => node.type === 'IconButton' && node.props.name === 'Heart');
      assert.ok(heart);
      (heart.props.onPress as () => void)();
      assert.deepEqual(card.calls.at(-1), ['saved-1', !saved]);
      const region = elements(card.render()).some(node => node.type === 'ActionNoticeRegion');
      assert.equal(region, result !== 'updated');
      if (result !== 'updated') assert.equal(card.announcements.at(-1), favoriteUpdateErrors[result][language]);
    }
    assert.equal(card.announcements.length, 2);
  });

  test('Saved Compare explains each iOS rejection, then clears after success: ' + language, () => {
    const card = productCard(language, 'ios');
    assert.equal(elements(card.render()).some(node => node.type === 'ActionNoticeRegion'), false);
    compare(card.render());
    assert.deepEqual(card.announcements, [failures[language]]);
    assert.ok(elements(card.render()).some(node => node.children.includes(failures[language])));
    compare(card.render());
    assert.deepEqual(card.announcements, [failures[language], failures[language]]);
    assert.deepEqual(card.calls, [['saved-1', true, 'offer-54'], ['saved-1', true, 'offer-54']]);
    card.allowNextAttempt();
    compare(card.render());
    assert.equal(card.announcements.length, 2, 'Success must not announce a rejection.');
    assert.equal(elements(card.render()).some(node => node.type === 'ActionNoticeRegion'), false);
  });
}

test('retained failure retranslates without repeating the action or native announcement', () => {
  const card = productCard('en', 'ios');
  compare(card.render());
  assert.ok(elements(card.render('ar')).some(node => node.children.includes(failures.ar)));
  assert.equal(card.calls.length, 1);
  assert.equal(card.announcements.length, 1);
});

test('web keeps a persistent action-notice region and does not duplicate iOS speech', () => {
  const card = productCard('en', 'web');
  const before = elements(card.render()).find(node => node.type === 'ActionNoticeRegion');
  assert.equal(before?.props.hasMessage, false);
  compare(card.render());
  const after = elements(card.render()).find(node => node.type === 'ActionNoticeRegion');
  assert.equal(after?.props.hasMessage, true);
  assert.equal(after?.props.testID, 'saved-compare-notice-saved-1');
  assert.deepEqual(card.announcements, []);
});

function savedCardSummary(tree: unknown) {
  const node = elements(tree).find(item => item.type === 'Pressable' && item.props.accessibilityRole === 'button');
  assert.ok(node);
  assert.equal(typeof node.props.accessibilityLabel, 'string');
  return { label: node.props.accessibilityLabel as string, language: node.props.accessibilityLanguage };
}

for (const language of ['ar', 'en'] as const) {
  test('saved card names the selected merchant and option without treating a numeric size as inches: ' + language, () => {
    const card = productCard(language, 'ios');
    const selected: Offer = {
      ...card.offer, id: 'offer-60',
      merchant: { ...card.offer.merchant, name: { ar: 'متجر الخيار المختار', en: 'Selected option shop' } },
      variant: { size: '60', color: 'بنفسجي فاتح' },
    };
    card.product.offers.push(selected);
    card.selectOffer(selected.id);
    const summary = savedCardSummary(card.render());
    assert.ok(summary.label.includes(selected.merchant.name[language]));
    assert.ok(summary.label.includes(language === 'ar' ? 'المقاس كما عرضه المتجر: 60' : 'Shop’s size label: 60'));
    assert.ok(summary.label.includes(language === 'ar' ? 'اللون: بنفسجي فاتح' : 'Colour: بنفسجي فاتح'));
    assert.doesNotMatch(summary.label, /54|inches|بوصة/);
    assert.ok(summary.label.includes('Known offer'), 'The existing price and evidence summary must remain.');
    assert.ok(summary.label.includes(formatObservationTime(selected.observedAt, language)!), 'The selected option date must be available in the grouped accessibility label.');
    assert.equal(summary.language, language === 'ar' ? 'ar-SA' : 'en');
    const other = language === 'ar' ? 'en' : 'ar';
    const switched = savedCardSummary(card.render(other));
    assert.ok(switched.label.includes(selected.merchant.name[other]));
    assert.equal(switched.language, other === 'ar' ? 'ar-SA' : 'en');
  });

  test('saved card speaks explicitly supplied length units and omits undeclared measurements: ' + language, () => {
    const card = productCard(language, 'ios');
    card.offer.variant = { size: 'M', color: 'Black', lengthInches: 56 };
    const summary = savedCardSummary(card.render()).label;
    assert.ok(summary.includes(language === 'ar' ? 'المقاس كما عرضه المتجر: M' : 'Shop’s size label: M'));
    assert.ok(summary.includes(language === 'ar' ? 'طول القطعة: 56 بوصة' : 'Garment length: 56 inches'));
    assert.ok(summary.includes(language === 'ar' ? 'اللون: Black' : 'Colour: Black'));
    card.offer.variant = { size: 'M', color: 'Black', lengthCm: 143 };
    const centimetres = savedCardSummary(card.render()).label;
    assert.ok(centimetres.includes(language === 'ar' ? 'طول القطعة: 143 سم' : 'Garment length: 143 centimeters'));
    assert.doesNotMatch(centimetres, /inches|بوصة/);
    assert.doesNotMatch(centimetres, /[\u2066-\u2069]/, 'Speech stays free of display isolation controls.');
    const visible = elements(card.render()).flatMap(node =>
      node.children.filter(child => typeof child === 'string')).join(' ');
    assert.ok(visible.includes(language === 'ar' ? '\u2067143\u00a0سم\u2069' : '143 cm'));
    card.offer.variant = {};
    const unknown = savedCardSummary(card.render()).label;
    assert.ok(unknown.includes(card.offer.merchant.name[language]));
    assert.doesNotMatch(unknown, /Shop’s size label|المقاس كما عرضه المتجر|Garment length|طول القطعة|Colour:|اللون:/);
  });

  test('missing selected offer names the source without borrowing another option: ' + language, () => {
    const card = productCard(language, 'ios');
    card.selectOffer('removed-offer');
    const summary = savedCardSummary(card.render()).label;
    assert.ok(summary.includes('shop.example.org'));
    assert.ok(summary.includes(language === 'ar' ? 'خيارك السابق غير موجود' : 'Your previous option is missing'));
    assert.doesNotMatch(summary, /54|Shop’s size label|المقاس كما عرضه المتجر|Garment length|طول القطعة/);
  });
}
