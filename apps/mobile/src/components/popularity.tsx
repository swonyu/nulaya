import React, { useCallback, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Image, Platform, View, useWindowDimensions } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { parsePopularityFeed, POPULARITY_SOURCES, type PopularityFeed, type PopularityItem } from '../../../../packages/core/popularity';
import { getLoadedPopularity, getPopularity } from '../lib/api';
import type { LocalizedText } from '../lib/domain';
import { useApp } from '../lib/store';
import { useRefreshableClock } from '../lib/clock';
import { openPage } from '../lib/actions';
import { Button, Card, Icon, IconButton, Notice, Row, Txt } from './ui';

function useNoticeAnnouncement(notice: string) {
  const last = useRef('');
  useFocusEffect(useCallback(() => {
    if (last.current === notice) return;
    last.current = notice;
    if (Platform.OS === 'ios' && notice) AccessibilityInfo.announceForAccessibility(notice);
  }, [notice]));
}
function usePopularity(cachedOnly: boolean) {
  const [feed, setFeed] = useState<PopularityFeed | null>(() => cachedOnly ? getLoadedPopularity() : null);
  const [loading, setLoading] = useState(!cachedOnly);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [now, refreshClock] = useRefreshableClock();
  const reload = useCallback(() => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true); setFailed(false);
    void getPopularity(controller.signal).then(value => {
      if (!controller.signal.aborted) {
        refreshClock();
        setFeed(value);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
  }, [refreshClock]);
  useFocusEffect(useCallback(() => {
    if (cachedOnly) {
      const loaded = getLoadedPopularity();
      refreshClock();
      setFeed(loaded); setLoading(false); setFailed(false);
      return;
    }
    reload();
    return () => pending.current?.abort();
  }, [cachedOnly, reload, refreshClock]));
  return {feed, loading, failed, reload, now};
}
function checkedDate(value: string, language: 'ar' | 'en') {
  return new Date(value).toLocaleDateString(language === 'ar' ? 'ar-SA-u-ca-gregory' : 'en-GB',
    {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Riyadh'});
}
function PopularItem({item, merchant, compact, showImage = true}: {item: PopularityItem; merchant: string; compact: boolean; showImage?: boolean}) {
  const {state, t, theme, saveLink} = useApp();
  const [notice, setNotice] = useState<LocalizedText | null>(null);
  const noticeAction = useRef(0);
  const noticeText = notice ? t(notice.ar, notice.en) : '';
  useNoticeAnnouncement(noticeText);
  const [failedImageUrl, setFailedImageUrl] = useState<string | null>(null);
  const saved = state.links.some(link => link.url === item.url);
  return (
    <View style={{borderRadius: 22, backgroundColor: theme.surface, borderColor: theme.border,
      borderWidth: 1, overflow: 'hidden', flex: 1}}>
      {showImage ? <View style={{aspectRatio: compact ? 0.82 : 0.74, backgroundColor: theme.tint}}>
        {item.imageUrl && failedImageUrl !== item.imageUrl ? (
          <Image source={{uri: item.imageUrl}} resizeMode="cover"
            style={{width: '100%', height: '100%'}} accessible={false}
            onError={() => setFailedImageUrl(item.imageUrl ?? null)} />
        ) : (
          <View style={{flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12, padding: 20}}>
            <Icon name="Star" size={36} color={theme.brand} />
            <Txt size={13} tone="muted" style={{textAlign: 'center'}}>
              {t('شاهدي صور القطعة لدى المتجر', 'See the product photos at the shop')}
            </Txt>
          </View>
        )}
      </View> : null}
      <View style={{padding: compact ? 13 : 14, gap: 9, flex: 1}}>
        <Txt size={11} tone="brand" weight="bold">{merchant}</Txt>
        <Txt size={compact ? 14 : 15} weight="medium" accessibilityLanguage={/[\u0600-\u06ff]/.test(item.title) ? 'ar-SA' : 'en'}>{item.title}</Txt>
        <View style={{gap: 4, marginTop: 'auto', paddingTop: 3}}>
        <Button variant="secondary" label={t('افتحي المتجر', 'Visit shop')} icon="ExternalLink"
          accessibilityLabel={t('افتحي لدى ' + merchant + ': ', 'View at ' + merchant + ': ') + item.title}
          style={{paddingHorizontal: 8}}
          sourceUrl={item.url} onPress={async () => {
            const action = ++noticeAction.current;
            setNotice(null);
            const opened = await openPage(item.url);
            if (action === noticeAction.current) {
              setNotice(opened ? null : {ar: 'تعذّر فتح الصفحة. حاولي مجددًا.', en: 'Could not open the page. Please try again.'});
            }
          }} />
        {!compact ? (
          <Button variant="ghost" icon={saved ? 'Check' : 'Bookmark'}
            label={saved ? t('محفوظ', 'Saved') : t('احفظي', 'Save')}
            accessibilityLabel={(saved ? t('الرابط محفوظ: ', 'Link saved: ') : t('احفظي الرابط: ', 'Save link: ')) + item.title}
            style={{paddingHorizontal: 8}}
            disabled={saved} onPress={() => {
              // A later save owns the feedback even while an older open is pending.
              noticeAction.current += 1;
              const ok = saveLink({id: item.id, title: item.title, url: item.url});
              setNotice(ok ? {ar: 'حُفظ الرابط في محفوظاتك.', en: 'The link is in your saved items.'}
                : {ar: 'تعذّر حفظ الرابط. حاولي مجددًا.', en: 'The link could not be saved. Please try again.'});
            }} />
        ) : null}
        </View>
        {notice ? <View accessibilityLiveRegion="polite"><Notice body={noticeText} /></View> : null}
      </View>
    </View>
  );
}
export function Popularity({compact = false, cachedOnly = false}: {compact?: boolean; cachedOnly?: boolean}) {
  const {state, t, theme, rtl} = useApp();
  const {width, fontScale} = useWindowDimensions();
  const {feed, loading, failed, reload, now} = usePopularity(cachedOnly);
  const [details, setDetails] = useState(false);
  const [notice, setNotice] = useState<LocalizedText | null>(null);
  const noticeAction = useRef(0);
  const noticeText = notice ? t(notice.ar, notice.en) : '';
  useNoticeAnnouncement(noticeText);
  // The retained response was validated at arrival. Revalidate on clock ticks
  // as well so the full view cannot show future-dated or invalid shop evidence.
  const verifiedFeed = useMemo(() => {
    if (!feed) return null;
    try { return parsePopularityFeed(feed, now); } catch { return null; }
  }, [feed, now]);
  const datesUnverified = feed !== null && verifiedFeed === null;
  const current = verifiedFeed?.sources.filter(s => s.status === 'current') ?? [];
  const preview = current.flatMap(s => s.items.slice(0, 2).map(item => ({item, source: s}))).slice(0, 2);
  const columns = width >= 680 && fontScale <= 1.3 ? 3 : width >= 360 && fontScale <= 1.3 ? 2 : 1;
  const visibleSources = verifiedFeed?.sources ?? [];
  return (
    <View style={{gap: 16}}>
      <View style={{gap: 6}}>
        <Txt size={compact ? 23 : 28} weight="bold">
          {cachedOnly ? t('قوائم متاجر محمّلة سابقًا', 'Previously loaded shop lists') : t('الأكثر مبيعًا لدى المتاجر', 'Shop bestsellers')}
        </Txt>
        <Txt size={13} tone="muted">
          {cachedOnly ? t(
            'هذه قوائم سبق تحميلها، وليست نتائج لبحثك أو مطابقة لتفضيلاتك. تظهر بتاريخ التحقق الأصلي دون تحديث جديد.',
            'These previously loaded lists are not search matches or filtered by your preferences. They show their original check dates without a new update.') : t(
            'من قوائم الأكثر مبيعًا لدى متاجر سعودية. نتحقق منها كل أسبوع.',
            'From Saudi stores’ best-seller lists, checked each week.')}
        </Txt>
      </View>
      {datesUnverified ? <Notice warning body={t(
        'تعذّر التحقق من تواريخ القوائم. يمكنك تصفّح المتاجر مباشرة.',
        'The list dates could not be verified. You can browse the shops directly.')} /> : null}
      {cachedOnly && !datesUnverified && !verifiedFeed?.sources.some(source => source.items.length > 0) ? <Notice body={t(
        'لا توجد قائمة محمّلة في هذه الجلسة. يمكنك فتح روابط قوائم المتاجر أدناه.',
        'No list is loaded in this session. You can open the shop list links below.')} /> : null}
      {loading && !feed ? (
        <Card><ActivityIndicator color={theme.brand} accessibilityLabel={t("تحميل القائمة", "Loading list")} /></Card>
      ) : null}
      {failed ? <Notice warning body={t(
        compact ? 'تعذّر تحميل القائمة الآن. اضغطي «عرض القائمة» لفتح روابط المتاجر.' : 'تعذّر تحميل القائمة الآن. يمكنك فتح روابط المتاجر أدناه.',
        compact ? 'The list could not load. Choose “View list” to open the shop links.' : 'The list could not load. You can open the shop links below.')} /> : null}
      {compact && !loading && !failed && !datesUnverified && preview.length === 0 ? <Notice body={t(
        'لا يوجد تحديث متاح لهذا الأسبوع. افتحي القائمة للاطلاع على المتاجر.',
        'No update is available this week. Open the list to browse the shops.')} /> : null}
      {!compact ? <Card>
        <Txt size={18} weight="bold">{t('الترتيب على مستوى السعودية', 'Saudi-wide ranking')}</Txt>
        <Txt size={13} tone="muted">{t(
          'لا تتوفر لدينا بيانات موثوقة لترتيب العبايات على مستوى السعودية بعد. القوائم أدناه تخص المتاجر المذكورة فقط.',
          'We do not yet have verified data to rank abayas across Saudi Arabia. The lists below cover only the named shops.')}</Txt>
      </Card> : null}
      {compact && preview.length > 0 ? (
        <>
          <View style={{flexDirection: rtl ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 12}}>
            {preview.map(({item, source}) => (
              <View key={item.id} style={{flexBasis: columns > 1 ? '46%' : '100%', flexGrow: 1}}>
                <PopularItem compact item={item} merchant={t(
                  POPULARITY_SOURCES.find(s => s.id === source.id)!.name.ar,
                  POPULARITY_SOURCES.find(s => s.id === source.id)!.name.en)} />
              </View>
            ))}
          </View>
          <Txt size={11} tone="muted">
            {current.map(s => {
              const merchant = POPULARITY_SOURCES.find(m => m.id === s.id)!;
              return t(merchant.name.ar, merchant.name.en) + ' · ' + checkedDate(s.checkedAt!, state.language);
            }).join('  /  ')}
          </Txt>
        </>
      ) : null}
      {compact ? (
        <Button label={t("عرض القائمة", "View list")} variant="secondary"
          icon={rtl ? 'ArrowLeft' : 'ArrowRight'} onPress={() => router.push('/popular')} />
      ) : (
        <>
          <Button label={t("مصادر القائمة", "List sources")} variant="ghost" icon="Info"
            expanded={details} onPress={() => setDetails(!details)} />
          {details ? <Notice body={t(
            'نعرض قطعًا تضعها المتاجر نفسها في قوائم الأكثر مبيعًا. القائمة ليست ترتيبًا لمبيعات السعودية كلها، والمتاجر لا تعلن فترة المبيعات. ترتيب العرض لا يعني أن قطعة تتفوق على أخرى. تحققي من المقاس والسعر والتوفر وسياسة الإرجاع لدى المتجر قبل الشراء.',
            'These products appear in the stores’ own best-seller lists. This is not a nationwide sales ranking, and the stores do not publish the sales period. Display order does not rank products against each other. Check size, current price, availability and returns at the shop before buying.')} /> : null}
          {!loading && !datesUnverified && !current.length ? <Notice body={t(
            'لا يوجد تحديث متاح لهذا الأسبوع. القوائم السابقة تظهر بتاريخها الأصلي.',
            'No update is available for this week. Previous lists show their original dates.')} /> : null}
          {POPULARITY_SOURCES.map(merchant => {
            const source = visibleSources.find(s => s.id === merchant.id);
            const fresh = source?.status === 'current';
            return (
              <View key={merchant.id} style={{gap: 13, paddingTop: 10}}>
                <Row style={{justifyContent: 'space-between', alignItems: 'flex-start'}}>
                  <View style={{flex: 1, gap: 3}}>
                    <Txt size={21} weight="bold">{t(merchant.name.ar, merchant.name.en)}</Txt>
                    <Txt size={12} tone={fresh ? 'muted' : 'warning'}>
                      {source?.checkedAt
                        ? t(fresh ? 'تم التحقق: ' : 'قائمة سابقة · ', fresh ? 'Checked: ' : 'Previous list · ') + checkedDate(source.checkedAt, state.language)
                        : t('لم يتم التحقق من القائمة بعد', 'List not checked yet')}
                    </Txt>
                  </View>
                  <IconButton name="ExternalLink" label={t('افتحي قائمة ' + merchant.name.ar, 'Open ' + merchant.name.en + '’s list')}
                    sourceUrl={merchant.url} onPress={async () => {
                      const action = ++noticeAction.current;
                      setNotice(null);
                      const opened = await openPage(merchant.url);
                      if (action === noticeAction.current) {
                        setNotice(opened ? null : {ar: 'تعذّر فتح قائمة المتجر.', en: 'The store’s list could not be opened.'});
                      }
                    }} />
                </Row>
                {source?.items.length ? (
                  <View style={{flexDirection: rtl ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 14}}>
                    {source.items.map(item => (
                      <View key={item.id} style={{flexBasis: columns === 3 ? '30%' : columns === 2 ? '46%' : '100%', flexGrow: 1, maxWidth: columns === 1 ? undefined : columns === 2 ? '49%' : '33%'}}>
                        <PopularItem item={item} compact={false} showImage={!cachedOnly} merchant={t(merchant.name.ar, merchant.name.en)} />
                      </View>
                    ))}
                  </View>
                ) : <Txt size={13} tone="muted">{t('يمكنك تصفّح قائمة المتجر مباشرة.', 'You can browse the store’s list directly.')}</Txt>}
              </View>
            );
          })}
          {!cachedOnly ? <Button label={t('أعيدي تحميل القائمة', 'Reload list')} icon="RefreshCw"
            variant="ghost" loading={loading} onPress={reload} /> : null}
          {notice ? <Notice warning body={noticeText} /> : null}
        </>
      )}
      <Txt size={11} tone="muted">{t('قوائم متاجر، وليست ترتيبًا لكل مبيعات السعودية.',
        'Store bestseller lists, not a nationwide sales ranking.')}</Txt>
    </View>
  );
}
