import React, { useState } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { Button, Card, Icon, Notice, Row, Txt } from '../components/ui';
import { useApp } from '../lib/store';
import { useAds } from './AdsProvider';

export function AdsPrivacyCard() {
  const { t, theme, rtl } = useApp();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale > 1.3;
  const { config, snapshot, retry, showPrivacyOptions } = useAds();
  const [expanded, setExpanded] = useState(false);
  const busy = snapshot.phase === 'checking' || snapshot.phase === 'privacy';
  return (
    <Card>
      <Row
        style={
          largeText
            ? { flexDirection: 'column', alignItems: rtl ? 'flex-end' : 'flex-start' }
            : undefined
        }
      >
        <Icon name="ShieldCheck" color={theme.brand} />
        <Txt
          size={18}
          weight="bold"
          accessibilityRole="header"
          style={largeText ? { alignSelf: 'stretch' } : undefined}
        >
          {t('الإعلانات والخصوصية', 'Ads and privacy')}
        </Txt>
      </Row>
      <Txt size={13}>
        {config.mode === 'disabled'
          ? t('الإعلانات متوقفة في هذا الإصدار.', 'Advertising is disabled in this version.')
          : config.mode === 'test'
            ? t(
                'هذه نسخة تجريبية. أي إعلان يظهر فيها تجريبي ولا يحقق دخلًا. تبقى جميع أدوات التسوق مجانية.',
                'This is a test version. Any ad shown is a test ad and earns no revenue. Every shopping tool remains free.',
              )
            : t(
                'يساعد إعلان واحد في صفحة الاكتشاف على دعم التطبيق المجاني. لا تحتاجين إلى مشاهدة إعلان لاستخدام أدوات التسوق.',
                'One ad on Discover helps support this free app. You do not need to watch an ad to use the shopping tools.',
              )}
      </Txt>
      {config.enabled && snapshot.phase === 'unavailable' ? (
        <Notice
          body={t(
            'الإعلانات غير متاحة الآن. يمكنك متابعة البحث والمقارنة والحفظ كالمعتاد.',
            'Ads are unavailable right now. Searching, comparing and saving still work as usual.',
          )}
        />
      ) : config.enabled && snapshot.phase === 'blocked' ? (
        <Txt size={12} tone="muted">
          {t(
            'خيارات الخصوصية الحالية لا تسمح بطلب إعلان.',
            'The current privacy choices do not allow an ad request.',
          )}
        </Txt>
      ) : null}
      {config.enabled && snapshot.privacyOptionsRequired ? (
        <Button
          label={t('خيارات خصوصية الإعلانات', 'Ad privacy choices')}
          variant="secondary"
          loading={snapshot.phase === 'privacy'}
          disabled={busy}
          onPress={() => {
            void showPrivacyOptions();
          }}
        />
      ) : null}
      {config.enabled && snapshot.phase === 'unavailable' ? (
        <Button
          label={t('إعادة التحقق من خيارات الإعلانات', 'Check ad choices again')}
          variant="ghost"
          icon="RefreshCw"
          onPress={() => {
            void retry();
          }}
        />
      ) : null}
      <Button
        label={
          expanded
            ? t('إخفاء معلومات الإعلانات', 'Hide ad information')
            : t('كيف تعمل الإعلانات؟', 'How do ads work?')
        }
        variant="ghost"
        icon="Info"
        expanded={expanded}
        onPress={() => setExpanded((value) => !value)}
      />
      {expanded ? (
        <View style={{ gap: 12 }}>
          <Txt size={13} tone="muted">
            {t(
              'عند تفعيل الإعلانات، نطلب من Google إعلانات غير مخصّصة، بعد التحقق من خيارات الخصوصية المطلوبة. لا نرسل إليها بحثك أو محفوظاتك أو قياساتك أو أسعارك المستهدفة لتوجيه الإعلانات.',
              'When advertising is enabled, we request non-personalized Google ads after checking the required privacy choices. We do not send your searches, saved items, measurements or target prices to target ads.',
            )}
          </Txt>
          <Txt size={13} tone="muted">
            {t(
              'قد تعالج خدمات الإعلانات عنوان الشبكة وموقعًا تقريبيًا مشتقًا منه، ومعرّفات مرتبطة بالتطبيق، وبيانات التفاعل والأداء والتشخيص لأغراض الإعلانات والقياس ومنع الاحتيال. الإعلانات غير المخصّصة لا تعني عدم جمع بيانات.',
              'Advertising services may process your network address and location inferred from it, app-related identifiers, interactions, performance and diagnostics for advertising, measurement and fraud prevention. Non-personalized ads do not mean no data is collected.',
            )}
          </Txt>
          <Txt size={13} tone="muted">
            {t(
              'لا نطلب إذن تتبع الإعلانات في iPhone، ونحظر إذن معرّف الإعلان في Android. قد تستخدم حزمة الإعلانات معرّفات أخرى مرتبطة بالتطبيق. لا تحتاج هذه الميزة إلى GPS.',
              'We do not request iPhone ad-tracking permission, and we block Android advertising-ID permission. The ad SDK may still use other app-related identifiers. This feature does not need GPS.',
            )}
          </Txt>
          <Txt size={13} tone="muted">
            {t(
              'تظهر خيارات الخصوصية القابلة للتعديل عندما تتطلبها خدمة Google. بعض شاشات الموافقة الخاصة بـGoogle غير متاحة بالعربية وقد تظهر بالإنجليزية. حذف بيانات التسوق المحلية لا يغيّر خيارات الإعلانات ولا يحذف بيانات تحتفظ بها Google.',
              'Editable privacy choices appear when Google requires them. Some Google consent screens do not support Arabic and may appear in English. Clearing local shopping data does not change ad choices or delete data held by Google.',
            )}
          </Txt>
        </View>
      ) : null}
    </Card>
  );
}
