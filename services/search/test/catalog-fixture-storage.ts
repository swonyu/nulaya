import type {CatalogStorage} from '../src/merchant-catalog-state.ts';

/** Atomic offline fixture; actual SQLite restart is a separate workerd gate. */
export function catalogFixtureStorage() {
  let data = new Map<string, unknown>();
  let tail: Promise<unknown> = Promise.resolve();
  let failReads = false, failCommit = false;
  const keysRead: string[] = [], keysWritten: string[] = [];
  const storage: CatalogStorage = {transaction(work) {
    const result = tail.then(async () => {
      const next = structuredClone(data), writes: string[] = [];
      const value = await work({get: async key => {keysRead.push(key); if (failReads) throw new Error('fixture read failure'); return structuredClone(next.get(key));},
        put: async (key, item) => {next.set(key, structuredClone(item)); writes.push(key);}});
      if (writes.length && failCommit) {failCommit = false; throw new Error('fixture commit failure');}
      data = next; keysWritten.push(...writes); return value;
    });
    tail = result.catch(() => {}); return result;
  }};
  return {storage, keysRead, keysWritten, snapshot: () => structuredClone(data),
    seed: (key: string, value: unknown) => data.set(key, structuredClone(value)),
    failReads: (value: boolean) => {failReads = value;}, failNextCommit: () => {failCommit = true;}};
}
