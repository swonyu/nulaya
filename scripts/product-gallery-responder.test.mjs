/**
 * Offline responder regression for the actual ProductGallery TSX.
 * Executes installed RN PanResponder, touch-history math, Modal start policy and
 * Fabric responder negotiation. Native fibers and React hooks are deterministic
 * boundaries; this is not a device, layout, scrolling-distance or VoiceOver test.
 * No browser, simulator, native module, network, or provider is started.
 *
 * Optional NULAYA_REACT_DEPS_ROOT and NULAYA_GALLERY_SOURCE select existing deps
 * and an earlier component for a baseline-failure check.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mobile = path.join(root, 'apps/mobile');
const deps = process.env.NULAYA_REACT_DEPS_ROOT || path.join(mobile, 'node_modules');
const requireDeps = createRequire(path.join(deps, '__gallery_responder_test__.cjs'));
const ts = requireDeps('typescript');
const babel = requireDeps('@babel/core');
const rn = path.join(deps, 'react-native');
const readRn = name => fs.readFileSync(path.join(rn, name), 'utf8');
const { productImageUrls } = await import(pathToFileURL(path.join(root, 'packages/core/index.ts')));
const { gallerySwipeIndex } = await import(pathToFileURL(path.join(mobile, 'src/lib/product-detail-evidence.ts')));

function evaluateCommonJs(code, requireModule) {
  const module = { exports: {} };
  vm.runInNewContext('(function(module,exports,require){\n' + code + '\n})',
    { Intl, console }) (module, module.exports, requireModule);
  return module.exports;
}
const flowModules = new Map();
function loadFlow(relative) {
  if (flowModules.has(relative)) return flowModules.get(relative);
  const filename = path.join(rn, relative);
  const code = babel.transformSync(readRn(relative), {
    filename, babelrc: false, configFile: false,
    plugins: [
      requireDeps.resolve('babel-plugin-syntax-hermes-parser'),
      requireDeps.resolve('@babel/plugin-transform-flow-strip-types'),
      requireDeps.resolve('@babel/plugin-transform-modules-commonjs'),
    ],
  }).code;
  const exported = evaluateCommonJs(code, spec => {
    assert.equal(relative, 'Libraries/Interaction/PanResponder.js');
    assert.equal(spec, './TouchHistoryMath');
    return loadFlow('Libraries/Interaction/TouchHistoryMath.js');
  });
  flowModules.set(relative, exported);
  return exported;
}
const PanResponder = loadFlow('Libraries/Interaction/PanResponder.js').default;

// Evaluate the installed responder core without loading a renderer/native bridge.
// The slice is unchanged source; only native fiber-to-props/target access is stubbed.
const renderer = readRn('Libraries/Renderer/implementations/ReactFabric-prod.js');
const coreStart = renderer.indexOf('function executeDirectDispatch(event) {');
const coreEnd = renderer.indexOf('function recomputePluginOrdering() {');
assert.ok(coreStart >= 0 && coreEnd > coreStart, 'Installed RN responder source layout changed');
const core = renderer.slice(coreStart, coreEnd);
const modalMatch = readRn('Libraries/Modal/Modal.js').match(/_shouldSetResponder\(\): boolean \{([\s\S]*?)\n  \}/);
assert.ok(modalMatch, 'Installed Modal start policy must be reviewed after RN changes');
const modalStart = vm.runInNewContext('(function(){' + modalMatch[1] + '})');
const scrollMatch = readRn('Libraries/Components/ScrollView/ScrollView.js')
  .match(/_handleScrollShouldSetResponder: \(\) => boolean = \(\) => \{([\s\S]*?)\n  \};/);
assert.ok(scrollMatch, 'Installed ScrollView takeover policy must be reviewed after RN changes');
const scrollShouldSet = vm.runInNewContext('(function(){' + scrollMatch[1] + '})')
  .bind({ props: {}, _isTouching: true });
function responderRuntime() {
  const context = vm.createContext({
    isArrayImpl: Array.isArray, assign: Object.assign,
    getFiberCurrentPropsFromNode$1: node => node.props,
    getNodeFromInstance$1: fiber => fiber.stateNode,
    performance,
  });
  vm.runInContext(core + '\nthis.plugin=ResponderEventPlugin;this.dispatch=executeDirectDispatch;', context);
  let stamp = 1000;
  const send = (kind, target, x, y) => {
    stamp += 20;
    const touch = { identifier: 0, target, pageX: x, pageY: y, timestamp: stamp };
    const event = kind === 'topScroll'
      ? { responderIgnoreScroll: false, timestamp: stamp }
      : { ...touch, touches: /End|Cancel/.test(kind) ? [] : [touch], changedTouches: [touch] };
    const extracted = context.plugin.extractEvents(kind, target, event, target.stateNode);
    for (const item of (Array.isArray(extracted) ? extracted : [extracted]).filter(Boolean)) {
      context.dispatch(item);
      if (!item.isPersistent()) item.constructor.release(item);
    }
  };
  return { send, current: () => context.plugin._getResponder() };
}

const galleryPath = process.env.NULAYA_GALLERY_SOURCE ||
  path.join(mobile, 'src/components/product-gallery.tsx');
const galleryCode = ts.transpileModule(fs.readFileSync(galleryPath, 'utf8'), {
  compilerOptions: {
    jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  },
}).outputText;
function gallery({ expanded = true, selected = 1, rtl = false, count = 2 } = {}) {
  const state = [selected, expanded, []];
  const announcements = [];
  let cursor = 0;
  const React = {
    Fragment: 'Fragment',
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState: initial => {
      const slot = cursor++;
      if (!(slot in state)) state[slot] = initial;
      return [state[slot], value => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }];
    },
  };
  const product = {
    id: 'offline-gallery-test', title: { ar: 'اختبار محلي', en: 'Local test' },
    sourceUrl: 'https://shop.example.org/item', offers: [],
    imageUrl: 'https://images.example.org/first.jpg',
    imageUrls: Array.from({ length: count }, (_, i) => 'https://images.example.org/' + i + '.jpg'),
  };
  product.imageUrl = product.imageUrls[0];
  const modules = {
    react: React,
    'react-native': {
      AccessibilityInfo: { announceForAccessibility: text => announcements.push(text) },
      Image: 'Image', Modal: 'Modal', PanResponder, Platform: { OS: 'ios' },
      Pressable: 'Pressable', View: 'View', useWindowDimensions: () => ({ height: 874, width: 402 }),
    },
    '../lib/domain': { productImageUrls },
    '../lib/product-detail-evidence': { gallerySwipeIndex },
    '../lib/store': { useApp: () => ({
      t: (ar, en) => rtl ? ar : en, rtl, state: { language: rtl ? 'ar' : 'en' }, theme: {},
    }) },
    './product': { ProductImage: 'ProductImage', productTitle: (p, language) => p.title[language] },
    './ui': Object.fromEntries(['Button', 'Icon', 'IconButton', 'PageHeader', 'Row', 'Screen', 'Txt'].map(name => [name, name])),
  };
  const component = evaluateCommonJs(galleryCode, name => {
    assert.ok(Object.hasOwn(modules, name), 'Unexpected component dependency: ' + name);
    return modules[name];
  }).ProductGallery;
  const rendered = component({ product });
  cursor = 0;
  const element = rendered.type(rendered.props);
  const fibers = [];
  function visit(item, parent) {
    if (Array.isArray(item)) return item.forEach(child => visit(child, parent));
    if (!item || typeof item !== 'object') return;
    const props = { ...item.props };
    if (item.type === 'Modal') {
      if (!props.visible) return;
      props.onStartShouldSetResponder = modalStart;
    }
    if (item.type === 'Screen') props.onScrollShouldSetResponder = scrollShouldSet;
    const fiber = { tag: 5, return: parent, alternate: null, stateNode: { props }, type: item.type };
    fibers.push(fiber);
    visit(props.children, fiber);
  }
  // The main screen has the same existing ScrollView takeover policy.
  const outer = { tag: 5, return: null, stateNode: { props: { onScrollShouldSetResponder: scrollShouldSet } }, type: 'Screen' };
  visit(element, outer);
  const image = fibers.find(fiber => fiber.stateNode.props.testID ===
    (expanded ? 'product-gallery-expanded-image' : 'product-gallery-image'));
  assert.ok(image);
  let scroll = image.return;
  while (scroll && scroll.type !== 'Screen') scroll = scroll.return;
  assert.ok(scroll);
  return { image, scroll, state, announcements };
}
function drag(fixture, dx, dy = 0, { cancel = false, scroll = false } = {}) {
  const runtime = responderRuntime();
  const x = 201, y = fixture.state[1] ? 426 : 307;
  runtime.send('topTouchStart', fixture.image, x, y);
  runtime.send('topTouchMove', fixture.image, x + dx * 0.35, y + dy * 0.35);
  runtime.send('topTouchMove', fixture.image, x + dx, y + dy);
  if (scroll) {
    runtime.send('topScroll', fixture.scroll, x + dx, y + dy);
    assert.ok(runtime.current() === fixture.scroll, 'Vertical scroll must be allowed to take responder ownership');
  }
  runtime.send(cancel ? 'topTouchCancel' : 'topTouchEnd', fixture.image, x + dx, y + dy);
}

for (const rtl of [false, true]) {
  const locale = rtl ? 'Arabic' : 'English';
  test(locale + ' expanded image accepts backward swipe inside the Modal', () => {
    const fixture = gallery({ rtl });
    drag(fixture, rtl ? -160 : 160);
    assert.equal(fixture.state[0], 0);
    assert.equal(fixture.announcements.length, 1);
  });
  test(locale + ' expanded image accepts forward swipe and preserves endpoint bounds', () => {
    const fixture = gallery({ rtl, selected: 0 });
    drag(fixture, rtl ? 160 : -160);
    assert.equal(fixture.state[0], 1);
    const edge = gallery({ rtl, selected: 1 });
    drag(edge, rtl ? 160 : -160);
    assert.equal(edge.state[0], 1);
    assert.equal(edge.announcements.length, 0);
  });
}
test('Main-page move acquisition still changes the image without claiming touch start', () => {
  const fixture = gallery({ expanded: false });
  const runtime = responderRuntime();
  runtime.send('topTouchStart', fixture.image, 201, 307);
  assert.equal(runtime.current(), null);
  runtime.send('topTouchEnd', fixture.image, 201, 307);
  drag(fixture, 160);
  assert.equal(fixture.state[0], 0);
});
test('Modal vertical scroll can take over and never changes the selected image', () => {
  const fixture = gallery();
  drag(fixture, 0, -350, { scroll: true });
  assert.equal(fixture.state[0], 1);
  assert.equal(fixture.announcements.length, 0);
});
test('Cancelled, short and single-image modal gestures do not navigate', () => {
  for (const options of [{ cancel: true }, { short: true }, { count: 1 }]) {
    const fixture = gallery({ selected: options.count ? 0 : 1, count: options.count || 2 });
    drag(fixture, options.short ? 20 : 160, 0, options);
    assert.equal(fixture.state[0], options.count ? 0 : 1);
    assert.equal(fixture.announcements.length, 0);
  }
});
test('A nested Retry-style press responder retains first priority over the image', () => {
  const fixture = gallery();
  let presses = 0;
  const retry = { tag: 5, return: fixture.image, alternate: null, stateNode: { props: {
    onStartShouldSetResponder: () => true, onResponderRelease: () => { presses++; },
  } } };
  const runtime = responderRuntime();
  runtime.send('topTouchStart', retry, 201, 426);
  assert.equal(runtime.current(), retry);
  runtime.send('topTouchEnd', retry, 201, 426);
  assert.equal(presses, 1);
  assert.equal(fixture.state[0], 1);
});
