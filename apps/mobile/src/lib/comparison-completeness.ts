import { calculateTotal, type Language, type Offer } from '../../../../packages/core/index.ts';

export type ComparisonCompleteness = {
  itemCount: number;
  completeTotalCount: number;
  missingSelectionCount: number;
  incompleteCostCount: number;
};

/** Summarize the same selected totals shown on the cards. Completeness is not a
 * ranking, identity match, availability assessment or fit recommendation.
 * No state, personal notes, currency request or offer substitution is involved.
 */
export function comparisonCompleteness(
  selections: readonly { offer: Offer | undefined; selectionMissing: boolean }[],
  options: { destination: string; now: number },
): ComparisonCompleteness {
  const result: ComparisonCompleteness = {
    itemCount: selections.length, completeTotalCount: 0, missingSelectionCount: 0, incompleteCostCount: 0,
  };
  for (const selected of selections) {
    if (selected.selectionMissing) result.missingSelectionCount++;
    else if (selected.offer && calculateTotal(selected.offer, options).status === 'complete') result.completeTotalCount++;
    else result.incompleteCostCount++;
  }
  return result;
}

export function comparisonCompletenessCopy(
  summary: ComparisonCompleteness,
  language: Language,
): { title: string; body: string } | null {
  if (summary.itemCount === 0) return null;
  const ar = language === 'ar';
  const number = new Intl.NumberFormat(ar ? 'ar-SA' : 'en-SA');
  const complete = number.format(summary.completeTotalCount);
  const count = number.format(summary.itemCount);
  const actions: string[] = [];
  if (summary.missingSelectionCount > 0) actions.push(ar
    ? 'اختاري الخيار من جديد للقطع المعلّمة أدناه.'
    : 'Choose an option again for the marked items below.');
  if (summary.incompleteCostCount > 0) actions.push(ar
    ? 'افتحي تفاصيل القطعة لمراجعة السعر والشحن والضريبة أو إعادة فحص المصدر.'
    : 'Open item details to review price, delivery and tax, or check the source again.');
  return {
    title: ar ? 'الإجماليات المعروفة: ' + complete + ' من ' + count : 'Known totals: ' + complete + ' of ' + count,
    body: actions.length ? actions.join(' ') : ar
      ? 'تشمل سعر القطعة والشحن والضريبة للخيارات ووجهة التوصيل الظاهرة.'
      : 'Includes item price, delivery and tax for the options and destination shown.',
  };
}
