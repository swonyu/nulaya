import { modelCodes, modelLabelBeforeCode, modelTerms, normalizeSearch, queryMatches } from './index.ts';
import {
  POPULARITY_SOURCES,
  type PopularityFeed,
  type PopularityItem,
  type PopularitySource,
} from './popularity.ts';

export type ShopListMatch = {
  item: PopularityItem;
  source: PopularitySource;
  merchant: (typeof POPULARITY_SOURCES)[number];
};

/**
 * Match only the titles and shop names in an already validated feed.
 * No network requests, prices, size filtering or national-ranking inference.
 * Keep the original item, source dates and stale status for the caller to display.
 */
export function searchShopLists(feed: PopularityFeed, query: string): ShopListMatch[] {
  const input = query.normalize('NFKC');
  // A cleared field browses the available lists. Punctuation alone is not a match.
  if (input.trim() && !normalizeSearch(input)) return [];
  const codes = modelCodes(input);
  const words = modelTerms(input).reduceRight((text, term) => {
    const start = term.index;
    if (start === undefined) return text;
    const prefix = text.slice(0, start).replace(modelLabelBeforeCode, '');
    return prefix + ' ' + text.slice(start + term[0].length);
  }, input);

  return feed.sources.flatMap(source => {
    if (source.status === 'unavailable') return [];
    const merchant = POPULARITY_SOURCES.find(candidate => candidate.id === source.id);
    if (!merchant) return [];
    return source.items.flatMap(item => {
      // A complete title code is required: S798 must not also select S7980.
      // Do not infer a code from the URL, which may differ from the shop's title.
      const titleCodes = modelCodes(item.title);
      if (!codes.every(code => titleCodes.includes(code))) return [];
      const text = normalizeSearch([item.title, merchant.name.ar, merchant.name.en].join(' '));
      return queryMatches(text, words) ? [{ item, source, merchant }] : [];
    });
  });
}
