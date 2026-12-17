import { ActionNoticeRegion } from '../../components/action-notice-region';
import { ComparisonShare } from '../../components/comparison-share';
import { identicalComparisonFacts, type ComparisonFactName } from '../../lib/comparison-differences';
import { comparisonCompleteness, comparisonCompletenessCopy } from '../../lib/comparison-completeness';
import React, { useCallback, useRef, useState } from 'react';
import { AccessibilityInfo, Image, Platform, Pressable, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useApp, resolveProductOffer } from '../../lib/store';
import { useClock } from '../../lib/clock';
import { variantLengthText } from '../../lib/product-detail-evidence';
import { compareOffers, comparisonOfferKey, formatSar, calculateTotal, validReview, sanitizeUrl, type Product } from '../../lib/domain';
import {
  Screen,
  PageHeader,
  Row,
  Txt,
  Icon,
  IconButton,
  Button,
  Card,
  Notice,
  EmptyState,
  Pill,
} from '../../components/ui';
import {
  Price,
  FreshnessLabel, OfferCheckedAt,
  AvailabilityLabel,
  productTitle,
} from '../../components/product';
import { SearchCopy } from '../../components/search-copy';
import { DeliveryDestination } from '../../components/delivery-destination';
import { destinationName } from '../../lib/ui-destination';
import { compareOfferNoticeAfter, retainedNoticeText, type RetainedNotice } from '../../lib/compare-offer-notice';

export default function Compare() {
  const { state, t, theme, rtl, setCompared, clearCompare, setSelectedOffer: commitSelectedOffer, storageError, dataEpoch } = useApp();
  const { width, fontScale } = useWindowDimensions();
  const now = useClock();
  const [notice, setNotice] = useState<RetainedNotice | null>(null);
  const [handledStorageError, setHandledStorageError] = useState(false);
  // Release the handled outcome before children render after storage recovery.
  if (!storageError && handledStorageError) setHandledStorageError(false);
  function setSelectedOffer(productId: string, offerId: string) {
    const saved = commitSelectedOffer(productId, offerId);
    setHandledStorageError(!saved);
    return saved;
  }
  const announcedNotice = useRef('');
  const noticeAnnouncement = notice ? retainedNoticeText(notice, state.language) : '';
  useFocusEffect(useCallback(() => {
    if (announcedNotice.current === noticeAnnouncement) return;
    announcedNotice.current = noticeAnnouncement;
    if (Platform.OS === 'ios' && noticeAnnouncement) AccessibilityInfo.announceForAccessibility(noticeAnnouncement);
  }, [noticeAnnouncement]));
  const [expandedDetails, setExpandedDetails] = useState<Record<string, boolean>>({});
  const [expandedOptions, setExpandedOptions] = useState<Record<string, boolean>>({});
  const [showDifferences, setShowDifferences] = useState(false);
  const [renderedEpoch, setRenderedEpoch] = useState(dataEpoch);
  if (renderedEpoch !== dataEpoch) {
    // Clear retained tab feedback before the reset view commits or announces it.
    setRenderedEpoch(dataEpoch);
    setNotice(null);
    setHandledStorageError(false);
    setExpandedDetails({});
    setExpandedOptions({});
    setShowDifferences(false);
  }
  const products = state.compareIds.map((id) => state.products[id]).filter(Boolean);
  // A one-item comparison always returns to its complete view. This is local UI state only.
  if (products.length < 2 && showDifferences) setShowDifferences(false);
  const differencesActive = products.length >= 2 && showDifferences;
  const identicalFacts = identicalComparisonFacts(
    products.map(product => resolveProductOffer(product, state.selectedOfferIds[product.id]).offer),
    { language: state.language, destination: state.city, now },
  );
  const hideFact = (name: ComparisonFactName) => differencesActive && identicalFacts[name];
  const selectionMissing = products.some((p) => resolveProductOffer(p, state.selectedOfferIds[p.id]).selectionMissing);
  const offers = products.flatMap((p) => {
    const o = resolveProductOffer(p, state.selectedOfferIds[p.id]).offer;
    return o ? [o] : [];
  });
  const comparison = compareOffers(selectionMissing ? [] : offers, { destination: state.city, now });
  const addChoice = (
    <Button label={t('أضيفي اختيارًا آخر', 'Add another choice')} icon="Plus"
      variant="secondary" onPress={() => router.push('/search')} />
  );
  const completeness = comparisonCompletenessCopy(comparisonCompleteness(
    products.map(product => resolveProductOffer(product, state.selectedOfferIds[product.id])),
    { destination: state.city, now },
  ), state.language);
  return (
    <Screen announceStorageNotice={!handledStorageError}>
      <PageHeader
        back={false}
        title={t("المقارنة", "Compare items")}
        subtitle={t(
          "قارني حتى أربع قطع.",
          "Compare up to four items.",
        )}
        action={
          products.length ? (
            <IconButton
              name="Trash2"
              label={t('امسحي المقارنة', 'Clear comparison')}
              onPress={() => {
                if (clearCompare()) setNotice(compareOfferNoticeAfter(true));
              }}
            />
          ) : undefined
        }
      />
      <ComparisonShare />
      {notice || Platform.OS === 'web' ? (
        <ActionNoticeRegion testID="compare-action-notice" hasMessage={!!notice}>
          {notice ? (
            <Notice warning body={noticeAnnouncement} />
          ) : null}
        </ActionNoticeRegion>
      ) : null}
      {products.length === 0 ? (
        <EmptyState
          icon="Scale"
          title={t("المقارنة فارغة", "No items to compare")}
          body={t(
            'ابحثي عن قطعة، افحصي تفاصيلها، ثم اضغطي «أضيفي للمقارنة».',
            'Find an item, check its details, then choose “Add to comparison”.',
          )}
          action={t("البحث عن عبايات", "Find abayas")}
          onPress={() => router.push('/search')}
        />
      ) : (
        <>
          <DeliveryDestination />
          {completeness ? (
            <View testID="compare-completeness-summary" style={{ gap: 4 }}>
              <Txt size={13} weight="bold">{completeness.title}</Txt>
              <Txt size={12} tone="muted">{completeness.body}</Txt>
            </View>
          ) : null}
          {products.length >= 2 ? (
            <View testID="compare-differences-control" style={{ gap: 6 }}>
              <Row>
                <Pill label={t('أظهري الاختلافات', 'Show differences')} selected={differencesActive}
                  icon={differencesActive ? 'Check' : undefined}
                  onPress={() => setShowDifferences(value => !value)} />
              </Row>
              {differencesActive ? <Txt size={12} tone="muted">
                {Object.values(identicalFacts).some(Boolean)
                  ? t('أخفينا القيم المتطابقة المعروفة. تبقى المعلومات الناقصة ظاهرة.', 'Matching known values are hidden. Missing details stay visible.')
                  : t('لا توجد قيم متطابقة معروفة لإخفائها.', 'There are no matching known values to hide.')}
              </Txt> : null}
            </View>
          ) : null}
          {products.length === 1 ? addChoice : null}
          {products.length >= 2 || selectionMissing ? <Notice
            icon="Info"
            title={
              selectionMissing
                ? t('راجعي الخيار الذي لم يعد ضمن القائمة', 'Review the option that is no longer listed')
                : comparison.hasTrueComparison
                ? t('توجد عروض متطابقة قابلة للمقارنة', 'Some exact offers can be compared')
                : t(
                    'مقارنة اختيارات، وليست أسعارًا لنفس القطعة',
                    'A shortlist comparison, not necessarily the same item',
                  )
            }
            body={
              selectionMissing
                ? t('اختاري خيارًا من القائمة أو أزيلي القطعة لنعرض مقارنة السعر. لم نستبدل اختيارك بخيار آخر.', 'Choose a listed option or remove the item to compare prices. Your choice has not been replaced with another option.')
                : comparison.hasTrueComparison
                ? t(
                    'علامة الأقل سعرًا تخص العروض المطابقة المتاحة والمؤكّدة في هذه المقارنة فقط.',
                    'The lowest-price label applies only to the matching, available and confirmed offers in this comparison.',
                  )
                : t(
                    'لا نعتبر قطعتين متطابقتين من الشكل أو الاسم فقط. المقاس واللون وهوية المنتج والشحن مهمة.',
                    'Similar names or looks do not prove an exact match. Size, colour, product identity and delivery matter.',
                  )
            }
          /> : null}
          <View style={{ flexDirection: rtl ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 16 }}>
            {products.map((p) => {
              const selected = resolveProductOffer(p, state.selectedOfferIds[p.id]);
              const o = selected.offer;
              const total = o ? calculateTotal(o, { destination: state.city, now }) : null;
              const best = o && comparison.bestOfferKeys.includes(comparisonOfferKey(o));
              const expanded = !!expandedDetails[p.id];
              const optionsOpen = selected.selectionMissing || !!expandedOptions[p.id];
              const chosenVariant = o
                ? [o.variant.size, variantLengthText(o.variant, state.language), o.variant.color]
                  .filter(Boolean).join(' · ')
                : '';
              const headerText = (
                <View style={{ flex: fontScale > 1.3 ? undefined : 1, minWidth: 0, gap: 4 }}>
                  <SearchCopy size={11} tone="muted">
                    {o?.merchant.name[state.language] || t('المصدر', 'Source')}
                  </SearchCopy>
                  <SearchCopy size={16} weight="bold">
                    {productTitle(p, state.language)}
                  </SearchCopy>
                  {o ? (
                    <Txt size={12} tone="muted">
                      {chosenVariant
                        ? t('الخيار: ', 'Option: ') + chosenVariant
                        : t('المقاس واللون غير محددين', 'Size and colour not provided')}
                    </Txt>
                  ) : null}
                </View>
              );
              const removeAction = (
                <IconButton
                  name="X"
                  label={t(
                    'أزيلي ' + productTitle(p, state.language) + ' من المقارنة',
                    'Remove ' + productTitle(p, state.language) + ' from comparison',
                  )}
                  onPress={() => {
                    if (setCompared(p.id, false)) setNotice(compareOfferNoticeAfter(true));
                  }}
                />
              );
              return (
                <Card
                  key={p.id}
                  style={{
                    width: width > 720 && fontScale <= 1.3 ? '47%' : '100%',
                    flexGrow: 1,
                    padding: 14,
                    gap: 10,
                    borderColor: best ? theme.positive : theme.border,
                    borderWidth: best ? 2 : 1,
                  }}
                >
                  {fontScale > 1.3 ? (
                    <View style={{ gap: 10 }}>
                      <Row style={{ alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                        <ComparisonThumbnail product={p} />
                        {removeAction}
                      </Row>
                      {headerText}
                    </View>
                  ) : (
                    <Row style={{ alignItems: 'flex-start', gap: 10 }}>
                      <ComparisonThumbnail product={p} />
                      {headerText}
                      {removeAction}
                    </Row>
                  )}
                  {best ? (
                    <Txt tone="positive" weight="bold" size={13}>
                      {t(
                        'الأقل بين العروض المتطابقة المؤكّدة',
                        'Lowest among confirmed matching offers',
                      )}
                    </Txt>
                  ) : null}
                  {selected.selectionMissing ? (
                    <Notice warning title={t('اختاري الخيار من جديد', 'Choose an option again')}
                      body={t('خيارك السابق لم يعد ضمن القائمة. اختاري خيارًا آخر لعرض سعره ومقارنته.', 'Your previous option is no longer listed. Choose another option to see its price and compare it.')} />
                  ) : null}
                  <Row style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12,
                    display: hideFact('total') && hideFact('itemPrice') ? 'none' : 'flex' }}>
                    <ComparisonFactVisibility testID={'comparison-fact-total-' + p.id} hidden={hideFact('total')}
                      style={{ flex: 1, flexBasis: fontScale > 1.3 ? '100%' : '42%', minWidth: 0, gap: 2 }}>
                      <Txt size={11} tone="muted">{t('الإجمالي المعروف', 'Known total')}</Txt>
                      <Txt size={20} weight="bold" tone={total?.totalHalalas != null ? 'text' : 'muted'}>
                        {total?.totalHalalas != null
                          ? formatSar(total.totalHalalas, state.language)
                          : selected.selectionMissing
                            ? t('اختاري الخيار أولًا', 'Choose an option')
                            : t('غير مكتمل', 'Incomplete')}
                      </Txt>
                    </ComparisonFactVisibility>
                    <ComparisonFactVisibility testID={'comparison-fact-itemPrice-' + p.id} hidden={hideFact('itemPrice')}
                      style={{ flex: 1, flexBasis: fontScale > 1.3 ? '100%' : '42%', minWidth: 0, gap: 2 }}>
                      <Txt size={11} tone="muted">{t('سعر القطعة', 'Item price')}</Txt>
                      <Price offer={o} size={18} />
                    </ComparisonFactVisibility>
                  </Row>
                  {o ? <OfferCheckedAt offer={o} /> : null}
                  {o ? <FreshnessLabel offer={o} /> : null}
                  <Button
                    label={t('تفاصيل القطعة', 'View item details')}
                    variant="secondary"
                    onPress={() => router.push({ pathname: '/product/[id]', params: { id: p.id } })}
                  />
                  {p.offers.length > 1 || (selected.selectionMissing && p.offers.length > 0) ? (
                    <View style={{ gap: 8 }}>
                      {!selected.selectionMissing ? <Button variant="ghost" expanded={optionsOpen}
                        label={optionsOpen ? t('أخفي الخيارات', 'Hide options') : t('غيّري المقاس أو اللون', 'Change size or colour')}
                        accessibilityLabel={t('خيارات ', 'Options for ') + productTitle(p, state.language)}
                        icon="ChevronDown" onPress={() => setExpandedOptions(previous => ({ ...previous, [p.id]: !previous[p.id] }))} /> : null}
                    {optionsOpen ? <Row style={{ flexWrap: 'wrap' }}>
                      {p.offers.map((offer, i) => (
                        <Pill
                          key={offer.id}
                          label={
                            ([
                              offer.variant.size,
                              offer.variant.color,
                              variantLengthText(offer.variant, state.language),
                            ]
                              .filter(Boolean)
                              .join(' · ') || t(`خيار ${i + 1}`, `Option ${i + 1}`)) +
                            ((offer.variant.size || offer.variant.color || variantLengthText(offer.variant, state.language)) &&
                              p.offers.some(other => other.id !== offer.id &&
                              [other.variant.size, other.variant.color, variantLengthText(other.variant, state.language)].filter(Boolean).join(' · ') ===
                              [offer.variant.size, offer.variant.color, variantLengthText(offer.variant, state.language)].filter(Boolean).join(' · '))
                              ? ` · ${i + 1}` : '')
                          }
                          selected={offer.id === o?.id}
                          onPress={() => {
                            const nextNotice = compareOfferNoticeAfter(setSelectedOffer(p.id, offer.id));
                            setNotice(nextNotice);
                            if (!nextNotice) setExpandedOptions(previous => ({ ...previous, [p.id]: false }));
                          }}
                        />
                      ))}
                    </Row> : null}
                    </View>
                  ) : null}
                  {o ? <AvailabilityLabel offer={o} /> : null}
                  <ComparisonFactVisibility testID={'comparison-fact-shipping-' + p.id} hidden={hideFact('shipping')}>
                    <SummaryFact
                      title={t('الشحن إلى ' + destinationName(state.city, 'ar'), 'Shipping to ' + destinationName(state.city, 'en'))}
                      value={total?.shippingHalalas != null
                        ? formatSar(total.shippingHalalas, state.language)
                        : t('غير معروف', 'Unknown')}
                    />
                  </ComparisonFactVisibility>
                  {o ? <SummaryFact
                    title={t('الضريبة', 'Tax')}
                    value={o.price.vat === 'included'
                      ? t('مشمولة', 'Included')
                      : o.price.vat === 'excluded'
                        ? t('غير مشمولة في سعر القطعة', 'Excluded from item price')
                        : t('غير مؤكدة', 'Unconfirmed')}
                  /> : null}
                  <ComparisonFactVisibility testID={'comparison-fact-returns-' + p.id} hidden={hideFact('returns')}>
                    <ComparisonFact
                      title={t('الإرجاع', 'Returns')}
                      value={o?.returnPolicy?.text[state.language] || (selected.selectionMissing
                        ? t('اختاري الخيار أولًا', 'Choose an option')
                        : t('راجعي سياسة المتجر', 'Check the shop’s policy'))}
                    />
                  </ComparisonFactVisibility>
                  <ComparisonFactVisibility testID={'comparison-fact-length-' + p.id} hidden={hideFact('length')}>
                    <SummaryFact title={t('الطول المعلن', 'Listed length')}
                      value={o ? variantLengthText(o.variant, state.language) || t('غير مذكور', 'Not provided')
                        : t('اختاري الخيار أولًا', 'Choose an option')} />
                  </ComparisonFactVisibility>
                  {o ? (
                    <>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={expanded
                          ? t('أخفي تفاصيل المقارنة لـ ' + productTitle(p, state.language), 'Hide comparison details for ' + productTitle(p, state.language))
                          : t('أظهري تفاصيل المقارنة لـ ' + productTitle(p, state.language), 'Show comparison details for ' + productTitle(p, state.language))}
                        accessibilityLanguage={state.language === 'ar' ? 'ar-SA' : 'en'}
                        accessibilityState={{ expanded }}
                        aria-expanded={expanded}
                        onPress={() => setExpandedDetails(previous => ({ ...previous, [p.id]: !previous[p.id] }))}
                        style={({ pressed }) => ({
                          minWidth: Platform.OS === 'android' ? 48 : undefined,
                          minHeight: Platform.OS === 'android' ? 48 : 44,
                          justifyContent: 'center',
                          borderTopWidth: 1,
                          borderTopColor: theme.border,
                          opacity: pressed ? 0.65 : 1,
                        })}
                      >
                        <Row style={{ justifyContent: 'space-between' }}>
                          <Txt size={12} weight="medium" tone="brand">{t('القماش والمراجعات', 'Fabric and reviews')}</Txt>
                          <View style={{ transform: [{ rotate: expanded ? '180deg' : '0deg' }] }}>
                            <Icon name="ChevronDown" size={17} color={theme.brand} />
                          </View>
                        </Row>
                      </Pressable>
                      {expanded ? (
                        <View style={{ gap: 10 }}>
                          <ComparisonFact
                            title={t('اللون والقماش', 'Colour and fabric')}
                            value={[o.variant.color || p.color, p.fabric].filter(Boolean).join(' · ') || t('غير محدد', 'Not provided')}
                          />
                          <ComparisonFact
                            title={t('تقييم المنتج', 'Product rating')}
                            value={o.verification !== 'demo' && validReview(o.review, 'product')
                              ? String(o.review.value) + '/' + String(o.review.scale) + ' · ' + t('التقييمات أو المراجعات: ', 'Ratings or reviews: ') + new Intl.NumberFormat(state.language === 'ar' ? 'ar-SA' : 'en-SA').format(o.review.count)
                              : t('لا تتوفر بيانات تقييم', 'No rating data available')}
                          />
                        </View>
                      ) : null}
                    </>
                  ) : null}
                </Card>
              );
            })}
          </View>
          {products.length > 1 && products.length < 4 ? addChoice : null}
        </>
      )}
    </Screen>
  );
}
/** A small source thumbnail keeps comparison facts together without clipping fallback copy. */
function ComparisonThumbnail({ product }: { product: Product }) {
  const { theme, state, t } = useApp();
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = product.imageUrl && sanitizeUrl(product.imageUrl);
  const available = !!url && failedUrl !== url;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={available
        ? productTitle(product, state.language)
        : url
          ? t('تعذّر تحميل صورة ', 'Image unavailable for ') + productTitle(product, state.language)
          : t('لا توجد صورة من المصدر لـ ', 'No source image for ') + productTitle(product, state.language)}
      style={{ width: 64, height: 80, borderRadius: 12, overflow: 'hidden', backgroundColor: theme.inset, justifyContent: 'center', alignItems: 'center' }}
    >
      {available && url ? (
        <Image
          source={{ uri: url }}
          accessible={false}
          resizeMode="contain"
          onError={() => setFailedUrl(url)}
          style={{ width: '100%', height: '100%' }}
        />
      ) : <Icon name="Leaf" color={theme.muted} size={25} />}
    </View>
  );
}
/** Keep Price mounted while hiding its row, so a local toggle cannot restart its rate subscription. */
function ComparisonFactVisibility({ hidden, testID, style, children }: {
  hidden: boolean; testID: string; style?: StyleProp<ViewStyle>; children: React.ReactNode;
}) {
  return (
    <View testID={testID} style={[style, hidden ? { display: 'none' } : undefined]}
      aria-hidden={hidden} accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}>
      {children}
    </View>
  );
}
function SummaryFact({ title, value }: { title: string; value: string }) {
  return (
    <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 4 }}>
      <Txt size={12} tone="muted">{title}</Txt>
      <Txt size={12} weight="medium">{value}</Txt>
    </Row>
  );
}
function ComparisonFact({ title, value }: { title: string; value: string }) {
  const { theme } = useApp();
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 10, gap: 3 }}>
      <Txt size={11} tone="muted">
        {title}
      </Txt>
      <Txt size={13} weight="medium">
        {value}
      </Txt>
    </View>
  );
}
