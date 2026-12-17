import React, { useEffect } from 'react';
import { ActivityIndicator, View, Text, Pressable, Platform, useColorScheme } from 'react-native';
import { Stack, type ErrorBoundaryProps } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import { NotoSansArabic_400Regular } from '@expo-google-fonts/noto-sans-arabic/400Regular';
import { NotoSansArabic_500Medium } from '@expo-google-fonts/noto-sans-arabic/500Medium';
import { NotoSansArabic_700Bold } from '@expo-google-fonts/noto-sans-arabic/700Bold';
import { AppProvider, useApp } from '../lib/store';
import { dark, light } from '../lib/theme';
import { AdsProvider } from '../ads/AdsProvider';

function Navigator() {
  const { theme, ready, state } = useApp();
  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined')
      document.documentElement.lang = state.language;
  }, [state.language]);
  if (!ready)
    return (
      <View style={{ flex: 1, backgroundColor: theme.background, justifyContent: 'center' }}>
        <ActivityIndicator color={theme.brand} accessibilityLabel="جارٍ فتح نولايا · Opening Nulaya" />
      </View>
    );
  return (
    <View style={{ flex: 1, direction: 'ltr', backgroundColor: theme.background }}>
      <StatusBar style={theme.dark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.background },
          statusBarStyle: theme.dark ? 'light' : 'dark',
          animation: 'fade_from_bottom',
        }}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="guide" />
        <Stack.Screen name="stores" />
        <Stack.Screen name="product/[id]" />
      </Stack>
    </View>
  );
}
export default function Layout() {
  const fallbackTheme = useColorScheme() === 'dark' ? dark : light;
  const [loaded, error] = useFonts({
    NotoSansArabic_400Regular,
    NotoSansArabic_500Medium,
    NotoSansArabic_700Bold,
    NulayaRiyal: require('../../assets/NulayaRiyal.ttf'),
  });
  if (!loaded && !error)
    return (
      <View style={{ flex: 1, backgroundColor: fallbackTheme.background, justifyContent: 'center' }}>
        <ActivityIndicator color={fallbackTheme.brand} accessibilityLabel="جارٍ التحميل · Loading" />
      </View>
    );
  return (
    <AppProvider fontsReady={loaded}>
      <AdsProvider>
        <Navigator />
      </AdsProvider>
    </AppProvider>
  );
}
export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
  // Remain independent of app context so a provider error can still recover.
  const fallbackTheme = useColorScheme() === 'dark' ? dark : light;
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: fallbackTheme.background,
        padding: 28,
        justifyContent: 'center',
        gap: 20,
      }}
    >
      <Text style={{ fontSize: 25, textAlign: 'center', color: fallbackTheme.text }}>
        تعذّر عرض هذه الصفحة
      </Text>
      <Text style={{ fontSize: 16, textAlign: 'center', color: fallbackTheme.muted }}>
        Something went wrong. Please try opening this page again.
      </Text>
      <Pressable
        onPress={retry}
        accessibilityRole="button"
        style={{ minHeight: 52, padding: 16, backgroundColor: fallbackTheme.brand, borderRadius: 16 }}
      >
        <Text style={{ color: fallbackTheme.onBrand, textAlign: 'center' }}>حاولي مجددًا · Try again</Text>
      </Pressable>
    </View>
  );
}
