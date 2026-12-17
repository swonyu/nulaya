import { listedGarmentLength, sanitizeUrl, safeHostname, type ListedGarmentLength, type Language, type Offer, type Product } from '../../../../packages/core/index.ts';

function nonempty(value: string | undefined): string | null {
  return value?.trim() || null;
}
function observation(value: string): string | null {
  return Number.isFinite(Date.parse(value)) ? value : null;
}

/** Project only existing evidence. An unresolved choice never falls back to another offer. */
export function productDetailEvidence(product: Product, selectedOffer?: Offer) {
  const selected = selectedOffer && selectedOffer.productId === product.id
    ? product.offers.find(offer => offer.id === selectedOffer.id &&
      offer.productId === product.id && offer.url === selectedOffer.url)
    : undefined;
  const selectedUrl = selected && sanitizeUrl(selected.url);
  const policy = selectedUrl ? selected?.returnPolicy : undefined;
  const policyUrl = policy && sanitizeUrl(policy.sourceUrl);
  const sourceUrl = sanitizeUrl(product.sourceUrl);
  const length = selected ? listedGarmentLength(selected.variant) : null;

  return {
    source: {
      url: sourceUrl,
      host: sourceUrl ? safeHostname(sourceUrl) : null,
      observedAt: observation(product.observedAt),
      fabric: nonempty(product.fabric),
      brand: nonempty(product.brand),
    },
    selected: selected && selectedUrl ? {
      id: selected.id,
      url: selectedUrl,
      size: nonempty(selected.variant.size),
      color: nonempty(selected.variant.color),
      listedLength: length,
      lengthInches: length?.unit === 'in' ? length.value : null,
      lengthCm: length?.unit === 'cm' ? length.value : null,
      observedAt: observation(selected.observedAt),
      sourceUnconfirmed: selected.sourceConfirmation === 'unconfirmed',
    } : null,
    returnPolicy: policy && policyUrl ? {
      text: { ar: policy.text.ar, en: policy.text.en },
      sourceUrl: policyUrl,
      host: safeHostname(policyUrl),
      observedAt: observation(policy.observedAt),
    } : null,
  };
}

/** Public option labels only: no saved personal measurements enter these strings. */
export function variantLengthText(variant: Offer['variant'], language: Language, speech = false): string {
  const length = listedGarmentLength(variant);
  if (!length) return '';
  const value = String(length.value);
  if (length.unit === 'cm') {
    // Keep the Arabic measurement together between Latin size and colour labels.
    if (language === 'ar') return speech ? value + ' سم' : '\u2067' + value + '\u00a0سم\u2069';
    return value + (speech ? length.value === 1 ? ' centimeter' : ' centimeters' : ' cm');
  }
  if (speech) return value + (language === 'ar' ? ' بوصة' : length.value === 1 ? ' inch' : ' inches');
  return value + '″';
}

export function detailListedLengthText(length: ListedGarmentLength, language: Language): string {
  if (length.unit === 'in') return detailLengthText(length.value, language);
  const value = new Intl.NumberFormat(language === 'ar' ? 'ar-SA' : 'en-SA', { maximumFractionDigits: 20 }).format(length.value);
  return value + (language === 'ar' ? ' سم' : ' cm');
}

/** Preserve the explicit source unit. A size label is never converted into a length. */
export function detailLengthText(inches: number, language: Language): string {
  if (!Number.isFinite(inches) || inches <= 0) return '';
  const locale = language === 'ar' ? 'ar-SA' : 'en-SA';
  const original = new Intl.NumberFormat(locale, { maximumFractionDigits: 20 }).format(inches);
  const converted = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(inches * 2.54);
  return language === 'ar'
    ? original + ' بوصة · حوالي ' + converted + ' سم'
    : original + ' in · about ' + converted + ' cm';
}

/** A deliberate horizontal swipe advances one source image; vertical scroll and edges do not wrap. */
export function gallerySwipeIndex(index: number, count: number, rtl: boolean, dx: number, dy: number): number {
  if (!Number.isInteger(count) || count <= 1) return 0;
  const current = Math.max(0, Math.min(count - 1, Number.isFinite(index) ? Math.trunc(index) : 0));
  if (!Number.isFinite(dx) || !Number.isFinite(dy) ||
      Math.abs(dx) < 40 || Math.abs(dx) <= Math.abs(dy) * 1.5) return current;
  const forward = rtl ? dx > 0 : dx < 0;
  return Math.max(0, Math.min(count - 1, current + (forward ? 1 : -1)));
}
