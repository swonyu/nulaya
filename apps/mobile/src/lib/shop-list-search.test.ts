import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { emptyPopularityFeed, parsePopularityFeed, POPULARITY_MAX_ITEMS, POPULARITY_SOURCES, POPULARITY_WEEK_MS,
  type PopularityFeed } from '../../../../packages/core/popularity.ts';
import { searchShopLists } from '../../../../packages/core/shop-list-search.ts';
import { savedLinkRemovalFailure } from './ui-saved-search.ts';

const NOW = Date.parse('2026-11-21T13:00:00.000Z');
const initial = parsePopularityFeed(JSON.parse(readFileSync(
  new URL('../../../../hosting/cloudflare-workers/test/fixtures/popularity-synthetic.json', import.meta.url), 'utf8',
)), NOW);
type Node = { type: unknown; props: Record<string, unknown>; children: unknown[] };
type Slot = { value?: unknown; dependencies?: unknown[]; cleanup?: () => void };
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** Runs actual component handlers with stable hook dependencies; no native/layout claim. */
function view(language: 'ar' | 'en', cached: PopularityFeed | null, query = 'linen abaya',
  options: { hasPreferences?: boolean; socialScope?: 'instagram' | 'x'; now?: number;
    links?: {id: string; url: string}[]; removeSucceeds?: () => boolean } = {}) {
  let cursor = 0, focused = true, dirty = false, tree: Node;
  let sampled = options.now ?? NOW, wall = sampled;
  const refreshSample = () => { if (sampled !== wall) { sampled = wall; dirty = true; } };
  const slots: Slot[] = [], effects: (() => void)[] = [];
  const requests: { signal: AbortSignal; args: unknown[]; result: ReturnType<typeof deferred<PopularityFeed>> }[] = [];
  const opens: { url: string; result: ReturnType<typeof deferred<boolean>> }[] = [];
  const saved: unknown[] = [], announcements: string[] = [];
  let links = options.links ?? [];
  const equal = (left?: unknown[], right?: unknown[]) => !!left && !!right &&
    left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
  const state = (initial: unknown) => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
    return [slots[index].value, (value: unknown) => {
      const next = typeof value === 'function' ? value(slots[index].value) : value;
      if (!Object.is(next, slots[index].value)) { slots[index].value = next; dirty = true; }
    }];
  };
  const memo = (create: () => unknown, dependencies: unknown[]) => {
    const index = cursor++;
    if (!(index in slots) || !equal(slots[index].dependencies, dependencies))
      slots[index] = { value: create(), dependencies };
    return slots[index].value;
  };
  const modules: Record<string, unknown> = {
    react: { __esModule: true, default: { createElement: (type: unknown, props: unknown, ...children: unknown[]) =>
      ({ type, props: props ?? {}, children }), Fragment: 'Fragment' },
    useState: state, useRef: (value: unknown) => memo(() => ({ current: value }), []),
    useCallback: (callback: unknown, dependencies: unknown[]) => memo(() => callback, dependencies), useMemo: memo },
    'react-native': { View: 'View', ActivityIndicator: 'ActivityIndicator', Platform: { OS: 'ios' },
      Keyboard: { dismiss() {} }, AccessibilityInfo: { announceForAccessibility: (message: string) => announcements.push(message) } },
    'expo-router': { useFocusEffect: (callback: () => (() => void) | void) => {
      const index = cursor++;
      if (!(index in slots)) slots[index] = {};
      if (slots[index].value !== callback) {
        const previous = slots[index].cleanup; slots[index].value = callback;
        effects.push(() => { previous?.(); if (focused) slots[index].cleanup = callback() || undefined; });
      }
    } },
    '../../../../packages/core/popularity': { parsePopularityFeed, POPULARITY_MAX_ITEMS, POPULARITY_SOURCES },
    '../../../../packages/core/shop-list-search': { searchShopLists },
    '../lib/api': { getLoadedPopularity: () => cached, getPopularity: (...args: unknown[]) => {
      const request = { signal: args[0] as AbortSignal, args, result: deferred<PopularityFeed>() };
      requests.push(request); return request.result.promise;
    } },
    '../lib/clock': { useClock: () => sampled, useRefreshableClock: () => [sampled, refreshSample] },
    '../lib/actions': { openPage: (url: string) => {
      const open = { url, result: deferred<boolean>() }; opens.push(open); return open.result.promise;
    } },
    '../lib/store': { useApp: () => ({ state: { language, links }, theme: { brand: '#734a61' },
      rtl: language === 'ar', t: (ar: string, en: string) => language === 'ar' ? ar : en,
      saveLink: (value: unknown) => { saved.push(value); return true; }, removeLink(id: string) {
        if (options.removeSucceeds && !options.removeSucceeds()) return false;
        links = links.filter(link => link.id !== id);
        return true;
      } }) },
    '../lib/ui-saved-search': { savedLinkRemovalFailure },
    './sort-filter': { SortFilterControl: 'SortFilterControl', SortFilterSheet: 'SortFilterSheet', SortFilterTile: 'SortFilterTile' },
    './search-copy': { SearchCopy: 'SearchCopy' },
    './ui': Object.fromEntries(['Button', 'Card', 'EmptyState', 'Field', 'IconButton', 'Notice',
      'PageHeader', 'Row', 'Screen', 'Txt'].map(name => [name, name])),
  };
  const source = readFileSync(new URL('../components/shop-list-search.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React,
  } }).outputText;
  const exported: Record<string, (props: unknown) => Node> = {};
  runInNewContext(code, { exports: exported, AbortController, Date,
    require: (name: string) => { assert.ok(name in modules, name); return modules[name]; } });
  const render = () => {
    for (let round = 0; round < 12; round++) {
      dirty = false; cursor = 0;
      tree = exported.ShopListSearch({ query, onQueryChange: (value: string) => { query = value; dirty = true; },
        onBack: () => {}, hasPreferences: !!options.hasPreferences, socialScope: options.socialScope ?? null });
      for (const effect of effects.splice(0)) effect();
      if (!dirty) return tree;
    }
    throw new Error('Component did not settle');
  };
  return {
    render, requests, opens, saved, announcements,
    advanceWall(time: number) { wall = time; },
    tick(time: number) { wall = time; refreshSample(); return render(); },
    async flush() { for (let index = 0; index < 5; index++) await Promise.resolve(); return render(); },
    leave() { focused = false; for (const slot of slots) { slot.cleanup?.(); slot.cleanup = undefined; } },
  };
}
function nodes(tree: unknown): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object' || !('children' in tree)) return [];
  const node = tree as Node;
  return [node, ...node.children.flatMap(nodes)];
}
const text = (tree: unknown) => JSON.stringify(tree);
const results = (tree: unknown) => nodes(tree).filter(node =>
  node.type === 'Card' && String(node.props.testID ?? '').startsWith('shop-list-result-'));
const field = (tree: unknown) => nodes(tree).find(node => node.type === 'Field')!;
const press = (node: Node) => (node.props.onPress as () => void)();
const change = (tree: unknown, value: string) => (field(tree).props.onChangeText as (query: string) => void)(value);
const byId = (tree: unknown, id: string) => nodes(tree).find(node => node.props.testID === id)!;

test('loaded lists filter locally in both languages while preserving the exact saved/opened listing', async () => {
  for (const language of ['ar', 'en'] as const) {
    const h = view(language, initial, language === 'ar' ? 'عباية كتان' : 'linen abaya');
    let tree = h.render();
    assert.equal(h.requests.length, 0);
    assert.equal(results(tree).length, 2);
    assert.ok(text(tree).includes(language === 'ar' ? 'ليست ترتيبًا لمبيعات السعودية' : 'not Saudi-wide sales rankings'));
    assert.ok(!nodes(tree).some(node => node.type === 'Image'));
    change(tree, language === 'ar' ? 'S٦٣٨' : 'S638'); tree = h.render();
    const item = initial.sources[0].items.find(row => row.title.startsWith('S638 '))!;
    assert.equal(results(tree).length, 1); assert.ok(text(tree).includes(item.title));
    assert.match(text(tree), /2026|٢٠٢٦/);
    press(nodes(results(tree)[0]).find(node => node.type === 'IconButton')!);
    press(byId(tree, 'shop-list-open-' + item.id));
    assert.deepEqual(JSON.parse(JSON.stringify(h.saved)), [{ id: item.id, title: item.title, url: item.url }]);
    assert.deepEqual(h.opens.map(open => open.url), [item.url]); h.opens[0].result.resolve(true);
    await h.flush();
    change(tree, 'does not exist'); tree = h.render();
    assert.equal(results(tree).length, 0);
    assert.ok(text(tree).includes(language === 'ar' ? 'لا يوجد تطابق في هذه القوائم' : 'No match in these shop lists'));
    change(tree, ''); assert.equal(results(h.render()).length, 11);
    assert.equal(h.requests.length, 0, 'typing, clearing, saving and opening do not load the feed');
    h.leave();
  }
});

test('a cold request receives only a cancellation signal and uses the latest edited words', async () => {
  const h = view('en', null);
  let tree = h.render(); assert.equal(h.requests.length, 1);
  assert.ok(text(tree).includes('Loading shop lists'));
  assert.equal(h.requests[0].args.length, 1);
  assert.ok(h.requests[0].signal instanceof AbortSignal);
  change(tree, 'S٦٣٨'); tree = h.render(); assert.equal(h.requests.length, 1);
  h.requests[0].result.resolve(initial); tree = await h.flush();
  assert.equal(results(tree).length, 1); assert.ok(text(tree).includes('S638 عباية'));
  assert.equal(h.requests.length, 1);
  h.leave(); assert.equal(h.requests[0].signal.aborted, true);
});

test('superseded reloads and route exit cannot apply late successes or failures', async () => {
  const h = view('en', initial, 'S638');
  const original = h.render(), reload = byId(original, 'shop-list-refresh');
  press(reload); press(reload); h.render();
  assert.equal(h.requests.length, 2); assert.equal(h.requests[0].signal.aborted, true);
  h.requests[1].result.resolve(emptyPopularityFeed()); let tree = await h.flush();
  assert.equal(results(tree).length, 0); assert.ok(text(tree).includes('No shop lists are available'));
  h.requests[0].result.resolve(initial); tree = await h.flush();
  assert.equal(results(tree).length, 0, 'an older reply cannot revive an emptied list');
  const pending = view('en', null); pending.render(); pending.leave();
  assert.equal(pending.requests[0].signal.aborted, true);
  pending.requests[0].result.reject(new Error('late failure'));
  await pending.flush();
  assert.equal(pending.requests.length, 1);
});

test('failed refresh removes old rows and retry can recover or report an empty list honestly', async () => {
  const h = view('en', initial, 'S638');
  press(byId(h.render(), 'shop-list-refresh')); h.render();
  h.requests[0].result.reject(new Error('unavailable'));
  let tree = await h.flush();
  assert.equal(results(tree).length, 0); assert.ok(text(tree).includes('Shop lists could not be loaded'));
  assert.ok(text(tree).includes('does not mean the shops have no abayas'));
  press(nodes(tree).find(node => node.type === 'EmptyState')!); h.render();
  assert.equal(h.requests.length, 2);
  h.requests[1].result.resolve(initial); tree = await h.flush();
  assert.equal(results(tree).length, 1); assert.ok(!text(tree).includes('Shop lists could not be loaded'));
  h.leave();
});

test('stale lists retain original dates and unsupported filters/social scope are explained before rows', () => {
  for (const language of ['ar', 'en'] as const) {
    const h = view(language, initial, 'S638', {
      hasPreferences: true, socialScope: 'instagram', now: Date.parse('2026-11-29T13:00:00.000Z'),
    });
    const tree = h.render(), all = nodes(tree);
    const scope = all.findIndex(node => node.type === 'Notice' &&
      String(node.props.body).includes(language === 'ar' ? 'لا تُطبّق هنا' : 'not applied here'));
    const firstResult = all.findIndex(node => String(node.props.testID ?? '').startsWith('shop-list-result-'));
    assert.ok(scope >= 0 && scope < firstResult);
    assert.ok(text(tree).includes(language === 'ar' ? 'قائمة سابقة' : 'Previous list'));
    assert.ok(text(tree).includes(language === 'ar' ? 'لم تُحدّث الآن' : 'were not refreshed now'));
    assert.equal(h.requests.length, 0); h.leave();
  }
  const mixed = structuredClone(initial);
  mixed.sources[1] = { id: 'aya', status: 'stale',
    checkedAt: '2026-11-10T08:00:00.000Z', lastAttemptAt: '2026-11-10T08:00:00.000Z',
    items: [{ id: 'popular-aya-' + 'c'.repeat(24), title: 'MWT5284 linen abaya',
      url: 'https://www.aya.app/products/mwt5284' }] };
  const h = view('en', parsePopularityFeed(mixed, NOW), 'S638');
  const tree = h.render();
  assert.equal(results(tree).length, 1);
  assert.ok(!text(tree).includes('Some lists are older'),
    'an unmatched stale shop must not label current matching rows as stale');
  h.leave();
});

test('changing the query invalidates an earlier merchant-open failure notice', async () => {
  const h = view('en', initial, 'S638');
  let tree = h.render();
  const item = initial.sources[0].items.find(row => row.title.startsWith('S638 '))!;
  press(byId(tree, 'shop-list-open-' + item.id));
  change(tree, 'S798'); tree = h.render();
  h.opens[0].result.resolve(false); tree = await h.flush();
  assert.ok(!text(tree).includes('The shop could not be opened'),
    'a failure for the previous result must not overwrite the new query state');
  h.leave();
});


test('named-shop choices stay local, keep the words and apply only on confirmation in both languages', () => {
  const mixed = structuredClone(initial);
  mixed.sources[1] = { id: 'aya', status: 'current',
    checkedAt: '2026-11-20T08:00:00.000Z', lastAttemptAt: '2026-11-20T08:00:00.000Z',
    items: [{ id: 'popular-aya-' + 'd'.repeat(24), title: 'MWT5284 linen abaya',
      url: 'https://www.aya.app/products/mwt5284' }] };
  for (const language of ['ar', 'en'] as const) {
    const words = language === 'ar' ? 'عباية كتان' : 'linen abaya';
    const h = view(language, parsePopularityFeed(mixed, NOW), words);
    let tree = h.render(); assert.equal(results(tree).length, 3);
    assert.equal(nodes(tree).some(node => node.type === 'SortFilterTile'), false);
    press(byId(tree, 'shop-list-sort-filter')); tree = h.render();
    press(byId(tree, 'shop-list-filter-aya')); tree = h.render();
    assert.equal(byId(tree, 'shop-list-filter-aya').props.selected, true);
    assert.equal(results(tree).length, 3, 'Draft choice does not filter the list.');
    let sheet = nodes(tree).find(node => node.type === 'SortFilterSheet')!;
    (sheet.props.onClose as () => void)(); tree = h.render();
    assert.equal(results(tree).length, 3, 'Closing discards the draft.');
    press(byId(tree, 'shop-list-sort-filter')); tree = h.render();
    assert.equal(byId(tree, 'shop-list-filter-all').props.selected, true);
    press(byId(tree, 'shop-list-filter-aya')); tree = h.render();
    sheet = nodes(tree).find(node => node.type === 'SortFilterSheet')!;
    (sheet.props.onApply as () => void)(); tree = h.render();
    assert.equal(results(tree).length, 1);
    assert.equal(results(tree)[0].props.testID, 'shop-list-result-popular-aya-' + 'd'.repeat(24));
    assert.equal(field(tree).props.value, words);
    assert.equal(byId(tree, 'shop-list-sort-filter').props.activeCount, 1);
    assert.equal(nodes(tree).some(node => node.type === 'SortFilterTile'), false);
    assert.equal(h.requests.length, 0); assert.equal(h.opens.length, 0); assert.equal(h.saved.length, 0);
    h.leave();
  }
});

test('an unavailable shop is honest and Browse all clears the shop filter as well as words', () => {
  const h = view('en', initial, 'linen abaya');
  let tree = h.render(); press(byId(tree, 'shop-list-sort-filter')); tree = h.render();
  assert.equal(byId(tree, 'shop-list-filter-aya').props.detail, 'List currently unavailable');
  press(byId(tree, 'shop-list-filter-aya')); tree = h.render();
  (nodes(tree).find(node => node.type === 'SortFilterSheet')!.props.onApply as () => void)();
  tree = h.render(); assert.equal(results(tree).length, 0);
  const empty = nodes(tree).find(node => node.type === 'EmptyState' && node.props.action === 'Browse all listed items')!;
  assert.ok(empty); press(empty); tree = h.render();
  assert.equal(results(tree).length, 11); assert.equal(field(tree).props.value, '');
  assert.equal(byId(tree, 'shop-list-sort-filter').props.activeCount, 0);
  assert.equal(h.requests.length, 0); h.leave();
});

test('applying a shop filter invalidates a pending open notice without changing network requests', async () => {
  const h = view('en', initial, 'S638');
  let tree = h.render();
  const item = initial.sources[0].items.find(row => row.title.startsWith('S638 '))!;
  press(byId(tree, 'shop-list-open-' + item.id));
  press(byId(tree, 'shop-list-sort-filter')); tree = h.render();
  press(byId(tree, 'shop-list-filter-aya')); tree = h.render();
  (nodes(tree).find(node => node.type === 'SortFilterSheet')!.props.onApply as () => void)();
  h.opens[0].result.resolve(false); tree = await h.flush();
  assert.equal(results(tree).length, 0);
  assert.ok(!text(tree).includes('The shop could not be opened'));
  assert.equal(h.requests.length, 0); h.leave();
});


test('shop-list coverage uses localized singular, dual and plural counts and preserves unavailable labels', () => {
  for (const count of [1, 2, 3, 10, 11]) {
    const feed = structuredClone(initial);
    feed.sources[0].items = feed.sources[0].items.slice(0, count);
    for (const stale of [false, true]) {
      if (stale) feed.sources[0].status = 'stale';
      const parsed = parsePopularityFeed(feed, NOW);
      for (const language of ['en', 'ar'] as const) {
        const h = view(language, parsed, '');
        const labels = nodes(h.render()).filter(node => node.type === 'Txt').map(node => node.children.join(''));
        const shop = labels.find(label => label.startsWith(language === 'en' ? 'Seera · ' : 'سيرة · '));
        const prefix = language === 'en'
          ? `Seera · ${count} ${count === 1 ? 'item' : 'items'} · ${stale ? 'Previous list: ' : 'Checked: '}`
          : `سيرة · ${count === 1 ? 'قطعة واحدة' : count === 2 ? 'قطعتان' : count <= 10 ? `${new Intl.NumberFormat('ar-SA').format(count)} قطع` : `${new Intl.NumberFormat('ar-SA').format(count)} قطعة`} · ${stale ? 'قائمة سابقة: ' : 'تم التحقق: '}`;
        assert.ok(shop?.startsWith(prefix), `Expected ${prefix}; got ${shop}`);
        assert.ok(labels.includes(language === 'en' ? 'Aya · List unavailable' : 'ايا · القائمة غير متاحة'));
        assert.equal(h.requests.length, 0);
        h.leave();
      }
    }
  }
});


for (const language of ['ar', 'en'] as const) {
  test('A rejected shop-list removal keeps the saved link until a successful retry: ' + language, () => {
    const item = initial.sources[0].items.find(row => row.title.startsWith('S638 '))!;
    let removeAttempts = 0;
    const h = view(language, initial, 'S638', {links: [{id: 'saved-item', url: item.url}],
      removeSucceeds: () => ++removeAttempts > 1});
    const button = () => byId(h.render(), 'shop-list-save-' + item.id);
    assert.equal(button().props.selected, true);
    press(button());
    assert.equal(button().props.selected, true);
    assert.ok(text(h.render()).includes(savedLinkRemovalFailure[language]));
    press(button());
    assert.equal(button().props.selected, false);
    assert.ok(!text(h.render()).includes(savedLinkRemovalFailure[language]));
    assert.equal(removeAttempts, 2);
    assert.equal(h.requests.length, 0);
  });

  test('refresh invalidates an earlier shop-open failure and clears obsolete notices: ' + language, async () => {
    const h = view(language, initial, 'S638');
    const item = initial.sources[0].items.find(row => row.title.startsWith('S638 '))!;
    const failure = language === 'ar' ? 'تعذّر فتح المتجر' : 'The shop could not be opened';
    press(byId(h.render(), 'shop-list-open-' + item.id));
    h.opens[0].result.resolve(false);
    let tree = await h.flush(); assert.ok(text(tree).includes(failure));
    press(byId(tree, 'shop-list-open-' + item.id));
    press(byId(h.render(), 'shop-list-refresh'));
    assert.equal(h.requests.length, 1);
    h.requests[0].result.resolve(emptyPopularityFeed());
    tree = await h.flush(); assert.equal(results(tree).length, 0);
    h.opens[1].result.resolve(false); tree = await h.flush();
    assert.ok(!text(tree).includes(failure), 'Failure from a pre-refresh listing must not override the latest list state.');
    assert.ok(text(tree).includes(language === 'ar' ? 'لا توجد قوائم متاحة الآن' : 'No shop lists are available right now'));
    h.leave();
  });

  test('equal-title local listings identify the shop and save the exact matching URL: ' + language, () => {
    const feed = structuredClone(initial);
    const first = feed.sources[0].items[0];
    const second = { id: 'popular-aya-' + 'e'.repeat(24), title: first.title, url: 'https://www.aya.app/products/equal-title' };
    feed.sources[0].items = [first];
    feed.sources[1] = { id: 'aya', status: 'current', checkedAt: '2026-11-20T08:00:00.000Z',
      lastAttemptAt: '2026-11-20T08:00:00.000Z', items: [second] };
    const h = view(language, parsePopularityFeed(feed, NOW), '');
    const tree = h.render(); assert.equal(results(tree).length, 2);
    const one = byId(tree, 'shop-list-save-' + first.id), two = byId(tree, 'shop-list-save-' + second.id);
    const label1 = String(one.props.accessibilityLabel), label2 = String(two.props.accessibilityLabel);
    assert.ok(label1.includes(first.title) && label1.includes(language === 'ar' ? 'سيرة' : 'Seera'));
    assert.ok(label2.includes(second.title) && label2.includes(language === 'ar' ? 'ايا' : 'Aya'));
    assert.notEqual(label1, label2);
    press(two);
    assert.deepEqual(JSON.parse(JSON.stringify(h.saved)), [{ id: second.id, title: second.title, url: second.url }]);
    assert.equal(h.requests.length, 0); h.leave();
  });
}

for (const language of ['ar', 'en'] as const) {
  test('Unavailable selected shop is distinct from a genuine no-match and recovers on refresh: ' + language, async () => {
    const words = language === 'ar' ? 'عباية كتان' : 'linen abaya';
    const h = view(language, initial, words);
    let tree = h.render();
    press(byId(tree, 'shop-list-sort-filter')); tree = h.render();
    press(byId(tree, 'shop-list-filter-aya')); tree = h.render();
    (nodes(tree).find(node => node.type === 'SortFilterSheet')!.props.onApply as () => void)();
    tree = h.render();
    const unavailable = language === 'ar' ? 'قائمة ايا غير متاحة حاليًا' : 'The Aya list is currently unavailable';
    const noMatch = language === 'ar' ? 'لا يوجد تطابق في هذه القوائم' : 'No match in these shop lists';
    const empty = () => nodes(tree).find(node => node.type === 'EmptyState' && node.props.action ===
      (language === 'ar' ? 'عرض كل القطع في القوائم' : 'Browse all listed items'))!;
    assert.equal(empty().props.title, unavailable);
    assert.ok(!String(empty().props.body).includes(language === 'ar' ? 'جرّبي اسم القماش' : 'Try a fabric'));
    assert.equal(h.announcements.at(-1), unavailable);
    assert.equal(field(tree).props.value, words);
    assert.equal(results(tree).length, 0);
    assert.equal(h.requests.length, 0);
    press(byId(tree, 'shop-list-refresh')); tree = h.render();
    assert.equal(h.requests.length, 1);
    const mixed = structuredClone(initial);
    mixed.sources[1] = { id: 'aya', status: 'current',
      checkedAt: '2026-11-20T08:00:00.000Z', lastAttemptAt: '2026-11-20T08:00:00.000Z',
      items: [{ id: 'popular-aya-' + 'f'.repeat(24), title: 'MWT5284 black crepe abaya',
        url: 'https://www.aya.app/products/mwt5284' }] };
    h.requests[0].result.resolve(parsePopularityFeed(mixed, NOW)); tree = await h.flush();
    assert.equal(empty().props.title, noMatch);
    assert.equal(h.announcements.at(-1), noMatch);
    assert.equal(field(tree).props.value, words);
    assert.equal(byId(tree, 'shop-list-sort-filter').props.activeCount, 1);
    change(tree, 'MWT5284'); tree = h.render();
    assert.equal(results(tree).length, 1);
    assert.equal(h.requests.length, 1);
    assert.equal(h.saved.length, 0);
    assert.equal(h.opens.length, 0);
    h.leave();
  });
}

for (const language of ['ar', 'en'] as const) {
  test('newly checked shop list is visible immediately, without waiting for the minute clock: ' + language, async () => {
    const h = view(language, null, 'S638');
    h.render(); assert.equal(h.requests.length, 1);
    const fresh = structuredClone(initial);
    const checked = NOW + 5_000;
    fresh.sources[0].checkedAt = new Date(checked).toISOString();
    fresh.sources[0].lastAttemptAt = fresh.sources[0].checkedAt;
    h.advanceWall(NOW + 10_000);
    h.requests[0].result.resolve(parsePopularityFeed(fresh, NOW + 10_000));
    let tree = await h.flush();
    assert.equal(results(tree).length, 1, 'A valid response newer than the last periodic sample must not disappear.');
    assert.ok(!text(tree).includes(language === 'ar' ? 'لا توجد قوائم متاحة الآن' : 'No shop lists are available right now'));
    assert.ok(!text(tree).includes(language === 'ar' ? 'تتضمن النتائج قوائم سابقة' : 'Some lists are older'));
    tree = h.tick(checked + POPULARITY_WEEK_MS);
    assert.equal(results(tree).length, 1);
    assert.ok(text(tree).includes(language === 'ar' ? 'تتضمن النتائج قوائم سابقة' : 'Some lists are older'));
    tree = h.tick(checked - 1);
    assert.equal(results(tree).length, 0, 'A real clock rollback must still reject future-dated evidence.');
    assert.equal(h.requests.length, 1);
    h.leave();
  });
}
