import { ActionNoticeRegion } from '../../components/action-notice-region';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, View, useWindowDimensions } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useApp, resolveProductOffer } from '../../lib/store';
import { useClock } from '../../lib/clock';
import { formatObservationTime } from '../../lib/ui-offer-status';
import { useSarPrice } from '../../lib/use-sar-price';
import {
  calculateTotal,
  formatSar,
  parseMoneyToHalalas,
  validReview,
  evaluatePriceAlert,
  normalizeGtin,
  safeHostname,
  type Offer,
  type LocalizedText,
} from '../../lib/domain';
import { inspectProduct } from '../../lib/api';
import { selectProductRefreshWithObservation, unconfirmedInspectionProducts } from '../../lib/product-refresh';
import { inspectionNotice } from '../../lib/inspection-notice';
import { openPage, sharePage } from '../../lib/actions';
import { favoriteUpdateErrors } from '../../lib/ui-saved-search';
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
  SectionTitle,
  Field,
  Pill,
} from '../../components/ui';
import {
  Price,
  FreshnessLabel,
  OfferCheckedAt,
  AvailabilityLabel,
  productTitle,
} from '../../components/product';
import { ProductGallery } from '../../components/product-gallery';
import { SearchCopy } from '../../components/search-copy';
import { FitNotes, GarmentLengthComparison } from '../../components/fit-notes';
import { DeliveryDestination } from '../../components/delivery-destination';
import { destinationName } from '../../lib/ui-destination';
import { detailListedLengthText, productDetailEvidence, variantLengthText } from '../../lib/product-detail-evidence';

const MISSING_SELECTION_NOTICE: LocalizedText = {
  ar: 'الخيار الذي اخترته لم يعد ضمن القائمة. اختاري خيارًا آخر للمقارنة أو حفظ السعر المستهدف أو فتح صفحة المتجر.',
  en: 'Your selected option is no longer listed. Choose another option to compare, save a target price or open the shop page.',
};

function variantLabel(offer: Pick<Offer, 'variant'>, t: (ar: string, en: string) => string, language: 'ar' | 'en') {
  return (
    [
      offer.variant.size,
      variantLengthText(offer.variant, language),
      offer.variant.color,
    ]
      .filter(Boolean)
      .join(' · ') || t('المقاس واللون لدى المتجر', 'Size and colour at the shop')
  );
}
const checkedAt = (value: string, lang: 'ar' | 'en') => formatObservationTime(value, lang) || '';

export default function ProductDetail() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const { dataEpoch } = useApp();
  // A retained route must not carry a draft or interrupted request into another
  // product or a new shopping-data epoch.
  return <ProductDetailContents key={`${dataEpoch}:${id}`} id={id} />;
}

function ProductDetailContents({ id }: { id: string }) {
  const now = useClock();
  const { state, t, theme, addProducts, beginProductInspection, markProductSourceUnconfirmed, setFavorite, setCompared, setTarget, dataEpoch, setSelectedOffer, getProductSelection } =
    useApp();
  const product = state.products[id];
  const { offer, selectionMissing } = product ? resolveProductOffer(product, state.selectedOfferIds[id]) : { offer: undefined, selectionMissing: false };
  const displayPrice = useSarPrice(offer);
  const [notice, setNotice] = useState<LocalizedText | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [targetOpen, setTargetOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [targetInput, setTargetInput] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), [id, dataEpoch]);
  const announcedNotice = useRef('');
  const noticeAnnouncement = product && notice ? t(notice.ar, notice.en) : '';
  useFocusEffect(useCallback(() => {
    if (announcedNotice.current === noticeAnnouncement) return;
    announcedNotice.current = noticeAnnouncement;
    if (Platform.OS === 'ios' && noticeAnnouncement) AccessibilityInfo.announceForAccessibility(noticeAnnouncement);
  }, [noticeAnnouncement]));
  if (!product)
    return (
      <Screen>
        <PageHeader title={t('تفاصيل القطعة', 'Product details')} />
        <EmptyState
          title={t('القطعة غير محفوظة على هذا الجهاز', 'This item is not on this device')}
          body={t(
            'ابحثي عنها أو أضيفي رابطها من جديد.',
            'Search for it or add its product link again.',
          )}
          action={t('افتحي البحث', 'Open search')}
          onPress={() => router.replace('/search')}
        />
      </Screen>
    );
  const evidence = productDetailEvidence(product, offer);
  const total = offer ? calculateTotal(offer, { destination: state.city, now }) : null;
  const merchantName = offer?.merchant.name[state.language]?.trim() || '';
  const merchantHost = offer ? safeHostname(offer.url) : null;
  const merchantLabel =
    merchantName && merchantHost && merchantName.toLowerCase() !== merchantHost
      ? `${merchantName} (${merchantHost})`
      : merchantHost || merchantName;
  const watch = state.targets[id];
  const targetStatus = watch && offer ? evaluatePriceAlert(watch, offer, now) : null;
  const trackable = !!(
    offer &&
    offer.verification !== 'demo' &&
    (normalizeGtin(offer.identity.gtin) ||
      offer.identity.merchantSku?.trim() ||
      (offer.identity.brand?.trim() && offer.identity.mpn?.trim()))
  );
  const visit = async (url: string) => {
    if (!(await openPage(url)))
      setNotice({
        ar: 'تعذّر فتح الصفحة. حاولي مجددًا.',
        en: 'The page could not be opened. Please try again.',
      });
  };
  const canVisitSelectedOffer = () => {
    const current = getProductSelection(id)?.offer;
    if (!offer || !current || current.id !== offer.id || current.url !== offer.url) {
      setNotice({ ar: 'تغيّر الخيار المعروض. اختاريه من جديد قبل فتح المتجر.', en: 'The displayed option changed. Choose it again before opening the shop.' });
      return false;
    }
    return true;
  };
  const canVisitSelectedPolicy = () => {
    if (!canVisitSelectedOffer()) return false;
    const current = getProductSelection(id)?.offer;
    if (!evidence.returnPolicy ||
        current?.returnPolicy?.sourceUrl !== evidence.returnPolicy.sourceUrl ||
        current.returnPolicy.observedAt !== evidence.returnPolicy.observedAt) {
      setNotice({
        ar: 'تغيّرت معلومات سياسة الإرجاع. راجعي الخيار الحالي قبل فتحها.',
        en: 'The return-policy details changed. Review the current option before opening them.',
      });
      return false;
    }
    return true;
  };
  const refresh = async () => {
    const inspection = beginProductInspection();
    const capturedProduct = inspection.products[id];
    if (!capturedProduct) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setRefreshing(true);
    setNotice(null);
    try {
      const data = await inspectProduct(capturedProduct.sourceUrl, controller.signal);
      if (controller.signal.aborted) return;
      const updated = selectProductRefreshWithObservation(capturedProduct, data.products, data.offerObservations);
      if (updated) {
        const accepted = addProducts([updated.product], inspection, updated.offerObservation ? [updated.offerObservation] : undefined);
        const refreshedProduct = accepted?.find(item => item.id === id);
        if (!refreshedProduct) {
          setNotice({
            ar: 'تعذّر حفظ التحديث. محفوظاتك السابقة لم تتغير.',
            en: 'The update could not be saved. Your previous saved data is unchanged.',
          });
          return;
        }
        const currentOffer = getProductSelection(id)?.offer;
        setNotice(refreshedProduct.offers.length === 0 ? {
          ar: 'المصدر يعرض معلومات عن القطعة دون عرض سعر صالح.',
          en: 'No price was available for this item.',
        } : !currentOffer ? MISSING_SELECTION_NOTICE : {
          ar: 'تم تحديث المعلومات المتاحة من المصدر.',
          en: 'Product details updated.',
        });
      } else {
        const identityUnconfirmed = unconfirmedInspectionProducts([capturedProduct], data).length > 0;
        if (identityUnconfirmed && !markProductSourceUnconfirmed(capturedProduct, inspection.epoch)) return;
        const failure = identityUnconfirmed ? null : inspectionNotice(data);
        setNotice(failure ?? {
          ar: 'تعذّر تأكيد أن الصفحة ما زالت تعرض نفس القطعة. راجعي المصدر مباشرة.',
          en: 'We could not confirm that this page still represents the same item. Check the source directly.',
        });
      }
    } catch {
      if (controller.signal.aborted) return;
      setNotice({
        ar: 'تعذّر التحديث. المعلومات السابقة معروضة مع تاريخها.',
        en: 'Refresh failed. The previous information remains visible with its date.',
      });
    } finally {
      if (!controller.signal.aborted) setRefreshing(false);
    }
  };
  const saveWatch = () => {
    if (!trackable) return;
    const amount = parseMoneyToHalalas(targetInput);
    if (amount === null || amount <= 0 || amount > 10_000_000 || !offer) {
      setNotice({
        ar: 'اكتبي مبلغًا صحيحًا بالريال، أكبر من صفر.',
        en: 'Enter a valid amount in SAR, greater than zero.',
      });
      return;
    }
    const saved = setTarget(id, {
      id: `watch-${id}`,
      productId: offer.productId,
      offerId: offer.id,
      merchantId: offer.merchant.id,
      sourceUrl: offer.url,
      identity: { ...offer.identity },
      variant: { ...offer.variant },
      destination: state.city,
      targetTotalHalalas: amount,
      createdAt: new Date().toISOString(),
    });
    if (!saved) {
      setNotice({
        ar: 'تعذّر حفظ السعر المستهدف. محفوظاتك الحالية لم تتغير.',
        en: 'The target could not be saved. Your existing saved data is unchanged.',
      });
      return;
    }
    setTargetOpen(false);
    setNotice({
      ar: 'تم حفظ السعر المستهدف لهذه القطعة وخيارها المحدد.',
      en: 'Target saved for this item and its selected variant.',
    });
  };
  const missingSelectionNotice = selectionMissing ? (
    <Notice
      warning
      title={t('اختاري الخيار من جديد', 'Choose an option again')}
      body={t(MISSING_SELECTION_NOTICE.ar, MISSING_SELECTION_NOTICE.en)}
    />
  ) : null;
  const announcesMissingSelection = selectionMissing && notice === MISSING_SELECTION_NOTICE;
  const saveAction = (
    <IconButton
      name="Heart"
      label={
        state.favoriteIds.includes(id)
          ? t('أزيلي من المحفوظات', 'Remove from saved')
          : t('احفظي القطعة', 'Save item')
      }
      selected={state.favoriteIds.includes(id)}
      onPress={() => {
        const result = setFavorite(id, !state.favoriteIds.includes(id));
        setNotice(result === 'updated' ? null : favoriteUpdateErrors[result]);
      }}
    />
  );
  const sourceDetails = (
    <Card>
      <SectionTitle title={t('معلومات القطعة من المصدر', 'Item details from the source')} />
      {[
        { key: 'size', label: t('المقاس كما عرضه المتجر', 'Shop’s size label'), value: evidence.selected?.size },
        { key: 'length', label: t('طول القطعة المدوّن', 'Listed garment length'),
          value: evidence.selected?.listedLength ? detailListedLengthText(evidence.selected.listedLength, state.language) : null },
        { key: 'color', label: t('لون الخيار المختار', 'Selected option colour'), value: evidence.selected?.color },
        { key: 'fabric', label: t('القماش حسب المصدر', 'Fabric reported by the source'), value: evidence.source.fabric },
        { key: 'brand', label: t('العلامة', 'Brand'), value: evidence.source.brand },
      ].filter(fact => fact.value).map(fact => (
        <View key={fact.key} style={{ gap: 3 }}>
          <Txt size={12} tone="muted">{fact.label}</Txt>
          <SearchCopy size={14}>{fact.value || ''}</SearchCopy>
        </View>
      ))}
      {evidence.selected?.sourceUnconfirmed ? (
        <Notice warning body={t(
          'هذه معلومات محفوظة سابقًا؛ لم نتمكن من تأكيد الخيار في آخر مراجعة للمصدر.',
          'These are previously saved details; the latest source check could not confirm this option.',
        )} />
      ) : null}
      <SearchCopy size={11} tone="muted">{evidence.source.host || t('المصدر غير متاح', 'Source unavailable')}</SearchCopy>
      <Txt size={11} tone="muted">
        {t('رُصدت معلومات القطعة، بتوقيت الرياض: ', 'Item details observed, Riyadh time: ')}
        {evidence.source.observedAt ? checkedAt(evidence.source.observedAt, state.language) :
          t('التاريخ غير متاح', 'Date unavailable')}
      </Txt>
      {evidence.selected ? (
        <Txt size={11} tone="muted">
          {t('رُصد الخيار المختار، بتوقيت الرياض: ', 'Selected option observed, Riyadh time: ')}
          {evidence.selected.observedAt ? checkedAt(evidence.selected.observedAt, state.language) :
            t('التاريخ غير متاح', 'Date unavailable')}
        </Txt>
      ) : null}
      <Txt size={12} tone="muted">
        {t(
          'لا يتوفر لدينا جدول قياسات أو تعليمات عناية خاصة بهذه القطعة. راجعيهما لدى المتجر. دليل المقاس في التطبيق إرشادات عامة.',
          'We do not have this item’s size chart or care instructions. Check them at the shop. The app’s fit guide provides general guidance.',
        )}
      </Txt>
      {evidence.selected && offer ? (
        <Button
          variant="ghost"
          label={t('راجعي المقاسات والعناية لدى المتجر', 'Check sizing and care at the shop')}
          icon="ExternalLink"
          sourceUrl={offer.url}
          beforeSourceOpen={canVisitSelectedOffer}
          onPress={() => { if (canVisitSelectedOffer()) void visit(offer.url); }}
        />
      ) : null}
    </Card>
  );
  return (
    <Screen>
      <PageHeader
        title={t("تفاصيل القطعة", "Product details")}
        action={
          <IconButton
            name="Share2"
            label={t('شاركي القطعة', 'Share item')}
            onPress={async () => {
              const current = getProductSelection(id);
              const title = productTitle(product, state.language);
              if (!current || current.epoch !== dataEpoch || selectionMissing || current.selectionMissing ||
                  current.offer?.id !== offer?.id || current.offer?.url !== offer?.url ||
                  productTitle(current.product, state.language) !== title ||
                  (!offer && current.product.sourceUrl !== product.sourceUrl)) {
                setNotice({ ar: 'راجعي تفاصيل القطعة والخيار قبل المشاركة.', en: 'Review the item and its option before sharing.' });
                return;
              }
              setNotice(null);
              if (!(await sharePage(title, offer?.url ?? product.sourceUrl)))
                setNotice({ ar: 'تعذّرت المشاركة. حاولي مجددًا.', en: 'Sharing could not open. Try again.' });
            }}
          />
        }
      />
      <ProductGallery key={product.id} product={product} overlayAction={saveAction} fallbackAction={offer ? (
        <Button variant="secondary" label={t('راجعي الصور لدى المتجر', 'See photos at the shop')}
          icon="ExternalLink" sourceUrl={offer.url} beforeSourceOpen={canVisitSelectedOffer}
          onPress={() => { if (canVisitSelectedOffer()) void visit(offer.url); }} />
      ) : undefined} />
      <View style={{ gap: 7 }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <SearchCopy size={12} tone="brand">
            {offer?.merchant.name[state.language] || new URL(product.sourceUrl).hostname}
          </SearchCopy>

        </Row>
        <SearchCopy size={25} weight="bold" accessibilityRole="header">
          {productTitle(product, state.language)}
        </SearchCopy>
      </View>
      {notice || Platform.OS === 'web' ? (
        <ActionNoticeRegion testID="product-action-notice" hasMessage={!!notice}>
          {notice ? (
            announcesMissingSelection ? missingSelectionNotice : <Notice body={noticeAnnouncement} />
          ) : null}
        </ActionNoticeRegion>
      ) : null}
      {!announcesMissingSelection ? missingSelectionNotice : null}
      {offer ? (
        <View testID="selected-offer-summary" style={{ gap: 8 }}>
          <Txt size={13} tone="muted">{t('الخيار: ', 'Selected option: ') + variantLabel(offer, t, state.language)}</Txt>
          <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <Price offer={offer} size={28} />
            <AvailabilityLabel offer={offer} />
          </Row>
          <OfferCheckedAt offer={offer} />
          <FreshnessLabel offer={offer} />
        </View>
      ) : null}
      {offer ? (
          <View style={{ gap: 10 }}>
            <Button
              label={t('افتحي المنتج لدى المتجر', 'View product at the shop')}
              icon="ArrowUpRight"
              sourceUrl={offer.url}
              beforeSourceOpen={canVisitSelectedOffer}
              onPress={() => {
                if (canVisitSelectedOffer()) void visit(offer.url);
              }}
            />
            <Txt size={12} tone="muted">
              {t(
                `الشراء لدى ${merchantLabel}؛ التوصيل والإرجاع وفق سياسة المتجر.`,
                `Buy from ${merchantLabel}; delivery and returns follow the shop’s terms.`,
              )}
            </Txt>
            <Row>
              <Button
                label={
                  state.compareIds.includes(id)
                    ? t('أزيلي من المقارنة', 'Remove from compare')
                    : t('أضيفي للمقارنة', 'Add to comparison')
                }
                variant="secondary"
                icon="Scale"
                style={{ flex: 1 }}
                onPress={() => {
                  if (!setCompared(id, !state.compareIds.includes(id), offer.id))
                    setNotice({
                      ar: 'تعذّر تحديث المقارنة. راجعي الخيار، واختاري أربع قطع كحد أقصى.',
                      en: 'Comparison could not be updated. Check the option and keep at most four items.',
                    });
                }}
              />
              <IconButton
                name="RefreshCw"
                label={t('حدّثي تفاصيل القطعة', 'Update product details')}
                busy={refreshing}
                onPress={() => {
                  if (!refreshing) void refresh();
                }}
              />
            </Row>
            {refreshing ? (
              <Txt size={12} tone="muted">
                {t('جارٍ تحديث تفاصيل القطعة…', 'Updating product details…')}
              </Txt>
            ) : null}
          </View>
      ) : null}
      {product.offers.length > 1 || (selectionMissing && product.offers.length > 0) ? (
        <View style={{ gap: 10 }}>
          {selectionMissing ? <SectionTitle title={t('الخيارات المعروضة', 'Listed options')} /> : (
            <Button variant="ghost" expanded={optionsOpen}
              label={optionsOpen ? t('أخفي الخيارات', 'Hide options') : t('غيّري المقاس أو اللون', 'Change size or colour')}
              icon="ChevronDown" onPress={() => setOptionsOpen(previous => !previous)} />
          )}
          {optionsOpen || selectionMissing ? <Row style={{ flexWrap: 'wrap' }}>
            {product.offers.map((o, index) => (
              <Pill
                key={o.id}
                label={`${variantLabel(o, t, state.language)}${product.offers.some((other) => other.id !== o.id && variantLabel(other, t, state.language) === variantLabel(o, t, state.language)) ? ` · ${index + 1}` : ''}`}
                selected={o.id === offer?.id}
                onPress={() => {
                  if (setSelectedOffer(id, o.id)) {
                    setTargetOpen(false);
                    setOptionsOpen(false);
                    const messages: LocalizedText[] = [];
                    if (o.id !== offer?.id) {
                      if (o.verification === 'demo') messages.push({
                        ar: 'هدف السعر غير متاح للبيانات التجريبية.',
                        en: 'Price targets are unavailable for sample data.',
                      });
                      else if (!(normalizeGtin(o.identity.gtin) || o.identity.merchantSku?.trim() ||
                        (o.identity.brand?.trim() && o.identity.mpn?.trim()))) messages.push({
                        ar: 'لا يمكن تحديد سعر مستهدف لهذه القطعة لأن معلوماتها غير كافية لمتابعة سعرها بدقة.',
                        en: 'A target price cannot be set for this item because there is not enough information to track its price reliably.',
                      });
                      const relation = watch ? evaluatePriceAlert(watch, o, now).reason : null;
                      if (relation === 'different-offer' || relation === 'different-variant') messages.push({
                        ar: 'هدفك المحفوظ يبقى مرتبطًا بخيارك السابق؛ لا نطبّقه على خيار آخر.',
                        en: 'Your saved target stays tied to the previous option; it is not applied to another option.',
                      });
                    }
                    setNotice(messages.length ? {
                      ar: messages.map(message => message.ar).join(' '),
                      en: messages.map(message => message.en).join(' '),
                    } : null);
                  } else setNotice({ ar: 'تعذّر حفظ اختيارك. حاولي مجددًا.', en: 'Your choice could not be saved. Please try again.' });
                }}
              />
            ))}
          </Row> : null}
        </View>
      ) : null}
      <GarmentLengthComparison product={product} selectedOffer={offer} />
      {!offer ? sourceDetails : null}
      {offer ? (
        <>
          <Card>
            <DeliveryDestination />
            <View style={{ height: 1, backgroundColor: theme.border }} />
            <CostRow
              label={t('سعر القطعة', 'Item price')}
              value={displayPrice.amountText}
            />
            <CostRow
              label={t('الضريبة', 'Tax')}
              value={
                offer.price.vat === 'included'
                  ? t('مشمولة في سعر القطعة', 'Included in item price')
                  : offer.price.vat === 'excluded' && total?.additionalVatHalalas !== null
                    ? formatSar(total?.additionalVatHalalas, state.language)
                    : t('غير مؤكّدة', 'Unconfirmed')
              }
            />
            <CostRow
              label={t(`الشحن إلى ${destinationName(state.city, 'ar')}`, `Shipping to ${destinationName(state.city, 'en')}`)}
              value={
                total?.shippingHalalas !== null && total?.shippingHalalas !== undefined
                  ? formatSar(total.shippingHalalas, state.language)
                  : t('غير معروف', 'Unknown')
              }
            />
            <View style={{ height: 1, backgroundColor: theme.border }} />
            <CostRow
              strong
              label={t('الإجمالي المعروف', 'Known total')}
              value={
                total?.totalHalalas !== null && total?.totalHalalas !== undefined
                  ? formatSar(total.totalHalalas, state.language)
                  : t('يُراجع عند إتمام الشراء', 'Confirm at checkout')
              }
            />
            {total?.status !== 'complete' ? (
              <Notice
                body={t(
                  'الإجمالي النهائي غير مؤكد. راجعي الشحن والضريبة والتوفر لعنوانك والخيار المختار لدى المتجر.',
                  'The final total is unconfirmed. Check delivery, tax and availability for your address and selected option at the shop.',
                )}
              />
            ) : null}
          </Card>
          {sourceDetails}
          <FitNotes />
          <Card>
            <SectionTitle title={t("التقييمات والمراجعات", "Ratings and reviews")} />
            {offer.verification !== 'demo' && validReview(offer.review) ? (
              <>
                <Row>
                  <Icon name="Star" color={theme.warning} />
                  <Txt
                    size={22}
                    weight="bold"
                  >{`${offer.review.value} / ${offer.review.scale}`}</Txt>
                  <Txt size={12} tone="muted">
                    {t('التقييمات أو المراجعات: ', 'Ratings or reviews: ') + new Intl.NumberFormat(state.language === 'ar' ? 'ar-SA' : 'en-SA').format(offer.review.count)}
                  </Txt>
                </Row>
                <Txt size={13}>
                  {offer.review.scope === 'product'
                    ? t('تقييم هذه القطعة حسب المصدر', 'Product rating reported by the source')
                    : t(
                        'تقييم المتجر؛ وليس تقييم هذه القطعة',
                        'Store rating; this is not the product’s rating',
                      )}
                </Txt>
                <Txt size={11} tone="muted">
                  {t(
                    'التقييم والعدد كما يعرضهما المتجر. لم نتحقق من عمليات الشراء بشكل مستقل.',
                    'Rating and count reported by the shop. Purchases are not independently verified.',
                  )}
                </Txt>
                <Txt size={11} tone="muted">
                  {t('رُصد التقييم: ', 'Rating last checked: ')}
                  {checkedAt(offer.review.observedAt, state.language)}
                </Txt>
                <Button
                  variant="ghost"
                  label={t('شاهدي التقييم لدى المصدر', 'View rating at the source')}
                  icon="ExternalLink"
                  sourceUrl={offer.review.sourceUrl}
                  onPress={() => visit(offer.review!.sourceUrl)}
                />
              </>
            ) : (
              <>
                <Txt tone="muted" size={14}>
                  {t(
                    'لا تتوفر بيانات تقييم لهذه القطعة في المعلومات التي وجدناها.',
                    'No product rating data was available in the details we found.',
                  )}
                </Txt>
                <Txt tone="muted" size={12}>
                  {t(
                    'عدم توفر بيانات التقييم لا يعني أن التقييم صفر.',
                    'Missing rating data does not mean a zero rating.',
                  )}
                </Txt>
              </>
            )}
            <Button
              variant="secondary"
              label={t('ابحثي عن تجارب المتجر', 'Search for shop experiences')}
              icon="Search"
              onPress={() =>
                router.push({
                  pathname: '/search',
                  params: {
                    q: `${offer.merchant.name[state.language]} ${t('تجارب تقييم متجر', 'shop customer reviews')}`,
                  },
                })
              }
            />
          </Card>
          <Card>
            <SectionTitle title={t("سياسة الإرجاع", "Return policy")} />
            <Txt size={13} tone="muted">
              {evidence.returnPolicy?.text[state.language] ||
                t(
                  'لم تُحدّد سياسة الإرجاع في البيانات المتاحة. اقرئي سياسة المتجر، خاصة للقطع المفصّلة أو المخفّضة.',
                  'No return policy was supplied in the available data. Read the shop’s policy, especially for made-to-order or discounted items.',
                )}
            </Txt>
            {evidence.returnPolicy ? (
              <>
                <SearchCopy size={11} tone="muted">{evidence.returnPolicy.host || t('المصدر غير متاح', 'Source unavailable')}</SearchCopy>
                <Txt size={11} tone="muted">
                  {t('رُصدت السياسة، بتوقيت الرياض: ', 'Policy observed, Riyadh time: ')}
                  {evidence.returnPolicy.observedAt ? checkedAt(evidence.returnPolicy.observedAt, state.language) :
                    t('التاريخ غير متاح', 'Date unavailable')}
                </Txt>
                <Button
                  variant="ghost"
                  label={t('سياسة الإرجاع الأصلية', 'Original return policy')}
                  icon="ExternalLink"
                  sourceUrl={evidence.returnPolicy.sourceUrl}
                  beforeSourceOpen={canVisitSelectedPolicy}
                  onPress={() => {
                    if (canVisitSelectedPolicy()) void visit(evidence.returnPolicy!.sourceUrl);
                  }}
                />
              </>
            ) : null}
            <Txt size={12} tone="muted">
              {t(
                'قبل الدفع، أكّدي وقت تجهيز القطعة ومدة الشحن لمدينتك، ورسوم الإرجاع وشروطه للمقاس المختار.',
                'Before paying, confirm preparation time plus shipping to your city, and return fees and conditions for your selected size.',
              )}
            </Txt>
            <Button
              variant="ghost"
              label={t('تحقّقي من توثيق المتجر', 'Check official shop registration')}
              icon="ShieldCheck"
              sourceUrl="https://eauthenticate.saudibusiness.gov.sa/certificate-details"
              onPress={() =>
                visit('https://eauthenticate.saudibusiness.gov.sa/certificate-details')
              }
            />
            <Txt size={11} tone="muted">
              {t(
                'يُفتح الاستعلام الرسمي؛ ظهور المتجر هنا ليس شهادة توثيق.',
                'Opens the official inquiry. Being listed here is not a verification certificate.',
              )}
            </Txt>
          </Card>
          {watch || trackable ? (
            <Card>
              <Row>
                <Icon name="Bell" color={theme.brand} />
                <Txt weight="bold">{t('سعرك المستهدف', 'Your target price')}</Txt>
              </Row>
              <Txt size={12} tone="muted">
                {t(
                  'يُفحص السعر عند تحديث القطعة في التطبيق. لا توجد تنبيهات في الخلفية في هذه النسخة.',
                  'The price is checked when you refresh this item in the app. This version does not send background alerts.',
                )}
              </Txt>
              {watch ? (
                <>
                  <Txt weight="bold">{formatSar(watch.targetTotalHalalas, state.language)}</Txt>
                  <Txt size={12} tone="muted">
                    {t('الهدف محفوظ لـ: ', 'Saved for: ')}
                    {destinationName(watch.destination, state.language)}
                    {' · '}
                    {variantLabel(watch, t, state.language)}
                  </Txt>
                  <Txt size={12} tone={targetStatus?.triggered ? 'positive' : 'muted'}>
                    {targetStatus?.triggered
                      ? t(
                          'الإجمالي المؤكّد وصل للسعر المستهدف.',
                          'The confirmed total has reached your target.',
                        )
                      : targetStatus?.reason === 'above-target'
                        ? t('الإجمالي أعلى من السعر المستهدف.', 'The total is above your target.')
                        : t(
                            'نحتاج إلى تأكيد السعر والتوفر والشحن للقطعة نفسها والخيار نفسه قبل المقارنة بسعرك المستهدف.',
                            'We need to confirm the price, availability and shipping for the same item and option before checking your target.',
                          )}
                  </Txt>
                  <Button
                    variant="ghost"
                    label={t('إزالة السعر المستهدف', 'Remove target')}
                    onPress={() => setTarget(id, null)}
                  />
                </>
              ) : null}
              {!trackable ? (
                <Notice
                  body={offer.verification === 'demo'
                    ? t('هدف السعر غير متاح للبيانات التجريبية.', 'Price targets are unavailable for sample data.')
                    : t(
                        'معلومات القطعة لا تكفي للتأكد من أنها القطعة نفسها عند تحديث السعر. يمكنك حفظها ومراجعة السعر لدى المتجر.',
                        'There is not enough product information to confirm it is the same item when checking its price again. You can save it and check its price at the shop.',
                      )}
                />
              ) : targetOpen ? (
                <>
                  <Field
                    value={targetInput}
                    onChangeText={setTargetInput}
                    keyboardType="decimal-pad"
                    placeholder={t('الإجمالي المستهدف بالريال', 'Target total in SAR')}
                    accessibilityLabel={t('الإجمالي المستهدف بالريال', 'Target total in SAR')}
                    maxLength={12}
                  />
                  <Button label={t('احفظي السعر المستهدف', 'Save target')} onPress={saveWatch} />
                  <Button
                    variant="ghost"
                    label={t('إلغاء', 'Cancel')}
                    onPress={() => setTargetOpen(false)}
                  />
                </>
              ) : (
                <Button
                  variant="secondary"
                  label={
                    watch
                      ? t('عدّلي هدفك', 'Edit target')
                      : t('حدّدي السعر المناسب لك', 'Set your target price')
                  }
                  onPress={() => {
                    setTargetInput(watch ? String(watch.targetTotalHalalas / 100) : '');
                    setTargetOpen(true);
                  }}
                />
              )}
            </Card>
          ) : (
            <Txt size={12} tone="muted">
              {offer.verification === 'demo'
                ? t('هدف السعر غير متاح للبيانات التجريبية.', 'Price targets are unavailable for sample data.')
                : t(
                    'لا يمكن تحديد سعر مستهدف لهذه القطعة لأن معلوماتها غير كافية لمتابعة سعرها بدقة.',
                    'A target price cannot be set for this item because there is not enough information to track its price reliably.',
                  )}
            </Txt>
          )}
        </>
      ) : selectionMissing ? (
        <Card>
          <Txt size={13} tone="muted">
            {t('حدّثي تفاصيل القطعة، ثم اختاري من الخيارات المعروضة.', 'Refresh the item details, then choose a listed option.')}
          </Txt>
          <Button
            label={t('حدّثي تفاصيل القطعة', 'Update product details')}
            icon="RefreshCw"
            loading={refreshing}
            onPress={() => { if (!refreshing) void refresh(); }}
          />
          {state.compareIds.includes(id) ? (
            <Button variant="ghost" label={t('أزيلي من المقارنة', 'Remove from compare')} onPress={() => setCompared(id, false)} />
          ) : null}
          {watch ? (
            <>
              <Txt size={12} tone="muted">
                {t('هدفك المحفوظ يبقى مرتبطًا بخيارك السابق؛ لا نطبّقه على خيار آخر.', 'Your saved target stays tied to the previous option; it is not applied to another option.')}
              </Txt>
              <Button variant="ghost" label={t('إزالة السعر المستهدف', 'Remove target')} onPress={() => setTarget(id, null)} />
            </>
          ) : null}
        </Card>
      ) : (
        <>
          <EmptyState
            icon="Info"
            title={t('السعر غير متاح', 'Price unavailable')}
            body={t(
              'المصدر يعرض معلومات عن القطعة دون عرض سعر صالح.',
              'No price was available for this item.',
            )}
            action={t('افتحي المصدر', 'Open source')}
            sourceUrl={product.sourceUrl}
            onPress={() => visit(product.sourceUrl)}
          />
          <Button
            variant="secondary"
            label={t('حدّثي تفاصيل القطعة', 'Update product details')}
            icon="RefreshCw"
            loading={refreshing}
            onPress={() => { if (!refreshing) void refresh(); }}
          />
        </>
      )}
      {!offer ? (
        <Notice
          body={t(
            'نولايا يساعدك على البحث والمقارنة. تتم عملية الشراء والدفع وخدمة الطلب مباشرة مع المتجر.',
            'Nulaya helps you research and compare. Purchase, payment and order support are handled directly by the shop.',
          )}
        />
      ) : null}
    </Screen>
  );
}
function CostRow({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  const stacked = fontScale > 1.3;
  return (
    <Row style={{ justifyContent: 'space-between', alignItems: stacked ? 'stretch' : 'flex-start', ...(stacked ? { flexDirection: 'column', gap: 4 } : {}) }}>
      <Txt
        size={strong ? 15 : 13}
        weight={strong ? 'bold' : 'regular'}
        tone={strong ? 'text' : 'muted'}
        style={{ flex: 1 }}
      >
        {label}
      </Txt>
      <Txt size={strong ? 15 : 13} weight={strong ? 'bold' : 'medium'} style={{ flex: 1 }}>
        {value}
      </Txt>
    </Row>
  );
}
