/** Editorial shortcuts, not stock claims or a national popularity ranking. */
export const discoverShades = [
  { ar: 'أسود', en: 'Black', color: '#26221F', queryAr: 'عباية سوداء', queryEn: 'black abaya' },
  { ar: 'بني', en: 'Brown', color: '#7B5C43', queryAr: 'عباية بنية', queryEn: 'brown abaya' },
  { ar: 'كحلي', en: 'Navy', color: '#394A63', queryAr: 'عباية كحلي', queryEn: 'navy abaya' },
  { ar: 'عنابي', en: 'Burgundy', color: '#753F51', queryAr: 'عباية عنابي', queryEn: 'burgundy abaya' },
  { ar: 'أبيض', en: 'White', color: '#F7F5F0', queryAr: 'عباية بيضاء', queryEn: 'white abaya' },
  { ar: 'وردي', en: 'Pink', color: '#D8A8AD', queryAr: 'عباية وردية', queryEn: 'pink abaya' },
  { ar: 'زيتي', en: 'Olive', color: '#707647', queryAr: 'عباية زيتي', queryEn: 'olive abaya' },
  { ar: 'بيج', en: 'Beige', color: '#D2B994', queryAr: 'عباية بيج', queryEn: 'beige abaya' },
  { ar: 'نقشات', en: 'Patterned', color: '#E6D7C7', queryAr: 'عبايات منقوشة', queryEn: 'patterned abayas' },
] as const;

/** Max-price shortcuts in whole SAR. Empty means no price cap, never a lower bound. */
export const discoverBudgets = ['250', '500', '1000', '2000', '3000', ''] as const;
