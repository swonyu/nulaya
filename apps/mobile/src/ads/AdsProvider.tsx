import React, { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import Constants from 'expo-constants';
import { AdsController, type AdsSnapshot } from './controller';
import { adsAdapter, nativeAdsAvailable } from './adapter';
import { readAdsRuntime, type AdsRuntime } from './runtime';

type AdsContextValue = {
  config: AdsRuntime;
  snapshot: AdsSnapshot;
  retry: () => Promise<void>;
  showPrivacyOptions: () => Promise<void>;
};
const Context = createContext<AdsContextValue | null>(null);

export function AdsProvider({ children }: { children: React.ReactNode }) {
  const [config] = useState(() => readAdsRuntime(Constants.expoConfig?.extra?.ads, Platform.OS));
  const [controller] = useState(
    () =>
      new AdsController(adsAdapter, config.enabled && nativeAdsAvailable, {
        foreground: AppState.currentState === 'active',
      }),
  );
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => {
    controller.setForeground(AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', (state) => {
      controller.setForeground(state === 'active');
    });
    void controller.start();
    return () => {
      subscription.remove();
      controller.stop();
    };
  }, [controller]);

  return (
    <Context.Provider
      value={{
        config,
        snapshot,
        retry: controller.retry,
        showPrivacyOptions: controller.showPrivacyOptions,
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function useAds(): AdsContextValue {
  const value = useContext(Context);
  if (!value) throw new Error('Advertising context is unavailable.');
  return value;
}
