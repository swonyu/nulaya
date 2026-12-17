import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Image, Platform, Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { useApp, resolveProductOffer } from '../lib/store';
import { useClock } from '../lib/clock';
import { offerObservationState, offerObservationText, offerAvailabilityText, offerSummaryText, formatObservationTime } from '../lib/ui-offer-status';
import {
  type Product,
  type Offer,
  formatSar,
  calculateTotal,
  productImageUrls,
} from '../lib/domain';
import { Card, Row, Txt, Icon, IconButton, Button } from './ui';
import { SearchCopy } from './search-copy';
import { ActionNoticeRegion } from './action-notice-region';
import { useSarPrice } from '../lib/use-sar-price';
import { moneyTextForSpeech } from '../lib/money-text';
import { variantLengthText } from '../lib/product-detail-evidence';
import { favoriteUpdateErrors } from '../lib/ui-saved-search';

export function productTitle(p: Product, language: 'ar' | 'en') {
  return p.title[language] || p.title.ar || p.title.en;
}
export function Price({ offer, size = 21 }: { offer?: Offer; size?: number }) {
  const price = useSarPrice(offer);
  return (
    <View style={{ gap: 4, flexShrink: 1 }}>
      <Txt size={offer ? size : 13} weight={offer ? 'bold' : 'regular'} tone={offer ? 'text' : 'muted'}>
        {price.amountText}
      </Txt>
      {price.originalAmountText ? <Txt size={12} tone="muted">{price.originalAmountText}</Txt> : null}
      {price.conversionNote ? <Txt size={11} tone="muted">{price.conversionNote}</Txt> : null}
    </View>
  );
}
export function ProductImage({ product, height = 220, fallbackHeight = height, retryable = false, label, accessibilityLanguage, onImageFailure, onImageRetry, onImageLoad }: {
  product: Product; height?: number; fallbackHeight?: number; retryable?: boolean; label?: string; accessibilityLanguage?: 'ar-SA' | 'en';
  onImageFailure?: (url: string) => void; onImageRetry?: (url: string) => void; onImageLoad?: (url: string) => void;
}) {
  const { theme, state, t } = useApp();
  const [failedUrls, setFailedUrls] = useState<string[]>([]);
  const url = productImageUrls(product)[0];
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => ({ url, attempt }), [url, attempt]);
  const activeRequest = useRef<typeof request | null>(null);
  // Publish only the committed request; cleanup rejects events after it is replaced or unmounted.
  useLayoutEffect(() => {
    activeRequest.current = request;
    return () => {
      if (activeRequest.current === request) activeRequest.current = null;
    };
  }, [request]);
  const failed = !!url && failedUrls.includes(url);
  return (
    <View
      style={{
        height: url && !failed ? height : fallbackHeight,
        backgroundColor: theme.inset,
        borderRadius: 18,
        overflow: 'hidden',
        justifyContent: 'center',
        alignItems: 'center',
      }}
    >
      {url && !failed ? (
        <Image
          source={{ uri: url }}
          onError={() => {
            if (activeRequest.current !== request) return;
            setFailedUrls(previous => previous.includes(url) ? previous : [...previous, url]);
            onImageFailure?.(url);
          }}
          onLoad={() => {
            if (activeRequest.current !== request) return;
            setFailedUrls(previous => previous.includes(url) ? previous.filter(failedUrl => failedUrl !== url) : previous);
            onImageLoad?.(url);
          }}
          accessible
          style={{ width: '100%', height: '100%' }}
          resizeMode="contain"
          accessibilityLabel={label || productTitle(product, state.language)}
          accessibilityLanguage={accessibilityLanguage ?? (state.language === 'ar' ? 'ar-SA' : 'en')}
        />
      ) : (
        <View style={{ alignItems: 'center', gap: 10, padding: 16 }}>
          <Icon name="Leaf" color={theme.muted} size={32} />
          <Txt size={12} tone="muted" style={{ textAlign: 'center' }}>
            {url
              ? t('تعذّر تحميل الصورة', 'The image could not load')
              : t('لا توجد صورة من المصدر', 'No image supplied by the source')}
          </Txt>
          {url && retryable ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('أعيدي تحميل الصورة', 'Retry image')}
              onPress={(event) => {
                event.stopPropagation();
                if (activeRequest.current !== request) return;
                activeRequest.current = null;
                setAttempt(previous => previous + 1);
                setFailedUrls(previous => previous.filter(failedUrl => failedUrl !== url));
                onImageRetry?.(url);
              }}
              style={{ minHeight: 48, minWidth: 100, paddingHorizontal: 14, justifyContent: 'center', alignItems: 'center', borderRadius: 12, backgroundColor: theme.tint }}
            >
              <Txt size={12} weight="medium" tone="brand">{t('حاولي مجددًا', 'Try again')}</Txt>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}
export function OfferCheckedAt({ offer }: { offer: Offer }) {
  const { state, t } = useApp();
  const date = formatObservationTime(offer.observedAt, state.language);
  return <Txt size={11} tone="muted">
    {t('آخر رصد للخيار بتوقيت الرياض: ', 'Option checked (Riyadh): ')}
    {date || t('التاريخ غير متاح', 'Date unavailable')}
  </Txt>;
}
export function FreshnessLabel({ offer }: { offer: Offer }) {
  const { t, theme } = useApp();
  const now = useClock();
  const status = offerObservationState(offer, now);
  const text = offerObservationText(status, offer.price.amountHalalas);
  const neutral = status === 'recent' || status === 'sample';
  return (
    <Row style={{ gap: 5, alignItems: 'flex-start' }}>
      <Icon name="Clock" size={13} color={neutral ? theme.muted : theme.warning} />
      <Txt size={11} tone={neutral ? 'muted' : 'warning'} style={{ flex: 1 }}>
        {t(text.ar, text.en)}
      </Txt>
    </Row>
  );
}
export function AvailabilityLabel({ offer }: { offer: Offer }) {
  const { t } = useApp();
  const now = useClock();
  const { text, tone } = offerAvailabilityText(offer, now);
  return <Txt size={11} tone={tone}>{t(text.ar, text.en)}</Txt>;
}
export function ProductCard({ product, compact = false }: { product: Product; compact?: boolean }) {
  const { state, t, rtl, setFavorite, setCompared } = useApp();
  const now = useClock();
  const { offer, selectionMissing } = resolveProductOffer(product, state.selectedOfferIds[product.id]);
  const merchant = offer?.merchant.name[state.language] || new URL(product.sourceUrl).hostname;
  const price = useSarPrice(offer);
  const total = offer ? calculateTotal(offer, { destination: state.city, now }) : null;
  const [failure, setFailure] = useState<'compare' | keyof typeof favoriteUpdateErrors | null>(null);
  const messageFor = (reason: NonNullable<typeof failure>) => reason === 'compare'
    ? t('تعذّر تحديث المقارنة. راجعي الخيار، واختاري أربع قطع كحد أقصى.',
        'Comparison could not be updated. Check the option and keep at most four items.')
    : favoriteUpdateErrors[reason][state.language];
  function showFailure(reason: typeof failure) {
    setFailure(reason);
    if (reason && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(messageFor(reason));
  }
  return (
    <Card>
      <Pressable
        accessibilityRole="button"
        accessibilityLanguage={state.language === 'ar' ? 'ar-SA' : 'en'}
        accessibilityLabel={[
          productTitle(product, state.language),
          t('المصدر: ', 'Source: ') + merchant,
          offer?.variant.size ? t('المقاس كما عرضه المتجر: ', 'Shop’s size label: ') + offer.variant.size : '',
          offer && variantLengthText(offer.variant, state.language)
            ? t('طول القطعة: ', 'Garment length: ') + variantLengthText(offer.variant, state.language, true)
            : '',
          offer?.variant.color ? t('اللون: ', 'Colour: ') + offer.variant.color : '',
          offerSummaryText(offer, state.language, now, price.amountText),
          offer ? t('آخر رصد للخيار بتوقيت الرياض: ', 'Option checked (Riyadh): ') +
            (formatObservationTime(offer.observedAt, state.language) || t('التاريخ غير متاح', 'Date unavailable')) : '',
          moneyTextForSpeech(price.originalAmountText, state.language),
          price.conversionNote,
          selectionMissing ? t('خيارك السابق غير موجود؛ اختاريه من جديد في التفاصيل.', 'Your previous option is missing; choose again in details.') : '',
        ].filter(Boolean).join(state.language === 'ar' ? '، ' : '. ')}
        onPress={() => router.push({ pathname: '/product/[id]', params: { id: product.id } })}
      >
        <View style={{ flexDirection: compact ? (rtl ? 'row-reverse' : 'row') : 'column', alignItems: compact ? 'flex-start' : 'stretch', gap: compact ? 12 : 0 }}>
          <View style={compact ? { width: 104, flexShrink: 0 } : undefined}>
            <ProductImage product={product} height={compact ? 180 : 220} />
          </View>
        <View style={{ paddingTop: compact ? 0 : 13, gap: 5, flex: compact ? 1 : undefined, minWidth: 0 }}>
          <SearchCopy size={11} tone="muted">
            {merchant}
          </SearchCopy>
          <SearchCopy size={16} weight="bold" numberOfLines={compact ? undefined : 2}>
            {productTitle(product, state.language)}
          </SearchCopy>
          {offer && (offer.variant.size || offer.variant.color || variantLengthText(offer.variant, state.language)) ? (
            <SearchCopy size={12} tone="muted">
              {[offer.variant.size, variantLengthText(offer.variant, state.language), offer.variant.color].filter(Boolean).join(' · ')}
            </SearchCopy>
          ) : null}
          <Price offer={offer} />
          {offer ? <OfferCheckedAt offer={offer} /> : null}
          {offer ? <FreshnessLabel offer={offer} /> : null}
          {selectionMissing ? (
            <Txt size={12} tone="warning">
              {t('خيارك السابق لم يعد ضمن القائمة. افتحي التفاصيل واختاري من جديد.', 'Your previous option is no longer listed. Open details and choose again.')}
            </Txt>
          ) : null}
          <Txt size={12} weight="medium" tone="brand">{t('تفاصيل القطعة', 'View item details')}</Txt>
        </View>
        </View>
      </Pressable>
      <Row>
        <Button
          label={
            state.compareIds.includes(product.id)
              ? t('في المقارنة', 'In comparison')
              : t('قارني', 'Compare')
          }
          icon="Scale"
          variant="secondary"
          style={{ flex: 1 }}
          disabled={!offer && !state.compareIds.includes(product.id)}
          onPress={() => {
            const rejected = !setCompared(product.id, !state.compareIds.includes(product.id), offer?.id);
            showFailure(rejected ? 'compare' : null);
          }}
        />
        <IconButton
          name="Heart"
          label={
            state.favoriteIds.includes(product.id)
              ? t('أزيلي من المحفوظات', 'Remove from saved')
              : t('احفظي القطعة', 'Save item')
          }
          selected={state.favoriteIds.includes(product.id)}
          onPress={() => {
            const result = setFavorite(product.id, !state.favoriteIds.includes(product.id));
            showFailure(result === 'updated' ? null : result);
          }}
        />
      </Row>
      {offer ? <AvailabilityLabel offer={offer} /> : null}
          <Txt size={11} tone="muted">
            {total?.totalHalalas !== null && total?.totalHalalas !== undefined
              ? t(
                  `الإجمالي المعروف ${formatSar(total.totalHalalas, state.language)}`,
                  `Known total ${formatSar(total.totalHalalas, state.language)}`,
                )
              : offer && offerObservationState(offer, now) !== 'recent'
                ? t('راجعي السعر والتوفر لدى المتجر', 'Confirm price and availability at the shop')
                : t('الشحن والضريبة: راجعي التفاصيل', 'Delivery and tax: see details')}
          </Txt>
      {failure || Platform.OS === 'web' ? (
        <ActionNoticeRegion testID={'saved-compare-notice-' + product.id} hasMessage={!!failure}>
          {failure ? <Txt size={11} tone="warning">{messageFor(failure)}</Txt> : null}
        </ActionNoticeRegion>
      ) : null}
    </Card>
  );
}
