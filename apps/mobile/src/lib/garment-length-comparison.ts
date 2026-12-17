import { garmentLengthDifferenceCm, type Language, type Offer, type Product, type ListedGarmentLength } from '../../../../packages/core/index.ts';
import { parseMeasurement } from './measurements.ts';
import { productDetailEvidence } from './product-detail-evidence.ts';

export type GarmentLengthComparison =
  | { status: 'selection-missing' | 'source-unconfirmed' | 'length-missing' | 'reference-missing' }
  | { status: 'known'; listed: ListedGarmentLength; referenceCm: number; differenceCm: number };

/** Recompute from current canonical offer + saved reference on every render. Nothing is stored or sent. */
export function compareGarmentLength(product: Product, selectedOffer: Offer | undefined, referenceRaw: unknown): GarmentLengthComparison {
  const selected = productDetailEvidence(product, selectedOffer).selected;
  if (!selected) return { status: 'selection-missing' };
  if (selected.sourceUnconfirmed) return { status: 'source-unconfirmed' };
  if (!selected.listedLength) return { status: 'length-missing' };
  const reference = parseMeasurement('lengthCm', referenceRaw);
  if (reference.status !== 'valid') return { status: 'reference-missing' };
  return { status: 'known', listed: selected.listedLength, referenceCm: reference.centimeters,
    differenceCm: garmentLengthDifferenceCm(selected.listedLength.centimeters, reference.centimeters) };
}

/** Conversion precedes subtraction; only the final display is rounded, and a tiny difference is not called zero. */
export function garmentLengthDifferenceText(comparison: Extract<GarmentLengthComparison, { status: 'known' }>, language: Language): string {
  const difference = comparison.differenceCm;
  if (difference === 0) return language === 'ar'
    ? 'بالطول المدوّن نفسه لعبايتك المحفوظة'
    : 'Same listed length as your saved abaya';
  const absolute = Math.abs(difference);
  const format = new Intl.NumberFormat(language === 'ar' ? 'ar-SA' : 'en-SA', { maximumFractionDigits: 2 });
  const tiny = absolute < 0.005;
  const rounded = Math.round(absolute * 100) / 100;
  const approximate = comparison.listed.unit === 'in' || Math.abs(rounded - absolute) > 1e-10;
  if (language === 'ar') {
    const amount = tiny ? 'بأقل من ' + format.format(0.01)
      : (approximate ? 'بحوالي ' : 'بـ') + format.format(absolute);
    return (difference > 0 ? 'أطول ' : 'أقصر ') + amount + ' سم من عبايتك المحفوظة';
  }
  const amount = tiny ? 'Less than ' + format.format(0.01)
    : (approximate ? 'About ' : '') + format.format(absolute);
  return amount + ' cm ' + (difference > 0 ? 'longer' : 'shorter') + ' than your saved abaya';
}
