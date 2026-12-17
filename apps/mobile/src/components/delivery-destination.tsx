import React from 'react';
import { Platform, Pressable } from 'react-native';
import { router } from 'expo-router';
import { useApp } from '../lib/store';
import { destinationName } from '../lib/ui-destination';
import { Button, Icon, Row, Txt } from './ui';

/** The destination used by the visible totals, with an existing settings path to change it. */
export function DeliveryDestination({ compact = false }: { compact?: boolean }) {
  const { state, t, theme, rtl } = useApp();
  const destination = destinationName(state.city, state.language);
  if (compact) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('التوصيل إلى ' + destination + '؛ تغيير المدينة', 'Delivery to ' + destination + '. Change city')}
        accessibilityLanguage={state.language === 'ar' ? 'ar-SA' : 'en'}
        onPress={() => router.push('/settings')}
        style={({ pressed }) => ({
          minWidth: Platform.OS === 'android' ? 48 : undefined,
          minHeight: Platform.OS === 'android' ? 48 : 44,
          justifyContent: 'center',
          alignSelf: rtl ? 'flex-end' : 'flex-start',
          paddingHorizontal: 4,
          opacity: pressed ? 0.65 : 1,
        })}
      >
        <Row style={{ gap: 6 }}>
          <Icon name="MapPin" size={16} color={theme.muted} />
          <Txt size={12} tone="brand">{destination}</Txt>
          <Icon name="ChevronDown" size={14} color={theme.muted} />
        </Row>
      </Pressable>
    );
  }
  return (
    <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <Row style={{ flexShrink: 1 }}>
        <Icon name="MapPin" size={17} color={theme.muted} />
        <Txt size={12} tone="muted">{t(`التوصيل إلى ${destination}`, `Delivery to ${destination}`)}</Txt>
      </Row>
      <Button variant="ghost" label={t('تغيير المدينة', 'Change city')} onPress={() => router.push('/settings')} />
    </Row>
  );
}
