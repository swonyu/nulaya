import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

type Status = 'active' | 'inactive' | 'background';
type OnCleanup = () => void;
type Sample = (value: number) => void;
const source = readFileSync(new URL('./clock.ts', import.meta.url), 'utf8');
const moduleText = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function clockHarness() {
  let now = 1_000;
  let nextTimer = 0;
  let cleanup: OnCleanup;
  let write: Sample;
  const timers = new Map<number, () => void>();
  const appListeners = new Set<(state: Status) => void>();
  const appState = {
    currentState: 'active' as Status,
    addEventListener(event: string, listener: (state: Status) => void) {
      assert.equal(event, 'change');
      appListeners.add(listener);
      return { remove: () => appListeners.delete(listener) };
    },
  };
  const react = {
    useState(init: () => number) { return [init(), write]; },
    useEffect(effect: () => OnCleanup) { cleanup = effect(); },
    useCallback(callback: () => void) { return callback; },
  };
  const exported: Record<string, unknown> = {};
  runInNewContext(moduleText, {
    exports: exported,
    require(name: string) {
      if (name === 'react') return react;
      assert.equal(name, 'react-native');
      return { AppState: appState };
    },
    Date: { now: () => now },
    setInterval(tick: () => void, delay: number) {
      assert.equal(delay, 60_000);
      timers.set(++nextTimer, tick);
      return nextTimer;
    },
    clearInterval: (id: number) => timers.delete(id),
  });
  return {
    mount() {
      const values: number[] = [];
      write = value => { values.push(value); };
      const initial = (exported.useClock as () => number)();
      return { initial, values, unmount: cleanup };
    },
    mountRefreshable() {
      const values: number[] = [];
      write = value => { values.push(value); };
      const [initial, refresh] = (exported.useRefreshableClock as () => readonly [number, () => void])();
      return { initial, refresh, values, unmount: cleanup };
    },
    advance(time: number) { now = time; },
    counts: () => [timers.size, appListeners.size],
    tick(time: number) {
      now = time;
      timers.forEach(tick => tick());
    },
    state(status: Status, time: number) {
      now = time;
      appState.currentState = status;
      appListeners.forEach(listener => listener(status));
    },
  };
}

test('Saved clock consumers share one cadence, sample on resume and release resources after the last unmount', () => {
  const clock = clockHarness();
  // Saved screen plus ten populated product cards with five time consumers each.
  const consumers = Array.from({ length: 51 }, () => clock.mount());
  assert.deepEqual(clock.counts(), [1, 1]);
  clock.tick(61_000);
  assert.ok(consumers.every(consumer => consumer.values.at(-1) === 61_000));
  const [removed, ...remaining] = consumers;
  removed.unmount();
  assert.deepEqual(clock.counts(), [1, 1]);
  clock.state('background', 62_000);
  assert.deepEqual(clock.counts(), [0, 1]);
  clock.state('active', 500_003);
  assert.ok(remaining.every(consumer => consumer.values.at(-1) === 500_003));
  assert.equal(removed.values.at(-1), 61_000);
  assert.deepEqual(clock.counts(), [1, 1]);
  remaining.forEach(consumer => consumer.unmount());
  assert.deepEqual(clock.counts(), [0, 0]);

  clock.tick(800_010);
  const reopened = clock.mount();
  assert.equal(reopened.initial, 800_010);
  assert.deepEqual(clock.counts(), [1, 1]);
  reopened.unmount();
  assert.deepEqual(clock.counts(), [0, 0]);
});

test('feed arrival samples real time immediately without adding a second timer or masking rollback', () => {
  const clock = clockHarness();
  const view = clock.mountRefreshable();
  const other = clock.mount();
  assert.deepEqual(clock.counts(), [1, 1]);
  clock.advance(6_000);
  view.refresh();
  assert.equal(view.values.at(-1), 6_000);
  assert.equal(other.values.at(-1), 1_000);
  clock.advance(500);
  view.refresh();
  assert.equal(view.values.at(-1), 500);
  assert.deepEqual(clock.counts(), [1, 1]);
  view.unmount(); other.unmount();
  assert.deepEqual(clock.counts(), [0, 0]);
});
