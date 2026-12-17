import React from 'react';
import { View } from 'react-native';
import { useApp } from '../lib/store';
import type { EarlierSearchPreview } from '../lib/search-result-preview';
import { searchCopyAccessibilityLanguage } from '../lib/search-presentation';
import { productTitle, ProductImage } from './product';
import { Txt } from './ui';

export function SearchResultPreview({
  preview, resultId,
}: { preview: EarlierSearchPreview | null; resultId: string }) {
  const { t, state } = useApp();
  if (!preview) return (
    <Txt testID={'search-preview-link-only-' + resultId} size={11} tone="muted">
      {t('معاينة رابط؛ لا تتوفر صورة من المصدر لهذه النتيجة.', 'Link preview; no source photo is available for this result.')}
    </Txt>
  );
  const date = new Intl.DateTimeFormat(state.language === 'ar' ? 'ar-SA-u-ca-gregory' : 'en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Riyadh',
  }).format(new Date(preview.observedAt));
  const observation = t('رصد سابق للصفحة: ', 'Earlier page observation: ') + date;
  const caveat = t(
    'صورة من هذه الصفحة في رصد سابق؛ قد تعرض خيارًا مختلفًا.',
    'Photo from an earlier observation of this page; it may show a different option.',
  );
  return (
    <View testID={'search-preview-observed-' + resultId} style={{ gap: 8 }}>
      <ProductImage
        product={preview.product}
        height={200}
        retryable
        label={productTitle(preview.product, state.language)}
        accessibilityLanguage={searchCopyAccessibilityLanguage(productTitle(preview.product, state.language), state.language)}
      />
      <Txt size={11} weight="medium" tone="muted">{observation}</Txt>
      <Txt size={11} tone="muted">{caveat}</Txt>
    </View>
  );
}
