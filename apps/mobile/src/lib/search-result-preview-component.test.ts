import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import type { Product } from '../../../../packages/core/index.ts';
import type { EarlierSearchPreview } from './search-result-preview.ts';
import { searchCopyAccessibilityLanguage } from './search-presentation.ts';

type Element = { type: unknown; props: Record<string, unknown>; children: unknown[] };
type Component = (props: Record<string, unknown>) => unknown;
const element = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Element => ({
  type, props: props ?? {}, children,
});

function compile(language: 'ar' | 'en') {
  const file = new URL('../components/search-result-preview.tsx', import.meta.url);
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const exported: Record<string, unknown> = {};
  const ProductImage = (props: Record<string, unknown>) => element('ProductImage', props);
  const modules: Record<string, unknown> = {
    react: { __esModule: true, default: { createElement: element } },
    'react-native': { View: 'View' },
    '../lib/store': { useApp: () => ({
      state: { language },
      t: (ar: string, en: string) => language === 'ar' ? ar : en,
    }) },
    '../lib/search-result-preview': {},
    '../lib/search-presentation': { searchCopyAccessibilityLanguage },
    './product': {
      productTitle: (product: Product, selected: string) => (selected === 'ar' ? product.title.ar : product.title.en) || product.title.ar || product.title.en,
      ProductImage,
    },
    './ui': { Txt: 'Txt' },
  };
  runInNewContext(compiled, {
    exports: exported,
    require: (dependency: string) => {
      assert.ok(Object.hasOwn(modules, dependency), 'Unexpected dependency: ' + dependency);
      return modules[dependency];
    },
    Intl,
    Date,
  });
  assert.equal(typeof exported.SearchResultPreview, 'function');
  return { render: exported.SearchResultPreview as Component, ProductImage };
}

const product: Product = {
  id: 'previous-olive',
  title: { ar: 'عباية زيتية', en: 'Olive abaya' },
  imageUrl: 'https://images.example.com/olive.jpg',
  sourceUrl: 'https://shop.example.com/abaya?variant=olive54',
  observedAt: '2026-11-17T15:00:00Z',
  offers: [],
};
const preview: EarlierSearchPreview = { product, observedAt: product.observedAt };

function nodes(tree: unknown): Element[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object' || !('children' in tree)) return [];
  const node = tree as Element;
  return [node, ...node.children.flatMap(nodes)];
}

for (const language of ['en', 'ar'] as const) {
  test('actual Search preview renders historical date, option caveat and accessible image label: ' + language, () => {
    const harness = compile(language);
    const tree = harness.render({ preview, resultId: 'result-7' });
    const all = nodes(tree);
    const container = all.find(node => node.props.testID === 'search-preview-observed-result-7');
    assert.ok(container, 'The result must expose a stable observed-preview target.');
    const imageNode = all.find(node => node.type === harness.ProductImage);
    assert.ok(imageNode, 'A matched prior observation should render the ProductImage component.');
    const image = imageNode.props;
    assert.equal(image.product, product);
    assert.equal(image.height, 200);
    assert.equal(image.retryable, true);
    assert.equal(typeof image.label, 'string');
    assert.equal(image.accessibilityLanguage, language === 'ar' ? 'ar-SA' : 'en');
    if (language === 'en') {
      assert.match(image.label as string, /Olive abaya/);
      assert.doesNotMatch(image.label as string, /Earlier page observation:/);
      assert.doesNotMatch(image.label as string, /Photo from an earlier observation/);
      assert.ok(all.some(node => node.type === 'Txt' && node.children.some(child => typeof child === 'string' && child.includes('Earlier page observation:'))));
    } else {
      assert.match(image.label as string, /عباية زيتية/);
      assert.doesNotMatch(image.label as string, /رصد سابق للصفحة:/);
      assert.doesNotMatch(image.label as string, /صورة من هذه الصفحة في رصد سابق/);
      assert.ok(all.some(node => node.type === 'Txt' && node.children.some(child => typeof child === 'string' && child.includes('رصد سابق للصفحة:'))));
    }
  });

  test('missing historical evidence stays link-only and never renders a product photo: ' + language, () => {
    const harness = compile(language);
    const tree = harness.render({ preview: null, resultId: 'result-8' });
    const all = nodes(tree);
    assert.equal(all.some(node => node.type === harness.ProductImage), false);
    assert.ok(all.some(node => node.props.testID === 'search-preview-link-only-result-8'));
    assert.ok(all.some(node => node.type === 'Txt' && node.children.some(child =>
      typeof child === 'string' && (language === 'ar'
        ? child.includes('لا تتوفر صورة من المصدر')
        : child.includes('no source photo is available')))));
  });
}


test('fallback Arabic merchant title keeps Arabic speech in the English interface', () => {
  const harness = compile('en');
  const arabicFallback = { ...product, title: { ar: 'عباية زيتية', en: '' } };
  const tree = harness.render({ preview: { product: arabicFallback, observedAt: product.observedAt }, resultId: 'result-9' });
  const image = nodes(tree).find(node => node.type === harness.ProductImage);
  assert.equal(image?.props.accessibilityLanguage, 'ar-SA');
  assert.equal(image?.props.label, 'عباية زيتية');
});
