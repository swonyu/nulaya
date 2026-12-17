import test from 'node:test';
import assert from 'node:assert/strict';
import { productImageUrls, type Product } from '../../../../packages/core/index.ts';
import { componentHooks, compileComponent, element, elements, visibleElements } from './component-state-test-harness.ts';
import { gallerySwipeIndex } from './product-detail-evidence.ts';

const A = 'https://images.example.org/a.jpg', B = 'https://images.example.org/b.jpg';
const product: Product = {
  id: 'image-state', title: { ar: 'عباية', en: 'Abaya' }, sourceUrl: 'https://shop.example.org/item',
  offers: [], observedAt: '2026-11-21T00:00:00Z', imageUrls: [A, B],
};
const app = { theme: {}, rtl: false, state: { language: 'en' }, t: (_ar: string, en: string) => en };
function imageHarness() {
  const hooks = componentHooks();
  const calls = { failed: [] as string[], retried: [] as string[], loaded: [] as string[] };
  const compiled = compileComponent('../components/product.tsx', {
    react: hooks.react, 'react-native': { View: 'View', Image: 'Image', Pressable: 'Pressable', Platform: { OS: 'ios' } },
    'expo-router': {}, '../lib/store': { useApp: () => app }, '../lib/domain': { productImageUrls },
    '../lib/clock': {}, '../lib/ui-offer-status': {}, '../lib/use-sar-price': {}, '../lib/money-text': {}, '../lib/ui-saved-search': {}, '../lib/product-detail-evidence': {},
    './search-copy': {}, './action-notice-region': {}, './ui': { Icon: 'Icon', Txt: 'Txt' },
  });
  let current = A;
  return {
    calls,
    get stateUpdates() { return hooks.stateUpdates; },
    unmount: () => hooks.unmount(),
    render(url = current) {
      current = url;
      return elements(hooks.render(compiled.ProductImage, {
        product: { ...product, imageUrl: url }, height: 330, fallbackHeight: 170, retryable: true,
        onImageFailure: (value: string) => calls.failed.push(value),
        onImageRetry: (value: string) => calls.retried.push(value),
        onImageLoad: (value: string) => calls.loaded.push(value),
      }));
    },
  };
}
const imageIn = (tree: ReturnType<typeof elements>) => tree.find(node => node.type === 'Image');
function retry(tree: ReturnType<typeof elements>) {
  const action = tree.find(node => node.type === 'Pressable' && node.props.accessibilityLabel === 'Retry image');
  assert.ok(action);
  let stopped = 0;
  action.props.onPress({ stopPropagation: () => stopped++ });
  assert.equal(stopped, 1, 'Retry must not activate the surrounding product action.');
}

test('current image failure exposes compact fallback and retry uses exactly the same URL', () => {
  const h = imageHarness(), first = h.render();
  assert.equal(first[0].props.style.height, 330);
  imageIn(first)!.props.onError();
  const failed = h.render();
  assert.equal(imageIn(failed), undefined, 'Never substitute another gallery image.');
  assert.equal(failed[0].props.style.height, 170);
  assert.deepEqual(h.calls.failed, [A]);
  retry(failed);
  const retried = imageIn(h.render())!;
  assert.equal(retried.props.source.uri, A);
  assert.deepEqual(h.calls.retried, [A]);
  retried.props.onLoad();
  assert.deepEqual(h.calls.loaded, [A]);
});

test('late events for old URL A cannot resurrect failed current URL B or notify its gallery', () => {
  const h = imageHarness(), old = imageIn(h.render(A))!, current = imageIn(h.render(B))!;
  current.props.onError();
  assert.equal(imageIn(h.render(B)), undefined);
  old.props.onError();
  old.props.onLoad();
  const stillFailed = h.render(B);
  assert.equal(imageIn(stillFailed), undefined, 'B must remain failed until the user retries B.');
  assert.equal(stillFailed[0].props.style.height, 170);
  assert.deepEqual(h.calls.failed, [B], 'Old A callbacks must not change current gallery failure state.');
  assert.deepEqual(h.calls.loaded, []);
});

test('late callbacks from an earlier attempt cannot fail or clear a newer retry of the same URL', () => {
  const h = imageHarness(), original = imageIn(h.render(A))!;
  original.props.onError(); retry(h.render(A));
  const retried = imageIn(h.render(A))!;
  original.props.onError();
  assert.equal(imageIn(h.render(A))?.props.source.uri, A, 'Old failure must not cancel the explicit retry.');
  retried.props.onError();
  original.props.onLoad();
  assert.equal(imageIn(h.render(A)), undefined);
  assert.deepEqual(h.calls.failed, [A, A]);
  assert.deepEqual(h.calls.loaded, [], 'An old successful event must not clear the current failed attempt.');
  retry(h.render(A));
  imageIn(h.render(A))!.props.onLoad();
  assert.deepEqual(h.calls.loaded, [A]);
});

test('returning to a failed gallery URL retains its failure until explicit retry', () => {
  const h = imageHarness();
  imageIn(h.render(A))!.props.onError();
  imageIn(h.render(B))!.props.onError();
  assert.equal(imageIn(h.render(A)), undefined, 'Changing selection is not an implicit retry of a failed photo.');
  retry(h.render(A));
  assert.equal(imageIn(h.render(A))?.props.source.uri, A);
});

function galleryHarness() {
  const hooks = componentHooks();
  const compiled = compileComponent('../components/product-gallery.tsx', {
    react: hooks.react,
    'react-native': { View: 'View', Image: 'Image', Modal: 'Modal', Pressable: 'Pressable',
      Platform: { OS: 'web' }, useWindowDimensions: () => ({ height: 844 }),
      PanResponder: { create: () => ({ panHandlers: {} }) }, AccessibilityInfo: { announceForAccessibility() {} } },
    '../lib/domain': { productImageUrls }, '../lib/product-detail-evidence': { gallerySwipeIndex },
    '../lib/store': { useApp: () => app }, './product': { ProductImage: 'ProductImage', productTitle: () => 'Abaya' },
    './ui': Object.fromEntries(['Button', 'Icon', 'IconButton', 'PageHeader', 'Row', 'Screen', 'Txt'].map(name => [name, name])),
  });
  const entry = compiled.ProductGallery({ product, fallbackAction: element('ShopFallback', { sourceUrl: product.sourceUrl }) });
  return { render: () => visibleElements(hooks.render(entry.type, entry.props)) };
}
test('gallery fallback follows the current URL and explicit retry restores its full-image action', () => {
  const h = galleryHarness();
  const selected = () => h.render().find(node => node.type === 'ProductImage')!;
  selected().props.onImageFailure(A);
  assert.equal(h.render().filter(node => node.type === 'ShopFallback').length, 1);
  assert.equal(h.render().some(node => node.type === 'Button' && node.props.label === 'View full image'), false);
  h.render().find(node => node.type === 'IconButton' && node.props.label === 'Next image')!.props.onPress();
  assert.equal(selected().props.product.imageUrl, B);
  assert.equal(h.render().some(node => node.type === 'ShopFallback'), false);
  selected().props.onImageFailure(A);
  assert.equal(h.render().some(node => node.type === 'ShopFallback'), false, 'Old URL failure must not hide current B.');
  selected().props.onImageFailure(B);
  assert.equal(h.render().some(node => node.type === 'ShopFallback'), true);
  selected().props.onImageRetry(B);
  assert.equal(h.render().some(node => node.type === 'ShopFallback'), false);
  assert.equal(h.render().some(node => node.type === 'Button' && node.props.label === 'View full image'), true);
});


test('a live image keeps its callbacks across unchanged renders without unnecessary successful-load state updates', () => {
  const h = imageHarness(), original = imageIn(h.render(A))!;
  h.render(A);
  const updates = h.stateUpdates;
  original.props.onLoad();
  assert.deepEqual(h.calls.loaded, [A], 'An unchanged committed request must keep its existing native callbacks valid.');
  assert.equal(h.stateUpdates, updates, 'Successful loading must preserve the unchanged failure list.');
  assert.equal(imageIn(h.render(A))?.props.source.uri, A);
});

test('retry immediately rejects old callbacks before the next render commits and ignores a repeated stale press', () => {
  const h = imageHarness(), original = imageIn(h.render(A))!;
  original.props.onError();
  const fallback = h.render(A);
  retry(fallback);
  original.props.onError();
  original.props.onLoad();
  retry(fallback);
  assert.deepEqual(h.calls.failed, [A], 'The old attempt must already be inactive during the retry-to-commit interval.');
  assert.deepEqual(h.calls.loaded, []);
  assert.deepEqual(h.calls.retried, [A], 'The same stale retry closure may initiate only one new attempt.');
  imageIn(h.render(A))!.props.onLoad();
  assert.deepEqual(h.calls.loaded, [A]);
});

test('unmount cleanup prevents late image callbacks from notifying the gallery', () => {
  const h = imageHarness(), current = imageIn(h.render(A))!;
  h.unmount();
  current.props.onError();
  current.props.onLoad();
  assert.deepEqual(h.calls.failed, []);
  assert.deepEqual(h.calls.loaded, []);
});
