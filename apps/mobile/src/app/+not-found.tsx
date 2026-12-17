import React from 'react';
import { router } from 'expo-router';
import { Screen, EmptyState } from '../components/ui';
import { useApp } from '../lib/store';
export default function NotFound() {
  const { t } = useApp();
  return (
    <Screen>
      <EmptyState
        icon="Compass"
        title={t('هذه الصفحة غير موجودة', 'This page is not available')}
        body={t('ارجعي للاكتشاف وابدئي من هناك.', 'Head back to Discover to keep browsing.')}
        action={t('اكتشفي', 'Discover')}
        onPress={() => router.replace('/')}
      />
    </Screen>
  );
}
