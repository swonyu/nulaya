/**
 * Bounded transient cache for normalized provider observations.
 * The caller must supply normalized, safety/source-filtered rows and put the
 * existing request timeout INSIDE load. Raw provider bodies are never cached.
 */
export type ProviderRows = {
  results: unknown[];
  failedEngines: boolean;
  filtered: boolean;
};
export type Observed<T> = T & { observedAt: string; expiresAt: number };

export class ProviderQueryCache<T extends ProviderRows> {
  private cache = new Map<string, { value: Observed<T>; bytes: number }>();
  private pending = new Map<string, Promise<Observed<T>>>();
  private bytes = 0;
  private now: () => number;
  private maxEntries: number;
  private maxBytes: number;
  private maxEntryBytes: number;
  private maxPending: number;
  private ttlMs: number;

  constructor(options: {
    now?: () => number; maxEntries?: number; maxBytes?: number;
    maxEntryBytes?: number; maxPending?: number; ttlMs?: number;
  } = {}) {
    this.now = options.now ?? Date.now;
    this.maxEntries = options.maxEntries ?? 200;
    // These are NEW explicit serialized-byte limits, not pre-existing limits.
    this.maxBytes = options.maxBytes ?? 8_000_000;
    this.maxEntryBytes = options.maxEntryBytes ?? 2_000_000;
    this.maxPending = options.maxPending ?? 200;
    this.ttlMs = options.ttlMs ?? 300_000;
    for (const value of [this.maxEntries, this.maxBytes, this.maxEntryBytes, this.maxPending, this.ttlMs]) {
      if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid cache limit.');
    }
  }

  private remove(key: string) {
    const previous = this.cache.get(key);
    if (previous) { this.bytes -= previous.bytes; this.cache.delete(key); }
  }

  private remember(key: string, value: Observed<T>) {
    if (value.expiresAt <= this.now()) return;
    // Independently controlled producers may finish out of order. Retaining an
    // older observation must not replace a newer result for the same query.
    if ((this.cache.get(key)?.value.expiresAt ?? 0) > value.expiresAt) return;
    if (!value.results.length && (value.failedEngines || value.filtered)) return;
    const retained = structuredClone(value);
    const bytes = Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(retained));
    if (bytes > this.maxEntryBytes || bytes > this.maxBytes) return;
    this.remove(key);
    while (this.cache.size >= this.maxEntries || this.bytes + bytes > this.maxBytes) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.remove(oldest);
    }
    this.cache.set(key, {value: retained, bytes});
    this.bytes += bytes;
  }

  async get(key: string, load: (observedAt: string) => Promise<T>, options: {
    sharePending?: boolean; deferStore?: (store: () => void) => void;
  } = {}): Promise<Observed<T>> {
    const cached = this.cache.get(key);
    if (cached && cached.value.expiresAt > this.now()) return structuredClone(cached.value);
    if (cached) this.remove(key);
    const sharePending = options.sharePending !== false;
    const pending = sharePending ? this.pending.get(key) : undefined;
    if (pending) return structuredClone(await pending);

    const started = this.now();
    const observedAt = new Date(started).toISOString();
    const expiresAt = started + this.ttlMs;
    // Bound the extra sharing map. At saturation, preserve the old request
    // behavior without retaining the unshared result in this new cache.
    const tracked = !sharePending || this.pending.size < this.maxPending;
    let work: Promise<Observed<T>>;
    work = (async () => {
      const loaded = await load(observedAt);
      const value: Observed<T> = {...loaded, observedAt, expiresAt};
      if (tracked) {
        if (options.deferStore) {
          // The request owner commits only after all its work has settled. The
          // projection it returns must not mutate this retained observation.
          const retained = structuredClone(value);
          options.deferStore(() => this.remember(key, retained));
        } else this.remember(key, value);
      }
      return value;
    })().finally(() => {
      if (this.pending.get(key) === work) this.pending.delete(key);
    });
    if (tracked && sharePending) this.pending.set(key, work);
    return structuredClone(await work);
  }
}
