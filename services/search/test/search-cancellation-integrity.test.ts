import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {SearchService} from '../src/search.ts';

const BASE = 'https://provider.example.org';
const QUERY = 'black abaya';
const rows = (tag: string) => ({results: [{url: 'https://shop.example.org/black-abaya-' + tag,
  title: 'Black abaya ' + tag, content: 'A black abaya.', engine: 'offline-fixture'}]});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {resolve = yes;});
  return {promise, resolve};
}

test('already cancelled and expired requests dispatch no indexed provider jobs', async () => {
  const cancelled = new AbortController(); cancelled.abort();
  for (const options of [{signal: cancelled.signal}, {deadlineAt: Date.now() - 1}]) {
    let calls = 0;
    const service = new SearchService({baseUrl: BASE, request: async () => {calls++; return rows('unexpected');}});
    const result = await service.search(QUERY, 'en', 1, 'web', options);
    assert.equal(calls, 0);
    assert.equal(result.status, 'unavailable');
    assert.equal(result.results.length, 0);
  }
});

test('cancellation reaches indexed jobs, retains producer lifetime and cannot publish or cache late results', async () => {
  const controller = new AbortController();
  const pending = deferred<ReturnType<typeof rows>>();
  const signals: Array<AbortSignal | undefined> = [];
  let calls = 0, fresh = false;
  const service = new SearchService({baseUrl: BASE, request: async (_url, context) => {
    calls++; signals.push(context?.signal);
    return fresh ? rows('fresh-' + context?.language) : pending.promise;
  }});
  const work = service.search(QUERY, 'en', 1, 'web', {signal: controller.signal});
  let settled = false; void work.then(() => {settled = true;});
  controller.abort();
  await nextTurn();
  const promptlySettled = settled;
  pending.resolve(rows('late'));
  const cancelled = await work;
  fresh = true;
  const recovered = await service.search(QUERY, 'en', 1, 'web');
  assert.equal(promptlySettled, false, 'producer cleanup must retain admission until it settles');
  assert.ok(signals.slice(0, 2).every(signal => signal?.aborted === true));
  assert.equal(cancelled.status, 'unavailable');
  assert.equal(cancelled.results.length, 0);
  assert.equal(calls, 4, 'late cancelled responses cannot enter the normal cache');
  assert.equal(recovered.status, 'ok');
  assert.ok(recovered.results.every(row => row.url.includes('fresh-')));
});

test('independently controlled same-query callers do not share cancellation or publication', async () => {
  const first = new AbortController(), second = new AbortController();
  const firstRows = deferred<ReturnType<typeof rows>>(), secondRows = deferred<ReturnType<typeof rows>>();
  let calls = 0;
  const service = new SearchService({baseUrl: BASE, request: async (_url, context) => {
    calls++;
    return context?.signal === second.signal ? secondRows.promise : firstRows.promise;
  }});
  const a = service.search(QUERY, 'en', 1, 'web', {signal: first.signal});
  const b = service.search(QUERY, 'en', 1, 'web', {signal: second.signal});
  first.abort();
  secondRows.resolve(rows('second'));
  firstRows.resolve(rows('first-late'));
  const [cancelled, kept] = await Promise.all([a, b]);
  assert.equal(calls, 4);
  assert.equal(second.signal.aborted, false);
  assert.equal(cancelled.status, 'unavailable'); assert.equal(cancelled.results.length, 0);
  assert.equal(kept.status, 'ok');
  assert.deepEqual(kept.results.map(row => row.url), ['https://shop.example.org/black-abaya-second']);
  const cached = await service.search(QUERY, 'en', 1, 'web');
  assert.equal(calls, 4, 'the healthy owner can publish after its own settlement');
  assert.deepEqual(cached.results, kept.results);
});

test('an absolute deadline signals indexed jobs and discards their result after settlement', async t => {
  const now = Date.parse('2026-11-19T09:00:00.000Z');
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now});
  const pending = deferred<ReturnType<typeof rows>>();
  const signals: Array<AbortSignal | undefined> = [];
  const service = new SearchService({baseUrl: BASE, request: async (_url, context) => {
    signals.push(context?.signal); return pending.promise;
  }});
  const work = service.search(QUERY, 'en', 1, 'web', {deadlineAt: now + 50});
  let settled = false; void work.then(() => {settled = true;});
  t.mock.timers.tick(51); await nextTurn();
  const promptlySettled = settled;
  pending.resolve(rows('late'));
  const result = await work;
  assert.equal(promptlySettled, false, 'deadline cannot release admission before producer settlement');
  assert.ok(signals.length === 2 && signals.every(signal => signal?.aborted === true));
  assert.equal(result.status, 'unavailable'); assert.equal(result.results.length, 0);
});


test('cooperative indexed cancellation retains admission through producer cleanup and never caches its rows', async () => {
  const controller = new AbortController(), cleanup = deferred<void>();
  const releaseWaiters: Array<() => void> = [];
  let observedAborts = 0, calls = 0, fresh = false;
  const service = new SearchService({baseUrl: BASE, request: async (_url, context) => {
    calls++;
    if (fresh) return rows('fresh-' + context?.language);
    await new Promise<void>(resolve => {
      const abort = () => {observedAborts++; resolve();};
      releaseWaiters.push(resolve);
      if (context?.signal?.aborted) abort();
      else context?.signal?.addEventListener('abort', abort, {once: true});
    });
    await cleanup.promise;
    return rows('settled-cancelled');
  }});
  const work = service.search(QUERY, 'en', 1, 'web', {signal: controller.signal});
  let settled = false; void work.then(() => {settled = true;});
  controller.abort(); await nextTurn();
  const settledBeforeCleanup = settled, abortsBeforeCleanup = observedAborts;
  for (const release of releaseWaiters) release();
  cleanup.resolve();
  const cancelled = await work;
  fresh = true;
  const recovered = await service.search(QUERY, 'en', 1, 'web');
  assert.equal(abortsBeforeCleanup, 2, 'both producers must observe the caller cancellation');
  assert.equal(settledBeforeCleanup, false, 'cleanup/settlement owns admission until complete');
  assert.equal(cancelled.status, 'unavailable'); assert.equal(cancelled.results.length, 0);
  assert.equal(calls, 4);
  assert.equal(recovered.status, 'ok');
  assert.ok(recovered.results.every(row => row.url.includes('fresh-')));
});

test('cancellation also discards a sibling that completed before another indexed job', async () => {
  const controller = new AbortController(), pending = deferred<ReturnType<typeof rows>>();
  let calls = 0, fresh = false;
  const service = new SearchService({baseUrl: BASE, request: async (_url, context) => {
    calls++;
    return fresh ? rows('fresh-' + context?.language) : context?.language === 'ar' ? rows('early') : pending.promise;
  }});
  const work = service.search(QUERY, 'en', 1, 'web', {signal: controller.signal});
  await nextTurn();
  controller.abort(); pending.resolve(rows('late'));
  const result = await work;
  assert.equal(result.status, 'unavailable'); assert.equal(result.results.length, 0);
  fresh = true;
  const recovered = await service.search(QUERY, 'en', 1, 'web');
  assert.equal(calls, 4, 'early rows are private until the whole request settles');
  assert.equal(recovered.status, 'ok');
  assert.ok(recovered.results.every(row => row.url.includes('fresh-')));
});

test('malformed deadlines cannot silently disable request bounds or dispatch work', async () => {
  for (const deadlineAt of [NaN, Infinity, -Infinity, 1.25]) {
    let calls = 0;
    const service = new SearchService({baseUrl: BASE, request: async () => {calls++; return rows('unexpected');}});
    await assert.rejects(service.search(QUERY, 'en', 1, 'web', {deadlineAt}),
      error => error instanceof Error && 'code' in error && error.code === 'invalid-deadline');
    assert.equal(calls, 0);
  }
});


test('healthy controlled queries reuse isolated observations while cancelled readers publish nothing', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2026-11-19T09:00:00Z')});
  let calls = 0;
  const service = new SearchService({baseUrl: BASE, request: async (_url, context) => {
    calls++; return rows('healthy-' + context?.language);
  }});
  const first = await service.search(QUERY, 'en', 1, 'web', {signal: new AbortController().signal});
  const observedAt = first.results[0].observedAt;
  first.results[0].title = 'caller mutation';
  t.mock.timers.tick(1_000);
  const second = await service.search(QUERY, 'en', 1, 'web', {signal: new AbortController().signal});
  assert.equal(calls, 2);
  assert.equal(second.results[0].observedAt, observedAt);
  assert.notEqual(second.results[0].title, 'caller mutation');
  const cancelled = await service.search(QUERY, 'en', 1, 'web', {signal: AbortSignal.abort()});
  assert.equal(calls, 2); assert.equal(cancelled.status, 'unavailable'); assert.equal(cancelled.results.length, 0);
});

test('older independent producers cannot overwrite a newer cached observation', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2026-11-19T09:00:00Z')});
  const older = new AbortController(), newer = new AbortController();
  const oldRows = deferred<ReturnType<typeof rows>>(), newRows = deferred<ReturnType<typeof rows>>();
  let calls = 0;
  const service = new SearchService({baseUrl: BASE, request: async (_url, context) => {
    calls++; return context?.signal === older.signal ? oldRows.promise : newRows.promise;
  }});
  const oldWork = service.search(QUERY, 'en', 1, 'web', {signal: older.signal});
  t.mock.timers.tick(1_000);
  const newWork = service.search(QUERY, 'en', 1, 'web', {signal: newer.signal});
  newRows.resolve(rows('newer')); const kept = await newWork;
  oldRows.resolve(rows('older')); await oldWork;
  const cached = await service.search(QUERY, 'en', 1, 'web');
  assert.equal(calls, 4); assert.deepEqual(cached.results, kept.results);
  assert.ok(cached.results.every(row => row.url.includes('newer')));
});

test('cancellation while catalog remains pending discards and does not cache completed indexed rows', async () => {
  const controller = new AbortController();
  const catalogGate = deferred<{status: 'ok'; products: []; observedAt: string}>();
  let calls = 0, fresh = false;
  const service = new SearchService({baseUrl: BASE,
    catalog: {merchantId: 'aya', lookup: async () => catalogGate.promise},
    request: async (_url, context) => {
      calls++;
      return {results: [{url: 'https://shop.example.org/abaya-mwt5284-' + (fresh ? 'fresh' : 'early') + context?.language,
        title: 'Abaya MWT5284', content: 'Black abaya MWT5284', engine: 'offline-fixture'}]};
    }});
  const work = service.search('AYA MWT5284 abaya', 'en', 1, 'web', {signal: controller.signal, catalog: 'merchant-v1'});
  let settled = false; void work.then(() => {settled = true;});
  await nextTurn(); controller.abort(); await nextTurn();
  assert.equal(settled, false, 'pending catalog retains request ownership');
  catalogGate.resolve({status: 'ok', products: [], observedAt: new Date().toISOString()});
  const cancelled = await work;
  assert.equal(cancelled.status, 'unavailable'); assert.equal(cancelled.results.length, 0);
  assert.equal(cancelled.nextPage, null);
  fresh = true;
  const recovered = await service.search('AYA MWT5284 abaya', 'en', 1, 'web');
  assert.equal(calls, 4); assert.equal(recovered.status, 'ok');
  assert.ok(recovered.results.every(row => row.url.includes('fresh')));
});


test('cancellation after indexed settlement cannot publish a successful final projection', async () => {
  // These two depths reproduce the final await boundary on the pinned Node
  // runtime using ordinary provider rows, without replacing service methods.
  for (const depth of [14, 15]) {
    const controller = new AbortController(); let calls = 0;
    const abortAfterMicrotasks = (remaining: number): void => {
      queueMicrotask(() => remaining ? abortAfterMicrotasks(remaining - 1) : controller.abort());
    };
    const service = new SearchService({baseUrl: BASE, request: async () => {
      calls++; if (calls === 2) abortAfterMicrotasks(depth);
      return rows('settled-before-publication');
    }});
    const response = await service.search(QUERY, 'en', 1, 'web', {signal: controller.signal});
    assert.equal(controller.signal.aborted, true); assert.equal(calls, 2);
    assert.equal(response.status, 'unavailable'); assert.deepEqual(response.results, []);
    assert.equal(response.nextPage, null); assert.deepEqual(response.coverage.queriedLanguages, []);
  }
});
