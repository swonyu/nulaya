import React from 'react';
import { Modal, Platform, Pressable, View, useWindowDimensions } from 'react-native';
import { useApp } from '../lib/store';
import { Button, Icon, IconButton, PageHeader, Row, Screen, Txt } from './ui';

/** One compact entry point; the current choice stays visible while the options are closed. */
export function SortFilterControl({ summary, activeCount = 0, open, onPress, testID }: {
  summary: string;
  activeCount?: number;
  open: boolean;
  onPress: () => void;
  testID: string;
}) {
  const { t, theme, state } = useApp();
  const countLabel = activeCount > 0
    ? t('عوامل تصفية مفعّلة: ', 'Active filters: ') + activeCount
    : t('بدون عوامل تصفية إضافية', 'No additional filters');
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={t('ترتيب وتصفية', 'Sort & filter') + '. ' + summary + '. ' + countLabel}
      accessibilityLanguage={state.language === 'ar' ? 'ar-SA' : 'en'}
      accessibilityState={{ expanded: open }}
      {...(Platform.OS === 'web' ? { 'aria-expanded': open } : {})}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 48, maxWidth: '100%', paddingHorizontal: 14, paddingVertical: 10,
        borderRadius: 16, borderWidth: 1, borderColor: activeCount ? theme.brand : theme.border,
        backgroundColor: theme.surface, opacity: pressed ? 0.76 : 1,
      })}
    >
      <Row style={{ gap: 9 }}>
        <Icon name="SlidersHorizontal" size={19} color={theme.brand} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Txt size={14} weight="bold">{t('ترتيب وتصفية', 'Sort & filter')}</Txt>
          <Txt size={11} tone="muted">{summary}</Txt>
        </View>
        {activeCount > 0 ? (
          <View style={{ minWidth: 25, minHeight: 25, paddingHorizontal: 6, borderRadius: 13,
            backgroundColor: theme.brand, alignItems: 'center', justifyContent: 'center' }}>
            <Txt size={12} weight="bold" style={{ color: theme.onBrand }}>{activeCount}</Txt>
          </View>
        ) : null}
        <Icon name="ChevronDown" size={18} color={theme.brand} />
      </Row>
    </Pressable>
  );
}

/** A choice is identified by its fill, checkmark and selected accessibility state. */
export function SortFilterTile({ label, detail, selected, onPress, testID }: {
  label: string;
  detail?: string;
  selected: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const { theme, state } = useApp();
  const { width, fontScale } = useWindowDimensions();
  const stacked = width < 380 || fontScale > 1.3;
  const color = selected ? theme.onBrand : theme.text;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={detail}
      accessibilityLanguage={state.language === 'ar' ? 'ar-SA' : 'en'}
      accessibilityState={{ selected }}
      {...(Platform.OS === 'web' ? { 'aria-pressed': selected } : {})}
      onPress={onPress}
      style={({ pressed }) => ({
        flexBasis: stacked ? '100%' : '47%', flexGrow: 1, minWidth: 0, maxWidth: '100%',
        alignSelf: 'stretch', minHeight: 52, padding: 13, borderRadius: 16, borderWidth: 1,
        borderColor: selected ? theme.brand : theme.border,
        backgroundColor: selected ? theme.brand : theme.surface,
        opacity: pressed ? 0.76 : 1,
      })}
    >
      <Row style={{ gap: 9, alignItems: 'flex-start' }}>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Txt size={14} weight={selected ? 'bold' : 'medium'} style={{ color }}>{label}</Txt>
          {detail ? <Txt size={11} style={{ color: selected ? theme.onBrand : theme.muted }}>{detail}</Txt> : null}
        </View>
        {selected ? <Icon name="Check" size={19} color={theme.onBrand} /> : null}
      </Row>
    </Pressable>
  );
}

export function SortFilterSheet({ open, onClose, onApply, onReset, children }: {
  open: boolean;
  onClose: () => void;
  onApply: () => void;
  onReset: () => void;
  children: React.ReactNode;
}) {
  const { t } = useApp();
  if (!open) return null;
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <Screen style={{ maxWidth: 740 }}>
        <PageHeader back={false} title={t('ترتيب وتصفية', 'Sort & filter')}
          action={<IconButton name="X" label={t('إغلاق', 'Close')} onPress={onClose} />} />
        {children}
        <Button testID="sort-filter-apply" label={t('تطبيق', 'Apply')} onPress={onApply} />
        <Button testID="sort-filter-reset" variant="ghost" label={t('إعادة الضبط', 'Reset')} onPress={onReset} />
      </Screen>
    </Modal>
  );
}
