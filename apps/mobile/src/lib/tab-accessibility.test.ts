import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tabAccessibilityLabel } from './tab-accessibility.ts';

// The count checks execute the pure helper only. The layout check reads source.
// Neither mounts the tab bar, and neither is a VoiceOver or TalkBack run.

test('only the compare tab adds its visible count, in the active language', () => {
  assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 0), 'قارني');
  assert.equal(tabAccessibilityLabel('Compare', 'compare', 'en', 0), 'Compare');
  assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 1), 'قارني، قطعة واحدة');
  assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 2), 'قارني، قطعتان');
  assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 3), 'قارني، ٣ قطع');
  assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 4), 'قارني، ٤ قطع');
  assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 11), 'قارني، ١١ قطعة');
  assert.equal(tabAccessibilityLabel('Compare', 'compare', 'en', 1), 'Compare, 1 item');
  assert.equal(tabAccessibilityLabel('Compare', 'compare', 'en', 4), 'Compare, 4 items');
  assert.equal(tabAccessibilityLabel('المحفوظات', 'saved', 'ar', 3), 'المحفوظات');
  assert.equal(tabAccessibilityLabel('Compare', 'compare', 'en', 1.5), 'Compare');
});

test('tab bar source wires the count-aware helper instead of the visible title alone', () => {
  const tabs = readFileSync(new URL('../app/(tabs)/_layout.tsx', import.meta.url), 'utf8');
  assert.match(
    tabs,
    /accessibilityLabel=\{tabAccessibilityLabel\(titles\[route\.name\] \?\? '', route\.name, appState\.language, appState\.compareIds\.length\)\}/,
  );
  assert.doesNotMatch(tabs, /accessibilityLabel=\{titles\[route\.name\]\}/);
});

test('Arabic count labels work when the runtime has no Intl.PluralRules', () => {
  const original = Object.getOwnPropertyDescriptor(Intl, 'PluralRules');
  Object.defineProperty(Intl, 'PluralRules', { configurable: true, writable: true, value: undefined });
  try {
    assert.equal(Intl.PluralRules, undefined);
    assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 1), 'قارني، قطعة واحدة');
    assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 2), 'قارني، قطعتان');
    assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 3), 'قارني، ٣ قطع');
    assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 4), 'قارني، ٤ قطع');
    assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 11), 'قارني، ١١ قطعة');
    assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 101), 'قارني، ١٠١ قطعة');
    assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 102), 'قارني، ١٠٢ قطعة');
    assert.equal(tabAccessibilityLabel('قارني', 'compare', 'ar', 103), 'قارني، ١٠٣ قطع');
    assert.equal(tabAccessibilityLabel('Compare', 'compare', 'en', 2), 'Compare, 2 items');
  } finally {
    if (original) Object.defineProperty(Intl, 'PluralRules', original);
    else Reflect.deleteProperty(Intl, 'PluralRules');
  }
});
