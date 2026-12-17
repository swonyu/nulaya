export const RIYAL_SIGN = '\u20c1';
/** Speak the currency even on systems without a pronunciation for U+20C1. */
export function moneyTextForSpeech(value: string, language: 'ar' | 'en'): string {
  return value.replace(/[\u2066-\u2069]/g, '').replaceAll(RIYAL_SIGN,
    language === 'ar' ? 'ريال سعودي' : 'Saudi riyals').replaceAll('\u00a0', ' ');
}
