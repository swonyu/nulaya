import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {emptyPopularityFeed, POPULARITY_SOURCES, POPULARITY_WEEK_MS, parsePopularityFeed, type PopularityFeed} from '../../../../packages/core/popularity.ts';

const initial = JSON.parse(readFileSync(new URL('../../../../hosting/cloudflare-workers/test/fixtures/popularity-synthetic.json', import.meta.url), 'utf8')) as PopularityFeed;
let serial = 0;
async function client() {
  return import(new URL('./api.ts?loaded-list-test=' + ++serial, import.meta.url).href) as Promise<typeof import('./api.ts')>;
}
const reply = (feed: unknown = initial) => new Response(JSON.stringify(feed), {headers: {'content-type': 'application/json'}});
async function offline(work: () => Promise<void>) {
  const oldFetch = globalThis.fetch, oldOrigin = process.env.EXPO_PUBLIC_API_URL;
  process.env.EXPO_PUBLIC_API_URL = 'https://offline.example.org';
  try {await work();} finally {globalThis.fetch = oldFetch; if (oldOrigin === undefined) delete process.env.EXPO_PUBLIC_API_URL; else process.env.EXPO_PUBLIC_API_URL = oldOrigin;}
}
const deferred = () => {let resolve!: (response: Response) => void; const promise = new Promise<Response>(done => {resolve = done;}); return {promise, resolve};};

test('cold session has no feed; successful existing read is detached and bounded', () => offline(async () => {
  const api = await client(); let calls = 0;
  globalThis.fetch = async () => {calls++; return reply();};
  assert.equal(api.getLoadedPopularity(), null); assert.equal(calls, 0);
  const feed = await api.getPopularity(); assert.equal(calls, 1);
  const snapshot = api.getLoadedPopularity()!;
  assert.equal(snapshot.sources.length, 2); assert.ok(snapshot.sources.every(source => source.items.length <= 12));
  assert.deepEqual(snapshot, feed);
  feed.sources[0].items.length = 0; snapshot.sources[0].items.length = 0;
  assert.equal(api.getLoadedPopularity()!.sources[0].items.length, initial.sources[0].items.length);
  assert.equal(calls, 1, 'memory reads cannot dispatch');
}));

test('original dates are retained, stale age is reevaluated, future-clock data is refused', () => offline(async () => {
  const api = await client(); globalThis.fetch = async () => reply(); await api.getPopularity();
  const checked = Date.parse(initial.sources[0].checkedAt!);
  assert.equal(api.getLoadedPopularity(checked + POPULARITY_WEEK_MS)!.sources[0].status, 'stale');
  assert.equal(api.getLoadedPopularity(checked + POPULARITY_WEEK_MS)!.sources[0].checkedAt, initial.sources[0].checkedAt);
  assert.equal(api.getLoadedPopularity(checked - 1), null);
}));

for (const outcome of ['http', 'invalid', 'empty'] as const) test(`latest ${outcome} read removes old browseable items`, () => offline(async () => {
  const api = await client(); globalThis.fetch = async () => reply(); await api.getPopularity();
  globalThis.fetch = async () => outcome === 'http' ? new Response('{}', {status: 503}) : reply(outcome === 'invalid' ? {invented: true} : emptyPopularityFeed());
  if (outcome === 'empty') await api.getPopularity(); else await assert.rejects(api.getPopularity());
  assert.ok(!api.getLoadedPopularity()?.sources.some(source => source.items.length > 0));
}));

for (const lateFails of [false, true]) test(`late ${lateFails ? 'failure' : 'success'} cannot replace newest success`, () => offline(async () => {
  const api = await client(), first = deferred(), second = deferred(); let calls = 0;
  globalThis.fetch = async () => ++calls === 1 ? first.promise : second.promise;
  const old = api.getPopularity().catch(() => null), latest = api.getPopularity();
  second.resolve(reply(emptyPopularityFeed())); await latest;
  first.resolve(lateFails ? new Response('{}', {status: 503}) : reply()); await old;
  assert.deepEqual(api.getLoadedPopularity(), emptyPopularityFeed());
}));

test('late success cannot resurrect a latest failed read', () => offline(async () => {
  const api = await client(), first = deferred(), second = deferred(); let calls = 0;
  globalThis.fetch = async () => ++calls === 1 ? first.promise : second.promise;
  const old = api.getPopularity(), latest = api.getPopularity();
  second.resolve(new Response('{}', {status: 503})); await assert.rejects(latest);
  first.resolve(reply()); await old; assert.equal(api.getLoadedPopularity(), null);
}));

test('leaving a page aborts its read without discarding the prior feed', () => offline(async () => {
  const api = await client(); globalThis.fetch = async () => reply(); await api.getPopularity();
  const controller = new AbortController(); globalThis.fetch = async (_url, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(new Error('ABORTED')), {once: true});
  });
  const pending = api.getPopularity(controller.signal); controller.abort(); await assert.rejects(pending);
  assert.equal(api.getLoadedPopularity()!.sources[0].items.length, initial.sources[0].items.length);
}));

type Node = {type: unknown; props: Record<string, unknown>; children: unknown[]};
/** Executes actual components and handlers. No native/layout/browser acceptance is implied. */
function view(language: 'ar' | 'en', feed: PopularityFeed | null, component = 'Popularity', cachedOnly = true, options: { compact?: boolean; now?: number; load?: () => Promise<PopularityFeed> } = {}) {
  let sampled = options.now ?? Date.parse('2026-11-28T12:00:00Z'), wall = sampled;
  const refreshSample = () => { sampled = wall; };
  let cursor = 0; const slots: unknown[] = [], focuses: (() => unknown)[] = [], saved: unknown[] = [], opened: string[] = [];
  const state = (initial: unknown) => {const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], (next: unknown) => {slots[index] = typeof next === 'function' ? next(slots[index]) : next;}];};
  const modules: Record<string, unknown> = {
    react: {__esModule: true, default: {createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({type, props: props ?? {}, children}), Fragment: 'Fragment'},
      useState: state, useRef: (v: unknown) => state({current: v})[0], useCallback: (v: unknown) => v, useMemo: (create: () => unknown) => create()},
    'react-native': {View: 'View', Image: 'Image', ActivityIndicator: 'ActivityIndicator', Platform: {OS: 'ios'}, AccessibilityInfo: {announceForAccessibility() {}}, useWindowDimensions: () => ({width: 390, fontScale: 1})},
    'expo-router': {router: {push() {}}, useFocusEffect: (fn: () => unknown) => focuses.push(fn)},
    '../../../../packages/core/popularity': {POPULARITY_SOURCES, POPULARITY_WEEK_MS, parsePopularityFeed},
    '../lib/api': {getLoadedPopularity: () => feed, getPopularity: options.load ?? (() => {throw new Error('Unexpected network-capable read');})},
    '../lib/clock': {useClock: () => sampled, useRefreshableClock: () => [sampled, refreshSample]},
    '../lib/actions': {openPage: async (url: string) => {opened.push(url); return true;}},
    '../lib/store': {useApp: () => ({state: {language, links: []}, theme: {}, rtl: language === 'ar', t: (ar: string, en: string) => language === 'ar' ? ar : en, saveLink: (value: unknown) => {saved.push(value); return true;}})},
    './ui': Object.fromEntries(['Button', 'Card', 'Icon', 'IconButton', 'Notice', 'Row', 'Txt'].map(name => [name, name])),
  };
  const code = ts.transpileModule(readFileSync(new URL('../components/popularity.tsx', import.meta.url), 'utf8') + '\nexport {PopularItem};', {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React},
  }).outputText;
  const exported: Record<string, (props: unknown) => Node> = {};
  runInNewContext(code, {exports: exported, AbortController, require: (name: string) => {assert.ok(name in modules, name); return modules[name];}});
  const render = () => {cursor = 0; return exported[component](component === 'PopularItem'
    ? {item: initial.sources[0].items[0], merchant: 'Seera', compact: false, showImage: !cachedOnly}
    : {cachedOnly, compact: options.compact});};
  return {render, focuses, saved, opened, advanceWall(time: number) { wall = time; }, sampleClock(time: number) { wall = sampled = time; }};
}
function nodes(tree: unknown): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object' || !('children' in tree)) return [];
  const node = tree as Node; return [node, ...node.children.flatMap(nodes)];
}
const text = (tree: unknown) => JSON.stringify(tree);
for (const language of ['ar', 'en'] as const) {
  test(`cached-only list exposes original dates, honest scope and no fetch/reload/image ${language}`, () => {
    const h = view(language, initial), tree = h.render(); for (const f of h.focuses.splice(0)) f();
    const n = nodes(tree), body = text(tree);
    assert.ok(body.includes(language === 'ar' ? 'ليست نتائج لبحثك' : 'not search matches'));
    assert.ok(body.includes(language === 'ar' ? 'قائمة سابقة' : 'Previous list'));
    const expectedDate = new Date(initial.sources[0].checkedAt!).toLocaleDateString(
      language === 'ar' ? 'ar-SA-u-ca-gregory' : 'en-GB',
      {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Riyadh'},
    );
    assert.ok(body.includes(expectedDate)); assert.ok(body.includes(language === 'ar' ? 'السعودية' : 'Saudi-wide'));
    assert.ok(!n.some(node => node.type === 'Button' && node.props.icon === 'RefreshCw'));
    const products = n.filter(node => typeof node.type === 'function');
    assert.equal(products.length, initial.sources[0].items.length); assert.ok(products.every(node => node.props.showImage === false));
    assert.equal(n.filter(node => node.type === 'IconButton' && node.props.sourceUrl).length, 2);
  });
  test(`cold direct list route is honest and does not fetch ${language}`, () => {
    const h = view(language, null), tree = h.render(); for (const f of h.focuses.splice(0)) f();
    assert.ok(text(tree).includes(language === 'ar' ? 'لا توجد قائمة محمّلة' : 'No list is loaded'));
    assert.ok(!nodes(tree).some(node => node.type === 'ActivityIndicator'));
  });
  test(`cached item retains exact save/open selection with no image ${language}`, async () => {
    const h = view(language, initial, 'PopularItem'), tree = h.render(), n = nodes(tree), item = initial.sources[0].items[0];
    assert.ok(!n.some(node => node.type === 'Image'));
    await (n.find(node => node.type === 'Button' && node.props.icon === 'ExternalLink')!.props.onPress as () => Promise<void>)();
    (n.find(node => node.type === 'Button' && node.props.icon === 'Bookmark')!.props.onPress as () => void)();
    assert.deepEqual(h.opened, [item.url]); assert.deepEqual(JSON.parse(JSON.stringify(h.saved)), [{id: item.id, title: item.title, url: item.url}]);
  });
}
test('ordinary item still includes its merchant photo', () => {
  const h = view('en', initial, 'PopularItem', false); assert.ok(nodes(h.render()).some(node => node.type === 'Image'));
});

for (const language of ['ar', 'en'] as const) {
  test('Discover immediately shows a freshly checked bestseller preview: ' + language, async () => {
    const now = Date.parse('2026-11-24T12:00:00.000Z');
    const fresh = structuredClone(initial);
    fresh.sources[0].checkedAt = new Date(now + 5_000).toISOString();
    fresh.sources[0].lastAttemptAt = fresh.sources[0].checkedAt;
    let resolve!: (value: PopularityFeed) => void;
    const reply = new Promise<PopularityFeed>(done => { resolve = done; });
    let requests = 0;
    const h = view(language, null, 'Popularity', false, { compact: true, now,
      load: () => { requests++; return reply; } });
    h.render(); for (const effect of h.focuses.splice(0)) effect();
    h.advanceWall(now + 10_000); resolve(fresh);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const tree = h.render();
    assert.equal(nodes(tree).filter(node => typeof node.type === 'function').length, 2,
      'Newly validated current items must appear before the next timer tick.');
    assert.ok(!text(tree).includes(language === 'ar' ? 'لا يوجد تحديث متاح لهذا الأسبوع' : 'No update is available this week'));
    assert.equal(requests, 1);
  });
}

for (const language of ['ar', 'en'] as const) {
  for (const cachedOnly of [true, false]) {
    test(`full ${cachedOnly ? 'cached' : 'live'} bestseller view revalidates retained dates after clock rollback: ${language}`, async () => {
      const checked = Date.parse(initial.sources[0].checkedAt!);
      const now = Math.max(...initial.sources.flatMap(source => [Date.parse(source.checkedAt ?? ''), Date.parse(source.lastAttemptAt ?? '')].filter(Number.isFinite))) + 60_000;
      let requests = 0;
      const h = view(language, initial, 'Popularity', cachedOnly, { now, load: async () => { requests++; return initial; } });
      h.render(); for (const effect of h.focuses.splice(0)) effect();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      const listingCount = (tree: unknown) => nodes(tree).filter(node => typeof node.type === 'function').length;
      assert.equal(listingCount(h.render()), initial.sources.reduce((count, source) => count + source.items.length, 0));
      h.sampleClock(checked - 1);
      const rolledBack = h.render();
      assert.equal(listingCount(rolledBack), 0, 'Future-dated listings must not remain visible or be described as previous lists.');
      assert.ok(text(rolledBack).includes(language === 'ar' ? 'تعذّر التحقق من تواريخ القوائم' : 'The list dates could not be verified'));
      assert.equal(nodes(rolledBack).filter(node => node.type === 'IconButton' && node.props.sourceUrl).length, 2, 'Keep direct merchant links as an honest fallback.');
      h.sampleClock(now + POPULARITY_WEEK_MS);
      const recovered = h.render();
      assert.equal(listingCount(recovered), initial.sources.reduce((count, source) => count + source.items.length, 0));
      assert.ok(text(recovered).includes(language === 'ar' ? 'قائمة سابقة' : 'Previous list'));
      assert.ok(!text(recovered).includes(language === 'ar' ? 'تعذّر التحقق من تواريخ القوائم' : 'The list dates could not be verified'));
      assert.equal(requests, cachedOnly ? 0 : 1, 'Clock changes must not initiate new requests.');
    });
  }
}
