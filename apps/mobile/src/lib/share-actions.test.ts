import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { sanitizeUrl, shareDisplayText } from '../../../../packages/core/index.ts';

type Result = 'shared' | 'dismissed' | 'unavailable';
const copy = { title: 'Saved links', message: 'Saved links\nhttps://shop.example.org/item', count: 1 };
function actions(platform: 'web' | 'ios' | 'android', share: () => Promise<unknown>) {
  const calls: unknown[][] = [];
  const modules: Record<string, unknown> = {
    'expo-web-browser': {}, './domain': { sanitizeUrl, shareDisplayText },
    'react-native': { Platform: { OS: platform }, Share: { sharedAction: 'sharedAction',
      share: (...args: unknown[]) => { calls.push(args); return share(); } } },
  };
  const source = readFileSync(new URL('./actions.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exported: Record<string, unknown> = {};
  runInNewContext(compiled, { exports: exported, require: (name: string) => {
    assert.ok(Object.hasOwn(modules, name), 'Unexpected dependency: ' + name); return modules[name];
  } });
  return { calls,
    saved: exported.shareSavedLinks as (value: typeof copy) => Promise<Result>,
    comparison: exported.shareComparison as (value: { title: string; message: string; count: number; binding: string }) => Promise<Result>,
    page: exported.sharePage as (title: string, url: string) => Promise<boolean> };
}

test('actual Web Share Promise<void> success is accepted for Saved and Product', async () => {
  const a = actions('web', async () => undefined);
  assert.equal(await a.saved(copy), 'shared');
  assert.equal(await a.page('Product title', 'https://shop.example.org/item'), true);
  assert.deepEqual(JSON.parse(JSON.stringify(a.calls)), [
    [{ title: copy.title, message: copy.message }, { subject: copy.title }],
    [{ title: 'Product title', message: 'Product title\nhttps://shop.example.org/item' }, null],
  ]);
});

test('browser AbortError dismissal is not a share failure for either entry point', async () => {
  const a = actions('web', async () => { throw Object.assign(new Error('User cancelled'), { name: 'AbortError' }); });
  assert.equal(await a.saved(copy), 'dismissed');
  assert.equal(await a.page('Product', 'https://shop.example.org/item'), true, 'Boolean reports no operational failure, like native dismissal');
});

for (const name of ['NotAllowedError', 'DataError', 'Error']) {
  test('real browser operational failure remains unavailable: ' + name, async () => {
    const a = actions('web', async () => { throw Object.assign(new Error('Operational failure'), { name }); });
    assert.equal(await a.saved(copy), 'unavailable');
    assert.equal(await a.page('Product', 'https://shop.example.org/item'), false);
  });
}
for (const platform of ['ios', 'android'] as const) {
  test(platform + ' native shared and dismissed result objects retain their existing behavior', async () => {
    for (const action of ['sharedAction', 'dismissedAction']) {
      const a = actions(platform, async () => ({ action }));
      assert.equal(await a.saved(copy), action === 'sharedAction' ? 'shared' : 'dismissed');
      assert.equal(await a.page('Product', 'https://shop.example.org/item'), true);
    }
  });
  test(platform + ' native rejected operations remain errors even when named AbortError', async () => {
    const a = actions(platform, async () => { throw Object.assign(new Error('Native failure'), { name: 'AbortError' }); });
    assert.equal(await a.saved(copy), 'unavailable');
    assert.equal(await a.page('Product', 'https://shop.example.org/item'), false);
  });
}
test('empty Saved collections and unsafe Product URLs never call a share platform', async () => {
  const a = actions('web', async () => undefined);
  assert.equal(await a.saved({ ...copy, count: 0 }), 'unavailable');
  assert.equal(await a.page('Product', 'javascript:alert(1)'), false);
  assert.equal(a.calls.length, 0);
});

const comparisonCopy = {
  title: 'My Nulaya shortlist', message: 'Exactly two selected items\nhttps://shop.example.org/item?variant=60',
  count: 2, binding: 'LOCAL_BINDING_DO_NOT_SHARE',
};
for (const platform of ['web', 'ios', 'android'] as const) {
  test('Comparison forwards only the preview title/text and preserves platform success/cancel/error semantics: ' + platform, async () => {
    const outcomes: [() => Promise<unknown>, Result][] = [
      [async () => platform === 'web' ? undefined : { action: 'sharedAction' }, 'shared'],
      [async () => {
        if (platform === 'web') throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
        return { action: 'dismissedAction' };
      }, 'dismissed'],
      [async () => { throw new Error('Operation failed'); }, 'unavailable'],
    ];
    for (const [outcome, expected] of outcomes) {
      const a = actions(platform, outcome);
      assert.equal(await a.comparison(comparisonCopy), expected);
      assert.deepEqual(JSON.parse(JSON.stringify(a.calls)), [
        [{ title: comparisonCopy.title, message: comparisonCopy.message }, { subject: comparisonCopy.title }],
      ]);
      assert.ok(!JSON.stringify(a.calls).includes(comparisonCopy.binding));
    }
  });
}
test('Comparison platform guard spans preview instances until the original system sheet settles', async () => {
  let finish!: (value: unknown) => void;
  const waiting = new Promise<unknown>(resolve => { finish = resolve; });
  const a = actions('ios', () => waiting);
  const first = a.comparison(comparisonCopy);
  assert.equal(await a.comparison({ ...comparisonCopy, message: 'New preview must wait' }), 'unavailable');
  assert.equal(a.calls.length, 1);
  finish({ action: 'dismissedAction' });
  assert.equal(await first, 'dismissed');
  assert.equal(await a.comparison(comparisonCopy), 'dismissed');
  assert.equal(a.calls.length, 2);
});
test('Comparison rejects counts outside two to four without opening a platform sheet', async () => {
  const a = actions('ios', async () => ({ action: 'sharedAction' }));
  for (const count of [0, 1, 5, 2.5]) assert.equal(await a.comparison({ ...comparisonCopy, count }), 'unavailable');
  assert.equal(a.calls.length, 0);
});

// A native share sheet is a singleton, regardless of which screen requested it.
for (const entry of ['saved', 'comparison', 'page'] as const) {
  test('one platform share at a time across all entry points: ' + entry, async () => {
    let finish!: (value: unknown) => void;
    const waiting = new Promise<unknown>(resolve => { finish = resolve; });
    const a = actions('ios', () => waiting);
    const dispatch = (kind: typeof entry) => kind === 'saved' ? a.saved(copy) :
      kind === 'comparison' ? a.comparison(comparisonCopy) : a.page('Item', 'https://shop.example.org/item');
    const first = dispatch(entry);
    // Do not await a potentially unguarded request; settle the platform first.
    const other = [dispatch('saved'), dispatch('comparison'), dispatch('page')];
    const callsWhilePending = a.calls.length;
    finish({action: 'dismissedAction'});
    assert.equal(await first, entry === 'page' ? true : 'dismissed');
    assert.deepEqual(await Promise.all(other), ['unavailable', 'unavailable', false]);
    assert.equal(callsWhilePending, 1);
    assert.equal(await a.saved(copy), 'dismissed');
    assert.equal(a.calls.length, 2);
  });
}
test('the shared platform lock releases even when the first operation rejects', async () => {
  let count = 0;
  const a = actions('ios', async () => { if (++count === 1) throw new Error('Native failure'); return {action: 'sharedAction'}; });
  assert.equal(await a.saved(copy), 'unavailable');
  assert.equal(await a.comparison(comparisonCopy), 'shared');
  assert.equal(a.calls.length, 2);
});

for (const platform of ['ios', 'web'] as const) {
  test('Product share keeps the exact public link and strips misleading title formatting: ' + platform, async () => {
    const a = actions(platform, async () => platform === 'ios' ? { action: 'sharedAction' } : undefined);
    const url = 'https://shop.example.org/item?variant=60';
    const rawTitle = 'عباية\u061c\u200e\u200f\u0085\u202e\nBlack\ud800😀';
    const expectedTitle = 'عباية Black😀';
    assert.equal(await a.page(rawTitle, url + '&utm_source=private'), true);
    assert.deepEqual(JSON.parse(JSON.stringify(a.calls)), [[{title: expectedTitle, message: expectedTitle + '\n' + url}, null]]);
  });
  test('Product share rejects empty sanitized titles without dispatch: ' + platform, async () => {
    const a = actions(platform, async () => platform === 'ios' ? { action: 'sharedAction' } : undefined);
    const url = 'https://shop.example.org/item';
    for (const title of ['\u061c\u200e\u200f\u202e\n\ud800', '\u200b\u200d\ufe0f', '\u0651', '\ufff9', '\u2800']) {
      assert.equal(await a.page(title, url), false);
    }
    assert.equal(a.calls.length, 0);
    const title = 'عَبَاءَةٌ 👩‍👩‍👧‍👧';
    assert.equal(await a.page(title, url), true);
    assert.deepEqual(JSON.parse(JSON.stringify(a.calls)), [[{title, message: title + '\n' + url}, null]]);
  });
  test('Product share respects its UTF-16 title limit without splitting emoji: ' + platform, async () => {
    const a = actions(platform, async () => platform === 'ios' ? { action: 'sharedAction' } : undefined);
    const url = 'https://shop.example.org/item';
    const prefix = 'x'.repeat(3999);
    assert.equal(await a.page(prefix + '😀tail', url), true);
    assert.deepEqual(JSON.parse(JSON.stringify(a.calls)), [[{title: prefix, message: prefix + '\n' + url}, null]]);
  });
}
