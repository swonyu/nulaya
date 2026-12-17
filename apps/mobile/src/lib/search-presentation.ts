/**
 * Search-screen presentation decisions. This module does not fetch, cache,
 * or reinterpret provider warnings. The screen keeps a later page only when
 * that page actually continues the results already shown.
 */

export type SearchResponseStatus = 'ok' | 'partial' | 'unconfigured' | 'unavailable';

export type SearchPageDecision = 'replace' | 'keep-and-fail';

/**
 * A later page with no rows is a real end only when the service says `ok`.
 * Partial, unavailable, and unconfigured pages did not finish retrieval, so
 * the screen must keep the earlier rows and the earlier next-page token.
 * The first page always replaces, including an honest empty or unavailable result.
 */
export function acceptSearchPage(
  page: number,
  status: SearchResponseStatus,
  incomingCount: number,
): SearchPageDecision {
  if (page > 1 && incomingCount === 0 && status !== 'ok') return 'keep-and-fail';
  return 'replace';
}

export type SearchFailureTarget = 'none' | 'request' | 'continuation';

/** An aborted request is not a failure. Only the first page fails the whole search. */
export function searchFailureTarget(page: number, aborted: boolean): SearchFailureTarget {
  if (aborted) return 'none';
  if (page > 1) return 'continuation';
  return 'request';
}

export type SearchJourneyInput = {
  loading: boolean;
  attempted: boolean;
  resultCount: number;
  responseStatus: SearchResponseStatus | null;
  requestError: boolean;
  continuationPage: number | null;
  /** True when an earlier accepted page in this result list was partial. */
  resultsIncomplete?: boolean;
};

export type SearchEmptyKind = 'incomplete' | 'no-matches';

export type SearchJourneyState = {
  showLoading: boolean;
  showLoadingMore: boolean;
  showContinuation: boolean;
  totalFailure: boolean;
  showPartialResults: boolean;
  showResults: boolean;
  showEmpty: boolean;
  emptyKind: SearchEmptyKind | null;
};

export function searchJourneyState(input: SearchJourneyInput): SearchJourneyState {
  const { loading, attempted, resultCount, responseStatus, requestError, continuationPage } = input;
  const resultsIncomplete = input.resultsIncomplete === true;
  const showLoading = loading && resultCount === 0;
  const showLoadingMore = loading && resultCount > 0;
  const showResults = resultCount > 0;
  const failedStatus = responseStatus === 'unconfigured' || responseStatus === 'unavailable';
  // Rows already on screen are never replaced by the whole-search unavailable state.
  const totalFailure = !loading && resultCount === 0 && (failedStatus || requestError);
  const showContinuation = !loading && continuationPage !== null && resultCount > 0;
  // A later ok page must not hide incompleteness that still applies to rows on screen.
  const showPartialResults = (responseStatus === 'partial' || resultsIncomplete) && resultCount > 0;
  // A continuation marker with no rows is inconsistent. The response status decides instead.
  const showEmpty = responseStatus !== null
    && attempted
    && !loading
    && !totalFailure
    && resultCount === 0
    && !showContinuation;
  const emptyKind: SearchEmptyKind | null = !showEmpty
    ? null
    : responseStatus === 'partial' ? 'incomplete' : 'no-matches';
  return {
    showLoading,
    showLoadingMore,
    showContinuation,
    totalFailure,
    showPartialResults,
    showResults,
    showEmpty,
    emptyKind,
  };
}

/**
 * Page 1 replaces the disclosure. A later accepted page keeps an earlier
 * partial disclosure, and adds its own when that later page is partial.
 * Call this only for a page that was accepted into the shown list.
 */
export function retainShownPartial(
  page: number,
  previous: boolean,
  incomingStatus: SearchResponseStatus,
): boolean {
  const incoming = incomingStatus === 'partial';
  if (page <= 1) return incoming;
  return previous || incoming;
}

export type IncompleteSearchSource = 'web' | 'instagram' | 'x';

/** Named gaps stay with the rows already shown. A new first page starts again. */
export function retainIncompleteSources(
  page: number,
  previous: readonly IncompleteSearchSource[],
  incoming: readonly IncompleteSearchSource[],
): IncompleteSearchSource[] {
  const next = page <= 1 ? incoming : [...previous, ...incoming];
  const seen = new Set<IncompleteSearchSource>();
  const kept: IncompleteSearchSource[] = [];
  for (const source of next) {
    if (source !== 'web' && source !== 'instagram' && source !== 'x') continue;
    if (seen.has(source)) continue;
    seen.add(source);
    kept.push(source);
  }
  return kept;
}

/** Arabic UI needs an embedded LTR run only when the submitted query contains Latin letters. */
export function searchQueryNeedsInlineDirection(rtl: boolean, query: string): boolean {
  return rtl && /[A-Za-z]/.test(query);
}

/** The accessible name repeats the disclaimer the row already shows. It does not add a new claim. */
export function searchResultAccessibleName(title: string, disclaimer: string): string {
  const cleanTitle = title.trim();
  const cleanDisclaimer = disclaimer.trim();
  if (!cleanTitle) return cleanDisclaimer;
  if (!cleanDisclaimer) return cleanTitle;
  return `${cleanTitle}. ${cleanDisclaimer}`;
}

const LRI = '\u2066';
const PDI = '\u2069';

function labelHasLatin(label: string): boolean {
  return /[A-Za-z]/.test(label);
}

/**
 * Joins source labels and the sentence period.
 * Arabic-only and English lists stay plain, with the period after the list.
 * In Arabic, a Latin label is an isolated LTR run. When that label is last,
 * the period stays inside the isolate: a period after the isolate paints on
 * the left of the letter under direction:rtl.
 */
function joinIncompleteSourceLabels(rtl: boolean, labels: readonly string[]): string {
  const separator = rtl ? '، ' : ', ';
  const lastIsLatin = rtl && labels.length > 0 && labelHasLatin(labels[labels.length - 1]);
  const parts = labels.map((label, index) => {
    if (!rtl || !labelHasLatin(label)) return label;
    if (index === labels.length - 1) return `${LRI}${label}.${PDI}`;
    return `${LRI}${label}${PDI}`;
  });
  return parts.join(separator) + (lastIsLatin ? '' : '.');
}

export type IncompleteSourceSentenceKind = 'partial' | 'empty';

/** Visible incomplete-search copy. Labels are already in the active language. */
export function incompleteSourcesSentence(
  rtl: boolean,
  labels: readonly string[],
  kind: IncompleteSourceSentenceKind,
): string {
  const list = labels.length ? joinIncompleteSourceLabels(rtl, labels) : '';
  if (kind === 'partial') {
    if (!list) {
      return rtl
        ? 'البحث غير مكتمل. تصفّحي النتائج المتاحة أو حاولي مجددًا.'
        : 'Search is incomplete. Browse available results or try again.';
    }
    return rtl
      ? 'البحث غير مكتمل في: ' + list + ' تصفّحي المتاح أو حاولي مجددًا.'
      : 'Search is incomplete for: ' + list + ' Browse available results or try again.';
  }
  const named = list ? (rtl ? ' البحث غير مكتمل في: ' + list : ' Search is incomplete for: ' + list) : '';
  return rtl
    ? 'لا تتوفر نتائج يمكن عرضها.' + named + ' حاولي مجددًا أو واصلي البحث في المتصفح.'
    : 'No usable results are available.' + named + ' Try again or continue in your browser.';
}

export type SearchTextRun = { text: string; isolate: boolean };

const LATIN_RUN = /[A-Za-z0-9.,:;!?'"’”\-–/&+@#%()[\]_~= ]/;
const RTL_STRONG = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/**
 * Splits an API title or snippet so a sentence period stays with its Latin
 * word in Arabic layout. The pieces join back to the original string.
 * A period inside a domain or a decimal is not a sentence period.
 */
export function searchResultTextRuns(rtl: boolean, value: string): SearchTextRun[] {
  if (!rtl || !/[A-Za-z]/.test(value)) return [{ text: value, isolate: false }];
  const spans: { start: number; end: number }[] = [];
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== '.') continue;
    const previous = value[index - 1] ?? '';
    const following = value[index + 1] ?? '';
    if (/[A-Za-z0-9]/.test(previous) && /[A-Za-z0-9]/.test(following)) continue;
    let strong = index + 1;
    while (strong < value.length && /[\s\u00A0]/.test(value[strong])) strong += 1;
    if (strong < value.length && !RTL_STRONG.test(value[strong])) continue;
    let start = index;
    while (start > 0 && LATIN_RUN.test(value[start - 1])) start -= 1;
    while (start < index && value[start] === ' ') start += 1;
    if (!/[A-Za-z]/.test(value.slice(start, index))) continue;
    spans.push({ start, end: index + 1 });
  }
  if (spans.length === 0) return [{ text: value, isolate: false }];
  const merged: { start: number; end: number }[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ start: span.start, end: span.end });
  }
  const runs: SearchTextRun[] = [];
  let cursor = 0;
  for (const span of merged) {
    if (span.start > cursor) runs.push({ text: value.slice(cursor, span.start), isolate: false });
    runs.push({ text: value.slice(span.start, span.end), isolate: true });
    cursor = span.end;
  }
  if (cursor < value.length) runs.push({ text: value.slice(cursor), isolate: false });
  return runs;
}

/**
 * Merchant text can stay in its original language after the interface changes.
 * Use its dominant written script; model codes, digits and punctuation do not
 * decide the voice. A tie keeps the interface language, and callers may override.
 */
export function searchCopyAccessibilityLanguage(value: string, fallback: 'ar' | 'en'): 'ar-SA' | 'en' {
  const words = value.normalize('NFKD').replace(
    /\b(?=[A-Za-z0-9-]*[A-Za-z])(?=[A-Za-z0-9-]*[0-9])[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\b/g, '',
  );
  const letters = Array.from(words).filter(letter => /\p{Letter}/u.test(letter));
  const arabic = letters.filter(letter => /\p{Script=Arabic}/u.test(letter)).length;
  const latin = letters.filter(letter => /\p{Script=Latin}/u.test(letter)).length;
  if (arabic !== latin) return arabic > latin ? 'ar-SA' : 'en';
  return fallback === 'ar' ? 'ar-SA' : 'en';
}
