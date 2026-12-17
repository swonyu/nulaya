import React, { useId, useRef } from 'react';
import { Image, Pressable, View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import Svg, { Path } from 'react-native-svg';
import { useApp } from '../../lib/store';
import { formatSar } from '../../lib/domain';
import { discoverShades, discoverBudgets } from '../../lib/discover-options';
import { DiscoverAd } from '../../ads/DiscoverAd';
import { DeliveryDestination } from '../../components/delivery-destination';
import { Popularity } from '../../components/popularity';
import {
  Screen,
  Row,
  Txt,
  Icon,
  IconButton,
  Button,
  SectionTitle,
  Card,
  Notice,
} from '../../components/ui';

const moods = [
  {
    ar: 'عبايات للدوام',
    en: 'Work abayas',
    queryAr: 'عبايات للدوام عملية',
    queryEn: 'work office abayas Saudi Arabia',
    image: require('../../../assets/editorial-everyday.jpg'),
    detailAr: 'قصات بسيطة وألوان هادئة',
    detailEn: 'Simple cuts, understated colours',
  },
  {
    ar: 'عبايات ملونة',
    en: 'Coloured abayas',
    queryAr: 'عبايات ملونة السعودية',
    queryEn: 'coloured abayas Saudi Arabia',
    image: require('../../../assets/editorial-colored.jpg'),
    detailAr: 'درجات وألوان متنوعة',
    detailEn: 'A range of colours',
  },
  {
    ar: 'عبايات مناسبات',
    en: 'Occasion abayas',
    queryAr: 'عباية مناسبات تطريز',
    queryEn: 'embroidered occasion abaya Saudi Arabia',
    image: require('../../../assets/editorial-occasion.jpg'),
    detailAr: 'تطريز وتفاصيل للمناسبات',
    detailEn: 'Embroidery and detailing',
  },
  {
    ar: 'عبايات للسفر',
    en: 'Travel abayas',
    queryAr: 'عباية سفر خفيفة قماش',
    queryEn: 'lightweight travel abaya Saudi Arabia',
    image: require('../../../assets/editorial-travel.jpg'),
    detailAr: 'عبايات خفيفة للسفر',
    detailEn: 'Lightweight options for travel',
  },
];
export default function Discover() {
  const { t, theme, rtl, state, setPreferences } = useApp();
  const { width, fontScale } = useWindowDimensions();
  const largeText = fontScale > 1.3;
  const wide = width > 720;
  const wideHero = wide && !largeText;
  const searchOwner = useId();
  const searchIntent = useRef(0);
  const go = (q: string, budget = '') => router.push({
    pathname: '/search',
    // Each explicit choice starts a search even when this retained tab has the same query.
    params: { q, budget, searchIntent: `${searchOwner}-${++searchIntent.current}` },
  });
  return (
    <Screen>
      <Row style={{ justifyContent: 'space-between', ...(largeText ? { flexDirection: 'column', alignItems: 'stretch' } : {}) }}>
        <Row style={{ gap: 10, flex: largeText ? undefined : 1, minWidth: 0 }}>
          <Image
            source={theme.dark
              ? require('../../../assets/brand-mark-dark.png')
              : require('../../../assets/brand-mark-v2.png')}
            style={{ width: 43, height: 43, borderRadius: 14 }}
            accessibilityIgnoresInvertColors
          />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Txt size={24} weight="bold" tone="brand" style={{ lineHeight: 36 }}>
              {t('نولايا', 'Nulaya')}
            </Txt>
          </View>
        </Row>
        <Row style={{ gap: 7, ...(largeText ? { justifyContent: 'flex-end' } : {}) }}>
          <IconButton
            name="Globe"
            label={t('اللغة والإعدادات', 'Language and settings')}
            onPress={() => router.push('/settings')}
          />
          <IconButton
            name={theme.dark ? 'Moon' : 'Sun'}
            label={theme.dark ? t('استخدمي الوضع الفاتح', 'Use light mode') : t('استخدمي الوضع الداكن', 'Use dark mode')}
            onPress={() => setPreferences({ themeMode: theme.dark ? 'light' : 'dark' })}
          />
        </Row>
      </Row>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('ابحثي عن عباية', 'Search for an abaya')}
        onPress={() => router.push('/search')}
        style={({ pressed }) => ({
          backgroundColor: theme.surface,
          borderRadius: 24,
          borderWidth: 1,
          borderColor: theme.border,
          padding: 15,
          minHeight: 57,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <Row>
          <Icon name="Search" color={theme.brand} />
          <Txt size={14} tone="muted" style={{ flex: 1 }}>
            {t("القماش، اللون أو المتجر", "Fabric, colour or shop")}
          </Txt>
          <View style={{ height: 24, width: 1, backgroundColor: theme.border }} />
          <Icon name="SlidersHorizontal" size={19} color={theme.brand} />
        </Row>
      </Pressable>
      <DeliveryDestination compact />
      <View
        style={{
          flexDirection: largeText ? 'column' : rtl ? 'row' : 'row-reverse',
          backgroundColor: theme.surface,
          borderRadius: 24,
          overflow: 'hidden',
          ...(wideHero ? { width: '100%', maxWidth: 640, alignSelf: 'center' } as const : {}),
        }}
      >
        <View style={{
          width: largeText ? '100%' : '42%',
          minHeight: wide ? 224 : 178,
          aspectRatio: wideHero ? 4 / 5 : undefined,
        }}>
          <Image
            source={require('../../../assets/editorial-hero.jpg')}
            resizeMode={largeText || wideHero ? "contain" : "cover"}
            style={{ position: 'absolute', width: '100%', height: '100%' }}
            accessibilityLabel={t(
              "صورة توضيحية لعباية وردية في فناء",
              "Illustration of a pink abaya in a courtyard",
            )}
          />
        </View>
        <View style={{ flex: largeText ? undefined : 1, minWidth: 0, justifyContent: 'center', padding: 18, gap: 8 }}>
          <Txt size={wide ? 28 : 22} weight="bold">
            {t("تصفحي العبايات", "Browse abayas")}
          </Txt>
          <Txt size={12} tone="muted">
            {t(
              "ابحثي حسب اللون والقماش، واحفظي القطع للمقارنة.",
              "Search by colour or fabric, and save items to compare.",
            )}
          </Txt>
        </View>
      </View>
      <View style={{ gap: 13 }}>
        <SectionTitle title={t("فئات العبايات", "Abaya categories")} />
        <View style={{ flexDirection: rtl ? 'row-reverse' : 'row', flexWrap: 'wrap', gap: 12 }}>
          {moods.map((m) => (
            <Pressable
              key={m.en}
              accessibilityRole="button"
              accessibilityLabel={t(m.ar, m.en)}
              onPress={() => go(t(m.queryAr, m.queryEn))}
              style={({ pressed }) => ({
                width: largeText ? '100%' : wide ? '23%' : '47%',
                flexGrow: 1,
                flexBasis: largeText ? '100%' : wide ? '23%' : '47%',
                minHeight: 225,
                borderRadius: 24,
                backgroundColor: theme.surface,
                borderWidth: 1,
                borderColor: theme.border,
                overflow: 'hidden',
                opacity: pressed ? 0.8 : 1,
              })}
            >
              <Image
                source={m.image}
                resizeMode="cover"
                style={{ width: '100%', height: wide ? 205 : 165 }}
                accessible={false}
              />
              <View style={{ padding: 13, gap: 3 }}>
                <Txt size={15} weight="bold">
                  {t(m.ar, m.en)}
                </Txt>
                <Txt size={11} tone="muted">
                  {t(m.detailAr, m.detailEn)}
                </Txt>
              </View>
            </Pressable>
          ))}
        </View>
        <Txt size={10} tone="muted">
          {t(
            "صور للفئات، وليست لمنتجات محددة.",
            "Category images, not specific products.",
          )}
        </Txt>
      </View>
      <View style={{ gap: 13 }}>
        <Popularity compact />
      </View>
      <View style={{ gap: 13 }}>
        <SectionTitle title={t("الألوان والنقشات", "Colours and patterns")} />
        <Row style={{ flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' }}>
          {discoverShades.map((shade) => (
            <Pressable
              key={shade.en}
              testID={"discover-color-" + shade.en.toLowerCase()}
              accessibilityRole="button"
              accessibilityLabel={t(`ابحثي عن ${shade.queryAr}`, `Search for ${shade.queryEn}`)}
              onPress={() => go(t(shade.queryAr, shade.queryEn))}
              style={({ pressed }) => ({
                alignItems: 'center',
                gap: 7,
                minWidth: 58,
                flexBasis: largeText ? '45%' : wide ? '21%' : '28%',
                flexGrow: 1,
                paddingVertical: 7,
                opacity: pressed ? 0.65 : 1,
              })}
            >
              <View
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 22,
                  backgroundColor: shade.color,
                  borderWidth: 2,
                  borderColor: theme.border,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                accessible={false}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                {shade.en === 'Patterned' ? (
                  <Svg width={38} height={38} viewBox="0 0 38 38">
                    <Path d="M19 3L27 11L19 19L11 11Z M3 19L11 11L19 19L11 27Z M19 19L27 11L35 19L27 27Z M19 19L27 27L19 35L11 27Z"
                      fill="none" stroke="#806258" strokeWidth={1.4} />
                  </Svg>
                ) : null}
              </View>
              <Txt size={11} style={{ textAlign: 'center' }}>{t(shade.ar, shade.en)}</Txt>
            </Pressable>
          ))}
        </Row>
        <Button
          label={t("عرض كل الألوان", "View all colours")}
          variant="ghost"
          icon={rtl ? 'ArrowLeft' : 'ArrowRight'}
          onPress={() => go(t('عبايات ملونة', 'coloured abayas'))}
        />
      </View>
      <View style={{ gap: 13 }}>
        <SectionTitle title={t("الميزانية", "Budget")} />
        <Row style={{ flexWrap: 'wrap', gap: 9 }}>
          {discoverBudgets.map((budget) => (
            <Button
              key={budget || 'all'}
              testID={"discover-budget-" + (budget || 'all')}
              label={budget ? t('حتى ', 'Up to ') + formatSar(Number(budget) * 100, state.language) : t('كل الأسعار', 'All prices')}
              variant="secondary"
              onPress={() => go(t('عباية', 'abaya'), budget)}
              style={{ flexGrow: 1, flexBasis: largeText ? '100%' : width < 380 ? '45%' : '30%', paddingHorizontal: 8, borderRadius: 20 }}
            />
          ))}
        </Row>
        <Txt size={11} tone="muted">
          {t(
            'السعر النهائي يعتمد على الشحن والضريبة لدى المتجر.',
            'Your final cost depends on the shop’s delivery and tax details.',
          )}
        </Txt>
      </View>
      <Card style={{ backgroundColor: theme.tint, borderWidth: 0 }}>
        <Row style={{ alignItems: 'flex-start' }}>
          <View style={{ backgroundColor: theme.surface, padding: 12, borderRadius: 16 }}>
            <Icon name="Ruler" color={theme.brand} size={25} />
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <Txt size={18} weight="bold">
              {t("دليل المقاسات", "Size guide")}
            </Txt>
            <Txt size={12} tone="muted">
              {t(
                "طريقة القياس، وتحويل الوحدات، وحفظ قياسات العباية.",
                "Measure an abaya, convert units and save measurements.",
              )}
            </Txt>
          </View>
        </Row>
        <Button
          variant="ghost"
          label={t('افتحي دليل المقاسات', 'Open the size guide')}
          onPress={() => router.push('/guide')}
          icon={rtl ? 'ArrowLeft' : 'ArrowRight'}
        />
      </Card>
      <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <View style={{ flex: 1 }}>
          <Txt size={19} weight="bold">
            {t("المتاجر", "Shops")}
          </Txt>
          <Txt size={12} tone="muted">
            {t(
              "تصفحي المتاجر أو ابحثي عن متجر بالاسم.",
              "Browse the shops or search for one by name.",
            )}
          </Txt>
        </View>
        <Button
          label={t("عرض المتاجر", "View shops")}
          variant="ghost"
          onPress={() => router.push('/stores')}
        />
      </Row>
      <Notice
        icon="ShieldCheck"
        body={t(
          "راجعي السعر والتوفر لدى المتجر. الشراء والدفع يتمان من موقعه.",
          "Confirm price and availability with the shop. You buy and pay on its website.",
        )}
      />
      <DiscoverAd />
    </Screen>
  );
}
