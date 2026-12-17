import { normalizeSearch, queryMatches } from '../../../../packages/core/index.ts';
import type { State } from './persistence.ts';

export const favoriteUpdateErrors = {
  full: { ar: 'وصلتِ إلى حد ٢٠٠ قطعة محفوظة. أزيلي قطعة ثم حاولي مجددًا.',
    en: 'You have 200 saved items. Remove one to save another.' },
  unavailable: { ar: 'تعذّر تحديث المحفوظات. حاولي مجددًا.',
    en: 'Your saved items could not be updated. Try again.' },
} as const;

export const savedLinkRemovalFailure = {
  ar: 'تعذّر إزالة الرابط من المحفوظات. حاولي مجددًا.',
  en: 'The saved link could not be removed. Try again.',
} as const;

/** A price target is a saved choice even when its product has no heart. */
export function savedProductIds(state: Pick<State, 'favoriteIds' | 'targets' | 'products'>): string[] {
  return [...new Set([...state.favoriteIds, ...Object.keys(state.targets)])]
    .filter(id => Object.hasOwn(state.products, id));
}

/** Keep the same Arabic/English matching rules for saved product and page discovery. */
export function filterSavedLinks<T extends { title: string; domain: string; url: string; snippet?: string }>(links: T[], query: string): T[] {
  const normalized = normalizeSearch(query);
  if (!normalized) return links;
  // Keep URL/domain/path lookups contiguous; ordinary words share product matching.
  const literalLookup = /[.:/?#&=%]/.test(query);
  return links.filter(link => {
    const text = normalizeSearch([link.title, link.domain, link.url, link.snippet || ''].join(' '));
    return literalLookup ? text.includes(normalized) : queryMatches(text, normalized);
  });
}
