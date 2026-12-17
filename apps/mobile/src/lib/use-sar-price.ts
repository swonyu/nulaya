import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { AppState } from 'react-native';
import type { Offer } from './domain';
import { subscribeClock, useClock } from './clock';
import { useApp } from './store';
import { createSarRateCache, type SarRate } from './fx-rates';
import { pricePresentation } from './price-presentation';

const rates = createSarRateCache();
export function useSarPrice(offer: Offer | undefined) {
  const { state } = useApp();
  const now = useClock();
  const currency = offer?.price.currency ?? 'SAR';
  const needsRate = currency !== 'SAR' && offer?.price.amountHalalas != null;
  const [rate, setRate] = useState<SarRate | null>(null);
  const [pending, setPending] = useState(true);
  useFocusEffect(useCallback(() => {
    if (!needsRate) return;
    let active = true, loading = false;
    const refresh = () => {
      if (!active || loading || AppState.currentState === 'background' || AppState.currentState === 'inactive') return;
      loading = true;
      void rates.load(currency).then(value => {
        loading = false;
        if (active) { setRate(value); setPending(false); }
      });
    };
    setPending(true);
    // The clock samples immediately and after resume. The cache enforces
    // success expiry and failure backoff without repeatedly showing a spinner.
    const unsubscribe = subscribeClock(refresh);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [currency, needsRate]));
  return pricePresentation(offer, state.language, rate, pending, now);
}
