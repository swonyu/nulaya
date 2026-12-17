import React, { useEffect, useState } from 'react';
import { Keyboard, Platform, Pressable, View } from 'react-native';
import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { BottomTabBarProps } from 'expo-router/tabs';
import { useApp } from '../../lib/store';
import { Icon, Txt, type IconName } from '../../components/ui';
import { tabAccessibilityLabel } from '../../lib/tab-accessibility';

function NavigationBar({ state, emitter, navigateToTab }: BottomTabBarProps) {
  const { theme, rtl, t, state: appState } = useApp();
  const insets = useSafeAreaInsets();
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => setKeyboardVisible(true),
    );
    const hide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKeyboardVisible(false),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const titles: Record<string, string> = {
    index: t('اكتشفي', 'Discover'),
    search: t('ابحثي', 'Search'),
    compare: t('قارني', 'Compare'),
    saved: t('المحفوظات', 'Saved'),
  };
  const icons: Record<string, IconName> = {
    index: 'Compass',
    search: 'Search',
    compare: 'Scale',
    saved: 'Heart',
  };
  if (keyboardVisible) return null;
  return (
    <View
      accessibilityRole={Platform.OS === 'web' ? 'navigation' : undefined}
      accessibilityLabel={Platform.OS === 'web' ? t('أقسام نولايا', 'Nulaya sections') : undefined}
      style={{
        backgroundColor: theme.surface,
        borderTopWidth: 1,
        borderTopColor: theme.border,
        paddingBottom: Math.max(insets.bottom, 10),
        paddingTop: 10,
      }}
    >
      <View
        style={{
          width: '100%',
          maxWidth: 740,
          alignSelf: 'center',
          paddingHorizontal: 14,
          flexDirection: rtl ? 'row-reverse' : 'row',
        }}
      >
        {state.routes.map((route, index) => {
          const selected = state.index === index;
          return (
            <Pressable
              key={route.key}
              {...(Platform.OS === 'web' ? { href: route.name === 'index' ? '/' : `/${route.name}` } : {})}
              accessibilityRole={Platform.OS === 'web' ? 'link' : 'tab'}
              accessibilityLabel={tabAccessibilityLabel(titles[route.name] ?? '', route.name, appState.language, appState.compareIds.length)}
              accessibilityLanguage={appState.language === 'ar' ? 'ar-SA' : 'en'}
              accessibilityState={Platform.OS === 'web' ? undefined : { selected }}
              aria-selected={Platform.OS === 'web' ? undefined : selected}
              aria-current={Platform.OS === 'web' && selected ? 'page' : undefined}
              onPress={(pressEvent) => {
                if (Platform.OS === 'web') {
                  const click = pressEvent as unknown as React.MouseEvent<HTMLAnchorElement>;
                  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey || click.button !== 0) return;
                  pressEvent.preventDefault();
                }
                const event = emitter.emit({
                  type: 'tabPress',
                  target: route.key,
                  canPreventDefault: true,
                });
                if (!selected && !event.defaultPrevented) navigateToTab(route.key);
              }}
              onLongPress={() => emitter.emit({ type: 'tabLongPress', target: route.key })}
              style={({ pressed }) => ({
                flex: 1,
                minHeight: 58,
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                borderRadius: 18,
                backgroundColor: selected ? theme.tint : 'transparent',
                opacity: pressed ? 0.65 : 1,
              })}
            >
              <View>
                <Icon
                  name={icons[route.name]}
                  color={selected ? theme.brand : theme.muted}
                  size={23}
                />
                {route.name === 'compare' && appState.compareIds.length > 0 ? (
                  <View
                    style={{
                      position: 'absolute',
                      right: -10,
                      top: -5,
                      width: 17,
                      height: 17,
                      borderRadius: 9,
                      backgroundColor: theme.brand,
                      justifyContent: 'center',
                    }}
                  >
                    <Txt
                      size={9}
                      style={{ textAlign: 'center', color: theme.onBrand, lineHeight: 15 }}
                    >
                      {appState.compareIds.length}
                    </Txt>
                  </View>
                ) : null}
              </View>
              <Txt
                size={11}
                weight={selected ? 'bold' : 'medium'}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.5}
                maxFontSizeMultiplier={1.5}
                style={{
                  alignSelf: 'stretch',
                  textAlign: 'center',
                  color: selected ? theme.brand : theme.muted,
                }}
              >
                {titles[route.name]}
              </Txt>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
export default function TabLayout() {
  return (
    <Tabs
      screenOptions={{ headerShown: false, tabBarHideOnKeyboard: true }}
      tabBar={(props) => <NavigationBar {...props} />}
    >
      <Tabs.Screen name="index" />
      <Tabs.Screen name="search" />
      <Tabs.Screen name="compare" />
      <Tabs.Screen name="saved" />
    </Tabs>
  );
}
