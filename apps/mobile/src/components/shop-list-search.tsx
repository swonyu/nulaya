import React, { useCallback, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Keyboard, Platform, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { parsePopularityFeed, POPULARITY_MAX_ITEMS, POPULARITY_SOURCES, type PopularityFeed, type PopularitySourceId } from '../../../../packages/core/popularity';
import { searchShopLists } from '../../../../packages/core/shop-list-search';
import { getLoadedPopularity, getPopularity } from '../lib/api';
import { useApp } from '../lib/store';
import { useRefreshableClock } from '../lib/clock';
import { openPage } from '../lib/actions';
import type { LocalizedText } from '../lib/domain';
import { savedLinkRemovalFailure } from '../lib/ui-saved-search';
import { SearchCopy } from './search-copy';
import { SortFilterControl, SortFilterSheet, SortFilterTile } from './sort-filter';
import { Button, Card, EmptyState, Field, IconButton, Notice, PageHeader, Row, Screen, Txt } from './ui';

function coverageCount(count: number, language: 'ar' | 'en') {
  if (language === 'en') return `${count} ${count === 1 ? 'item' : 'items'}`;
  if (count === 1) return 'قطعة واحدة';
  if (count === 2) return 'قطعتان';
  const number = new Intl.NumberFormat('ar-SA').format(count);
  return `${number} ${count >= 3 && count <= 10 ? 'قطع' : 'قطعة'}`;
}

function checkedDate(value: string, language: 'ar' | 'en') {
  return new Date(value).toLocaleDateString(language === 'ar' ? 'ar-SA-u-ca-gregory' : 'en-GB',
    { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Riyadh' });
}

/** A separate on-device mode. Query words never enter a route, request or persistent history. */
export function ShopListSearch({ query, onQueryChange, onBack, hasPreferences, socialScope }: {
  query: string;
  onQueryChange: (value: string) => void;
  onBack: () => void;
  hasPreferences: boolean;
  socialScope: 'instagram' | 'x' | null;
}) {
  const { t, state, theme, rtl, saveLink, removeLink } = useApp();
  const [feed, setFeed] = useState<PopularityFeed | null>(() => getLoadedPopularity());
  const [shop, setShop] = useState<'all' | PopularitySourceId>('all');
  const [draftShop, setDraftShop] = useState<'all' | PopularitySourceId>('all');
  const [sortOpen, setSortOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<LocalizedText | null>(null);
  const pending = useRef<AbortController | null>(null);
  const actionId = useRef(0);
  const lastAnnouncement = useRef('');
  const [now, refreshClock] = useRefreshableClock();
  const reload = useCallback(() => {
    actionId.current++;
    setNotice(null);
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setFailed(false);
    void getPopularity(controller.signal).then(value => {
      if (!controller.signal.aborted) {
        refreshClock();
        setFeed(value);
      }
    }).catch(() => {
      if (!controller.signal.aborted) {
        // The newest failed read does not present earlier rows as a successful refresh.
        setFeed(null);
        setFailed(true);
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
  }, [refreshClock]);
  useFocusEffect(useCallback(() => {
    const loaded = getLoadedPopularity();
    if (loaded) {
      refreshClock();
      setFeed(loaded);
      setLoading(false);
      setFailed(false);
    } else reload();
    return () => {
      pending.current?.abort();
      actionId.current++;
      setSortOpen(false);
    };
  }, [reload, refreshClock]));
  const currentFeed = useMemo(() => {
    if (!feed) return null;
    try { return parsePopularityFeed(feed, now); } catch { return null; }
  }, [feed, now]);
  const matches = useMemo(() => {
    const found = currentFeed ? searchShopLists(currentFeed, query) : [];
    return shop === 'all' ? found : found.filter(match => match.source.id === shop);
  }, [currentFeed, query, shop]);
  const shopLabel = (id: 'all' | PopularitySourceId) => {
    if (id === 'all') return t('كل المتاجر', 'All shops');
    const merchant = POPULARITY_SOURCES.find(value => value.id === id)!;
    return t(merchant.name.ar, merchant.name.en);
  };
  const availableCount = currentFeed?.sources.reduce((count, source) => count + source.items.length, 0) ?? 0;
  const selectedShopUnavailable = shop !== 'all' &&
    currentFeed?.sources.find(source => source.id === shop)?.status === 'unavailable';
  const status = loading
    ? t('جارٍ تحميل قوائم المتاجر', 'Loading shop lists')
    : failed
      ? t('تعذّر تحميل قوائم المتاجر', 'Shop lists could not be loaded')
      : !availableCount
        ? t('لا توجد قوائم متاحة الآن', 'No shop lists are available right now')
        : selectedShopUnavailable
          ? t(`قائمة ${shopLabel(shop)} غير متاحة حاليًا`, `The ${shopLabel(shop)} list is currently unavailable`)
          : (query.trim() || shop !== 'all') && !matches.length
            ? t('لا يوجد تطابق في هذه القوائم', 'No match in these shop lists')
            : t('عدد القطع الظاهرة: ', 'Listings shown: ') + matches.length;
  const announcement = notice ? t(notice.ar, notice.en) : status;
  useFocusEffect(useCallback(() => {
    if (lastAnnouncement.current === announcement) return;
    lastAnnouncement.current = announcement;
    if (Platform.OS === 'ios' && announcement) AccessibilityInfo.announceForAccessibility(announcement);
  }, [announcement]));
  const visit = async (url: string) => {
    const action = ++actionId.current;
    setNotice(null);
    const opened = await openPage(url);
    if (action === actionId.current && !opened)
      setNotice({ ar: 'تعذّر فتح المتجر. حاولي مجددًا.', en: 'The shop could not be opened. Please try again.' });
  };

  return (
    <Screen navigation={
      <Button testID="shop-list-search-back" label={t('العودة للبحث', 'Back to search')}
        icon={rtl ? 'ArrowRight' : 'ArrowLeft'} variant="ghost" onPress={onBack}
        style={{ alignSelf: rtl ? 'flex-end' : 'flex-start', paddingHorizontal: 4 }} />
    }>
      <PageHeader back={false} title={t('البحث في قوائم المتاجر', 'Search shop lists')}
        subtitle={t('ابحثي بالاسم أو الموديل أو اسم المتجر', 'Find a title, model or shop')} />
      <Row>
        <Field value={query} onChangeText={value => { actionId.current++; setNotice(null); onQueryChange(value); }}
          accessibilityLabel={t('كلمات البحث في قوائم المتاجر', 'Shop-list search terms')}
          placeholder={t('مثلاً: عباية كتان أو S٦٣٨', 'Try: linen abaya or S638')}
          maxLength={150} returnKeyType="done" onSubmitEditing={Keyboard.dismiss}
          autoCorrect={false} style={{ flex: 1, minWidth: 0 }} />
        {query.length ? <IconButton name="X" label={t('مسح كلمات البحث في القوائم', 'Clear shop-list terms')}
          onPress={() => { actionId.current++; setNotice(null); onQueryChange(''); }} /> : null}
      </Row>
      <SortFilterControl testID="shop-list-sort-filter"
        summary={t('قوائم الأكثر مبيعًا', 'Shop bestseller lists') + ' · ' + shopLabel(shop)}
        activeCount={shop === 'all' ? 0 : 1} open={sortOpen}
        onPress={() => { setDraftShop(shop); setSortOpen(true); }} />
      {sortOpen ? <SortFilterSheet open={sortOpen} onClose={() => setSortOpen(false)}
        onApply={() => { actionId.current++; setNotice(null); setShop(draftShop); setSortOpen(false); }}
        onReset={() => setDraftShop('all')}>
        <Txt weight="bold">{t('قوائم الأكثر مبيعًا لدى المتاجر', 'Shop bestseller lists')}</Txt>
        <Txt size={12} tone="muted">{t(
          'نحافظ على ترتيب عرض القوائم الأصلية. لا يعني ترتيب العرض أن قطعة أكثر مبيعًا من أخرى.',
          'The original list order is preserved. Display order does not rank one product’s sales above another’s.')}</Txt>
        <Txt weight="bold">{t('المتجر', 'Shop')}</Txt>
        <Row style={{ flexWrap: 'wrap', gap: 10 }}>
          <SortFilterTile testID="shop-list-filter-all" label={shopLabel('all')} selected={draftShop === 'all'}
            onPress={() => setDraftShop('all')} />
          {POPULARITY_SOURCES.map(merchant => <SortFilterTile key={merchant.id}
            testID={'shop-list-filter-' + merchant.id} label={shopLabel(merchant.id)}
            detail={currentFeed?.sources.find(value => value.id === merchant.id)?.items.length
              ? undefined : t('القائمة غير متاحة حاليًا', 'List currently unavailable')}
            selected={draftShop === merchant.id} onPress={() => setDraftShop(merchant.id)} />)}
        </Row>
        <Notice body={t(
          'التصفية حسب المتجر تتم على جهازك. هذه القوائم لا تتضمن أسعارًا أو مقاسات مؤكدة؛ ترتيب السعر متاح للقطع المحفوظة بعد فحص تفاصيلها.',
          'Filtering by shop happens on your device. These lists have no confirmed prices or sizes; checked saved products can be sorted by price.')} />
      </SortFilterSheet> : null}
      <View style={{ gap: 6 }}>
        <Txt size={13} tone="muted">{t(
          'تُطابق الكلمات مع أسماء القطع والمتاجر على جهازك، حتى عند توقف البحث في الويب.',
          'Words match product titles and shop names on your device, even when web search is unavailable.')}</Txt>
        <Txt size={12} tone="muted">{t(
          'قوائم محدودة: حتى ' + POPULARITY_MAX_ITEMS + ' قطعة لكل متجر، وليست كل المنتجات. المقاس والسعر والتوفر تحتاج تأكيدًا من المتجر.',
          'Limited lists: up to ' + POPULARITY_MAX_ITEMS + ' items per shop, not the full catalog. Check size, price and availability at the shop.')}</Txt>
      </View>
      {hasPreferences || socialScope ? <Notice warning body={t(
        'هذا بحث منفصل في أسماء قوائم المتاجر. تفضيلات البحث وميزانيتك ومصادر إنستغرام وX لا تُطبّق هنا.',
        'This searches shop-list titles separately. Search preferences, your budget and Instagram or X filters are not applied here.')} /> : null}
      {notice ? <View accessibilityLiveRegion="polite"><Notice body={t(notice.ar, notice.en)} /></View> : null}
      {loading ? <Card><ActivityIndicator color={theme.brand} accessibilityLabel={status} /><Txt>{status}</Txt></Card> : null}
      {!loading && !availableCount ? (
        <EmptyState icon="Search" title={status} body={t(
          'حاولي تحميل القوائم مجددًا، أو افتحي المتاجر أدناه. هذا لا يعني عدم وجود عبايات لديها.',
          'Try loading the lists again, or open the shops below. This does not mean the shops have no abayas.')}
          action={t('أعيدي تحميل القوائم', 'Retry shop lists')} onPress={reload} />
      ) : null}
      {currentFeed && availableCount > 0 ? (
        <View style={{ gap: 8 }}>
          <Txt size={13} weight="bold">{t('القوائم المشمولة', 'Lists covered')}</Txt>
          {currentFeed.sources.map(source => {
            const merchant = POPULARITY_SOURCES.find(value => value.id === source.id)!;
            return <Txt key={source.id} size={12} tone={source.status === 'current' ? 'muted' : 'warning'}>
              {t(merchant.name.ar, merchant.name.en) + ' · ' + (source.checkedAt
                ? coverageCount(source.items.length, state.language) + ' · ' +
                  t(source.status === 'stale' ? 'قائمة سابقة: ' : 'تم التحقق: ', source.status === 'stale' ? 'Previous list: ' : 'Checked: ') +
                  checkedDate(source.checkedAt, state.language)
                : t('القائمة غير متاحة', 'List unavailable'))}
            </Txt>;
          })}
        </View>
      ) : null}
      {!loading && availableCount > 0 && !matches.length ? (
        <EmptyState compact title={status}
          body={selectedShopUnavailable ? t(
            'لم تُحمّل قائمة هذا المتجر. يمكنك تحديث القوائم أو تصفّح القوائم الأخرى، وقد تجدين قطعًا لدى المتجر نفسه.',
            'This shop’s list has not been loaded. Refresh the lists or browse the other lists; the shop may still have items.') : t(
            'جرّبي اسم القماش أو الموديل أو المتجر، أو امسحي الكلمات لتصفّح القائمة. قد توجد قطع أخرى لدى المتاجر أو في البحث العام.',
            'Try a fabric, model or shop name, or clear the words to browse the list. Other items may exist at the shops or in broader search.')}
          action={t('عرض كل القطع في القوائم', 'Browse all listed items')}
          onPress={() => { actionId.current++; setNotice(null); setShop('all'); onQueryChange(''); }} />
      ) : null}
      {!loading && availableCount > 0 && matches.length > 0 ? (
        <View accessibilityLiveRegion="polite">
          <Txt weight="bold">{status}</Txt>
          {matches.some(match => match.source.status === 'stale')
            ? <Txt size={12} tone="warning">{t(
              'تتضمن النتائج قوائم سابقة؛ تواريخها الأصلية ظاهرة ولم تُحدّث الآن.',
              'Some lists are older; their original check dates are shown and were not refreshed now.')}</Txt> : null}
        </View>
      ) : null}
      {matches.map(({ item, source, merchant }) => {
        const saved = state.links.find(link => link.url === item.url);
        const merchantName = t(merchant.name.ar, merchant.name.en);
        return <Card key={item.id} testID={'shop-list-result-' + item.id}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Txt tone="brand" weight="bold" size={13} style={{ flex: 1 }}>{merchantName}</Txt>
            <IconButton name={saved ? 'Check' : 'Bookmark'} testID={'shop-list-save-' + item.id}
              label={(saved ? t('أزيلي الرابط المحفوظ: ', 'Remove saved link: ') : t('احفظي الرابط: ', 'Save link: ')) + item.title}
              accessibilityLabel={(saved ? t('أزيلي الرابط المحفوظ: ', 'Remove saved link: ') : t('احفظي الرابط: ', 'Save link: ')) +
                item.title + t(' من ', ' from ') + merchantName}
              selected={!!saved} onPress={() => {
                actionId.current++;
                if (saved) setNotice(removeLink(saved.id) ? null : savedLinkRemovalFailure);
                else {
                  const ok = saveLink({ id: item.id, title: item.title, url: item.url });
                  setNotice(ok ? { ar: 'حُفظ الرابط في المحفوظات.', en: 'The link is in Saved.' }
                    : { ar: 'تعذّر حفظ الرابط. قد تكون المحفوظات ممتلئة.', en: 'The link could not be saved. Saved links may be full.' });
                }
              }} />
          </Row>
          <SearchCopy size={17} weight="bold">{item.title}</SearchCopy>
          <Txt size={12} tone={source.status === 'stale' ? 'warning' : 'muted'}>
            {t(source.status === 'stale' ? 'قائمة سابقة · ' : 'تم التحقق: ', source.status === 'stale' ? 'Previous list · ' : 'Checked: ') +
              checkedDate(source.checkedAt!, state.language)}
          </Txt>
          <Button label={t('افتحي لدى ' + merchantName, 'View at ' + merchantName)}
            accessibilityLabel={t('افتحي لدى ' + merchantName + ': ', 'View at ' + merchantName + ': ') + item.title}
            icon="ExternalLink" variant="secondary" sourceUrl={item.url}
            testID={'shop-list-open-' + item.id} onPress={() => void visit(item.url)} />
        </Card>;
      })}
      {!loading && availableCount > 0 ? <Button testID="shop-list-refresh" icon="RefreshCw"
        label={t('تحديث قوائم المتاجر', 'Refresh shop lists')} variant="ghost" onPress={reload} /> : null}
      <View style={{ gap: 8 }}>
        <Txt size={13} weight="bold">{t('تصفّحي المتاجر مباشرة', 'Browse the shops directly')}</Txt>
        {POPULARITY_SOURCES.map(merchant => <Button key={merchant.id} variant="ghost" icon="ExternalLink"
          label={t('افتحي متجر ' + merchant.name.ar, 'Open ' + merchant.name.en)}
          sourceUrl={merchant.url} onPress={() => void visit(merchant.url)} />)}
      </View>
      <Txt size={11} tone="muted">{t(
        'هذه قوائم المتاجر وليست ترتيبًا لمبيعات السعودية. تحميل القائمة يرسل بيانات الاتصال المعتادة، دون كلمات البحث. فتح المتجر ينقلك إلى موقعه.',
        'These are shop lists, not Saudi-wide sales rankings. Loading a list sends normal connection information without your search words. Opening a shop takes you to its website.')}</Txt>
    </Screen>
  );
}
