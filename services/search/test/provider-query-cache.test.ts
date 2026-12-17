import test from 'node:test';
import assert from 'node:assert/strict';
import {ProviderQueryCache} from '../src/provider-query-cache.ts';

const T0 = Date.parse('2026-11-17T15:43:31.987Z');
const row = (observedAt: string, title = 'Synthetic abaya') => ({
  results: [{title, url: 'https://shop.example.org/item', engines: ['fixture'], observedAt}],
  failedEngines: false, filtered: false,
});

test('identical concurrent actual URLs share work while returned observations remain isolated', async () => {
  let time = T0, loads = 0, release!: () => void;
  const gate = new Promise<void>(resolve => {release = resolve;});
  const cache = new ProviderQueryCache({now: () => time});
  const load = async (observedAt: string) => {loads++; await gate; return row(observedAt);};
  const key = 'https://search.example.org/search?q=abaya&language=ar&pageno=1';
  const first = cache.get(key, load), second = cache.get(key, load), third = cache.get(key, load);
  assert.equal(loads, 1); time += 100; release();
  const [a, b, c] = await Promise.all([first, second, third]);
  assert.equal(a.observedAt, new Date(T0).toISOString());
  assert.equal(a.expiresAt, T0 + 300_000);
  (a.results[0] as {engines: string[]}).engines.push('caller-tampering');
  assert.deepEqual((b.results[0] as {engines: string[]}).engines, ['fixture']);
  assert.deepEqual(b, c);
  assert.equal(loads, 1);
});

test('reused outcomes retain absolute expiry; near-expiry scope reuse cannot renew them', async () => {
  let time = T0, loads = 0;
  const cache = new ProviderQueryCache({now: () => time});
  const load = async (observedAt: string) => {loads++; return row(observedAt);};
  const first = await cache.get('actual-url', load);
  time = T0 + 299_999;
  assert.deepEqual(await cache.get('actual-url', load), first);
  assert.equal(loads, 1);
  time = T0 + 300_001;
  const fresh = await cache.get('actual-url', load);
  assert.equal(loads, 2);
  assert.equal(fresh.observedAt, new Date(time).toISOString());
  assert.notEqual(fresh.observedAt, first.observedAt);
});

for (const variant of ['engine-partial-empty', 'filtered-empty'] as const) {
  test(variant + ' retries immediately and can recover', async () => {
    let loads = 0;
    const cache = new ProviderQueryCache({now: () => T0});
    const load = async (observedAt: string) => {
      loads++;
      return loads === 1
        ? {results: [], failedEngines: variant === 'engine-partial-empty', filtered: variant === 'filtered-empty'}
        : row(observedAt);
    };
    const first = await cache.get('query', load);
    assert.equal(first.results.length, 0);
    const next = await cache.get('query', load);
    assert.equal(loads, 2); assert.equal(next.results.length, 1);
  });
}

for (const variant of ['healthy-empty', 'useful-engine-partial', 'useful-filtered'] as const) {
  test(variant + ' remains cached without changing flags or observation time', async () => {
    let loads = 0, time = T0;
    const cache = new ProviderQueryCache({now: () => time});
    const load = async (observedAt: string) => {
      loads++;
      return { ...row(observedAt), results: variant === 'healthy-empty' ? [] : row(observedAt).results,
        failedEngines: variant === 'useful-engine-partial', filtered: variant === 'useful-filtered' };
    };
    const first = await cache.get('query', load); time += 100;
    const second = await cache.get('query', load);
    assert.equal(loads, 1); assert.deepEqual(second, first);
  });
}

test('rejected provider work is removed from sharing state and is retryable', async () => {
  let loads = 0;
  const cache = new ProviderQueryCache({now: () => T0});
  const load = async (observedAt: string) => {
    loads++;
    if (loads === 1) throw new Error('synthetic invalid provider payload');
    return row(observedAt);
  };
  await assert.rejects(cache.get('query', load), /synthetic invalid provider payload/);
  assert.equal((await cache.get('query', load)).results.length, 1);
  assert.equal(loads, 2);
});

test('mutating a loader-owned object or returned row cannot modify retained data', async () => {
  const value = row(new Date(T0).toISOString());
  const cache = new ProviderQueryCache({now: () => T0});
  const first = await cache.get('query', async () => value);
  value.results[0].title = 'loader mutation';
  (first.results[0] as {title: string}).title = 'caller mutation';
  const second = await cache.get('query', async () => {throw new Error('must not reload');});
  assert.equal((second.results[0] as {title: string}).title, 'Synthetic abaya');
});

test('the entry-count bound evicts old observations without confusing keys', async () => {
  const counts = new Map<string, number>();
  const cache = new ProviderQueryCache({now: () => T0, maxEntries: 2});
  const get = (key: string) => cache.get(key, async observedAt => {
    counts.set(key, (counts.get(key) ?? 0) + 1); return row(observedAt, key);
  });
  await get('A'); await get('B'); await get('C'); await get('A');
  assert.equal(counts.get('A'), 2); assert.equal(counts.get('B'), 1); assert.equal(counts.get('C'), 1);
});

test('the new serialized-byte budget evicts even below the entry-count bound', async () => {
  let loads = 0;
  const cache = new ProviderQueryCache({now: () => T0, maxEntries: 200, maxBytes: 1_000, maxEntryBytes: 1_000});
  const load = async (observedAt: string) => {loads++; return row(observedAt, 'x'.repeat(600));};
  await cache.get('A', load); await cache.get('B', load); await cache.get('A', load);
  assert.equal(loads, 3);
});

test('one oversized normalized result is returned but never retained', async () => {
  let loads = 0;
  const cache = new ProviderQueryCache({now: () => T0, maxBytes: 5_000, maxEntryBytes: 400});
  const load = async (observedAt: string) => {loads++; return row(observedAt, 'x'.repeat(1_000));};
  assert.equal((await cache.get('query', load)).results.length, 1);
  await cache.get('query', load);
  assert.equal(loads, 2);
});

test('pending sharing stays bounded; saturation does not retain unshared work', async () => {
  let release!: () => void, secondLoads = 0;
  const gate = new Promise<void>(resolve => {release = resolve;});
  const cache = new ProviderQueryCache({now: () => T0, maxPending: 1});
  const held = cache.get('held', async observedAt => {await gate; return row(observedAt);});
  const other = async (observedAt: string) => {secondLoads++; return row(observedAt);};
  await cache.get('other', other); await cache.get('other', other);
  assert.equal(secondLoads, 2);
  release(); await held;
  await cache.get('other', other); await cache.get('other', other);
  assert.equal(secondLoads, 3);
});

test('timeout inside the loader prevents a late underlying result warming the cache', async () => {
  let release!: (value: ReturnType<typeof row>) => void;
  const provider = new Promise<ReturnType<typeof row>>(resolve => {release = resolve;});
  const cache = new ProviderQueryCache({now: () => T0});
  const work = cache.get('query', async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([provider, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('synthetic bounded timeout')), 5);
      })]);
    } finally {if (timer) clearTimeout(timer);}
  });
  await assert.rejects(work, /synthetic bounded timeout/);
  release(row(new Date(T0).toISOString(), 'late result'));
  await Promise.resolve();
  const next = await cache.get('query', async observedAt => row(observedAt, 'fresh retry'));
  assert.equal((next.results[0] as {title: string}).title, 'fresh retry');
});

test('late unshared work at saturation cannot overwrite a newer retained observation', async () => {
  let releaseHeld!: () => void, releaseOld!: () => void, time = T0;
  const heldGate = new Promise<void>(resolve => {releaseHeld = resolve;});
  const oldGate = new Promise<void>(resolve => {releaseOld = resolve;});
  const cache = new ProviderQueryCache({now: () => time, maxPending: 1});
  const held = cache.get('held', async observedAt => {await heldGate; return row(observedAt);});
  const old = cache.get('same-query', async observedAt => {await oldGate; return row(observedAt, 'Old unshared');});
  releaseHeld(); await held;
  time = T0 + 1_000;
  const newer = await cache.get('same-query', async observedAt => row(observedAt, 'New retained'));
  releaseOld(); await old;
  const retained = await cache.get('same-query', async () => {throw new Error('Must not reload');});
  assert.deepEqual(retained, newer);
  assert.equal((retained.results[0] as {title: string}).title, 'New retained');
  assert.equal(retained.observedAt, new Date(T0 + 1_000).toISOString());
});

test('provider URL changes remain separate while display labels need no separate key', async () => {
  let loads = 0;
  const cache = new ProviderQueryCache({now: () => T0});
  const load = async (observedAt: string) => {loads++; return row(observedAt);};
  const base = new URL('https://search.example.org/search?q=abaya&language=ar&pageno=1&safesearch=1&categories=general');
  const urls = [base.href];
  for (const [name, value] of [['language','en'],['pageno','2'],['q','linen abaya'],['safesearch','0'],['categories','images']]) {
    const changed = new URL(base); changed.searchParams.set(name, value); urls.push(changed.href);
  }
  const changedBase = new URL(base); changedBase.hostname = 'other.example.org'; urls.push(changedBase.href);
  for (const url of urls) await cache.get(url, load);
  await cache.get(base.href, load);
  assert.equal(loads, urls.length);
});

test('an observation that expires before work finishes is never retained', async () => {
  let time = T0, loads = 0;
  const cache = new ProviderQueryCache({now: () => time});
  const load = async (observedAt: string) => {loads++; time += 300_001; return row(observedAt);};
  await cache.get('query', load); await cache.get('query', load);
  assert.equal(loads, 2);
});
