import {sanitizeUrl, localize, shareDisplayText} from '../../../../packages/core/index.ts';
import {resolveProductOffer, type State} from './persistence.ts';
import {savedProductIds} from './ui-saved-search.ts';

export type SavedLinksCopy = {title: string; message: string; count: number};
/** A readable copy of all saved links, independent of the visible search/filter. */
export function savedLinksCopy(state: State): SavedLinksCopy {
  const entries: {title: string; url: string}[] = [], seen = new Set<string>();
  const fallbackTitle = state.language === 'ar' ? 'رابط محفوظ' : 'Saved link';
  const add = (title: string, value: string) => {
    const url = sanitizeUrl(value);
    if (!url || seen.has(url)) return;
    seen.add(url);
    entries.push({title: shareDisplayText(title, 240) || fallbackTitle, url});
  };
  for (const id of savedProductIds(state)) {
    const product = state.products[id];
    const chosen = resolveProductOffer(product, state.selectedOfferIds[id]).offer;
    add(localize(product.title, state.language), chosen?.url || product.sourceUrl);
  }
  for (const link of state.links) add(link.title, link.url);
  const title = state.language === 'ar' ? 'روابطي المحفوظة في نولايا' : 'My saved Nulaya links';
  const note = state.language === 'ar'
    ? 'نسخة من روابط القطع والمتاجر. تحققي من التفاصيل الحالية لدى المصدر.'
    : 'A copy of product and shop links. Check current details at the source.';
  return {title, count: entries.length,
    message: [title, note, ...entries.map((entry, i) => (i + 1) + '. ' + entry.title + '\n' + entry.url)].join('\n\n')};
}
