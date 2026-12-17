import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import type { Product } from '../../../../packages/core/index.ts';
import * as domainModule from '../../../../packages/core/index.ts';
import * as persistenceModule from './persistence.ts';
import * as refreshModule from './product-refresh.ts';
import { initialState, restoreState, type State } from './persistence.ts';
import type { ProductOfferObservation } from './product-refresh.ts';

// The provider seam runs the real store, persistence queue and refresh functions.
// React lifecycle and storage are controlled; no endpoint or native runtime is used.
export function inspectionStore(initial: State = initialState()) {
  type Effect = () => void | (() => void);
  type EffectSlot = { deps: unknown[]; cleanup?: void | (() => void) };
  let cursor = 0, dirty = true;
  let value: any;
  let raw = JSON.stringify(initial);
  const slots: any[] = [];
  const effects: { slot: number; callback: Effect; deps: unknown[] }[] = [];
  const storage = {
    getItem: async () => raw,
    setItem: async (_key: string, next: string) => { raw = next; },
    removeItem: async () => { raw = ''; },
  };
  const changed = (before: unknown[] | undefined, after: unknown[]) =>
    !before || before.length !== after.length || after.some((item, index) => !Object.is(item, before[index]));
  const react = {
    createContext: () => ({ Provider: 'Provider' }),
    createElement(type: unknown, props: any) {
      if (type === 'Provider') value = props.value;
      return null;
    },
    useState(initialValue: any) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = typeof initialValue === 'function' ? initialValue() : initialValue;
      return [slots[slot], (next: any) => {
        const result = typeof next === 'function' ? next(slots[slot]) : next;
        if (!Object.is(result, slots[slot])) { slots[slot] = result; dirty = true; }
      }];
    },
    useRef(initialValue: any) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = { current: initialValue };
      return slots[slot];
    },
    useMemo(callback: () => unknown, deps: unknown[]) {
      const slot = cursor++;
      if (changed(slots[slot]?.deps, deps)) slots[slot] = { value: callback(), deps };
      return slots[slot].value;
    },
    useCallback(callback: unknown, deps: unknown[]) {
      return react.useMemo(() => callback, deps);
    },
    useEffect(callback: Effect, deps: unknown[]) {
      const slot = cursor++;
      if (changed(slots[slot]?.deps, deps)) effects.push({ slot, callback, deps });
    },
  };
  const source = readFileSync(new URL('./store.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const exported: Record<string, unknown> = {};
  const modules: Record<string, unknown> = {
    react: { __esModule: true, default: react, ...react },
    'react-native': { useColorScheme: () => 'light' },
    '@react-native-async-storage/async-storage': { __esModule: true, default: storage },
    './theme': { light: {}, dark: {} },
    './domain': domainModule,
    './persistence': persistenceModule,
    './product-refresh': refreshModule,
  };
  runInNewContext(compiled, {
    exports: exported,
    require: (name: string) => {
      assert.ok(Object.hasOwn(modules, name), 'Unexpected store dependency: ' + name);
      return modules[name];
    },
  });
  const provider = exported.AppProvider as (props: { children: null }) => unknown;
  function render() {
    cursor = 0; dirty = false;
    provider({ children: null });
    for (const effect of effects.splice(0)) {
      const old = slots[effect.slot] as EffectSlot | undefined;
      old?.cleanup?.();
      slots[effect.slot] = { deps: effect.deps, cleanup: effect.callback() };
    }
  }
  async function settle() {
    for (let turn = 0; turn < 20; turn++) {
      if (dirty) render();
      await new Promise<void>(resolve => setImmediate(resolve));
      if (!dirty) return;
    }
    assert.fail('Store did not settle within the fixture bound.');
  }
  return {
    settle,
    get current() { return value; },
    get persisted() { return restoreState(raw); },
    get encoded() { return raw; },
    request() {
      // Backward-compatible invocation lets the unchanged source reproduce the
      // mutation failure before the new capture API is implemented.
      const modern = typeof value.beginProductInspection === 'function';
      const context = modern ? value.beginProductInspection() : { epoch: value.dataEpoch, products: value.state.products };
      const add = value.addProducts;
      let resolve!: (result: { products: Product[]; observations?: readonly ProductOfferObservation[] }) => void;
      const response = new Promise<{ products: Product[]; observations?: readonly ProductOfferObservation[] }>(done => { resolve = done; });
      const completion = response.then(({ products, observations }) => add(products, modern ? context : context.epoch, observations));
      return {
        context,
        async finish(products: Product[], observations?: readonly ProductOfferObservation[]) {
          resolve({ products, observations });
          const accepted = await completion;
          await settle();
          return accepted as Product[] | null;
        },
      };
    },
    dispose() {
      for (const slot of slots) {
        if (slot && typeof slot === 'object' && 'cleanup' in slot) slot.cleanup?.();
      }
    },
  };
}
