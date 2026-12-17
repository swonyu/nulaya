import { ActionNoticeRegion } from '../components/action-notice-region';
import React, { useCallback, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useApp } from '../lib/store';
import { sanitizeUrl } from '../lib/domain';
import { Button, Card, Icon, Notice, PageHeader, Row, Screen, Txt } from '../components/ui';

const merchants = [
  {
    id: 'aya',
    ar: 'آيا',
    en: 'Aya',
    url: 'https://www.aya.app/',
    domain: 'aya.app',
    mark: 'A',
    arType: 'متخصص في العبايات',
    enType: 'Abaya specialist',
    arBody: 'عبايات وبوتيكات محلية، مع تفاصيل الخامة والقصة في صفحات المنتجات.',
    enBody: 'Abayas and local boutiques, with fabric and cut details on product pages.',
  },
  {
    id: 'mahally',
    ar: 'محلي',
    en: 'Mahally',
    url: 'https://mahally.com/',
    domain: 'mahally.com',
    mark: 'م',
    arType: 'سوق للمتاجر السعودية',
    enType: 'Saudi merchant marketplace',
    arBody: 'منتجات من متاجر متعددة. راجعي اسم البائع وسياسة متجره لكل قطعة.',
    enBody:
      'Products from multiple shops. Check the actual seller and that shop’s policy for each item.',
  },
  {
    id: 'leem',
    ar: 'ليم',
    en: 'Leem',
    url: 'https://www.leem.com/sa/c/abayas',
    domain: 'leem.com',
    mark: 'L',
    arType: 'أزياء محتشمة',
    enType: 'Modest fashion',
    arBody: 'عبايات وقطع متنوعة، مع بيانات المقاس وتركيب القماش في صفحات المنتجات.',
    enBody:
      'Abayas and other clothing, with size and fabric-composition information on product pages.',
  },
  {
    id: 'boksha',
    ar: 'بقشة',
    en: 'Boksha',
    url: 'https://www.boksha.com/en',
    domain: 'boksha.com',
    mark: 'B',
    arType: 'تصاميم خليجية',
    enType: 'Gulf designer marketplace',
    arBody: 'تصاميم من بوتيكات متعددة. تحققي من التوصيل للسعودية وشروط القطع المفصّلة.',
    enBody: 'Designs from multiple boutiques. Confirm Saudi delivery and made-to-order conditions.',
  },
  {
    id: 'namshi',
    ar: 'نمشي',
    en: 'Namshi',
    url: 'https://www.namshi.com/saudi-en/',
    domain: 'namshi.com',
    mark: 'N',
    arType: 'أزياء من علامات متعددة',
    enType: 'Multi-brand fashion',
    arBody: 'متجر أزياء بقسم للعبايات. تحققي من العلامة والمقاس وتوفر القطعة قبل الشراء.',
    enBody:
      'Fashion shopping with an abaya category. Check the brand, size and item availability before buying.',
  },
  {
    id: 'ounass',
    ar: 'أُناس',
    en: 'Ounass',
    url: 'https://en-saudi.ounass.com/',
    domain: 'en-saudi.ounass.com',
    mark: 'O',
    arType: 'أزياء ومصممون',
    enType: 'Designer fashion',
    arBody: 'عبايات وأزياء مصممين. قد تختلف خيارات التوصيل بحسب القطعة ومكان إرسالها.',
    enBody: 'Designer abayas and fashion. Delivery options can vary by item and dispatch location.',
  },
] as const;

export default function StoresScreen() {
  const { theme, t } = useApp();
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const announcedNotice = useRef('');
  const noticeAnnouncement = error ? t(
    'تعذّر فتح الموقع. تأكدي من الاتصال ثم حاولي مرة أخرى.',
    'Could not open the website. Check your connection and try again.',
  ) : '';
  useFocusEffect(useCallback(() => {
    if (announcedNotice.current === noticeAnnouncement) return;
    announcedNotice.current = noticeAnnouncement;
    if (Platform.OS === 'ios' && noticeAnnouncement) AccessibilityInfo.announceForAccessibility(noticeAnnouncement);
  }, [noticeAnnouncement]));

  async function visit(id: string, rawUrl: string) {
    if (opening) return;
    const url = sanitizeUrl(rawUrl);
    if (!url) {
      setError(true);
      return;
    }
    setOpening(id);
    setError(false);
    try {
      await WebBrowser.openBrowserAsync(url, {
        toolbarColor: theme.background,
        controlsColor: theme.brand,
      });
    } catch {
      setError(true);
    } finally {
      setOpening(null);
    }
  }

  return (
    <Screen>
      <PageHeader
        title={t("المتاجر", "Shops")}
        subtitle={t("متاجر للعبايات والأزياء.", "Abaya and fashion shops.")}
      />
      <Notice
        body={t(
          'تصفحي هذه المتاجر أو ابحثي عن متجر آخر بالاسم. القائمة ليست ترتيبًا للأفضل؛ تحققي من الأسعار والسياسات لدى المتجر.',
          'Browse these shops or search for another by name. This list is unranked. Confirm prices and policies with the shop.',
        )}
      />
      {error || Platform.OS === 'web' ? (
        <ActionNoticeRegion testID="stores-open-notice" hasMessage={!!error}>
          {error ? (
            <Notice
              warning
              icon="AlertCircle"
              body={noticeAnnouncement}
            />
          ) : null}
        </ActionNoticeRegion>
      ) : null}
      {merchants.map((merchant) => (
        <Card key={merchant.id}>
          <Row style={{ alignItems: 'flex-start' }}>
            <View
              style={{
                width: 52,
                height: 52,
                borderRadius: 18,
                backgroundColor: theme.tint,
                justifyContent: 'center',
                alignItems: 'center',
              }}
              accessible={false}
            >
              <Txt size={23} weight="bold" tone="brand">
                {merchant.mark}
              </Txt>
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Txt size={20} weight="bold" accessibilityRole="header">
                {t(merchant.ar, merchant.en)}
              </Txt>
              <Txt size={12} tone="muted">
                {t(merchant.arType, merchant.enType)}
              </Txt>
            </View>
          </Row>
          <Txt size={13}>{t(merchant.arBody, merchant.enBody)}</Txt>
          <Txt size={12} tone="muted" style={{ writingDirection: 'ltr' }}>
            {merchant.domain}
          </Txt>
          <Button
            label={t(`زيارة ${merchant.ar}`, `Visit ${merchant.en}`)}
            icon="ExternalLink"
            variant="secondary"
            sourceUrl={merchant.url}
            loading={opening === merchant.id}
            disabled={opening !== null && opening !== merchant.id}
            onPress={() => {
              void visit(merchant.id, merchant.url);
            }}
          />
        </Card>
      ))}

      <Card style={{ backgroundColor: theme.inset }}>
        <Row>
          <Icon name="ShieldCheck" color={theme.brand} />
          <Txt size={18} weight="bold" accessibilityRole="header">
            {t('تحقّقي من بيانات المتجر', 'Check a shop’s registration')}
          </Txt>
        </Row>
        <Txt size={13}>
          {t(
            'يمكنك الاستعلام عن توثيق المتجر في الخدمة السعودية الرسمية. طابقي اسم المتجر ورابطه؛ وجوده هنا لا يعني أننا تحقّقنا من توثيقه.',
            'Use the official Saudi inquiry service to look up a shop’s registration. Match its name and website. Inclusion here does not mean we have verified its registration.',
          )}
        </Txt>
        <Button
          label={t('فتح الاستعلام الرسمي', 'Open the official inquiry')}
          icon="ExternalLink"
          sourceUrl="https://eauthenticate.saudibusiness.gov.sa/certificate-details"
          loading={opening === 'official'}
          disabled={opening !== null && opening !== 'official'}
          onPress={() => {
            void visit(
              'official',
              'https://eauthenticate.saudibusiness.gov.sa/certificate-details',
            );
          }}
        />
      </Card>
      <Txt size={12} tone="muted">
        {t(
          'ستُفتح مواقع مستقلة لها سياساتها الخاصة. نولايا لا يبيع المنتجات ولا يتولى الدفع أو الشحن أو الإرجاع.',
          'These independent websites have their own policies. Nulaya does not sell the products or handle payment, delivery or returns.',
        )}
      </Txt>
    </Screen>
  );
}
