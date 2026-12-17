import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { POPULARITY_SOURCES, POPULARITY_WEEK_MS, parsePopularityFeed } from '../../../../packages/core/popularity.ts';

type Element = { type: unknown; props: Record<string, unknown>; children: unknown[] };
type Component = (props: Record<string, unknown>) => unknown;
type Language = 'ar' | 'en';

/**
 * Execute the actual TSX component and its event handlers with retained hook state.
 * Platform effects, network, image loading and native rendering are stubbed; this
 * proof covers notice retention/localization, not native focus or layout acceptance.
 */
function harness(componentName: 'PopularItem' | 'Popularity', firstLanguage: Language, saveSucceeds = true,
  openPage: (url: string) => Promise<boolean> = async () => false) {
  let language = firstLanguage;
  const hooks: unknown[] = [];
  let cursor = 0;
  const stateHook = (initial: unknown) => {
    const slot = cursor++;
    if (!(slot in hooks)) hooks[slot] = typeof initial === 'function' ? initial() : initial;
    return [hooks[slot], (next: unknown) => {
      hooks[slot] = typeof next === 'function' ? next(hooks[slot]) : next;
    }];
  };
  const element = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Element => ({
    type, props: props ?? {}, children,
  });
  const modules: Record<string, unknown> = {
    react: {
      __esModule: true,
      default: { createElement: element, Fragment: 'Fragment' },
      useState: stateHook,
      useRef: (value: unknown) => stateHook({ current: value })[0],
      useCallback: (value: unknown) => value,
      useMemo: (create: () => unknown) => create(),
    },
    'react-native': {
      AccessibilityInfo: { announceForAccessibility: () => {} },
      Platform: { OS: 'ios' },
      ActivityIndicator: 'ActivityIndicator', Image: 'Image', View: 'View',
      useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
    },
    'expo-router': { router: { push: () => {} }, useFocusEffect: () => {} },
    '../../../../packages/core/popularity': { POPULARITY_SOURCES, POPULARITY_WEEK_MS, parsePopularityFeed },
    '../lib/api': { getPopularity: () => { throw new Error('Network must not run in this proof'); } },
    '../lib/clock': { useClock: () => Date.parse('2026-11-19T12:00:00Z'),
      useRefreshableClock: () => [Date.parse('2026-11-19T12:00:00Z'), () => {}] },
    '../lib/actions': { openPage },
    '../lib/store': {
      useApp: () => ({ state: { language, links: [] }, theme: {}, rtl: language === 'ar',
        t: (ar: string, en: string) => language === 'ar' ? ar : en, saveLink: () => saveSucceeds }),
    },
    './ui': Object.fromEntries(['Button', 'Card', 'Icon', 'IconButton', 'Notice', 'Row', 'Txt'].map(name => [name, name])),
  };
  const source = readFileSync(new URL('../components/popularity.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source + '\nexport { PopularItem };\n', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const exported: Record<string, unknown> = {};
  runInNewContext(compiled, { exports: exported, require: (name: string) => {
    assert.ok(Object.hasOwn(modules, name), 'Unexpected dependency: ' + name);
    return modules[name];
  } });
  const Component = exported[componentName] as Component;
  assert.equal(typeof Component, 'function');
  return {
    render(nextLanguage = language) {
      language = nextLanguage; cursor = 0;
      return Component(componentName === 'PopularItem'
        ? { item: { id: 'item-1', title: 'Source product', url: 'https://seerashop.com/products/item-1' }, merchant: 'Seera', compact: false }
        : { compact: false });
    },
  };
}
function elements(tree: unknown): Element[] {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!tree || typeof tree !== 'object' || !('children' in tree)) return [];
  const node = tree as Element;
  return [node, ...node.children.flatMap(elements)];
}
function noticeBody(tree: unknown, expected: string) {
  const notices = elements(tree).filter(node => node.type === 'Notice').map(node => node.props.body);
  assert.ok(notices.includes(expected), 'Retained notice must use the active language: ' + expected);
}
async function press(tree: unknown, predicate: (node: Element) => boolean) {
  const action = elements(tree).find(predicate)?.props.onPress;
  assert.equal(typeof action, 'function');
  await (action as () => void | Promise<void>)();
}

test('product-list action notices retranslate after both language changes without repeating the action', async () => {
  const scenarios = [
    { icon: 'ExternalLink', success: false,
      ar: 'تعذّر فتح الصفحة. حاولي مجددًا.', en: 'Could not open the page. Please try again.' },
    { icon: 'Bookmark', success: true,
      ar: 'حُفظ الرابط في محفوظاتك.', en: 'The link is in your saved items.' },
    { icon: 'Bookmark', success: false,
      ar: 'تعذّر حفظ الرابط. حاولي مجددًا.', en: 'The link could not be saved. Please try again.' },
  ];
  for (const first of ['ar', 'en'] as const) {
    const second = first === 'ar' ? 'en' : 'ar';
    for (const scenario of scenarios) {
      const view = harness('PopularItem', first, scenario.success);
      await press(view.render(), node => node.type === 'Button' && node.props.icon === scenario.icon);
      noticeBody(view.render(), scenario[first]);
      noticeBody(view.render(second), scenario[second]);
      noticeBody(view.render(first), scenario[first]);
    }
  }
});

test('shop-list open failure reappears in the current language while its retained state remains', async () => {
  const copy = { ar: 'تعذّر فتح قائمة المتجر.', en: 'The store’s list could not be opened.' };
  for (const first of ['ar', 'en'] as const) {
    const second = first === 'ar' ? 'en' : 'ar';
    const view = harness('Popularity', first);
    await press(view.render(), node => node.type === 'IconButton' && node.props.sourceUrl === POPULARITY_SOURCES[0].url);
    noticeBody(view.render(), copy[first]);
    noticeBody(view.render(second), copy[second]);
    noticeBody(view.render(first), copy[first]);
  }
});

function noticeBodies(tree: unknown) {
  return elements(tree).filter(node => node.type === 'Notice').map(node => node.props.body);
}
function openAction(component: 'PopularItem' | 'Popularity', sourceIndex = 0) {
  return (node: Element) => component === 'PopularItem'
    ? node.type === 'Button' && node.props.icon === 'ExternalLink'
    : node.type === 'IconButton' && node.props.sourceUrl === POPULARITY_SOURCES[sourceIndex].url;
}
function deferredOpen() {
  let complete!: (opened: boolean) => void;
  const promise = new Promise<boolean>(resolve => { complete = resolve; });
  return { promise, complete };
}
const openFailure = {
  PopularItem: { ar: 'تعذّر فتح الصفحة. حاولي مجددًا.', en: 'Could not open the page. Please try again.' },
  Popularity: { ar: 'تعذّر فتح قائمة المتجر.', en: 'The store’s list could not be opened.' },
};

test('a new open clears obsolete errors and successful recovery stays clear in both languages', async () => {
  for (const component of ['PopularItem', 'Popularity'] as const) {
    for (const language of ['ar', 'en'] as const) {
      const retry = deferredOpen();
      let calls = 0;
      const view = harness(component, language, true, async () => ++calls === 1 ? false : retry.promise);
      await press(view.render(), openAction(component));
      noticeBody(view.render(), openFailure[component][language]);
      const pending = press(view.render(), openAction(component));
      const whileRetrying = noticeBodies(view.render());
      retry.complete(true);
      await pending;
      assert.deepEqual(whileRetrying, [], 'The old error must clear when the new attempt starts');
      assert.deepEqual(noticeBodies(view.render()), [], 'A successful retry must not retain the old error');
      const other = language === 'ar' ? 'en' : 'ar';
      assert.deepEqual(noticeBodies(view.render(other)), [], 'Changing language must not restore an obsolete error');
      assert.equal(calls, 2);
    }
  }
});

test('only the latest open attempt may set feedback when completions arrive out of order', async () => {
  for (const component of ['PopularItem', 'Popularity'] as const) {
    for (const language of ['ar', 'en'] as const) {
      for (const latestSucceeds of [true, false]) {
        const earlier = deferredOpen();
        const latest = deferredOpen();
        let calls = 0;
        const urls: string[] = [];
        const view = harness(component, language, true, async url => {
          urls.push(url);
          return ++calls === 1 ? earlier.promise : latest.promise;
        });
        const first = press(view.render(), openAction(component));
        const second = press(view.render(), openAction(component, component === 'Popularity' ? 1 : 0));
        latest.complete(latestSucceeds);
        await second;
        const afterLatest = noticeBodies(view.render());
        earlier.complete(!latestSucceeds);
        await first;
        const expected = latestSucceeds ? [] : [openFailure[component][language]];
        assert.deepEqual(afterLatest, expected, 'The latest completed action determines current feedback');
        assert.deepEqual(noticeBodies(view.render()), expected, 'An older completion cannot replace current feedback');
        if (component === 'Popularity') {
          assert.deepEqual(urls, [POPULARITY_SOURCES[0].url, POPULARITY_SOURCES[1].url],
            'The shared feedback guard must cover different shop buttons');
        }
        assert.equal(calls, 2);
      }
    }
  }
});

test('saving an item supersedes pending open feedback, including after a language change', async () => {
  for (const language of ['ar', 'en'] as const) {
    for (const saveSucceeds of [true, false]) {
      for (const earlierOpenSucceeds of [true, false]) {
        const pendingOpen = deferredOpen();
        const view = harness('PopularItem', language, saveSucceeds, async () => pendingOpen.promise);
        const pending = press(view.render(), openAction('PopularItem'));
        await press(view.render(), node => node.type === 'Button' && node.props.icon === 'Bookmark');
        const copy = saveSucceeds
          ? { ar: 'حُفظ الرابط في محفوظاتك.', en: 'The link is in your saved items.' }
          : { ar: 'تعذّر حفظ الرابط. حاولي مجددًا.', en: 'The link could not be saved. Please try again.' };
        noticeBody(view.render(), copy[language]);
        const other = language === 'ar' ? 'en' : 'ar';
        noticeBody(view.render(other), copy[other]);
        pendingOpen.complete(earlierOpenSucceeds);
        await pending;
        assert.deepEqual(noticeBodies(view.render()), [copy[other]],
          'An earlier open result must not overwrite the later save result');
      }
    }
  }
});
