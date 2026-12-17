import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

type ClockListener = (now: number) => void;
const listeners = new Set<ClockListener>();
let stopClock: (() => void) | undefined;

function startClock() {
  let interval: ReturnType<typeof setInterval> | undefined;
  const tick = () => {
    const now = Date.now();
    listeners.forEach(notify => notify(now));
  };
  const pause = () => {
    clearInterval(interval);
    interval = undefined;
  };
  const updateTimer = (state: typeof AppState.currentState) => {
    if (state === 'background' || state === 'inactive') pause();
    else interval ??= setInterval(tick, 60_000);
  };
  const subscription = AppState.addEventListener('change', state => {
    updateTimer(state);
    if (state === 'active') tick();
  });
  updateTimer(AppState.currentState);
  return () => {
    subscription.remove();
    pause();
  };
}

/** Sample immediately, then once a minute and on foregrounding while subscribed. */
export function subscribeClock(notify: ClockListener) {
  // Each subscription has its own lifetime, even if callbacks are reused.
  const listener: ClockListener = now => notify(now);
  listeners.add(listener);
  stopClock ??= startClock();
  notify(Date.now());
  return () => {
    if (listeners.delete(listener) && listeners.size === 0) {
      stopClock?.();
      stopClock = undefined;
    }
  };
}

/** Sample on feed arrival as well as periodic ticks, without creating another timer.
 * Validated responses can be newer than the last minute sample. Never clamp time
 * to a merchant timestamp: a real device-clock rollback must remain observable.
 */
export function useRefreshableClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => subscribeClock(setNow), []);
  const refresh = useCallback(() => setNow(Date.now()), []);
  return [now, refresh] as const;
}

export function useClock() {
  return useRefreshableClock()[0];
}
