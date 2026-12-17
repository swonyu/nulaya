import {
  formatSar,
  priceValidity,
  sourceFreshness,
  type Offer,
  type LocalizedText,
} from '../../../../packages/core/index.ts';

import { moneyTextForSpeech } from './money-text.ts';

export type OfferObservationState = 'recent' | 'stale' | 'expired' | 'unconfirmed' | 'unconfirmed-source' | 'sample';

/** A recent fetch does not make an expired price, or a future-dated observation, current. */
export function offerObservationState(offer: Offer, now = Date.now()): OfferObservationState {
  if (offer.verification === 'demo') return 'sample';
  if (offer.sourceConfirmation === 'unconfirmed') return 'unconfirmed-source';
  const validity = priceValidity(offer.price.validUntil, now);
  if (validity === 'expired') return 'expired';
  const freshness = sourceFreshness(offer.observedAt, now);
  if (validity === 'unknown' || freshness === 'unknown' || freshness === 'future') return 'unconfirmed';
  return freshness === 'fresh' ? 'recent' : 'stale';
}

const observations: Record<OfferObservationState, LocalizedText> = {
  recent: { ar: 'رُصد مؤخرًا لدى المتجر', en: 'Recently observed at the shop' },
  stale: { ar: 'سعر سابق؛ حدّثي معلومات القطعة', en: 'Previously observed price; refresh this item' },
  expired: { ar: 'انتهت صلاحية السعر المرصود', en: 'The observed price has expired' },
  unconfirmed: { ar: 'تاريخ السعر غير مؤكّد؛ تحقّقي من المتجر', en: 'Price timing is unconfirmed; check the shop' },
  'unconfirmed-source': { ar: 'سعر سابق؛ لم يُؤكَّد الخيار عند التحديث', en: 'Previous price; option not confirmed on refresh' },
  sample: { ar: 'بيانات تجريبية', en: 'Sample data' },
};

export function offerObservationText(status: OfferObservationState, amountHalalas: number | null): LocalizedText {
  if (amountHalalas === null && status !== 'sample') {
    if (status === 'unconfirmed-source') return { ar: 'معلومات سابقة؛ لم يُؤكَّد الخيار عند التحديث', en: 'Previous details; option not confirmed on refresh' };
    if (status === 'recent') return { ar: 'رُصدت المعلومات مؤخرًا لدى المتجر', en: 'Details recently observed at the shop' };
    if (status === 'stale') return { ar: 'معلومات سابقة؛ حدّثي بيانات القطعة', en: 'Previously observed details; refresh this item' };
    if (status === 'expired') return { ar: 'انتهت صلاحية بيانات العرض', en: 'The offer details have expired' };
    return { ar: 'تاريخ المعلومات غير مؤكّد؛ تحقّقي من المتجر', en: 'The observation time is unconfirmed; check the shop' };
  }
  return observations[status];
}

export function offerAmountText(offer: Offer | undefined, language: 'ar' | 'en'): string {
  if (!offer || offer.price.amountHalalas === null) return language === 'ar' ? 'السعر غير متاح' : 'Price unavailable';
  return offer.price.currency === 'SAR'
    ? formatSar(offer.price.amountHalalas, language)
    : language === 'ar' ? 'السعر بالريال غير متاح' : 'SAR price unavailable';
}

/** The accessible card gets the same price and evidence warnings as its visible content. */
export function offerSummaryText(offer: Offer | undefined, language: 'ar' | 'en', now = Date.now(), displayedAmount?: string): string {
  const amount = displayedAmount ?? offerAmountText(offer, language);
  if (!offer) return amount;
  const observation = offerObservationText(offerObservationState(offer, now), offer.price.amountHalalas);
  const availability = offerAvailabilityText(offer, now);
  return moneyTextForSpeech([amount, observation[language], availability.text[language]].join(language === 'ar' ? '، ' : '. '), language);
}

/** Stale stock is an observation to recheck, never a current availability assurance. */
export function offerAvailabilityText(offer: Offer, now = Date.now()): {
  text: LocalizedText;
  tone: 'positive' | 'warning' | 'muted';
} {
  const status = offerObservationState(offer, now);
  if (status === 'sample') return { text: { ar: 'توفر تجريبي', en: 'Sample availability' }, tone: 'muted' };
  if (status !== 'recent') return {
    text: { ar: 'تحقّقي من التوفر لدى المتجر', en: 'Check availability at the shop' }, tone: 'warning',
  };
  if (offer.availability === 'in-stock') return {
    text: { ar: 'متاح حسب المصدر', en: 'In stock according to source' }, tone: 'positive',
  };
  if (offer.availability === 'out-of-stock') return {
    text: { ar: 'نفد المخزون', en: 'Sold out' }, tone: 'warning',
  };
  if (offer.availability === 'preorder') return {
    text: { ar: 'طلب مسبق', en: 'Preorder' }, tone: 'warning',
  };
  return { text: { ar: 'التوفر غير مؤكّد', en: 'Availability unconfirmed' }, tone: 'warning' };
}

/** Keep an option's own observation time; a newer product check cannot refresh it. */
export function formatObservationTime(value: string, language: 'ar' | 'en'): string | null {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat(language === 'ar' ? 'ar-SA-u-ca-gregory' : 'en-GB', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Riyadh',
  }).format(date);
}
