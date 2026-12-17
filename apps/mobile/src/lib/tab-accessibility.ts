import type { NoticeLanguage } from './compare-offer-notice.ts';

/**
 * The tab's accessibilityLabel replaces its children, so a visible badge
 * count has to be part of the label or assistive technology never hears it.
 */
export function tabAccessibilityLabel(
  title: string,
  routeName: string,
  language: NoticeLanguage,
  compareCount: number,
): string {
  if (routeName !== 'compare' || !Number.isInteger(compareCount) || compareCount <= 0) return title;
  const count = new Intl.NumberFormat(language === 'ar' ? 'ar-SA' : 'en-SA').format(compareCount);
  if (language === 'en') return `${title}, ${count} ${compareCount === 1 ? 'item' : 'items'}`;
  // Hermes does not consistently provide Intl.PluralRules. Counts are integers;
  // keep the Arabic categories explicit without adding a runtime dependency.
  if (compareCount === 1) return `${title}، قطعة واحدة`;
  if (compareCount === 2) return `${title}، قطعتان`;
  const remainder = compareCount % 100;
  if (remainder >= 3 && remainder <= 10) return `${title}، ${count} قطع`;
  return `${title}، ${count} قطعة`;
}
