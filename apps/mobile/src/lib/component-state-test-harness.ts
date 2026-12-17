import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

export type Element = { type: any; props: Record<string, any>; children: any[] };
export const element = (type: any, props: Record<string, any> | null, ...children: any[]): Element =>
  ({ type, props: props ?? {}, children });
export function elements(tree: any): Element[] {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!tree || typeof tree !== 'object' || !('children' in tree)) return [];
  return [tree, ...tree.children.flatMap(elements)];
}
export function visibleElements(tree: any): Element[] {
  if (Array.isArray(tree)) return tree.flatMap(visibleElements);
  if (!tree || typeof tree !== 'object' || !('children' in tree)) return [];
  if (tree.type === 'Modal' && !tree.props.visible) return [];
  return [tree, ...tree.children.flatMap(visibleElements)];
}
export function compileComponent(relative: string, modules: Record<string, any>) {
  const source = readFileSync(new URL(relative, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React,
  } }).outputText;
  const exports: Record<string, any> = {};
  runInNewContext(compiled, { exports, URL, Date, Intl, AbortController, require: (name: string) => {
    assert.ok(Object.hasOwn(modules, name), 'Unexpected component dependency: ' + name);
    return modules[name];
  } });
  return exports;
}

type Dependencies = readonly unknown[] | undefined;
type LayoutEffect = {
  create: () => void | (() => void);
  dependencies: Dependencies;
  cleanup?: () => void;
};
const sameDependencies = (left: Dependencies, right: Dependencies) =>
  left !== undefined && right !== undefined &&
  left.length === right.length && left.every((value, index) => Object.is(value, right[index]));

/**
 * Synchronous render/handler code with state, memo dependencies and committed layout effects.
 * Passive effects stay stubbed at the platform/network boundary. No native rendering or concurrent scheduling.
 */
export function componentHooks() {
  const slots: any[] = [];
  const layoutEffects = new Map<number, LayoutEffect>();
  const pendingLayoutEffects = new Map<number, LayoutEffect>();
  let cursor = 0, changed = false, stateUpdates = 0, unmounted = false;
  function useState(initial: any) {
    const slot = cursor++;
    if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
    return [slots[slot], (update: any) => {
      if (unmounted) return;
      const value = typeof update === 'function' ? update(slots[slot]) : update;
      if (!Object.is(value, slots[slot])) {
        slots[slot] = value; changed = true; stateUpdates++;
      }
    }];
  }
  function useRef(initial: any) {
    const slot = cursor++;
    if (!(slot in slots)) slots[slot] = { current: initial };
    return slots[slot];
  }
  function memoSlot(compute: () => any, dependencies?: readonly unknown[]) {
    const slot = cursor++;
    if (!(slot in slots) || !sameDependencies(slots[slot].dependencies, dependencies)) {
      slots[slot] = { value: compute(), dependencies: dependencies?.slice() };
    }
    return slots[slot].value;
  }
  function useCallback(callback: any, dependencies?: readonly unknown[]) {
    return memoSlot(() => callback, dependencies);
  }
  function useLayoutEffect(create: LayoutEffect['create'], dependencies?: readonly unknown[]) {
    const slot = cursor++, previous = layoutEffects.get(slot);
    if (!previous || !sameDependencies(previous.dependencies, dependencies)) {
      pendingLayoutEffects.set(slot, { create, dependencies: dependencies?.slice() });
    }
  }
  function flushLayoutEffects() {
    for (const slot of pendingLayoutEffects.keys()) layoutEffects.get(slot)?.cleanup?.();
    for (const [slot, effect] of pendingLayoutEffects) {
      const cleanup = effect.create();
      if (typeof cleanup === 'function') effect.cleanup = cleanup;
      layoutEffects.set(slot, effect);
    }
    pendingLayoutEffects.clear();
  }
  return {
    react: { __esModule: true, default: { createElement: element, Fragment: 'Fragment' },
      useState, useRef, useMemo: memoSlot, useCallback, useLayoutEffect, useEffect: () => { cursor++; } },
    get stateUpdates() { return stateUpdates; },
    render(component: (props: any) => any, props: any = {}) {
      assert.equal(unmounted, false, 'Create a new hook instance after unmounting.');
      let tree: any;
      for (let attempt = 0; attempt < 25; attempt++) {
        cursor = 0; changed = false; pendingLayoutEffects.clear();
        tree = component(props);
        if (changed) continue;
        flushLayoutEffects();
        if (!changed) return tree;
      }
      assert.fail('Component did not settle after render or layout-effect state updates.');
    },
    unmount() {
      unmounted = true;
      for (const effect of layoutEffects.values()) effect.cleanup?.();
      layoutEffects.clear();
      pendingLayoutEffects.clear();
    },
  };
}
