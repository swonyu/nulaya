export type NoticeLanguage = 'ar' | 'en';
export type RetainedNotice = { readonly ar: string; readonly en: string };

/** Both languages stay on the notice. Render with the language active at that moment. */
export const compareOfferSaveFailure: RetainedNotice = {
  ar: 'تعذّر حفظ اختيارك. حاولي مجددًا.',
  en: 'Your choice could not be saved. Please try again.',
};

export function retainedNoticeText(notice: RetainedNotice, language: NoticeLanguage): string {
  return notice[language];
}

/**
 * A failed offer choice is remembered as bilingual copy.
 * Success and any later successful comparison edit dismiss it.
 */
export function compareOfferNoticeAfter(saved: boolean): RetainedNotice | null {
  return saved ? null : compareOfferSaveFailure;
}
