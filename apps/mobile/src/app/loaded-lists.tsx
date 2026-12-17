import React from 'react';
import { router } from 'expo-router';
import { useApp } from '../lib/store';
import { Screen, IconButton, Row } from '../components/ui';
import { Popularity } from '../components/popularity';

export default function LoadedListsPage() {
  const {t, rtl} = useApp();
  return (
    <Screen navigation={<Row><IconButton name={rtl ? 'ArrowRight' : 'ArrowLeft'}
      label={t('رجوع', 'Back')} onPress={() => router.canGoBack() ? router.back() : router.replace('/search')} /></Row>}>
      <Popularity cachedOnly />
    </Screen>
  );
}
