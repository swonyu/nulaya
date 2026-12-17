import { productImageUrls, sanitizeUrl, searchSourceForUrl, sourceFreshness, type Product } from '../../../../packages/core/index.ts';

export type EarlierSearchPreview = { product: Product; observedAt: string };

/**
 * Reuse one earlier page observation without turning a discovery link into a
 * new inspection. Never match by title, domain, offer URL or a guessed variant.
 */
export function createEarlierSearchPreviewLookup(products: readonly Product[]) {
  const bySource = new Map<string, Product | null>();
  for (const product of products) {
    const source = sanitizeUrl(product.sourceUrl);
    if (!source) continue;
    // Count ambiguity before photo/offer filtering, including repeated objects.
    bySource.set(source, bySource.has(source) ? null : product);
  }
  for (const [source, product] of bySource) {
    if (product && (!productImageUrls(product).length || !product.offers.length ||
        product.offers.some(offer => offer.verification === 'demo' || offer.sourceConfirmation === 'unconfirmed'))) {
      bySource.set(source, null);
    }
  }
  return (resultUrl: string, now = Date.now()): EarlierSearchPreview | null => {
    if (searchSourceForUrl(resultUrl) !== 'web') return null;
    const source = sanitizeUrl(resultUrl);
    const product = source ? bySource.get(source) : null;
    // Evaluate the clock at lookup time; memoization must not freeze future dates.
    if (!product || ['unknown', 'future'].includes(sourceFreshness(product.observedAt, now))) return null;
    return { product, observedAt: product.observedAt };
  };
}

export function earlierSearchPreview(
  resultUrl: string, products: readonly Product[], now = Date.now(),
): EarlierSearchPreview | null {
  return createEarlierSearchPreviewLookup(products)(resultUrl, now);
}
