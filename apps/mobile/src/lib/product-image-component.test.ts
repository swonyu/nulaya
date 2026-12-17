import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { componentHooks } from './component-state-test-harness.ts';
import { productImageUrls, type Product } from '../../../../packages/core/index.ts';

type Element = { type: unknown; props: Record<string, any>; children: unknown[] };
function nodes(tree: unknown): Element[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object' || !('children' in tree)) return [];
  const node = tree as Element; return [node, ...node.children.flatMap(nodes)];
}
function harness() {
  const hooks = componentHooks();
  const exports: Record<string, any> = {};
  const compiled = ts.transpileModule(readFileSync(new URL('../components/product.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const modules: Record<string, unknown> = {
    react: hooks.react,
    'react-native': { View: 'View', Image: 'Image', Pressable: 'Pressable', Platform: { OS: 'ios' } },
    'expo-router': {}, '../lib/store': { useApp: () => ({ theme: {}, state: { language: 'en' }, t: (_ar: string, en: string) => en }) },
    '../lib/domain': { productImageUrls }, '../lib/clock': {}, '../lib/ui-offer-status': {},
    '../lib/use-sar-price': {}, '../lib/money-text': {}, '../lib/ui-saved-search': {}, '../lib/product-detail-evidence': {}, './search-copy': {}, './action-notice-region': {},
    './ui': { Icon: 'Icon', Txt: 'Txt' },
  };
  runInNewContext(compiled, { exports, require: (name: string) => {
    assert.ok(Object.hasOwn(modules, name), 'unexpected dependency ' + name); return modules[name];
  } });
  const product: Product = { id: 'photo', title: { ar: 'صورة', en: 'Source photo' }, sourceUrl: 'https://shop.example.org/item', offers: [], observedAt: '2026-11-17T12:00:00Z' };
  return { product, render: (p: Product) => nodes(hooks.render(exports.ProductImage, { product: p, retryable: true })) };
}

test('actual shared ProductImage uses safe primary-first gallery lookup without mutating source photos', () => {
  const { product, render } = harness();
  const primary = 'https://images.example.org/primary.jpg', gallery = 'https://images.example.org/gallery.jpg';
  for (const [imageUrl, imageUrls, expected] of [
    [primary, [gallery], primary], [undefined, [gallery], gallery],
    ['javascript:bad', ['http://127.0.0.1/private.jpg', gallery], gallery],
    [undefined, ['javascript:bad'], undefined],
  ] as const) {
    const p = { ...product, imageUrl, imageUrls: [...imageUrls] };
    Object.freeze(p.imageUrls); Object.freeze(p);
    const before = JSON.stringify(p), images = render(p).filter(node => node.type === 'Image');
    assert.equal(images.length, expected ? 1 : 0);
    assert.equal(images[0]?.props.source.uri, expected);
    assert.equal(JSON.stringify(p), before);
  }
});

test('gallery photo failures retry the same source identity and stale errors cannot hide a changed photo', () => {
  const { product, render } = harness();
  const first = { ...product, imageUrls: ['https://images.example.org/first.jpg', 'https://images.example.org/second.jpg'] };
  const original = render(first).find(node => node.type === 'Image')!;
  original.props.onError();
  assert.equal(render(first).some(node => node.type === 'Image'), false, 'failure does not silently substitute the next gallery image');
  const retry = render(first).find(node => node.type === 'Pressable')!;
  assert.equal(retry.props.accessibilityLabel, 'Retry image');
  let stopped = 0; retry.props.onPress({ stopPropagation: () => stopped++ });
  assert.equal(stopped, 1);
  assert.equal(render(first).find(node => node.type === 'Image')?.props.source.uri, first.imageUrls[0]);
  const next = { ...first, imageUrls: [first.imageUrls[1]] };
  original.props.onError();
  assert.equal(render(next).find(node => node.type === 'Image')?.props.source.uri, next.imageUrls[0]);
});
