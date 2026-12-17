import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptSearchPage,
  incompleteSourcesSentence,
  searchFailureTarget,
  searchJourneyState,
  retainIncompleteSources,
  retainShownPartial,
  searchQueryNeedsInlineDirection,
  searchResultAccessibleName,
  searchResultTextRuns,
  type SearchJourneyInput,
} from './search-presentation.ts';

const base: SearchJourneyInput = {
  loading: false,
  attempted: true,
  resultCount: 0,
  responseStatus: null,
  requestError: false,
  continuationPage: null,
};

test('the first page always replaces, including empty partial and unavailable', () => {
  for (const status of ['ok', 'partial', 'unavailable', 'unconfigured'] as const) {
    assert.equal(acceptSearchPage(1, status, 0), 'replace');
    assert.equal(acceptSearchPage(1, status, 4), 'replace');
  }
});

test('a later empty page is kept only when retrieval did not succeed', () => {
  assert.equal(acceptSearchPage(2, 'partial', 0), 'keep-and-fail');
  assert.equal(acceptSearchPage(2, 'unavailable', 0), 'keep-and-fail');
  assert.equal(acceptSearchPage(2, 'unconfigured', 0), 'keep-and-fail');
  assert.equal(acceptSearchPage(3, 'ok', 0), 'replace', 'ok with no new rows is the end of results');
  assert.equal(acceptSearchPage(2, 'partial', 1), 'replace');
  assert.equal(acceptSearchPage(2, 'ok', 2), 'replace');
});

test('only an active first-page failure is a whole-search failure', () => {
  assert.equal(searchFailureTarget(1, false), 'request');
  assert.equal(searchFailureTarget(2, false), 'continuation');
  assert.equal(searchFailureTarget(2, true), 'none');
  assert.equal(searchFailureTarget(1, true), 'none');
});

test('first-page connection and unavailable states are not no-match empties', () => {
  const error = searchJourneyState({ ...base, requestError: true });
  assert.equal(error.totalFailure, true);
  assert.equal(error.showEmpty, false);
  assert.equal(error.emptyKind, null);
  const unavailable = searchJourneyState({ ...base, responseStatus: 'unavailable' });
  assert.equal(unavailable.totalFailure, true);
  assert.equal(unavailable.emptyKind, null);
  const unconfigured = searchJourneyState({ ...base, responseStatus: 'unconfigured' });
  assert.equal(unconfigured.totalFailure, true);
});

test('first-page partial with no rows is incomplete, and ok with no rows is no-match', () => {
  const incomplete = searchJourneyState({ ...base, responseStatus: 'partial' });
  assert.equal(incomplete.totalFailure, false);
  assert.equal(incomplete.showEmpty, true);
  assert.equal(incomplete.emptyKind, 'incomplete');
  const none = searchJourneyState({ ...base, responseStatus: 'ok' });
  assert.equal(none.showEmpty, true);
  assert.equal(none.emptyKind, 'no-matches');
  assert.equal(none.totalFailure, false);
});

test('partial rows stay visible and are not a whole-search failure', () => {
  const partial = searchJourneyState({ ...base, resultCount: 3, responseStatus: 'partial' });
  assert.equal(partial.showPartialResults, true);
  assert.equal(partial.showResults, true);
  assert.equal(partial.totalFailure, false);
  assert.equal(partial.showEmpty, false);
  assert.equal(partial.showContinuation, false);
});

test('a failed later page keeps rows and does not become unavailable, empty, or incomplete', () => {
  const failed = searchJourneyState({
    ...base,
    resultCount: 2,
    responseStatus: 'ok',
    continuationPage: 2,
  });
  assert.equal(failed.showContinuation, true);
  assert.equal(failed.showResults, true);
  assert.equal(failed.showPartialResults, false);
  assert.equal(failed.totalFailure, false);
  assert.equal(failed.showEmpty, false);
  assert.equal(failed.emptyKind, null);
  const hiddenWhileLoading = searchJourneyState({
    ...base,
    loading: true,
    resultCount: 2,
    continuationPage: 2,
    responseStatus: 'ok',
  });
  assert.equal(hiddenWhileLoading.showContinuation, false);
  assert.equal(hiddenWhileLoading.showLoadingMore, true);
  assert.equal(hiddenWhileLoading.totalFailure, false);
});

test('loading the first page hides empty and unavailable copy', () => {
  const loading = searchJourneyState({
    ...base,
    loading: true,
    requestError: true,
    responseStatus: 'unavailable',
  });
  assert.equal(loading.showLoading, true);
  assert.equal(loading.totalFailure, false);
  assert.equal(loading.showEmpty, false);
  assert.equal(loading.showLoadingMore, false);
});

test('a continuation flag without rows falls back to the response, and cancel stays quiet', () => {
  const inconsistent = searchJourneyState({ ...base, responseStatus: 'partial', continuationPage: 2 });
  assert.equal(inconsistent.showContinuation, false);
  assert.equal(inconsistent.emptyKind, 'incomplete');
  const canceled = searchJourneyState({ ...base, attempted: true });
  assert.equal(canceled.totalFailure, false);
  assert.equal(canceled.showEmpty, false);
  assert.equal(canceled.showContinuation, false);
  assert.equal(canceled.showLoading, false);
});

test('a later complete page keeps an earlier partial disclosure and its source gaps', () => {
  assert.equal(retainShownPartial(1, true, 'ok'), false);
  assert.equal(retainShownPartial(1, false, 'partial'), true);
  assert.equal(retainShownPartial(2, true, 'ok'), true);
  assert.equal(retainShownPartial(2, false, 'partial'), true);
  assert.equal(retainShownPartial(2, false, 'ok'), false);
  assert.deepEqual(retainIncompleteSources(1, ['instagram'], ['web']), ['web']);
  assert.deepEqual(retainIncompleteSources(2, ['instagram'], ['web', 'instagram']), ['instagram', 'web']);
  assert.deepEqual(retainIncompleteSources(2, [], []), []);
  const kept = searchJourneyState({
    ...base,
    resultCount: 4,
    responseStatus: 'ok',
    resultsIncomplete: true,
  });
  assert.equal(kept.showPartialResults, true);
  assert.equal(kept.showResults, true);
  assert.equal(kept.totalFailure, false);
  assert.equal(kept.showEmpty, false);
  const quietEnd = searchJourneyState({ ...base, resultCount: 0, responseStatus: 'ok', resultsIncomplete: true });
  assert.equal(quietEnd.showPartialResults, false);
  assert.equal(quietEnd.emptyKind, 'no-matches');
});

test('Latin text inside an Arabic query is the only inline-direction case', () => {
  assert.equal(searchQueryNeedsInlineDirection(true, 'عباية'), false);
  assert.equal(searchQueryNeedsInlineDirection(true, 'frozen page query'), true);
  assert.equal(searchQueryNeedsInlineDirection(true, 'عباية Zara'), true);
  assert.equal(searchQueryNeedsInlineDirection(false, 'frozen page query'), false);
  assert.equal(searchQueryNeedsInlineDirection(true, ''), false);
});

test('a result name repeats the visible unconfirmed-price disclaimer', () => {
  const disclaimer = 'Search-engine description; price and stock have not been checked yet.';
  assert.equal(searchResultAccessibleName('Kept first page result', disclaimer), `Kept first page result. ${disclaimer}`);
  assert.equal(searchResultAccessibleName('  العنوان  ', '  وصف.  '), 'العنوان. وصف.');
  assert.equal(searchResultAccessibleName('Title only', '   '), 'Title only');
});

test('Arabic incomplete copy isolates a trailing Latin source and leaves Arabic-only copy unchanged', () => {
  const lri = '\u2066';
  const pdi = '\u2069';
  assert.equal(
    incompleteSourcesSentence(true, ['إنستغرام'], 'partial'),
    'البحث غير مكتمل في: إنستغرام. تصفّحي المتاح أو حاولي مجددًا.',
  );
  assert.equal(
    incompleteSourcesSentence(true, [], 'partial'),
    'البحث غير مكتمل. تصفّحي النتائج المتاحة أو حاولي مجددًا.',
  );
  assert.equal(
    incompleteSourcesSentence(true, ['X'], 'partial'),
    'البحث غير مكتمل في: ' + lri + 'X.' + pdi + ' تصفّحي المتاح أو حاولي مجددًا.',
  );
  assert.equal(
    incompleteSourcesSentence(true, ['إنستغرام', 'X'], 'partial'),
    'البحث غير مكتمل في: إنستغرام، ' + lri + 'X.' + pdi + ' تصفّحي المتاح أو حاولي مجددًا.',
  );
  assert.equal(
    incompleteSourcesSentence(true, ['X', 'إنستغرام'], 'partial'),
    'البحث غير مكتمل في: ' + lri + 'X' + pdi + '، إنستغرام. تصفّحي المتاح أو حاولي مجددًا.',
  );
  assert.equal(
    incompleteSourcesSentence(true, ['إنستغرام', 'X', 'المواقع'], 'partial'),
    'البحث غير مكتمل في: إنستغرام، ' + lri + 'X' + pdi + '، المواقع. تصفّحي المتاح أو حاولي مجددًا.',
  );
  assert.equal(
    incompleteSourcesSentence(true, ['المواقع', 'إنستغرام', 'X'], 'empty'),
    'لا تتوفر نتائج يمكن عرضها. البحث غير مكتمل في: المواقع، إنستغرام، ' + lri + 'X.' + pdi + ' حاولي مجددًا أو واصلي البحث في المتصفح.',
  );
  assert.equal(
    incompleteSourcesSentence(true, ['إنستغرام'], 'empty'),
    'لا تتوفر نتائج يمكن عرضها. البحث غير مكتمل في: إنستغرام. حاولي مجددًا أو واصلي البحث في المتصفح.',
  );
  assert.equal(
    incompleteSourcesSentence(true, [], 'empty'),
    'لا تتوفر نتائج يمكن عرضها. حاولي مجددًا أو واصلي البحث في المتصفح.',
  );
  assert.equal(incompleteSourcesSentence(true, ['إنستغرام'], 'partial').includes(lri), false);
  assert.equal(
    incompleteSourcesSentence(false, ['X'], 'partial'),
    'Search is incomplete for: X. Browse available results or try again.',
  );
  assert.equal(
    incompleteSourcesSentence(false, ['Websites', 'Instagram', 'X'], 'empty'),
    'No usable results are available. Search is incomplete for: Websites, Instagram, X. Try again or continue in your browser.',
  );
  assert.equal(
    incompleteSourcesSentence(false, [], 'partial'),
    'Search is incomplete. Browse available results or try again.',
  );
  assert.equal(incompleteSourcesSentence(false, ['X'], 'partial').includes(lri), false);
});

test('Arabic result text keeps a sentence period with its Latin word', () => {
  const joined = (value: string) => searchResultTextRuns(true, value).map(run => run.text).join('');
  const cases: [string, { text: string; isolate: boolean }[]][] = [
    ['عباية من X.', [
      { text: 'عباية من ', isolate: false },
      { text: 'X.', isolate: true },
    ]],
    ['وصف قصير من X. التفاصيل لدى المتجر.', [
      { text: 'وصف قصير من ', isolate: false },
      { text: 'X.', isolate: true },
      { text: ' التفاصيل لدى المتجر.', isolate: false },
    ]],
    ['عباية Nike.', [
      { text: 'عباية ', isolate: false },
      { text: 'Nike.', isolate: true },
    ]],
    ['Search result.', [
      { text: 'Search result.', isolate: true },
    ]],
    ['Breathable linen for summer. قماش كِتَان صيفي.', [
      { text: 'Breathable linen for summer.', isolate: true },
      { text: ' قماش كِتَان صيفي.', isolate: false },
    ]],
    ['كتان صيفي — summer linen. SAR 123 نص', [
      { text: 'كتان صيفي — summer linen. SAR 123 نص', isolate: false },
    ]],
    ['عباية من X.com للمتجر', [
      { text: 'عباية من X.com للمتجر', isolate: false },
    ]],
    ['السعر 99.99 ريال', [
      { text: 'السعر 99.99 ريال', isolate: false },
    ]],
    ['من https://x.com. التفاصيل', [
      { text: 'من ', isolate: false },
      { text: 'https://x.com.', isolate: true },
      { text: ' التفاصيل', isolate: false },
    ]],
    ['من X. ثم Nike. نهاية', [
      { text: 'من ', isolate: false },
      { text: 'X.', isolate: true },
      { text: ' ثم ', isolate: false },
      { text: 'Nike.', isolate: true },
      { text: ' نهاية', isolate: false },
    ]],
    ['hello. world.', [
      { text: 'hello. world.', isolate: true },
    ]],
    ['price 99. ريال', [
      { text: 'price 99.', isolate: true },
      { text: ' ريال', isolate: false },
    ]],
  ];
  for (const [value, expected] of cases) {
    const runs = searchResultTextRuns(true, value);
    assert.deepEqual(runs, expected, value);
    assert.equal(joined(value), value);
    assert.equal(runs.some(run => run.text.includes('\u2066') || run.text.includes('\u2069')), false);
    assert.deepEqual(searchResultTextRuns(false, value), [{ text: value, isolate: false }]);
  }
});


test('merchant speech language follows strong content, including model codes and Arabic presentation forms', async () => {
  const { searchCopyAccessibilityLanguage: language } = await import('./search-presentation.ts');
  for (const fallback of ['ar', 'en'] as const) {
    assert.equal(language('عباية تجريبية بنية - MWT5284', fallback), 'ar-SA');
    assert.equal(language('MWT5284 عباية', fallback), 'ar-SA');
    assert.equal(language('Black embroidered abaya ٥٤', fallback), 'en');
    assert.equal(language('عَبَايَة', fallback), 'ar-SA');
    assert.equal(language('ﻋﺒﺎﻳﺔ', fallback), 'ar-SA');
    assert.equal(language('Crème linen abaya', fallback), 'en');
    assert.equal(language('عباية brown', fallback), fallback === 'ar' ? 'ar-SA' : 'en');
    assert.equal(language('304.35 / ٥٤ / MWT5284', fallback), fallback === 'ar' ? 'ar-SA' : 'en');
  }
});
