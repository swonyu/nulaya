import { ActionNoticeRegion } from '../components/action-notice-region';
import React, { useCallback, useId, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, Platform, View, useWindowDimensions } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useApp, type Measurements } from '../lib/store';
import { centimetersToInches, inchesToCentimeters, normalizeDigits } from '../lib/domain';
import { MEASUREMENT_BOUNDS, parseMeasurement, sanitizeMeasurements } from '../lib/measurements';
import {
  BackButton,
  Button,
  Card,
  Field,
  Icon,
  Notice,
  PageHeader,
  Pill,
  Row,
  Screen,
  Txt,
} from '../components/ui';

type MeasureKey = keyof Measurements;
const measurementFields: {
  key: MeasureKey;
  ar: string;
  en: string;
  arHelp: string;
  enHelp: string;
  min: number;
  max: number;
}[] = [
  {
    key: 'lengthCm',
    ar: 'طول العباية',
    en: 'Garment length',
    arHelp: 'من أعلى الكتف إلى نهاية الحافة السفلية.',
    enHelp: 'From the highest shoulder point to the bottom hem.',
    ...MEASUREMENT_BOUNDS.lengthCm,
  },
  {
    key: 'chestCm',
    ar: 'عرض الصدر والعباية مفرودة',
    en: 'Chest width, laid flat',
    arHelp: 'من جانب إلى جانب أسفل الإبطين؛ هذا عرض وليس محيطًا.',
    enHelp: 'Side to side just below the armholes. This is width, not circumference.',
    ...MEASUREMENT_BOUNDS.chestCm,
  },
  {
    key: 'sleeveCm',
    ar: 'طول الكم',
    en: 'Sleeve length',
    arHelp: 'من درزة الكتف إلى نهاية الكم. إذا اختلفت نقطة القياس في جدول المتجر، اسأليه قبل المقارنة.',
    enHelp: 'From the shoulder seam to the cuff. Ask the shop before comparing if its chart uses a different starting point.',
    ...MEASUREMENT_BOUNDS.sleeveCm,
  },
  {
    key: 'shoulderCm',
    ar: 'عرض الكتفين',
    en: 'Shoulder width',
    arHelp: 'بين درزتَي الكتفين إن وُجدتا. اتركيه فارغًا للقصّات ذات الكتف المنسدل.',
    enHelp: 'Between shoulder seams, if present. Leave blank for dropped-shoulder cuts.',
    ...MEASUREMENT_BOUNDS.shoulderCm,
  },
];

function readNumber(text: string): number | null {
  const value = normalizeDigits(text.trim()).replace(/[٫,]/g, '.');
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export default function GuideScreen() {
  const { dataEpoch } = useApp();
  return <GuideContents key={dataEpoch} />;
}
function GuideContents() {
  const { state, theme, rtl, t, setMeasurements, storageError, storageRestoreError } = useApp();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale > 1.3;
  const measurementHelpId = useId();
  const [draft, setDraft] = useState<Measurements>(() => sanitizeMeasurements(state.measurements));
  const [errors, setErrors] = useState<Partial<Record<MeasureKey, boolean>>>({});
  const [updated, setUpdated] = useState(false);
  const [updateRejected, setUpdateRejected] = useState(false);
  const [invalidFields, setInvalidFields] = useState<MeasureKey[]>([]);
  const [converterValue, setConverterValue] = useState('');
  const [converterUnit, setConverterUnit] = useState<'cm' | 'in'>('cm');
  const announcedNotice = useRef('');
  const hasNotice = invalidFields.length > 0 || updated || updateRejected;
  const invalidFieldNames = measurementFields
    .filter((field) => invalidFields.includes(field.key))
    .map((field) => t(field.ar, field.en))
    .join(t('، ', ', '));
  const noticeAnnouncement = hasNotice ? (
    invalidFields.length
      ? t(
          `راجعي القياسات المعلّمة: ${invalidFieldNames}. لم تتغير ملاحظاتك المحفوظة.`,
          `Check the highlighted measurements: ${invalidFieldNames}. Your saved notes are unchanged.`,
        )
      : updateRejected
      ? storageRestoreError
        ? t(
            'تعذّر تحديث قياساتك. لم تتغير ملاحظاتك المحفوظة. أعيدي محاولة استعادة بياناتك من الإعدادات، ثم حاولي الحفظ مجددًا.',
            'Your measurements could not be updated. Your saved notes are unchanged. Retry restoring your data in Settings, then try saving again.',
          )
        : t(
            'تعذّر تحديث قياساتك. لم تتغير ملاحظاتك المحفوظة. حاولي مجددًا.',
            'Your measurements could not be updated. Your saved notes are unchanged. Please try again.',
          )
      : storageError
      ? t(
          'تم التحديث، لكن تعذّر حفظه على الجهاز. حاولي مجددًا.',
          'Updated, but could not save on this device. Please try again.',
        )
      : t(
          'تم تحديث قياساتك. يمكنك تعديلها أو إفراغ الحقول وحفظها في أي وقت.',
          'Updated. Edit the values, or clear the fields and save.',
        )
  ) : '';
  useFocusEffect(useCallback(() => {
    if (announcedNotice.current === noticeAnnouncement) return;
    announcedNotice.current = noticeAnnouncement;
    if (Platform.OS === 'ios' && noticeAnnouncement) AccessibilityInfo.announceForAccessibility(noticeAnnouncement);
  }, [noticeAnnouncement]));
  const converterNumber = readNumber(converterValue);
  const converterValid =
    converterNumber !== null &&
    converterNumber > 0 &&
    converterNumber <= (converterUnit === 'cm' ? 2540 : 1000);
  const converted = converterValid
    ? converterUnit === 'cm'
      ? centimetersToInches(converterNumber)
      : inchesToCentimeters(converterNumber)
    : null;
  const numberText = (value: number) =>
    new Intl.NumberFormat(rtl ? 'ar-SA' : 'en-SA', { maximumFractionDigits: 1 }).format(value);
  const measurementError = (field: (typeof measurementFields)[number]) => t(
    `أدخلي قياسًا من ${numberText(field.min)} إلى ${numberText(field.max)} سم، بمنزلتين عشريتين كحد أقصى، أو اتركيه فارغًا.`,
    `Enter ${field.min}–${field.max} cm with at most two decimal places, or leave it blank.`,
  );

  function selectConverterUnit(unit: 'cm' | 'in') {
    if (converterUnit === unit) return;
    setConverterUnit(unit);
    setConverterValue('');
  }

  function saveMeasurements() {
    Keyboard.dismiss();
    const next: Measurements = { lengthCm: '', chestCm: '', shoulderCm: '', sleeveCm: '' };
    const invalid: Partial<Record<MeasureKey, boolean>> = {};
    for (const field of measurementFields) {
      const parsed = parseMeasurement(field.key, draft[field.key]);
      if (parsed.status === 'invalid') invalid[field.key] = true;
      else next[field.key] = parsed.value;
    }
    setErrors(invalid);
    setUpdated(false);
    setUpdateRejected(false);
    const rejectedFields = measurementFields.filter((field) => invalid[field.key]).map((field) => field.key);
    setInvalidFields(rejectedFields);
    if (rejectedFields.length) return;
    if (!setMeasurements(next)) {
      setUpdateRejected(true);
      return;
    }
    setDraft(next);
    setUpdated(true);
  }

  return (
    <Screen
      navigation={<Row><BackButton /></Row>}
      announceStorageNotice={!hasNotice}
    >
      <PageHeader
        back={false}
        title={t("دليل المقاسات", "Size guide")}
        subtitle={t(
          'ابدئي بعباية مقاسها مناسب ومريح لك.',
          'Start with an abaya that fits you comfortably.',
        )}
      />
      <Notice
        title={t('الطول ليس المقاس كاملًا', 'Length is only one measurement')}
        body={t(
          'قد يشير ٥٤ أو ٥٦ إلى طول العباية بالبوصة، بينما تستخدم متاجر أخرى S/M أو قياسًا خاصًا. قارني دائمًا جدول المتجر ومقاسات القطعة نفسها.',
          'A label such as 54 or 56 may describe length in inches. Other shops use S/M or their own sizing. Always compare the shop’s size chart and the garment’s actual measurements.',
        )}
        icon="Ruler"
      />

      <Card>
        <Row>
          <Icon name="Ruler" color={theme.brand} />
          <Txt size={18} weight="bold" accessibilityRole="header">
            {t("طريقة القياس", "How to measure")}
          </Txt>
        </Row>
        {[
          {
            ar: 'افردي عباية مناسبة لك على سطح مستوٍ، دون شد القماش.',
            en: 'Lay a comfortable abaya on a flat surface without stretching the fabric.',
          },
          {
            ar: 'استخدمي شريط قياس، وسجّلي الطول وعرض الصدر وطول الكم وعرض الكتفين إن كانت نقاط القياس واضحة.',
            en: 'Use a measuring tape and note length, flat chest width, sleeve length and shoulder width when the measuring points are clear.',
          },
          {
            ar: 'راجعي المقاسات والخامة والقصة مع المتجر. بطانة القطعة ونوع الإغلاق قد يؤثران في الراحة.',
            en: 'Check the shop’s size chart and compare your results. Fabric, cut, lining and closure can affect comfort.',
          },
        ].map((step, index) => (
          <Row
            key={index}
            style={largeText
              ? { flexDirection: 'column', alignItems: 'stretch' }
              : { alignItems: 'flex-start' }}
          >
            <View
              style={{
                minWidth: 34,
                minHeight: 34,
                borderRadius: 12,
                backgroundColor: theme.tint,
                justifyContent: 'center',
                alignItems: 'center',
                ...(largeText ? { alignSelf: rtl ? 'flex-end' : 'flex-start' } : {}),
              }}
            >
              <Txt weight="bold" tone="brand">
                {numberText(index + 1)}
              </Txt>
            </View>
            <View style={largeText ? { width: '100%' } : { flex: 1 }}>
              <Txt size={14}>{t(step.ar, step.en)}</Txt>
            </View>
          </Row>
        ))}
      </Card>

      <Card>
        <Txt size={18} weight="bold" accessibilityRole="header">
          {t('التحويل بين السنتيمتر والبوصة', 'cm and inches')}
        </Txt>
        <View style={{ flexDirection: rtl ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 8 }}>
          <Pill
            label={t('بالسنتيمتر', 'Centimetres')}
            selected={converterUnit === 'cm'}
            onPress={() => selectConverterUnit('cm')}
          />
          <Pill
            label={t('بالبوصة', 'Inches')}
            selected={converterUnit === 'in'}
            onPress={() => selectConverterUnit('in')}
          />
        </View>
        <Field
          accessibilityLabel={
            converterUnit === 'cm'
              ? t('قياس بالسنتيمتر للتحويل', 'Measurement in centimetres to convert')
              : t('قياس بالبوصة للتحويل', 'Measurement in inches to convert')
          }
          placeholder={
            converterUnit === 'cm'
              ? t('١٤٠ سم', '140 cm')
              : t('٥٦ بوصة', '56 in')
          }
          value={converterValue}
          onChangeText={setConverterValue}
          keyboardType="decimal-pad"
          maxLength={7}
          autoComplete="off"
        />
        <View collapsable={false} accessibilityLiveRegion="polite">
          {converted !== null ? (
            <Txt size={24} weight="bold" tone="brand">
              {t(
                `≈ ${numberText(converted)} ${converterUnit === 'cm' ? 'بوصة' : 'سم'}`,
                `≈ ${numberText(converted)} ${converterUnit === 'cm' ? 'inches' : 'cm'}`,
              )}
            </Txt>
          ) : converterValue.trim() ? (
            <Txt size={13} tone="danger">
              {t(
                `أدخلي قياسًا أكبر من صفر وحتى ${numberText(converterUnit === 'cm' ? 2540 : 1000)} ${converterUnit === 'cm' ? 'سم' : 'بوصة'}، بمنزلتين عشريتين كحد أقصى.`,
                `Enter more than 0 and up to ${numberText(converterUnit === 'cm' ? 2540 : 1000)} ${converterUnit === 'cm' ? 'cm' : 'inches'}, with at most two decimal places.`,
              )}
            </Txt>
          ) : (
            <Txt size={13} tone="muted">
              {t(
                'بوصة واحدة = ٢٫٥٤ سم. التحويل ليس توصية بمقاس.',
                '1 inch = 2.54 cm. This converts units only. Check your size with the shop.',
              )}
            </Txt>
          )}
        </View>
      </Card>

      <Card>
        <Txt size={18} weight="bold" accessibilityRole="header">
          {t('قياسات عبايتك بالسنتيمتر', 'Garment notes')}
        </Txt>
        <Txt size={13} tone="muted">
          {t(
            'اختيارية، للاحتفاظ بمرجع على هذا الجهاز. اتركي ما لا تعرفينه فارغًا.',
            'Optional notes kept on this device for reference. Leave any unknown measurement blank.',
          )}
        </Txt>
        {measurementFields.map((field) => (
          <View key={field.key} style={{ gap: 6 }}>
            <Txt size={14} weight="medium">
              {t(field.ar, field.en)}
            </Txt>
            <Field
              accessibilityLabel={`${t(field.ar, field.en)} ${t('بالسنتيمتر', 'in centimetres')}`}
              accessibilityHint={errors[field.key] ? measurementError(field) : t(field.arHelp, field.enHelp)}
              {...(Platform.OS === 'web' ? {
                'aria-describedby': `${measurementHelpId}-${field.key}`,
                'aria-invalid': !!errors[field.key],
              } : {})}
              placeholder={t('سم · اختياري', 'cm · optional')}
              keyboardType="decimal-pad"
              autoComplete="off"
              value={draft[field.key]}
              onChangeText={(value) => {
                setDraft((current) => ({ ...current, [field.key]: value }));
                setErrors((current) => ({ ...current, [field.key]: false }));
                setInvalidFields([]);
                setUpdated(false);
                setUpdateRejected(false);
              }}
              style={errors[field.key] ? { borderColor: theme.danger } : undefined}
            />
            <Txt nativeID={`${measurementHelpId}-${field.key}`} size={12} tone={errors[field.key] ? 'danger' : 'muted'}>
              {errors[field.key]
                ? measurementError(field)
                : t(field.arHelp, field.enHelp)}
            </Txt>
          </View>
        ))}
        <Button
          label={t('حفظ القياسات', 'Save notes')}
          icon="Check"
          onPress={saveMeasurements}
        />
        {hasNotice || Platform.OS === 'web' ? (
          <ActionNoticeRegion testID="guide-save-notice" hasMessage={hasNotice}>
            {hasNotice ? (
              <Notice
                icon={invalidFields.length || updateRejected || storageError ? 'AlertCircle' : 'Check'}
                warning={invalidFields.length > 0 || updateRejected || storageError}
                body={noticeAnnouncement}
              />
            ) : null}
          </ActionNoticeRegion>
        ) : null}
      </Card>

      <Card>
        <Txt size={18} weight="bold" accessibilityRole="header">
          {t("قبل الطلب", "Before ordering")}
        </Txt>
        {[
          {
            ar: 'تفاصيل تناسب يومك',
            en: 'Details for your day',
            arBody:
              'راجعي طول الكم، والجيوب، ونوع الإغلاق. للدوام أو الجامعة، قارني القطعة باحتياجك وتعليمات المكان.',
            enBody:
              'Check sleeve length, pockets and closure. For work or university, consider your routine and the place’s dress requirements.',
          },
          {
            ar: 'القماش وما يشمله الطلب',
            en: 'Fabric and what is included',
            arBody:
              'اسألي عن تركيب القماش، والبطانة، ودرجة الشفافية، وطريقة العناية. تأكدي هل الطرحة ضمن السعر؛ الصورة وحدها لا تكفي.',
            enBody:
              'Ask about fabric composition, lining, opacity and care. Confirm whether the sheila is included in the price; a photo alone cannot establish these details.',
          },
          {
            ar: 'التوصيل والإرجاع',
            en: 'Delivery and returns',
            arBody:
              'راجعي وقت تجهيز القطعة ومدة الشحن لمدينتك، والمبلغ النهائي ورسوم الإرجاع وشروطه. التفصيل حسب الطلب أو تعديل الطول قد يغيّر شروط الإرجاع.',
            enBody:
              'Check preparation time plus delivery to your city, the final total, and return fees and conditions. Made-to-order garments or length alterations may have different return terms.',
          },
        ].map((item) => (
          <View key={item.en} style={{ gap: 4 }}>
            <Txt size={14} weight="medium">{t(item.ar, item.en)}</Txt>
            <Txt size={13} tone="muted">{t(item.arBody, item.enBody)}</Txt>
          </View>
        ))}
      </Card>
      <Notice
        icon="Ruler"
        title={t('إذا اختلفت جداول المقاس', 'If size charts disagree')}
        body={t(
          'قارني نفس نقطة القياس وبنفس الوحدة. إذا لم تتطابق أرقام السنتيمتر والبوصة، أو لم يتضح هل الرقم عرض أم محيط، اطلبي تأكيدًا من المتجر. لا نختار مقاسًا تلقائيًا من طول الجسم.',
          'Compare the same measurement in the same unit. If centimetre and inch values disagree, or width and circumference are unclear, ask the shop to confirm. We do not choose a size automatically from body height.',
        )}
      />
    </Screen>
  );
}
