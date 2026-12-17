import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Modal, Platform, View, useWindowDimensions } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useApp, resolveProductOffer } from '../../lib/store';
import { useClock } from '../../lib/clock';
import { filterProducts, sortProducts, formatSar, searchSourceForUrl, type ProductSort, type Product, type LocalizedText } from '../../lib/domain';
import { inspectProduct } from '../../lib/api';
import { captureProductInspection, unconfirmedInspectionProducts } from '../../lib/product-refresh';
import { inspectionNotice } from '../../lib/inspection-notice';
import { openPage, shareSavedLinks } from '../../lib/actions';
import { savedLinksCopy } from '../../lib/saved-links-copy';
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
  Field,
  SectionTitle,
} from '../../components/ui';
import { ProductCard, productTitle } from '../../components/product';
import { SearchCopy } from '../../components/search-copy';
import { SortFilterControl, SortFilterSheet, SortFilterTile } from '../../components/sort-filter';
import { filterSavedLinks, savedLinkRemovalFailure, savedProductIds } from '../../lib/ui-saved-search';

export default function Saved() {
  const { state, t, theme, rtl, removeLink, addProducts, beginProductInspection, markProductSourceUnconfirmed, dataEpoch, setTarget } = useApp();
  const { width, fontScale } = useWindowDimensions();
  const now = useClock();
  const [query, setQuery] = useState('');
  const [sharing, setSharing] = useState(false);
  const sharePending = useRef(false);
  const [sort, setSort] = useState<ProductSort>('newest');
  const [sortOpen, setSortOpen] = useState(false);
  const [draftSort, setDraftSort] = useState<ProductSort>('newest');
  const [draftQuery, setDraftQuery] = useState('');
  const sortChoices: { value: ProductSort; label: readonly [string, string]; detail?: readonly [string, string] }[] = [
    { value: 'newest', label: ['الأحدث فحصًا', 'Recently checked'],
      detail: ['حسب تاريخ فحص تفاصيل القطعة', 'By the date its details were checked'] },
    { value: 'price-asc', label: ['السعر: من الأقل إلى الأعلى', 'Price: low to high'] },
    { value: 'price-desc', label: ['السعر: من الأعلى إلى الأقل', 'Price: high to low'] },
    { value: 'total-asc', label: ['الإجمالي المعروف', 'Known total'],
      detail: ['من الأقل إلى الأعلى', 'Low to high'] },
  ];
  const sortLabel = (value: ProductSort) => t(...sortChoices.find(choice => choice.value === value)!.label);
  const [notice, setNotice] = useState<(LocalizedText & { action?: 'share' | 'remove-link'; linkId?: string }) | null>(null);
  const announcedNotice = useRef('');
  const noticeAnnouncement = notice ? t(notice.ar, notice.en) : '';
  useFocusEffect(useCallback(() => {
    if (announcedNotice.current === noticeAnnouncement) return;
    announcedNotice.current = noticeAnnouncement;
    if (Platform.OS === 'ios' && noticeAnnouncement) AccessibilityInfo.announceForAccessibility(noticeAnnouncement);
  }, [noticeAnnouncement]));
  const [checking, setChecking] = useState<string | null>(null);
  const [choices, setChoices] = useState<Product[]>([]);
  const pending = useRef<{ linkId: string; controller: AbortController } | null>(null);
  useEffect(() => () => pending.current?.controller.abort(), []);
  useFocusEffect(useCallback(() => () => {
    // Retained tabs must not open a late product/chooser after the shopper leaves.
    pending.current?.controller.abort();
    pending.current = null;
    setChecking(null);
    setChoices([]);
    setSortOpen(false);
  }, [setChecking, setChoices, setSortOpen]));
  useEffect(() => {
    if (dataEpoch === 0) return;
    pending.current?.controller.abort();
    pending.current = null;
    const scheduled = setTimeout(() => {
      setQuery('');
      setSortOpen(false);
      setDraftQuery('');
      setChoices([]);
      setNotice(null);
      setChecking(null);
    }, 0);
    return () => clearTimeout(scheduled);
  }, [dataEpoch]);
  const all = savedProductIds(state).map((id) => state.products[id]);
  const links = filterSavedLinks(state.links, query);
  const products = sortProducts(
    filterProducts(all, { query, destination: state.city }, now).map((product) => {
      const offer = resolveProductOffer(product, state.selectedOfferIds[product.id]).offer;
      return { ...product, offers: offer ? [offer] : [] };
    }),
    sort,
    now,
    state.city,
  ).map((product) => state.products[product.id]);
  const showInspectionResult = (message: LocalizedText | null) => {
    setNotice(current => current?.action === 'remove-link' ? current : message);
  };
  const inspect = async (id: string, url: string) => {
    pending.current?.controller.abort();
    pending.current = null;
    if (searchSourceForUrl(url) !== 'web') {
      setChecking(null);
      setNotice(inspectionNotice({ status: 'unsupported', warnings: ['social-link-only'], products: [] }));
      return;
    }
    const controller = new AbortController();
    pending.current = { linkId: id, controller };
    const inspection = beginProductInspection();
    const captured = captureProductInspection(Object.values(inspection.products), url);
    setChecking(id);
    setNotice(null);
    try {
      const r = await inspectProduct(url, controller.signal);
      if (controller.signal.aborted) return;
      for (const previous of unconfirmedInspectionProducts(captured, r)) markProductSourceUnconfirmed(previous, inspection.epoch);
      if (r.products.length > 0) {
        const inspectedProducts = addProducts(r.products, inspection, r.offerObservations);
        if (!inspectedProducts) {
          showInspectionResult({
            ar: 'تعذّر حفظ تفاصيل القطعة. محفوظاتك السابقة لم تتغير.',
            en: 'Could not save the product details. Your previous saved items are unchanged.',
          });
          return;
        }
        if (inspectedProducts.length === 1)
          router.push({ pathname: '/product/[id]', params: { id: inspectedProducts[0].id } });
        else setChoices(inspectedProducts);
      } else showInspectionResult(inspectionNotice(r));
    } catch {
      if (controller.signal.aborted) return;
      showInspectionResult({
        ar: 'تعذّر فحص هذه الصفحة الآن. رابطك ما زال محفوظًا؛ حاولي لاحقًا.',
        en: 'This page could not be checked just now. Your link is still saved; try again later.',
      });
    } finally {
      if (pending.current?.controller === controller) {
        pending.current = null;
        if (!controller.signal.aborted) setChecking(null);
      }
    }
  };
  return (
    <Screen>
      <PageHeader
        back={false}
        title={t("المحفوظات", "Saved items")}
        subtitle={t(
          'اختياراتك محفوظة على هذا الجهاز، بدون حساب',
          'Saved on this device, without an account',
        )}
        action={
          <IconButton
            name="Settings"
            label={t('الإعدادات والخصوصية', 'Settings and privacy')}
            onPress={() => router.push('/settings')}
          />
        }
      />
      {all.length === 0 && state.links.length === 0 ? (
        <EmptyState
          icon="Heart"
          title={t("لا توجد محفوظات بعد", "No saved items yet")}
          body={t(
            "احفظي القطع والروابط أثناء البحث لتظهر هنا.",
            "Save products and links while browsing to find them here.",
          )}
          action={t("تصفح العبايات", "Browse abayas")}
          onPress={() => router.push('/')}
        />
      ) : (
        <>
          <Button variant="ghost" icon="Share2" label={t('شاركي روابط محفوظاتك', 'Share saved links')} loading={sharing}
            onPress={async () => {
              // A second tap may arrive before React renders the disabled button.
              if (sharePending.current) return;
              sharePending.current = true;
              setSharing(true);
              setNotice(null);
              try {
                const result = await shareSavedLinks(savedLinksCopy(state));
                if (result === 'unavailable') setNotice({action: 'share', ar: 'تعذّرت مشاركة الروابط. حاولي مجددًا.', en: 'The links could not be shared. Please try again.'});
              } finally {
                sharePending.current = false;
                setSharing(false);
              }
            }} />
          {notice?.action === 'share' ? (
            <View collapsable={false} accessibilityRole={Platform.OS === 'web' ? 'alert' : undefined} accessibilityLiveRegion="assertive">
              <Notice body={t(notice.ar, notice.en)} />
            </View>
          ) : null}
          <Txt size={11} tone="muted">{t('نسخة من كل روابطك المحفوظة، دون قياساتك أو سجل بحثك.', 'A copy of all saved links, without your measurements or search history.')}</Txt>
          <Field
            value={query}
            onChangeText={setQuery}
            placeholder={t('ابحثي في القطع والروابط', 'Search saved items and links')}
            accessibilityLabel={t('بحث في المحفوظات', 'Search saved items')}
          />
          {all.length > 0 ? (
            <>
              <SortFilterControl testID="saved-sort-filter" summary={sortLabel(sort)}
                activeCount={query.trim() ? 1 : 0} open={sortOpen}
                onPress={() => { setDraftSort(sort); setDraftQuery(query); setSortOpen(true); }} />
              {sortOpen ? <SortFilterSheet open={sortOpen} onClose={() => setSortOpen(false)}
                onApply={() => { setSort(draftSort); setQuery(draftQuery); setSortOpen(false); }}
                onReset={() => { setDraftSort('newest'); setDraftQuery(''); }}>
                <Txt weight="bold">{t('ترتيب القطع المحفوظة', 'Sort saved products')}</Txt>
                <Row style={{ flexWrap: 'wrap', gap: 10 }}>
                  {sortChoices.map(choice => <SortFilterTile key={choice.value}
                    testID={'saved-sort-' + choice.value} label={t(...choice.label)}
                    detail={choice.detail ? t(...choice.detail) : undefined} selected={draftSort === choice.value}
                    onPress={() => setDraftSort(choice.value)} />)}
                </Row>
                <Notice body={t(
                  'ترتيب السعر حسب سعر الخيار الظاهر بالريال السعودي. الأسعار بعملات أخرى، حتى عند عرض تقدير لها بالريال، والأسعار غير المعروفة تظهر في النهاية. الروابط المحفوظة تحتفظ بترتيبها. «الإجمالي المعروف» يشمل الشحن والضريبة عندما تتوفر بيانات صالحة.',
                  'Price sorting uses the SAR item price of the option shown for each product. Prices in other currencies, including those with a displayed SAR estimate, and unknown prices appear last. Saved links keep their order. Known total includes delivery and tax when valid details are available.')} />
                <Txt weight="bold">{t('تصفية بالكلمات', 'Filter by words')}</Txt>
                <Field value={draftQuery} onChangeText={setDraftQuery}
                  placeholder={t('ابحثي في القطع والروابط', 'Search saved items and links')}
                  accessibilityLabel={t('كلمات تصفية المحفوظات', 'Saved filter words')} />
              </SortFilterSheet> : null}
              <SectionTitle
                title={t(
                  `قطعك المحفوظة · ${products.length}`,
                  `Saved products · ${products.length}`,
                )}
              />
              {products.length === 0 ? (
                <EmptyState
                  title={t('لا توجد قطعة محفوظة تطابق البحث', 'No saved products match')}
                  body={t('جرّبي كلمة أخرى.', 'Try a different keyword.')}
                />
              ) : (
                <View
                  style={{ flexDirection: rtl ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 16 }}
                >
                  {products.map((p) => {
                    const target = state.targets[p.id];
                    return (
                      <View key={p.id} style={{ width: width > 720 ? '47%' : '100%', flexGrow: 1, gap: 8 }}>
                        {target ? (
                          <Row style={{ justifyContent: 'space-between', paddingHorizontal: 8 }}>
                            <Txt size={12} tone="brand" style={{ flex: 1 }}>
                              {t('هدف محفوظ: ', 'Saved target: ') + formatSar(target.targetTotalHalalas, state.language)}
                            </Txt>
                            <IconButton
                              name="X"
                              label={t(
                                'أزيلي السعر المستهدف لـ ' + productTitle(p, state.language),
                                'Remove target for ' + productTitle(p, state.language),
                              )}
                              onPress={() => {
                                if (setTarget(p.id, null)) setNotice(null);
                                else setNotice({ ar: 'تعذّر إزالة السعر المستهدف. حاولي مجددًا.', en: 'The target could not be removed. Please try again.' });
                              }}
                            />
                          </Row>
                        ) : null}
                        <ProductCard product={p} compact={fontScale <= 1.3} />
                      </View>
                    );
                  })}
                </View>
              )}
            </>
          ) : null}
          {notice && notice.action !== 'share' && notice.action !== 'remove-link' ? (
            <View collapsable={false} accessibilityRole={Platform.OS === 'web' ? 'alert' : undefined} accessibilityLiveRegion="assertive">
              <Notice body={t(notice.ar, notice.en)} />
            </View>
          ) : null}
          {state.links.length > 0 ? (
            <View style={{ gap: 14 }}>
              <SectionTitle
                title={t(
                  `روابطك المحفوظة · ${links.length}`,
                  `Saved links · ${links.length}`,
                )}
              />
              <Txt size={12} tone="muted">
                {t(
                  'هذه صفحات محفوظة، ولم نؤكد أسعارها بعد.',
                  'These are saved pages. Their prices have not been confirmed.',
                )}
              </Txt>
              {links.length === 0 ? (
                <EmptyState title={t('لا توجد روابط مطابقة', 'No matching saved links')} body={t('جرّبي كلمة أخرى أو امسحي البحث.', 'Try another keyword or clear the search.')} />
              ) : null}
              {links.map((link) => {
                const source = searchSourceForUrl(link.url) || 'web';
                const social = source !== 'web';
                const sourceName = source === 'instagram' ? t('إنستغرام', 'Instagram') : 'X';
                const openLink = async () => {
                  if (!(await openPage(link.url))) setNotice({ ar: 'تعذّر فتح الرابط.', en: 'Could not open the link.' });
                };
                return (
                  <Card key={link.id} testID={'saved-link-' + link.id}>
                    <Row>
                      <Icon name="Bookmark" color={theme.brand} />
                      <Txt tone="muted" size={11} style={{ flex: 1, writingDirection: 'ltr' }}>
                        {social ? sourceName + ' · ' + link.domain : link.domain}
                      </Txt>
                      <IconButton
                        name="Trash2"
                        label={t('احذفي الرابط: ' + link.title, 'Remove link: ' + link.title)}
                        onPress={() => {
                          if (!removeLink(link.id)) {
                            setNotice({ ...savedLinkRemovalFailure, action: 'remove-link', linkId: link.id });
                            return;
                          }
                          if (pending.current?.linkId === link.id) {
                            pending.current.controller.abort();
                            pending.current = null;
                            setChecking(null);
                          }
                          setNotice(null);
                        }}
                      />
                    </Row>
                    {notice?.action === 'remove-link' && notice.linkId === link.id ? (
                      <View collapsable={false} accessibilityRole={Platform.OS === 'web' ? 'alert' : undefined} accessibilityLiveRegion="assertive">
                        <Notice body={t(notice.ar, notice.en)} />
                      </View>
                    ) : null}
                    <Txt weight="bold" size={16}>{link.title}</Txt>
                    {social ? (
                      <Button
                        sourceUrl={link.url}
                        testID={'open-saved-link-' + link.id}
                        label={source === 'instagram' ? t('افتحي في إنستغرام', 'Open on Instagram') : t('افتحي في X', 'Open on X')}
                        variant="secondary"
                        icon="ExternalLink"
                        onPress={openLink}
                      />
                    ) : (
                      <Row>
                        <Button
                          label={t('افحصي التفاصيل', 'Check details')}
                          variant="secondary"
                          loading={checking === link.id}
                          disabled={!!checking && checking !== link.id}
                          onPress={() => inspect(link.id, link.url)}
                          style={{ flex: 1 }}
                        />
                        <IconButton sourceUrl={link.url} testID={'open-saved-link-' + link.id} name="ExternalLink" label={t('افتحي الرابط', 'Open link')} onPress={openLink} />
                      </Row>
                    )}
                  </Card>
                );
              })}
            </View>
          ) : null}
        </>
      )}
      <Modal
        visible={choices.length > 0}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setChoices([])}
      >
        <Screen>
          <PageHeader
            back={false}
            title={t('أي قطعة تقصدين؟', 'Which item did you mean?')}
            action={
              <IconButton name="X" label={t('إغلاق', 'Close')} onPress={() => setChoices([])} />
            }
          />
          {choices.map((product) => (
            <Card key={product.id}>
              <SearchCopy size={15} weight="bold">{productTitle(product, state.language)}</SearchCopy>
              <Button
                label={t('اختاري هذه القطعة', 'Choose this item')}
                onPress={() => {
                  setChoices([]);
                  router.push({ pathname: '/product/[id]', params: { id: product.id } });
                }}
              />
            </Card>
          ))}
        </Screen>
      </Modal>
    </Screen>
  );
}
