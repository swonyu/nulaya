import type { CatalogCoverage, CatalogSearchOptions, Language, SearchScope, SearchSource } from '../../../../packages/core/index.ts';
import type { WebResult } from './api.ts';

/** This capable client opts in explicitly; the server still checks merchant/model eligibility. */
export function catalogRequestOptions(source: SearchScope): CatalogSearchOptions {
  return source === 'web' || source === 'all' ? { catalog: 'merchant-v1' } : {};
}

/** A later indexed page cannot relabel a catalog observation already on screen. */
export function mergeSearchRows(previous: readonly WebResult[], incoming: readonly WebResult[], page: number): WebResult[] {
  const byUrl = new Map<string, WebResult>();
  for (const row of page <= 1 ? incoming : [...previous, ...incoming]) {
    const existing = byUrl.get(row.url);
    if (existing?.verification === 'catalog-result' && row.verification !== 'catalog-result') continue;
    byUrl.set(row.url, row);
  }
  return [...byUrl.values()];
}

/** Provider IDs are unique within a parsed page, not necessarily across pages.
 * Keep ordinary selectors intact, and allocate view-only aliases for collisions
 * without changing a provider observation, its URL, or its saved-link identity.
 */
export function searchResultControlIds(rows: readonly WebResult[]): string[] {
  const reserved = new Set(rows.map(row => row.id));
  const used = new Set<string>();
  let serial = 0;
  return rows.map(row => {
    if (!used.has(row.id)) {
      used.add(row.id);
      return row.id;
    }
    let alias: string;
    do { alias = 'local-result-' + ++serial; } while (reserved.has(alias) || used.has(alias));
    used.add(alias);
    return alias;
  });
}

/** Same-title rows from the same host need a view-local distinction for
 * spoken actions. Never use URL paths or identifiers as spoken copy. */
export function searchResultNameOrdinals(rows: readonly WebResult[]): ({ position: number; total: number } | null)[] {
  const keyFor = (row: WebResult) => JSON.stringify([row.title.normalize('NFC').toLowerCase(), row.domain.toLowerCase()]);
  const totals = new Map<string, number>();
  const seen = new Map<string, number>();
  for (const row of rows) {
    const key = keyFor(row);
    totals.set(key, (totals.get(key) ?? 0) + 1);
  }
  return rows.map(row => {
    const key = keyFor(row);
    const total = totals.get(key)!;
    if (total < 2) return null;
    const position = (seen.get(key) ?? 0) + 1;
    seen.set(key, position);
    return { position, total };
  });
}

/** Catalog is page-one only; later indexed coverage cannot erase that observation. */
export function retainCatalogCoverage(page: number, previous: CatalogCoverage | undefined,
  incoming: CatalogCoverage | undefined): CatalogCoverage | undefined {
  return page <= 1 ? incoming : previous;
}

export function searchResultDisclaimer(verification: WebResult['verification'], source: SearchSource, language: Language): string {
  if (verification === 'catalog-result') return language === 'ar'
    ? 'من كتالوج آيا؛ أكّدي السعر والتوفّر من صفحة المتجر.'
    : "Aya catalog result; check the shop's page for current price and availability.";
  if (source !== 'web') return language === 'ar'
    ? 'نتيجة بحث لصفحة عامة؛ السعر والتوفر غير مؤكدين.'
    : 'Public-page search result; price and stock are unconfirmed.';
  return language === 'ar'
    ? 'وصف من محرك البحث؛ السعر والتوفر لم يُفحصا بعد.'
    : 'Search-engine description; price and stock have not been checked yet.';
}

export function searchCoverageDisclosure(hasCatalogRows: boolean, language: Language): string {
  if (hasCatalogRows) return language === 'ar'
    ? 'النتائج من كتالوج آيا ومن الصفحات العامة المفهرسة المتاحة. قد يغيب المحتوى الخاص أو المحجوب. أكّدي السعر والتوفّر من صفحة المتجر.'
    : "Results come from Aya's catalog and any available indexed public pages. Private or blocked content may be missing. Confirm prices and availability with the shop.";
  return language === 'ar'
    ? 'النتائج المعروضة من الصفحات العامة المفهرسة. المحتوى الخاص أو المحجوب قد لا يظهر، وقد تطلب المنصة تسجيل الدخول. أكّدي الأسعار لدى المتجر.'
    : 'These results are indexed public pages. Private or blocked content may be missing, and the source may require sign-in. Confirm prices with the shop.';
}

/** Zero matches describes this lookup, never the merchant's entire inventory or stock. */
export function catalogStatusText(coverage: CatalogCoverage | undefined, language: Language): string {
  if (!coverage || (coverage.status === 'not-attempted' && coverage.reason === 'ineligible')) return '';
  if (coverage.status === 'ok') return coverage.resultCount ? '' : language === 'ar'
    ? 'لم يظهر تطابق للموديل في هذا البحث داخل كتالوج آيا.'
    : "No exact model match appeared in this search of Aya's catalog.";
  if (coverage.status === 'unavailable' && coverage.reason === 'rate-limited') return language === 'ar'
    ? 'متجر آيا يحدّ من طلبات البحث مؤقتًا. حاولي لاحقًا.'
    : 'Aya is temporarily limiting catalog searches. Try again later.';
  return language === 'ar'
    ? 'تعذّر البحث في كتالوج آيا الآن.'
    : "Aya's catalog could not be searched right now.";
}
