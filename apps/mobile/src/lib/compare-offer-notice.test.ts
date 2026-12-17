import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  compareOfferNoticeAfter,
  compareOfferSaveFailure,
  retainedNoticeText,
} from './compare-offer-notice.ts';

// Tests 1–2 execute the pure helper. The screen check only reads source text.
// It does not mount Compare, AppProvider, or a screen reader.

test('a failed compare choice follows the active language instead of the language at the tap', () => {
  const recorded = compareOfferNoticeAfter(false);
  assert.equal(recorded, compareOfferSaveFailure);
  const frozenEnglish = retainedNoticeText(compareOfferSaveFailure, 'en');
  assert.equal(frozenEnglish, 'Your choice could not be saved. Please try again.');
  assert.equal(retainedNoticeText(recorded!, 'ar'), 'تعذّر حفظ اختيارك. حاولي مجددًا.');
  assert.notEqual(frozenEnglish, retainedNoticeText(recorded!, 'ar'));
  assert.equal(retainedNoticeText(recorded!, 'en'), frozenEnglish);
});

test('saving the choice, or a later successful comparison edit, dismisses the failure', () => {
  assert.equal(compareOfferNoticeAfter(true), null);
});

test('compare.tsx source keeps a bilingual notice and clears it only after synchronous commit success', () => {
  const compare = readFileSync(new URL('../app/(tabs)/compare.tsx', import.meta.url), 'utf8');
  const store = readFileSync(new URL('./store.tsx', import.meta.url), 'utf8');
  assert.match(compare, /const nextNotice = compareOfferNoticeAfter\(setSelectedOffer\(p\.id, offer\.id\)\)/);
  assert.match(compare, /setNotice\(nextNotice\)/);
  assert.match(compare, /if \(!nextNotice\) setExpandedOptions/);
  assert.match(compare, /retainedNoticeText\(notice, state\.language\)/);
  // The live region moved into the shared mounted host. The real browser
  // journeys also check its rendered polite semantics and retained DOM identity.
  const noticeRegion = readFileSync(new URL('../components/action-notice-region.tsx', import.meta.url), 'utf8');
  assert.match(noticeRegion, /accessibilityLiveRegion="polite"/);
  assert.doesNotMatch(compare, /setNotice\(t\(/);
  assert.doesNotMatch(compare, /useState(?:<[^>]+>)?\(''\)/);
  assert.match(compare, /if \(setCompared\(p\.id, false\)\) setNotice\(compareOfferNoticeAfter\(true\)\)/);
  assert.match(compare, /if \(clearCompare\(\)\) setNotice\(compareOfferNoticeAfter\(true\)\)/);
  assert.match(compare, /minWidth: Platform\.OS === 'android' \? 48 : undefined/);
  assert.match(compare, /minHeight: Platform\.OS === 'android' \? 48 : 44/);
  assert.match(store, /clearCompare:\(\)=>boolean/);
  assert.doesNotMatch(store, /clearCompare:\(\)=>void/);
  assert.doesNotMatch(store, /clearCompare:\(\)=>\{commit/);
});
