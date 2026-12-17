import { ActionNoticeRegion } from '../components/action-notice-region';
import React, { useCallback, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, View, useWindowDimensions, type ViewStyle } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useApp } from '../lib/store';
import { openPage } from '../lib/actions';
import { supportPageUrl } from '../lib/support-url';
import { Button, Card, Icon, Notice, PageHeader, Row, Screen, Txt, type IconName } from '../components/ui';
import { AdsPrivacyCard } from '../ads/AdsPrivacyCard';

const cities = [
  { value: 'Riyadh', ar: 'الرياض', en: 'Riyadh' },
  { value: 'Jeddah', ar: 'جدة', en: 'Jeddah' },
  { value: 'Dammam', ar: 'الدمام', en: 'Dammam' },
  { value: 'Makkah', ar: 'مكة المكرمة', en: 'Makkah' },
  { value: 'Madinah', ar: 'المدينة المنورة', en: 'Madinah' },
  { value: 'Other', ar: 'مدينة أخرى', en: 'Another city' },
] as const;

// Compact controls use the platform font so their glyphs align with icons.
// Keep generous line height and natural wrapping for Arabic and larger text.
const settingsFont = Platform.select({ ios: 'System', web: 'system-ui', default: 'sans-serif' });
const sectionStyle = { padding: 16, gap: 12, borderRadius: 20 };

function SettingsHeading({ icon, title, danger = false }: { icon: IconName; title: string; danger?: boolean }) {
  const { theme } = useApp();
  return (
    <Row style={{ gap: 9, minHeight: 26 }}>
      <Icon name={icon} size={20} color={danger ? theme.danger : theme.brand} />
      <Txt size={17} weight="bold" accessibilityRole="header"
        style={{ flex: 1, minWidth: 0, fontFamily: settingsFont, fontWeight: '700', lineHeight: 26 }}>
        {title}
      </Txt>
    </Row>
  );
}

function SettingsChoice({ label, selected, onPress, icon, basis, language }: {
  label: string; selected: boolean; onPress: () => void; icon?: IconName;
  basis: ViewStyle['flexBasis']; language?: string;
}) {
  const { state, theme } = useApp();
  const color = selected ? theme.onBrand : theme.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityLanguage={language ?? (state.language === 'ar' ? 'ar-SA' : 'en')}
      accessibilityState={{ selected }}
      {...(Platform.OS === 'web' ? { 'aria-pressed': selected } : {})}
      onPress={onPress}
      style={({ pressed }) => ({
        flexBasis: basis, flexGrow: 1, flexShrink: 1, minWidth: 0, minHeight: 48,
        justifyContent: 'center', paddingHorizontal: 10, paddingVertical: 10,
        borderRadius: 14, borderWidth: 1, borderColor: selected ? theme.brand : theme.border,
        backgroundColor: selected ? theme.brand : theme.surface, opacity: pressed ? 0.76 : 1,
      })}
    >
      <Row style={{ justifyContent: 'center', gap: 6 }}>
        {icon ? <Icon name={icon} size={17} color={selected ? color : theme.muted} /> : null}
        <Txt size={14} weight={selected ? 'bold' : 'medium'} accessibilityLanguage={language}
          style={{ flexShrink: 1, minWidth: 0, fontFamily: settingsFont, fontWeight: selected ? '700' : '500', lineHeight: 22, textAlign: 'center', color }}>
          {label}
        </Txt>
      </Row>
    </Pressable>
  );
}

export default function SettingsScreen() {
  const { width, fontScale } = useWindowDimensions();
  const pairBasis = fontScale > 1.3 ? '100%' : '46%';
  const themeBasis = fontScale > 1.3 || width < 370 ? '100%' : '30%';
  const { state, theme, rtl, t, setPreferences, clearHistory, clearAll, storageError,
    storageRestoreError, retryingStorageRestore, retryStorageRestore } = useApp();
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const deletionPending = useRef(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [siteOpenFailed, setSiteOpenFailed] = useState(false);
  const siteOpenSequence = useRef(0);
  const supportUrl = supportPageUrl(process.env.EXPO_PUBLIC_SUPPORT_URL, state.language);
  const siteFailureText = t('تعذّر فتح الموقع. حاولي مرة أخرى.', 'Could not open the website. Please try again.');

  async function openSupportPage(url: string) {
    const request = ++siteOpenSequence.current;
    setSiteOpenFailed(false);
    const opened = await openPage(url);
    if (request === siteOpenSequence.current && !opened) {
      setSiteOpenFailed(true);
      if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(siteFailureText);
    }
  }

  const [notice, setNotice] = useState<'history' | 'history-error' | 'all' | 'error' | null>(null);
  const [handledStorageError, setHandledStorageError] = useState(false);
  // Release the handled outcome before children render after storage recovery.
  if (!storageError && handledStorageError) setHandledStorageError(false);
  const announcedNotice = useRef('');
  const noticeAnnouncement = notice ? (
    notice === 'history'
      ? t('تم مسح سجل البحث.', 'Search history cleared.')
      : notice === 'history-error'
        ? t(
            'تعذّر تأكيد مسح سجل البحث على الجهاز. قد يعود بعد إغلاق التطبيق. حاولي المسح مرة أخرى.',
            'Could not confirm that search history was cleared on this device. It may return after closing the app. Try clearing it again.',
          )
      : notice === 'all'
        ? t('تم حذف بيانات التسوق المحلية.', 'Local shopping data deleted.')
        : t(
            'تعذّر إكمال الحذف. حاولي مرة أخرى.',
            'Could not finish deleting data. Please try again.',
          )
  ) : '';
  useFocusEffect(useCallback(() => {
    if (announcedNotice.current === noticeAnnouncement) return;
    announcedNotice.current = noticeAnnouncement;
    if (Platform.OS === 'ios' && noticeAnnouncement) AccessibilityInfo.announceForAccessibility(noticeAnnouncement);
  }, [noticeAnnouncement]));
  const wrap = {
    flexDirection: rtl ? ('row-reverse' as const) : ('row' as const),
    flexWrap: 'wrap' as const,
    gap: 8,
  };

  async function resetSearchHistory() {
    setClearingHistory(true);
    setNotice(null);
    try {
      const cleared = await clearHistory();
      setHandledStorageError(!cleared);
      setNotice(cleared ? 'history' : 'history-error');
    } catch {
      setHandledStorageError(true);
      setNotice('history-error');
    } finally {
      setClearingHistory(false);
    }
  }

  async function resetShoppingData() {
    if (deletionPending.current) return;
    deletionPending.current = true;
    setClearing(true);
    setNotice(null);
    try {
      if (!(await clearAll())) return;
      setHandledStorageError(false);
      setConfirmClear(false);
      setNotice('all');
    } catch {
      setHandledStorageError(true);
      setNotice('error');
    } finally {
      deletionPending.current = false;
      setClearing(false);
    }
  }

  return (
    <Screen
      style={{ gap: 16 }}
      announceStorageNotice={!handledStorageError}
      deferStorageNotice={clearingHistory || clearing}
    >
      <PageHeader
        title={t("الإعدادات", "Settings")}
        subtitle={t(
          "اللغة والمظهر والخصوصية.",
          "Language, theme and privacy.",
        )}
      />

      <Card style={sectionStyle}>
        <SettingsHeading icon="Globe" title={t('اللغة', 'Language')} />
        <View style={wrap}>
          <SettingsChoice
            label="العربية"
            language="ar-SA"
            basis={pairBasis}
            selected={state.language === 'ar'}
            onPress={() => setPreferences({ language: 'ar' })}
          />
          <SettingsChoice
            label="English"
            language="en"
            basis={pairBasis}
            selected={state.language === 'en'}
            onPress={() => setPreferences({ language: 'en' })}
          />
        </View>
        <Txt size={12} tone="muted">
          {t(
            'تتغير اللغة فورًا، وتبقى محفوظاتك كما هي.',
            'Your saved items stay when you change language.',
          )}
        </Txt>
      </Card>

      <Card style={sectionStyle}>
        <SettingsHeading icon={theme.dark ? 'Moon' : 'Sun'} title={t('المظهر', 'Theme')} />
        <View style={wrap}>
          <SettingsChoice
            label={t('تلقائي', 'System')}
            basis={themeBasis}
            icon="Settings"
            selected={state.themeMode === 'system'}
            onPress={() => setPreferences({ themeMode: 'system' })}
          />
          <SettingsChoice
            label={t('فاتح', 'Light')}
            basis={themeBasis}
            icon="Sun"
            selected={state.themeMode === 'light'}
            onPress={() => setPreferences({ themeMode: 'light' })}
          />
          <SettingsChoice
            label={t('داكن', 'Dark')}
            basis={themeBasis}
            icon="Moon"
            selected={state.themeMode === 'dark'}
            onPress={() => setPreferences({ themeMode: 'dark' })}
          />
        </View>
        <Txt size={12} tone="muted">
          {t(
            'المظهر التلقائي يتبع إعداد جهازك.',
            'System follows your device’s appearance.',
          )}
        </Txt>
      </Card>

      <Card style={sectionStyle}>
        <SettingsHeading icon="MapPin" title={t('مدينتك', 'Your city')} />
        <View style={wrap}>
          {cities.map((city) => (
            <SettingsChoice
              key={city.value}
              label={t(city.ar, city.en)}
              basis={pairBasis}
              selected={state.city === city.value}
              onPress={() => setPreferences({ city: city.value })}
            />
          ))}
        </View>
        <Txt size={12} tone="muted">
          {t(
            'لا نحتاج إلى موقعك الدقيق. أكّدي التوفر ورسوم التوصيل لعنوانك لدى المتجر.',
            'No precise location needed. Confirm availability and delivery charges for your address with the shop.',
          )}
        </Txt>
      </Card>

      <Card style={sectionStyle}>
        <SettingsHeading icon="Ruler" title={t("أدوات التسوق", "Shopping tools")} />
        <Button
          label={t('دليل القياس', 'Measurement guide')}
          icon="Ruler"
          variant="secondary"
          onPress={() => router.push('/guide')}
        />
        <Button
          label={t('تعرّفي على المتاجر', 'Explore the shops')}
          icon="Compass"
          variant="ghost"
          onPress={() => router.push('/stores')}
        />
      </Card>

      <Card style={sectionStyle}>
        <SettingsHeading icon="ShieldCheck" title={t('خصوصيتك', 'Your privacy')} />
        <Txt size={14}>
          {t(
            'تصفّحي دون حساب. تفضيلاتك ومحفوظاتك وقياساتك تُحفظ على هذا الجهاز.',
            'Browse without an account. Preferences, saved items and measurements are kept on this device.',
          )}
        </Txt>
        <Button
          label={
            privacyOpen
              ? t('إخفاء التفاصيل', 'Hide details')
              : t('كيف تُستخدم بياناتي؟', 'How is my data used?')
          }
          variant="ghost"
          icon="Info"
          expanded={privacyOpen}
          onPress={() => setPrivacyOpen((value) => !value)}
        />
        {supportUrl ? (<>
          <Button label={t('سياسة الخصوصية', 'Privacy policy')} variant="ghost" icon="ExternalLink"
            sourceUrl={supportUrl + 'privacy/'} onPress={() => { void openSupportPage(supportUrl + 'privacy/'); }} />
          <Button label={t('المساعدة والتواصل', 'Help and contact')} variant="ghost" icon="ExternalLink"
            sourceUrl={supportUrl} onPress={() => { void openSupportPage(supportUrl); }} />
        </>) : null}
        <ActionNoticeRegion testID="support-link-feedback" hasMessage={siteOpenFailed}>
          {siteOpenFailed ? <Notice warning body={siteFailureText} /> : null}
        </ActionNoticeRegion>
        {privacyOpen ? (
          <View style={{ gap: 14 }}>
            <Txt size={13} weight="bold">
              {t('ما يُحفظ على جهازك', 'What stays on your device')}
            </Txt>
            <Txt size={13} tone="muted">
              {t(
                'اللغة والمظهر والمدينة، سجل البحث، المنتجات والروابط المحفوظة، المقارنات، القياسات والأسعار المستهدفة. قد تشملها النسخ الاحتياطية التي يديرها نظام جهازك.',
                'Language, appearance, city, search history, saved products and links, comparisons, measurements and target prices. Device-managed backups may include this data.',
              )}
            </Txt>
            <Txt size={13} tone="muted">
              {t(
                "يُقارَن طول عبايتك المرجعي المحفوظ بالطول المدوّن صراحة للخيار الحالي على جهازك. يختفي فرق الطول عند حذف المرجع أو عدم توفر طول مدوّن صالح للمقارنة. هذه مقارنة للطول وليست توصية بالمقاس.",
                "Your saved garment-length reference is compared with the current option’s explicit listed length on this device. The difference disappears if you clear the reference or no usable listed length is available. This compares length only; it does not confirm fit.",
              )}
            </Txt>
            <Txt size={13} weight="bold">
              {t('البحث في قوائم المتاجر', 'Searching shop lists')}
            </Txt>
            <Txt size={13} tone="muted">
              {t(
                'يبحث هذا الخيار في عناوين المنتجات وأسماء المتاجر على جهازك. لا يرسل كلماتك ولا يضيفها إلى سجل البحث. الانتقال إليه بعد بحث في الويب لا يلغي إرسال البحث السابق. عند تحميل القائمة أو تحديثها، تتلقى خدمة نولايا بيانات الاتصال مثل عنوان الشبكة، دون كلمات البحث. فتح متجر أو بحث خارجي ينقلك إلى خدمة مستقلة.',
                'This option matches product titles and shop names on your device without sending your words or adding them to search history. Switching here after a web search does not undo that earlier request. Loading or refreshing a list sends connection information, such as your IP address, to Nulaya without your search words. Opening a shop or external search connects to an independent service.',
              )}
            </Txt>
            <Txt size={13} weight="bold">
              {t('البحث في الويب وفحص الروابط', 'Web search and checking links')}
            </Txt>
            <Txt size={13} tone="muted">
              {t(
                'عند البحث في الويب، تصل كلماتك إلى خدمة نولايا، وقد تُرسل إلى مزوّدي البحث. وعند فحص رابط منتج، يصل الرابط إلى الخدمة وقد يُرسل إلى المتجر المعني. تتلقى هذه الخدمات أيضًا بيانات اتصال مثل عنوان الشبكة؛ لذلك لا تضعي بيانات شخصية في البحث أو الروابط.',
                'A web search sends your words to Nulaya’s service and may send them to search providers. Checking a product link sends the URL to the service and may send it to the relevant shop. These services also receive connection data such as a network address. Keep personal information out of queries and links.',
              )}
            </Txt>
            <Txt size={13} weight="bold">
              {t('قوائم الأكثر مبيعًا وصور المنتجات', 'Bestseller lists and product photos')}
            </Txt>
            <Txt size={13} tone="muted">
              {t(
                'عند فتح «اكتشفي» أو «الأكثر مبيعًا لدى المتاجر»، يطلب التطبيق القائمة من خدمة نولايا. تتلقى الخدمة عنوان الشبكة، ولا يتضمن الطلب كلمات البحث أو المحفوظات أو القياسات. قد تُحمَّل الصور في هاتين الشاشتين، وفي معاينات البحث والمحفوظات والمقارنة وتفاصيل القطعة، مباشرة من المتجر أو مزوّد الصور. تتلقى الجهة المستضيفة للصورة عنوان الشبكة ورابط الصورة، حتى دون فتح المتجر.',
                'Opening Discover or Shop bestsellers requests the list from Nulaya’s service. The service receives your IP address. The request contains no search terms, saved choices or measurements. Product photos on those screens, in Search previews, Saved, Compare and product details may load directly from shops or image hosts. The image host receives your IP address and the image URL, even if you never open the shop.',
              )}
            </Txt>
            <Txt size={13} weight="bold">
              {t('عند تحويل عملة السعر', 'When converting a price')}
            </Txt>
            <Txt size={13} tone="muted">
              {t(
                'نطلب سعر الصرف من Frankfurter باستخدام رموز العملات فقط. لا نرسل محفوظاتك أو قياساتك أو سجل البحث. تتلقى الخدمة بيانات الاتصال المعتادة مثل عنوان الشبكة.',
                'Currency codes are sent to Frankfurter to obtain a reference exchange rate. Saved items, measurements and search history are not included. The service receives normal connection information such as your IP address.',
              )}
            </Txt>
            <Txt size={13} weight="bold">
              {t('عند زيارة متجر', 'When visiting a shop')}
            </Txt>
            <Txt size={13} tone="muted">
              {t(
                'يُفتح موقع مستقل له سياسته الخاصة بالخصوصية وملفات الارتباط. تتم المشتريات والدفع لدى المتجر. حذف بيانات نولايا المحلية لا يحذف بيانات المواقع التي زرتها.',
                'You open an independent website with its own privacy and cookie policy. Purchases and payment take place with the shop. Clearing Nulaya’s local data does not delete information held by websites you visited.',
              )}
            </Txt>
            <Txt size={13} weight="bold">
              {t('مشاركة المقارنة', 'Sharing a comparison')}
            </Txt>
            <Txt size={13} tone="muted">
              {t(
                "تراجعين النص قبل فتح خيارات المشاركة في جهازك. يضم أسماء القطع والمتاجر والمقاسات والألوان المختارة عند توفرها وروابط المتاجر. لا يضم قياساتك المرجعية أو فرق الطول أو سجل البحث أو الأسعار المستهدفة. تختارين الجهة التي تشاركينه معها، وتُطبّق سياستها. لا ترفع نولايا المقارنة إلى خدمة البحث.",
                "You review a text preview before opening your device’s share options. It contains product and shop names, selected sizes and colours where provided, and shop links. It excludes your reference measurements, length differences, search history and target-price notes. You choose where to share it; that app’s or recipient’s terms apply. Nulaya does not upload the comparison to its search service.",
              )}
            </Txt>
            <Txt size={13} tone="muted">
              {t(
                'لا يطلب هذا الإصدار حسابًا أو صورًا أو الوصول إلى جهات الاتصال أو موقع GPS.',
                'This version does not request an account, photos, contacts or GPS location.',
              )}
            </Txt>
          </View>
        ) : null}
      </Card>

      <AdsPrivacyCard />

      <Card style={sectionStyle}>
        <SettingsHeading icon="Trash2" title={t('إدارة بيانات الجهاز', 'Manage device data')} danger />
        <Txt size={13} tone="muted">
          {t(
            'يمكنك مسح سجل البحث وحده، أو مراجعة حذف جميع بيانات التسوق المحلية.',
            'Clear only your search history, or review deleting all local shopping data.',
          )}
        </Txt>
        <Button
          label={t(
            `مسح سجل البحث (${state.history.length})`,
            `Clear search history (${state.history.length})`,
          )}
          variant="secondary"
          icon="Clock"
          loading={clearingHistory}
          disabled={storageRestoreError || (state.history.length === 0 && notice !== 'history-error' && !storageError) || clearing}
          onPress={() => { void resetSearchHistory(); }}
        />
        {!confirmClear ? (
          <Button
            label={t('مراجعة حذف بيانات التسوق', 'Review deleting shopping data')}
            variant="ghost"
            icon="Trash2"
            disabled={clearingHistory}
            onPress={() => {
              setConfirmClear(true);
              setNotice(null);
            }}
          />
        ) : (
          <View style={{ gap: 12, paddingTop: 4 }}>
            <Notice
              warning
              title={t('هل تحذفين بيانات التسوق؟', 'Delete your shopping data?')}
              body={t(
                'سيُحذف سجل البحث والمنتجات والروابط المحفوظة والمقارنات والقياسات والأسعار المستهدفة، وتعود المدينة إلى الرياض. تبقى اللغة والمظهر. لا يمكن التراجع عن الحذف.',
                'This deletes search history, saved products and links, comparisons, measurements and target prices, and resets the city to Riyadh. Language and appearance stay. This cannot be undone.',
              )}
            />
            <Button
              label={t('نعم، احذفي بيانات التسوق', 'Yes, delete shopping data')}
              icon="Trash2"
              loading={clearing}
              disabled={clearingHistory}
              onPress={() => {
                void resetShoppingData();
              }}
            />
            <Button
              label={t('احتفظي ببياناتي', 'Keep my data')}
              variant="secondary"
              disabled={clearing}
              onPress={() => setConfirmClear(false)}
            />
          </View>
        )}
        {notice || Platform.OS === 'web' ? (
          <ActionNoticeRegion testID="settings-action-notice" hasMessage={!!notice}>
            {notice ? (
              <Notice
                warning={notice === 'error' || notice === 'history-error'}
                icon={notice === 'error' || notice === 'history-error' ? 'AlertCircle' : 'Check'}
                body={noticeAnnouncement}
              />
            ) : null}
          </ActionNoticeRegion>
        ) : null}
        {storageError ? (
          <View style={{ gap: 12 }}>
            <Notice
              warning
              body={storageRestoreError
                ? t(
                    'تعذّرت استعادة بياناتك المحفوظة على الجهاز. يمكنك إعادة المحاولة دون حذفها.',
                    'Saved device data could not be restored. You can retry without deleting it.',
                  )
                : t(
                    'تعذّر حفظ آخر تغيير على الجهاز. قد لا يبقى بعد إغلاق التطبيق.',
                    'The latest change could not be saved on this device. It may not persist after closing the app.',
                  )}
            />
            {storageRestoreError ? (
              <Button
                testID="retry-storage-restore"
                label={t('إعادة محاولة استعادة البيانات', 'Retry restoring data')}
                icon="RefreshCw"
                variant="secondary"
                loading={retryingStorageRestore}
                disabled={clearing}
                onPress={() => { void retryStorageRestore(); }}
              />
            ) : null}
          </View>
        ) : null}
      </Card>

      <View style={{ alignItems: 'center', paddingVertical: 8, gap: 3 }}>
        <Txt size={24} weight="bold" tone="brand">
          {t('نولايا', 'Nulaya')}
        </Txt>
      </View>
    </Screen>
  );
}
