import React from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type TextProps,
  type TextStyle,
  type ViewStyle,
  type StyleProp,
  type TextInputProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import {
  Search,
  Heart,
  SlidersHorizontal,
  ArrowUpRight,
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Check,
  X,
  Sun,
  Moon,
  Globe,
  Settings,
  Scale,
  Compass,
  Plus,
  Trash2,
  ExternalLink,
  ShieldCheck,
  Ruler,
  Info,
  Bookmark,
  Clock,
  RefreshCw,
  Bell,
  Share2,
  WifiOff,
  MapPin,
  CheckCheck,
  Leaf,
  ChevronDown,
  Star,
  Link,
  AlertCircle,
  Menu,
  type LucideIcon,
} from 'lucide-react-native';
import { useApp } from '../lib/store';
import { SourcePressable } from './source-pressable';
import { RIYAL_SIGN, moneyTextForSpeech } from '../lib/money-text';

const icons = {
  Search,
  Heart,
  SlidersHorizontal,
  ArrowUpRight,
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Check,
  X,
  Sun,
  Moon,
  Globe,
  Settings,
  Scale,
  Compass,
  Plus,
  Trash2,
  ExternalLink,
  ShieldCheck,
  Ruler,
  Info,
  Bookmark,
  Clock,
  RefreshCw,
  Bell,
  Share2,
  WifiOff,
  MapPin,
  CheckCheck,
  Leaf,
  ChevronDown,
  Star,
  Link,
  AlertCircle,
  Menu,
};
export type IconName = keyof typeof icons;
export function Icon({
  name,
  size = 22,
  color,
  strokeWidth = 1.7,
}: {
  name: IconName;
  size?: number;
  color?: string;
  strokeWidth?: number;
}) {
  const { theme } = useApp();
  const Component: LucideIcon = icons[name];
  return (
    <Component
      size={size}
      color={color || theme.text}
      strokeWidth={strokeWidth}
      {...(Platform.OS === 'web'
        ? { 'aria-hidden': true }
        : { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const })}
    />
  );
}

function riyalText(children: React.ReactNode, fontsReady: boolean) {
  return React.Children.map(children, (child) => {
    if (typeof child !== 'string' || !child.includes(RIYAL_SIGN)) return child;
    return child.split(RIYAL_SIGN).flatMap((part, index) => index === 0 ? [part] : [
      fontsReady ? <Text key={index} style={{ fontFamily: 'NulayaRiyal', fontWeight: 'normal', fontStyle: 'normal' }}>{RIYAL_SIGN}</Text> : 'SAR',
      part,
    ]);
  });
}

export function Txt({
  children,
  size = 15,
  weight = 'regular',
  tone = 'text',
  style,
  ...props
}: TextProps & {
  size?: number;
  weight?: 'regular' | 'medium' | 'bold';
  tone?: 'text' | 'muted' | 'brand' | 'positive' | 'warning' | 'danger';
  style?: StyleProp<TextStyle>;
}) {
  const { theme, rtl, fontsReady, state } = useApp();
  return (
    <Text
      // Use iOS's semantic scaling curves: display headings must not grow at
      // the body-text rate. Body text still follows the full chosen text size.
      dynamicTypeRamp={size >= 24 ? 'title1' : size >= 20 ? 'title2' : size >= 18 ? 'headline' : size <= 11 ? 'caption1' : size <= 13 ? 'footnote' : 'body'}
      {...props}
      accessibilityLabel={props.accessibilityLabel ?? (typeof children === 'string' && children.includes(RIYAL_SIGN) ? moneyTextForSpeech(children, state.language) : undefined)}
      accessibilityLanguage={props.accessibilityLanguage ?? (state.language === 'ar' ? 'ar-SA' : 'en')}
      style={[
        {
          fontFamily: fontsReady
            ? {
                regular: 'NotoSansArabic_400Regular',
                medium: 'NotoSansArabic_500Medium',
                bold: 'NotoSansArabic_700Bold',
              }[weight]
            : undefined,
          fontSize: size,
          lineHeight: Math.round(size * (rtl ? 1.65 : 1.45)),
          color: theme[tone],
          textAlign: rtl ? 'right' : 'left',
          writingDirection: rtl ? 'rtl' : 'ltr',
          flexShrink: 1,
        },
        style,
      ]}
    >
      {riyalText(children, fontsReady)}
    </Text>
  );
}
export function Row({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { rtl } = useApp();
  return (
    <View
      style={[{ flexDirection: rtl ? 'row-reverse' : 'row', alignItems: 'center', gap: 10 }, style]}
    >
      {children}
    </View>
  );
}
export function Card({
  children,
  style,
  testID,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const { theme } = useApp();
  return (
    <View
      testID={testID}
      style={[
        {
          backgroundColor: theme.surface,
          borderColor: theme.border,
          borderWidth: 1,
          borderRadius: 22,
          padding: 18,
          gap: 12,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}
// Native modals inherit route focus, so only the outer Screen announces storage failures.
const ScreenContext = React.createContext(false);

export function Screen({
  children,
  scroll = true,
  style,
  navigation,
  announceStorageNotice = true,
  deferStorageNotice = false,
}: {
  children: React.ReactNode;
  scroll?: boolean;
  style?: StyleProp<ViewStyle>;
  navigation?: React.ReactNode;
  announceStorageNotice?: boolean;
  deferStorageNotice?: boolean;
}) {
  const { theme, storageError, storageRestoreError, t } = useApp();
  const insets = useSafeAreaInsets();
  const nestedScreen = React.useContext(ScreenContext);
  const announcedStorageNotice = React.useRef('');
  const storageMessage = storageError
    ? storageRestoreError
      ? t(
          'تعذّرت استعادة بياناتك على الجهاز. أوقفنا الحفظ مؤقتًا لحمايتها. أعيدي المحاولة من الإعدادات.',
          'Your device data could not be restored. Saving is paused to protect it. Retry in Settings.',
        )
      : t(
          'تعذّر حفظ بعض البيانات على الجهاز. قد لا يبقى آخر تغيير بعد إغلاق التطبيق.',
          'Some device data could not be saved. The latest change may not persist after closing the app.',
        )
    : '';
  React.useEffect(() => {
    // Clear even while unfocused so a later failure with the same wording is announced.
    if (!storageMessage) announcedStorageNotice.current = '';
  }, [storageMessage]);
  useFocusEffect(React.useCallback(() => {
    if (nestedScreen || deferStorageNotice || announcedStorageNotice.current === storageMessage) return;
    // A screen with its own save-outcome announcement handles this message itself.
    announcedStorageNotice.current = storageMessage;
    if (Platform.OS === 'ios' && announceStorageNotice && storageMessage) {
      AccessibilityInfo.announceForAccessibility(storageMessage);
    }
  }, [nestedScreen, announceStorageNotice, deferStorageNotice, storageMessage]));
  const storageNotice = storageMessage ? <Notice warning body={storageMessage} /> : null;
  const content = (
    <KeyboardAvoidingView
      enabled={Platform.OS === 'android'}
      behavior="padding"
      style={{ flex: 1, backgroundColor: theme.background, paddingTop: insets.top }}
    >
      {navigation ? (
        <View style={{ width: '100%', maxWidth: 1060, alignSelf: 'center', paddingHorizontal: 22, paddingTop: 8, paddingBottom: 4 }}>
          {navigation}
        </View>
      ) : null}
      {scroll ? (
        <ScrollView
          indicatorStyle={theme.dark ? 'white' : 'black'}
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[
            {
              width: '100%',
              maxWidth: 1060,
              alignSelf: 'center',
              paddingHorizontal: 22,
              paddingTop: 12,
              paddingBottom: 40,
              gap: 22,
            },
            style,
          ]}
        >
          {storageNotice}
          {children}
        </ScrollView>
      ) : (
        <View
          style={[
            {
              flex: 1,
              width: '100%',
              maxWidth: 1060,
              alignSelf: 'center',
              paddingHorizontal: 22,
              paddingTop: 12,
              gap: 20,
            },
            style,
          ]}
        >
          {storageNotice}
          {children}
        </View>
      )}
    </KeyboardAvoidingView>
  );
  return <ScreenContext.Provider value={true}>{content}</ScreenContext.Provider>;
}
export function Button({
  label,
  accessibilityLabel,
  onPress,
  icon,
  variant = 'primary',
  disabled = false,
  loading = false,
  expanded,
  style,
  testID,
  sourceUrl,
  beforeSourceOpen,
}: {
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  icon?: IconName;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  disabled?: boolean;
  loading?: boolean;
  expanded?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  sourceUrl?: string;
  beforeSourceOpen?: () => boolean;
}) {
  const { theme, state } = useApp();
  const fill =
    variant === 'primary'
      ? theme.brand
      : variant === 'secondary'
        ? theme.tint
        : variant === 'danger'
          ? theme.danger
          : 'transparent';
  const color =
    variant === 'primary'
      ? theme.onBrand
      : variant === 'danger'
        ? theme.dark
          ? '#30171B'
          : '#FFFFFF'
        : theme.brand;
  return (
    <SourcePressable
      sourceUrl={sourceUrl}
      beforeSourceOpen={beforeSourceOpen}
      accessibilityRole="button"
      accessibilityLabel={moneyTextForSpeech(accessibilityLabel ?? label, state.language)}
      accessibilityLanguage={state.language === 'ar' ? 'ar-SA' : 'en'}
      accessibilityState={{
        disabled: disabled || loading,
        busy: loading,
        ...(expanded === undefined ? {} : { expanded }),
      }}
      aria-disabled={disabled || loading}
      aria-busy={loading}
      {...(Platform.OS === 'web' && expanded !== undefined ? { 'aria-expanded': expanded } : {})}
      disabled={disabled || loading}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        {
          minHeight: 50,
          borderRadius: 16,
          paddingHorizontal: 18,
          paddingVertical: 10,
          justifyContent: 'center',
          backgroundColor: fill,
          opacity: disabled ? 0.45 : pressed ? 0.76 : 1,
        },
        style,
      ]}
    >
      <Row style={{ justifyContent: 'center', gap: 9 }}>
        {loading ? (
          <ActivityIndicator color={color} />
        ) : icon ? (
          <Icon name={icon} size={19} color={color} />
        ) : null}
        <Txt weight="bold" size={14} style={{ color, textAlign: 'center' }}>
          {label}
        </Txt>
      </Row>
    </SourcePressable>
  );
}
export function IconButton({
  name,
  label,
  accessibilityLabel,
  onPress,
  selected,
  disabled = false,
  busy = false,
  style,
  testID,
  sourceUrl,
  beforeSourceOpen,
}: {
  name: IconName;
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  sourceUrl?: string;
  beforeSourceOpen?: () => boolean;
}) {
  const { theme, state } = useApp();
  return (
    <SourcePressable
      sourceUrl={sourceUrl}
      beforeSourceOpen={beforeSourceOpen}
      testID={testID}
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityLabel={moneyTextForSpeech(accessibilityLabel ?? label, state.language)}
      accessibilityLanguage={state.language === 'ar' ? 'ar-SA' : 'en'}
      accessibilityState={{ selected, disabled: disabled || busy, busy }}
      aria-disabled={disabled || busy}
      aria-busy={busy}
      style={({ pressed }) => [
        {
          minWidth: Platform.OS === 'android' ? 48 : 46,
          minHeight: Platform.OS === 'android' ? 48 : 46,
          borderRadius: 16,
          backgroundColor: selected ? theme.tint : theme.surface,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: disabled || busy ? 0.5 : pressed ? 0.6 : 1,
          borderColor: theme.border,
          borderWidth: 1,
        },
        style,
      ]}
    >
      <Icon name={name} color={selected ? theme.brand : theme.text} />
    </SourcePressable>
  );
}
export function Field({ style, ...props }: TextInputProps) {
  const { theme, rtl, fontsReady, state } = useApp();
  return (
    <TextInput
      placeholderTextColor={theme.muted}
      keyboardAppearance={theme.dark ? 'dark' : 'light'}
      {...props}
      accessibilityLanguage={props.accessibilityLanguage ?? (state.language === 'ar' ? 'ar-SA' : 'en')}
      style={[
        {
          minHeight: 52,
          borderWidth: 1,
          borderColor: theme.border,
          borderRadius: 16,
          backgroundColor: theme.surface,
          color: theme.text,
          paddingHorizontal: 16,
          paddingVertical: 10,
          fontSize: 16,
          textAlign: rtl ? 'right' : 'left',
          fontFamily: fontsReady ? 'NotoSansArabic_400Regular' : undefined,
        },
        style,
      ]}
    />
  );
}
export function Pill({
  label,
  accessibilityLabel,
  onPress,
  selected,
  icon,
}: {
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  selected?: boolean;
  icon?: IconName;
}) {
  const { theme, state } = useApp();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={moneyTextForSpeech(accessibilityLabel ?? label, state.language)}
      accessibilityLanguage={state.language === 'ar' ? 'ar-SA' : 'en'}
      accessibilityState={{ selected }}
      {...(Platform.OS === 'web' && selected !== undefined ? { 'aria-pressed': selected } : {})}
      onPress={onPress}
      style={({ pressed }) => ({
        minWidth: Platform.OS === 'android' ? 48 : undefined,
        minHeight: Platform.OS === 'android' ? 48 : 44,
        borderRadius: 30,
        paddingHorizontal: 17,
        paddingVertical: 8,
        backgroundColor: selected ? theme.brand : theme.surface,
        borderWidth: 1,
        borderColor: selected ? theme.brand : theme.border,
        opacity: pressed ? 0.65 : 1,
      })}
    >
      <Row style={{ gap: 7 }}>
        {icon ? (
          <Icon name={icon} size={16} color={selected ? theme.onBrand : theme.muted} />
        ) : null}
        <Txt
          size={13}
          weight={selected ? 'bold' : 'medium'}
          style={{ color: selected ? theme.onBrand : theme.text }}
        >
          {label}
        </Txt>
      </Row>
    </Pressable>
  );
}
export function BackButton() {
  const { rtl, t } = useApp();
  return (
    <IconButton
      name={rtl ? 'ArrowRight' : 'ArrowLeft'}
      label={t('رجوع', 'Back')}
      onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
    />
  );
}
export function PageHeader({
  title,
  subtitle,
  back = true,
  action,
}: {
  title: string;
  subtitle?: string;
  back?: boolean;
  action?: React.ReactNode;
}) {
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale > 1.3;
  const heading = (
    <View style={{ flex: largeText ? undefined : 1, minWidth: 0 }}>
      <Txt size={26} weight="bold" accessibilityRole="header">
        {title}
      </Txt>
      {subtitle ? <Txt size={13} tone="muted">{subtitle}</Txt> : null}
    </View>
  );
  if (largeText) {
    return (
      <View style={{ gap: 10 }}>
        {back || action ? (
          <Row style={{ justifyContent: 'space-between' }}>
            {back ? <BackButton /> : <View />}
            {action}
          </Row>
        ) : null}
        {heading}
      </View>
    );
  }
  return (
    <Row style={{ alignItems: 'flex-start', gap: 12 }}>
      {back ? <BackButton /> : null}
      {heading}
      {action}
    </Row>
  );
}
export function SectionTitle({
  title,
  action,
  onPress,
}: {
  title: string;
  action?: string;
  onPress?: () => void;
}) {
  const { fontScale } = useWindowDimensions();
  return (
    <Row style={{ justifyContent: 'space-between', ...(fontScale > 1.3 ? { flexDirection: 'column', alignItems: 'stretch' } : {}) }}>
      <Txt size={19} weight="bold" accessibilityRole="header">
        {title}
      </Txt>
      {action && onPress ? (
        <Button
          label={action}
          onPress={onPress}
          variant="ghost"
          style={{ paddingHorizontal: 4, minWidth: Platform.OS === 'android' ? 48 : undefined, minHeight: Platform.OS === 'android' ? 48 : 44 }}
        />
      ) : null}
    </Row>
  );
}
export function Notice({
  title,
  body,
  icon = 'Info',
  warning = false,
}: {
  title?: string;
  body: string;
  icon?: IconName;
  warning?: boolean;
}) {
  const { theme } = useApp();
  return (
    <Row
      style={{
        padding: 15,
        borderRadius: 18,
        backgroundColor: warning ? theme.warningBg : theme.inset,
        alignItems: 'flex-start',
      }}
    >
      <Icon name={icon} size={19} color={warning ? theme.warning : theme.muted} />
      <View style={{ flex: 1, gap: 3 }}>
        {title ? (
          <Txt size={13} weight="bold" tone={warning ? 'warning' : 'text'}>
            {title}
          </Txt>
        ) : null}
        <Txt size={12} tone={warning ? 'warning' : 'muted'}>
          {body}
        </Txt>
      </View>
    </Row>
  );
}
export function EmptyState({
  title,
  body,
  icon = 'Search',
  action,
  onPress,
  sourceUrl,
  compact = false,
}: {
  title: string;
  body: string;
  icon?: IconName;
  action?: string;
  onPress?: () => void;
  sourceUrl?: string;
  compact?: boolean;
}) {
  const { theme } = useApp();
  const actionButton = action && onPress
    ? <Button label={action} onPress={onPress} sourceUrl={sourceUrl} />
    : null;
  return (
    <View style={{ paddingVertical: compact ? 0 : 34, gap: compact ? 10 : 16, alignItems: compact ? 'stretch' : 'center' }}>
      {!compact ? (
        <View
          style={{
            height: 76,
            width: 76,
            borderRadius: 26,
            backgroundColor: theme.tint,
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <Icon name={icon} size={30} color={theme.brand} />
        </View>
      ) : null}
      <Txt size={compact ? 18 : 21} weight="bold" style={{ textAlign: 'center' }}>
        {title}
      </Txt>
      {compact ? actionButton : null}
      <Txt tone="muted" size={compact ? 13 : 14} style={{ textAlign: 'center', maxWidth: 420 }}>
        {body}
      </Txt>
      {!compact ? actionButton : null}
    </View>
  );
}
export const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  grow: { flex: 1 },
  divider: { height: 1 },
});
