import React from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { useApp, type Measurements } from '../lib/store';
import { sanitizeMeasurements } from '../lib/measurements';
import type { Offer, Product } from '../lib/domain';
import { compareGarmentLength, garmentLengthDifferenceText } from '../lib/garment-length-comparison';
import { detailListedLengthText } from '../lib/product-detail-evidence';
import { Button, Card, Icon, Row, Txt } from './ui';

const fields: { key: keyof Measurements; ar: string; en: string }[] = [
  { key: 'lengthCm', ar: 'الطول', en: 'Length' },
  { key: 'chestCm', ar: 'عرض الصدر', en: 'Flat chest' },
  { key: 'sleeveCm', ar: 'طول الكم', en: 'Sleeve' },
  { key: 'shoulderCm', ar: 'عرض الكتفين', en: 'Shoulders' },
];

export function FitNotes() {
  const { state, theme, t } = useApp();
  const measurements = sanitizeMeasurements(state.measurements);
  const saved = fields.filter(field => !!measurements[field.key]);
  const format = (value: string) => new Intl.NumberFormat(state.language === 'ar' ? 'ar-SA' : 'en-SA', { maximumFractionDigits: 2 }).format(Number(value));

  return (
    <Card>
      <Row>
        <Icon name="Ruler" color={theme.brand} />
        <Txt weight="bold" accessibilityRole="header">{t("القياسات المحفوظة", "Saved measurements")}</Txt>
      </Row>
      <Txt size={13} tone="muted">
        {t(
          'قارني قياسات عباية تناسبك بجدول هذه القطعة. أسماء المقاسات وحدها لا تكفي.',
          'Compare a garment that fits you with this item’s size chart. A size label alone is not enough.',
        )}
      </Txt>
      {saved.length ? (
        <Row style={{ flexWrap: 'wrap', alignItems: 'stretch' }}>
          {saved.map(field => (
            <View key={field.key} style={{ backgroundColor: theme.inset, borderRadius: 12, padding: 10, gap: 3, minWidth: 100 }}>
              <Txt size={11} tone="muted">{t(field.ar, field.en)}</Txt>
              <Txt size={14} weight="medium">
                {format(measurements[field.key])} {t('سم', 'cm')}
              </Txt>
            </View>
          ))}
        </Row>
      ) : (
        <Txt size={12} tone="muted">
          {t('يمكنك حفظ قياسات عبايتك على هذا الجهاز لتراجعيها أثناء المقارنة.', 'Keep your garment measurements on this device for reference while comparing.')}
        </Txt>
      )}
      <Button
        variant="secondary"
        label={t('افتحي دليل المقاس', 'Open fit guide')}
        icon="Ruler"
        onPress={() => router.push('/guide')}
      />
    </Card>
  );
}

/** The reference stays on this device; changing the selected option cannot retain an old delta. */
export function GarmentLengthComparison({ product, selectedOffer }: { product: Product; selectedOffer?: Offer }) {
  const { state, t } = useApp();
  const comparison = compareGarmentLength(product, selectedOffer, state.measurements.lengthCm);
  const format = new Intl.NumberFormat(state.language === 'ar' ? 'ar-SA' : 'en-SA', { maximumFractionDigits: 2 });
  const fallback = comparison.status === 'selection-missing'
    ? t('اختاري خيارًا لعرض طوله المدوّن.', 'Choose an option to see its listed length.')
    : comparison.status === 'source-unconfirmed'
      ? t('لم يتأكد طول هذا الخيار في آخر فحص.', 'This option’s length was not confirmed in the latest check.')
      : comparison.status === 'length-missing'
        ? t('لا يوجد طول مدوّن للقطعة في هذا الخيار.', 'This option has no listed garment length.')
        : t('احفظي طول عبايتك في دليل المقاس للمقارنة.', 'Save your abaya’s length in the fit guide to compare.');
  return (
    <View testID="garment-length-comparison">
      <Card style={{ padding: 12, gap: 8 }}>
        <Txt size={14} weight="bold" accessibilityRole="header">{t('مقارنة طول القطعة', 'Garment length comparison')}</Txt>
        {comparison.status === 'known' ? (
          <View testID="garment-length-known" style={{ gap: 6 }}>
            <Txt size={12} tone="muted">{t('طول عبايتك المحفوظ: ', 'Your saved abaya length: ') +
              format.format(comparison.referenceCm) + t(' سم', ' cm')}</Txt>
            <Txt size={12} tone="muted">{t('الطول المدوّن للخيار المختار: ', 'Selected option’s listed length: ') +
              detailListedLengthText(comparison.listed, state.language)}</Txt>
            <Txt size={14} weight="bold">{garmentLengthDifferenceText(comparison, state.language)}</Txt>
            <Txt size={12} tone="muted">{t('هذه مقارنة للطول وليست توصية بالمقاس.', 'This compares length only; it does not confirm fit.')}</Txt>
          </View>
        ) : <Txt size={13} tone="muted">{fallback}</Txt>}
        <Button variant="ghost" label={t('افتحي دليل المقاس', 'Open fit guide')} icon="Ruler"
          onPress={() => router.push('/guide')} />
      </Card>
    </View>
  );
}
