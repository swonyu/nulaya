import { isSafeEntityId, localize, sanitizeUrl, shareDisplayText } from '../../../../packages/core/index.ts';
import type { State } from './persistence.ts';

export type ComparisonShareSource = Pick<State, 'language' | 'compareIds' | 'products' | 'selectedOfferIds'>;
export type ComparisonShareCopy = Readonly<{
  title: string;
  message: string;
  count: number;
  /** Local preview identity only; never included in the platform share content. */
  binding: string;
}>;

/** Only the deliberate comparison and its explicitly stored offers enter the copy. */
export function comparisonShareCopy(source: ComparisonShareSource): ComparisonShareCopy | null {
  const { language, compareIds, products, selectedOfferIds } = source;
  if ((language !== 'ar' && language !== 'en') || compareIds.length < 2 || compareIds.length > 4 ||
    new Set(compareIds).size !== compareIds.length) return null;
  const ar = language === 'ar';
  const entries: string[] = [];
  const selections: [string, string][] = [];
  for (const id of compareIds) {
    if (!isSafeEntityId(id) || !Object.hasOwn(products, id) || !Object.hasOwn(selectedOfferIds, id)) return null;
    const product = products[id], selectedId = selectedOfferIds[id];
    if (!product || product.id !== id || !isSafeEntityId(selectedId)) return null;
    const chosen = product.offers.filter(offer => offer.id === selectedId && offer.productId === id);
    if (chosen.length !== 1) return null;
    const offer = chosen[0], url = sanitizeUrl(offer.url);
    const name = shareDisplayText(localize(product.title, language), 4000);
    const shop = shareDisplayText(localize(offer.merchant.name, language), 4000);
    if (!url || !name || !shop) return null;
    const size = shareDisplayText(offer.variant.size, 100), colour = shareDisplayText(offer.variant.color, 100);
    entries.push([
      (entries.length + 1) + '. ' + name,
      (ar ? 'المتجر: ' : 'Shop: ') + shop,
      ...(size ? [(ar ? 'المقاس: ' : 'Size: ') + size] : []),
      ...(colour ? [(ar ? 'اللون: ' : 'Colour: ') + colour] : []),
      ar ? 'رابط المتجر:' : 'Shop link:',
      url,
    ].join('\n'));
    selections.push([id, selectedId]);
  }
  const title = ar ? 'اختياراتي من نولايا' : 'My Nulaya shortlist';
  const note = ar ? 'أي قطعة تختارين؟ تحقّقي من المقاس واللون لدى المتجر.'
    : 'Which one would you choose? Check size and colour at the shop.';
  const message = [title, note, ...entries].join('\n\n');
  return Object.freeze({
    title, message, count: entries.length,
    binding: JSON.stringify([language, selections, message]),
  });
}
