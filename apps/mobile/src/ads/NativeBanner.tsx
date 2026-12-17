import React, { useState } from 'react';
import { View } from 'react-native';
import { BannerAd, BannerAdSize } from 'react-native-google-mobile-ads';
import { useApp } from '../lib/store';
import { Txt } from '../components/ui';

const MAX_AD_HEIGHT = 100;
const NON_PERSONALIZED = Object.freeze({ requestNonPersonalizedAdsOnly: true });

export default function NativeBanner({ unitId, test }: { unitId: string; test: boolean }) {
  const { t, theme } = useApp();
  const [width, setWidth] = useState(0);
  const [failed, setFailed] = useState(false);
  return (
    <View
      style={{
        gap: 8,
        paddingVertical: 20,
        borderTopWidth: 1,
        borderBottomWidth: 1,
        borderColor: theme.border,
      }}
    >
      <Txt size={11} tone="muted" style={{ textAlign: 'center' }}>
        {test ? t('إعلان تجريبي', 'Test advertisement') : t('إعلان', 'Advertisement')}
      </Txt>
      <View
        onLayout={(event) => {
          const measured = Math.floor(event.nativeEvent.layout.width);
          if (measured > 0) setWidth((current) => (current === measured ? current : measured));
        }}
        style={{
          height: MAX_AD_HEIGHT,
          alignItems: 'center',
          justifyContent: 'center',
          width: '100%',
        }}
      >
        {!failed && width > 0 ? (
          <BannerAd
            key={`${unitId}:${width}`}
            unitId={unitId}
            size={BannerAdSize.INLINE_ADAPTIVE_BANNER}
            width={width}
            maxHeight={MAX_AD_HEIGHT}
            requestOptions={NON_PERSONALIZED}
            onAdFailedToLoad={() => setFailed(true)}
          />
        ) : failed ? (
          <Txt size={12} tone="muted" style={{ textAlign: 'center' }}>
            {t("الإعلان غير متاح الآن.", "Ad unavailable.")}
          </Txt>
        ) : null}
      </View>
    </View>
  );
}
