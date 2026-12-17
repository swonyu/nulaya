import React, { lazy, Suspense } from 'react';
import { useIsFocused } from 'expo-router';
import { useAds } from './AdsProvider';

const NativeBanner = lazy(() => import('./NativeBanner'));

class AdBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function DiscoverAd() {
  const focused = useIsFocused();
  const { config, snapshot } = useAds();
  if (!focused || !snapshot.canRenderBanner || !config.unitId) return null;
  return (
    <AdBoundary key={snapshot.revision}>
      <Suspense fallback={null}>
        <NativeBanner unitId={config.unitId} test={config.mode === 'test'} />
      </Suspense>
    </AdBoundary>
  );
}
