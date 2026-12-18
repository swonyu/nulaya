import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import type { Offer } from '../../../../packages/core/index.ts';
import { createSarRateCache } from './fx-rates.ts';
import { pricePresentation } from './price-presentation.ts';

const START = Date.parse('2026-11-20T04:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
type Effect = () => void | (() => void);
type AppStatus = 'active' | 'inactive' | 'background';
function compile(path: string) {
  return ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}
const compiled = compile('./use-sar-price.ts');
const compiledClock = compile('./clock.ts');

function offer(currency = 'USD'): Offer {
  return {
    id: 'fx-offer', productId: 'fx-product',
    merchant: { id: 'shop.example.org', name: { ar: 'متجر', en: 'Shop' }, websiteUrl: 'https://shop.example.org/' },
    url: 'https://shop.example.org/item', identity: {}, variant: {},
    price: { amountHalalas: 10000, currency, vat: 'included' },
    shipping: { amountHalalas: null, destination: 'SA' }, availability: 'in-stock',
    observedAt: new Date(START).toISOString(), verification: 'merchant-page',
  };
}

const response = (base: string, rate: number) =>
  new Response(JSON.stringify({ base, quote: 'SAR', rate, date: '2026-11-20' }));

/** Run the real hook and cache; replace framework lifecycle, time and transport only. */
function harness(fetcher: typeof fetch, initial = offer(), status: AppStatus = 'active') {
  let now = START, currentOffer = initial, focused = true, cursor = 0, timerId = 0;
  let nextEffect: Effect | undefined, activeEffect: Effect | undefined, cleanup: void | (() => void);
  let display: ReturnType<typeof pricePresentation>;
  const hooks: unknown[] = [];
  const timers = new Map<number, { callback: () => void; delay: number; next: number }>();
  const listeners = new Set<(state: AppStatus) => void>();
  const pendingStates: boolean[] = [];
  const appState = {
    currentState: status,
    addEventListener(event: string, callback: (state: AppStatus) => void) {
      assert.equal(event, 'change');
      listeners.add(callback);
      return { remove: () => listeners.delete(callback) };
    },
  };
  const cache = createSarRateCache(fetcher, () => now);
  const modules: Record<string, unknown> = {
    react: {
      useState(initialValue: unknown) {
        const slot = cursor++;
        if (!(slot in hooks)) hooks[slot] = initialValue;
        return [hooks[slot], (value: unknown) => {
          hooks[slot] = value;
          if (slot === 1) pendingStates.push(value as boolean);
        }];
      },
      useCallback(callback: Effect, deps: unknown[]) {
        const slot = cursor++;
        const previous = hooks[slot] as { callback: Effect; deps: unknown[] } | undefined;
        if (!previous || deps.some((value, index) => !Object.is(value, previous.deps[index]))) {
          hooks[slot] = { callback, deps };
        }
        return (hooks[slot] as { callback: Effect }).callback;
      },
    },
    'expo-router': { useFocusEffect: (effect: Effect) => { nextEffect = effect; } },
    'react-native': { AppState: appState },
    './store': { useApp: () => ({ state: { language: 'en' } }) },
    './fx-rates': { createSarRateCache: () => cache },
    './price-presentation': { pricePresentation },
  };
  const environment = {
    Date: { now: () => now },
    require: (name: string) => {
      assert.ok(Object.hasOwn(modules, name), 'Unexpected dependency: ' + name);
      return modules[name];
    },
    setInterval(callback: () => void, delay: number) {
      const id = ++timerId;
      timers.set(id, { callback, delay, next: now + delay });
      return id;
    },
    clearInterval: (id: number) => timers.delete(id),
  };
  const clock: Record<string, unknown> = {};
  runInNewContext(compiledClock, { ...environment, exports: clock });
  modules['./clock'] = { ...clock, useClock: () => now };
  const exported: Record<string, unknown> = {};
  runInNewContext(compiled, { ...environment, exports: exported });
  const hook = exported.useSarPrice as (value: Offer) => ReturnType<typeof pricePresentation>;
  const render = () => {
    cursor = 0;
    display = hook(currentOffer);
    if (focused && nextEffect !== activeEffect) {
      cleanup?.();
      activeEffect = nextEffect;
      cleanup = activeEffect?.();
    }
    return display;
  };
  const settle = async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
    return render();
  };
  render();
  return {
    render, settle, pendingStates,
    get display() { return display; },
    get subscriptions() { return { timers: timers.size, listeners: listeners.size }; },
    async advance(milliseconds: number) {
      const until = now + milliseconds;
      for (;;) {
        const next = Math.min(...[...timers.values()].map(timer => timer.next));
        if (next > until) break;
        now = next;
        for (const timer of Array.from(timers.values())) {
          if (timer.next <= now) { timer.next += timer.delay; timer.callback(); }
        }
        await settle();
      }
      now = until;
      return settle();
    },
    async appStatus(next: AppStatus) {
      appState.currentState = next;
      for (const listener of Array.from(listeners)) listener(next);
      return settle();
    },
    async focus(next: boolean) {
      focused = next;
      if (!next) { cleanup?.(); cleanup = undefined; activeEffect = undefined; }
      render();
      return settle();
    },
    async currency(next: string) {
      currentOffer = offer(next);
      render();
      return settle();
    },
    dispose() { focused = false; cleanup?.(); },
  };
}

test('a focused price refreshes after the six-hour cache expires, with no loading flicker', async () => {
  let calls = 0;
  const h = harness((async () => response('USD', ++calls === 1 ? 3.75 : 3.8)) as typeof fetch);
  try {
    await h.settle();
    assert.match(h.display.amountText, /375/);
    await h.advance(6 * HOUR - MINUTE);
    assert.equal(calls, 1, 'Fresh cached references must not cause network requests.');
    await h.advance(MINUTE);
    assert.equal(calls, 2, 'An open focused screen must recheck an expired reference.');
    assert.match(h.display.amountText, /380/);
    assert.equal(h.pendingStates.filter(Boolean).length, 1, 'Cache checks retain the displayed price.');
  } finally { h.dispose(); }
});

test('a focused price recovers from a transient failure when its ten-minute backoff ends', async () => {
  let calls = 0;
  const h = harness((async () => {
    if (++calls === 1) throw new Error('Offline fixture');
    return response('USD', 3.75);
  }) as typeof fetch);
  try {
    await h.settle();
    assert.match(h.display.conversionNote, /unavailable/);
    await h.advance(9 * MINUTE);
    assert.equal(calls, 1);
    await h.advance(MINUTE);
    assert.equal(calls, 2, 'A failed first request must not remain stuck until navigation.');
    assert.match(h.display.amountText, /375/);
  } finally { h.dispose(); }
});

test('background and inactive screens make no requests and refresh immediately on active resume', async () => {
  for (const status of ['background', 'inactive'] as const) {
    let calls = 0;
    const h = harness((async () => { calls++; return response('USD', 3.75); }) as typeof fetch, offer(), status);
    try {
      await h.settle();
      await h.advance(11 * MINUTE);
      assert.equal(calls, 0);
      await h.appStatus('active');
      assert.equal(calls, 1, 'An initially backgrounded focused screen must recover on resume.');
      await h.appStatus(status);
      await h.advance(7 * HOUR);
      assert.equal(calls, 1, 'Expiry must not trigger a background request.');
      await h.appStatus('active');
      assert.equal(calls, 2, 'Resume must recheck expiry without waiting for the next timer.');
    } finally { h.dispose(); }
  }
});

test('blur releases refresh work and ignores late responses; refocus can use the completed cache', async () => {
  let resolve!: (value: Response) => void, calls = 0;
  const h = harness((() => { calls++; return new Promise<Response>(done => { resolve = done; }); }) as typeof fetch);
  try {
    await h.settle();
    await h.focus(false);
    assert.deepEqual(h.subscriptions, { timers: 0, listeners: 0 });
    const before = h.display;
    resolve(response('USD', 3.75));
    await h.settle();
    assert.deepEqual(h.display, before, 'A completed request must not update a blurred price.');
    await h.advance(MINUTE);
    await h.appStatus('active');
    assert.equal(calls, 1);
    await h.focus(true);
    assert.match(h.display.amountText, /375/);
    assert.equal(calls, 1, 'Refocus reuses the shared successful cache.');
  } finally { h.dispose(); }
});

test('a late response for the previous currency cannot replace the current currency', async () => {
  let resolveUsd!: (value: Response) => void;
  const h = harness((async (url: string | URL | Request) => {
    if (String(url).includes('/usd/')) return new Promise<Response>(resolve => { resolveUsd = resolve; });
    return response('EUR', 4);
  }) as typeof fetch);
  try {
    await h.settle();
    await h.currency('EUR');
    assert.match(h.display.amountText, /400/);
    const before = h.display;
    resolveUsd(response('USD', 3.75));
    await h.settle();
    assert.deepEqual(h.display, before);
  } finally { h.dispose(); }
});

test('SAR prices do not start conversion requests or refresh subscriptions', async () => {
  const h = harness((async () => { assert.fail('No FX request is needed for SAR.'); }) as typeof fetch, offer('SAR'));
  try {
    await h.settle();
    await h.advance(7 * HOUR);
    assert.deepEqual(h.subscriptions, { timers: 0, listeners: 0 });
    assert.equal(h.display.conversionNote, '');
  } finally { h.dispose(); }
});
