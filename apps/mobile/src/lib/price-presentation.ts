import { formatSar, isHalalas, type Language, type Offer } from '../../../../packages/core/index.ts';
import { estimatedSarHalalas, type SarRate } from './fx-rates.ts';
import { offerAmountText } from './ui-offer-status.ts';

/** Display only: keep merchant units intact; reference conversions never enter totals or targets. */
export function pricePresentation(offer: Offer | undefined, language: Language, rate: SarRate | null, pending: boolean, now = Date.now()) {
  const currency = offer?.price.currency ?? 'SAR';
  const amount = offer?.price.amountHalalas;
  const foreignAmount = currency !== 'SAR' && /^[A-Z]{3}$/.test(currency) && isHalalas(amount);
  if (!foreignAmount) return { amountText: offerAmountText(offer, language), originalAmountText: '', conversionNote: '' };

  // Match formatSar's precision and bidirectional isolation, retaining the source currency code.
  const number = new Intl.NumberFormat(language === 'ar' ? 'ar-SA' : 'en-SA', {
    maximumFractionDigits: 2, minimumFractionDigits: amount % 100 === 0 ? 0 : 2,
  }).format(amount / 100);
  const original = '\u2066' + currency + '\u00a0' + number + '\u2069';
  const estimate = estimatedSarHalalas(amount, currency, rate, now);
  const ar = language === 'ar';
  if (estimate !== null && rate) {
    const date = new Intl.DateTimeFormat(ar ? 'ar-SA-u-ca-gregory' : 'en-GB',
      { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Riyadh' }).format(new Date(rate.date + 'T00:00:00Z'));
    return {
      amountText: '≈ ' + formatSar(estimate, language),
      originalAmountText: (ar ? 'السعر بعملة المتجر: ' : 'Price in shop currency: ') + original,
      conversionNote: ar
        ? 'تحويل تقريبي من ' + currency + ' · Frankfurter · ' + date + '. قد يختلف سعر الصرف عند الدفع.'
        : 'Estimated from ' + currency + ' · Frankfurter · ' + date + '. Your payment rate may differ.',
    };
  }
  return {
    amountText: original,
    originalAmountText: '',
    conversionNote: pending ? (ar ? 'جارٍ تحويل السعر…' : 'Converting price…')
      : ar ? 'تعذّر توفير تحويل حديث للريال. راجعي السعر لدى المتجر.'
        : 'A current SAR conversion is unavailable. Check the price at the shop.',
  };
}
