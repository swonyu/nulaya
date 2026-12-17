import test from 'node:test';
import assert from 'node:assert/strict';
import {createMerchantCatalogAdapter} from '../src/merchant-catalog.ts';
import {MerchantCatalogState} from '../src/merchant-catalog-state.ts';
import type {CatalogGate, CatalogRecovery} from '../src/merchant-catalog-state.ts';
import {merchantCatalogProductURL} from '../../../packages/core/index.ts';
import {SearchService} from '../src/search.ts';
import {catalogFixtureStorage} from './catalog-fixture-storage.ts';
const NOW = Date.parse('2026-11-18T04:00:00Z');
const FIRST = '00000000-0000-4000-8000-000000000001', NEXT = '00000000-0000-4000-8000-000000000002';
function deferred<T>() {let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {resolve = yes; reject = no;}); return {promise, resolve, reject};}
function setup(fetchImpl: typeof fetch, decorate?: (gate: MerchantCatalogState) => CatalogGate) {
  const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage), retained: Promise<unknown>[] = [];
  let clock = NOW, calls = 0;
  const adapter = createMerchantCatalogAdapter({merchantId: 'aya', endpoint: 'https://www.aya.app/api/ucp/mcp',
    profileURL: 'https://nulaya-fixture.example/source/nulaya-catalog-profile.json', productURL: merchantCatalogProductURL,
    gate: decorate ? decorate(gate) : gate, now: () => clock, defer: work => {retained.push(work);},
    fetchImpl: (...args) => {calls++; return fetchImpl(...args);}});
  const drain = async () => {let seen = 0; while (seen < retained.length) {const work = retained.slice(seen); seen = retained.length; await Promise.allSettled(work);}};
  return {adapter, gate, fixture, drain, calls: () => calls, clock: (value: number) => {clock = value;}};
}
async function proof(gate: MerchantCatalogState, acknowledgement: CatalogRecovery['acknowledgement'], boundary: number | 'indefinite' = NOW): Promise<CatalogRecovery> {
  const {state, stateSha256} = await gate.status();
  return {recoveryId: `cr_${state.revision}_${NEXT}`, expectedRevision: state.revision, expectedPendingId: state.pending?.id ?? null,
    expectedStateSha256: stateSha256, evidenceSha256: 'e'.repeat(64), acknowledgement, retryNotBefore: boundary};
}

test('confirmed delayed begin after caller abort clears only its own zero-dispatch marker', async () => {
  const began = deferred<void>(), release = deferred<void>();
  const h = setup(async () => {throw new Error('must never dispatch');}, gate => ({
    begin: async (id, now) => {const result = await gate.begin(id, now); began.resolve(); await release.promise; return result;},
    finish: (id, now, restriction) => gate.finish(id, now, restriction), restrict: (id, now, restriction) => gate.restrict(id, now, restriction),
  }));
  const caller = new AbortController(), work = h.adapter.lookup({model: 'MWT5284', signal: caller.signal});
  await began.promise; caller.abort(); assert.equal((await work).status, 'unavailable'); assert.ok((await h.gate.status()).state.pending);
  release.resolve(); await h.drain(); assert.equal(h.calls(), 0); assert.equal((await h.gate.status()).state.pending, null);
});

test('lost begin acknowledgement and a possibly dispatched failure stay fail closed', async () => {
  const unknown = setup(async () => {throw new Error('never called');}, gate => ({
    begin: async (id, now) => {await gate.begin(id, now); throw new Error('lost acknowledgement');},
    finish: (id, now, restriction) => gate.finish(id, now, restriction), restrict: (id, now, restriction) => gate.restrict(id, now, restriction),
  }));
  assert.equal((await unknown.adapter.lookup({model: 'MWT5284'})).status, 'unavailable'); await unknown.drain();
  assert.equal(unknown.calls(), 0); assert.ok((await unknown.gate.status()).state.pending);
  const dispatched = setup(async () => {throw new Error('unknown network outcome');});
  assert.equal((await dispatched.adapter.lookup({model: 'MWT5284'})).status, 'unavailable'); await dispatched.drain();
  assert.equal(dispatched.calls(), 1); assert.ok((await dispatched.gate.status()).state.pending);
});

test('known429,503,401 headers are stored independently when caller cancellation wins the response race', async () => {
  for (const status of [429, 503, 401]) {
    const caller = new AbortController();
    const h = setup(async () => {queueMicrotask(() => caller.abort()); return new Response(null, {status, headers: {'retry-after': '120'}});});
    await h.adapter.lookup({model: 'MWT5284', signal: caller.signal}); await h.drain();
    const {state} = await h.gate.status(); assert.equal(h.calls(), 1); assert.equal(state.pending, null);
    if (status === 401) {assert.equal(state.authenticationRefused, true); assert.equal(state.restriction, null);}
    else {assert.equal(state.restriction?.until, NOW + 120_000); assert.equal(state.restriction?.advertised, true);}
    assert.equal((await h.gate.begin(NEXT, NOW + 1)).allowed, false);
  }
});

test('the existing late-response promise persists known headers without issuing another request', async () => {
  const response = deferred<Response>(), started = deferred<void>(), caller = new AbortController();
  const h = setup(async () => {started.resolve(); return response.promise;});
  const work = h.adapter.lookup({model: 'MWT5284', signal: caller.signal}); await started.promise; caller.abort();
  await work; assert.ok((await h.gate.status()).state.pending);
  response.resolve(new Response(null, {status: 429, headers: {'retry-after': '120'}})); await h.drain();
  const state = (await h.gate.status()).state; assert.equal(h.calls(), 1); assert.equal(state.pending, null);
  assert.equal(state.restriction?.until, NOW + 120_000); assert.equal((await h.gate.begin(NEXT, NOW + 1)).allowed, false);
});

test('a late old restriction survives intervening recovery and cannot clear a newer pending request', async () => {
  const response = deferred<Response>(), started = deferred<void>(), caller = new AbortController();
  const h = setup(async () => {started.resolve(); return response.promise;});
  const work = h.adapter.lookup({model: 'MWT5284', signal: caller.signal}); await started.promise; caller.abort(); await work;
  await h.gate.recover(await proof(h.gate, 'unknown-outcome-reviewed'), NOW);
  assert.equal((await h.gate.begin(NEXT, NOW + 1)).allowed, true);
  h.clock(NOW + 1); response.resolve(new Response(null, {status: 429, headers: {'retry-after': '120'}})); await h.drain();
  const state = (await h.gate.status()).state;
  assert.equal(h.calls(), 1); assert.equal(state.pending?.id, NEXT); assert.equal(state.restriction?.until, NOW + 120_001);
  await h.gate.finish(NEXT, NOW + 2, null);
  assert.equal((await h.gate.begin(FIRST, NOW + 120_000)).allowed, false);
  assert.equal((await h.gate.begin(FIRST, NOW + 120_001)).allowed, true);
});

test('unknown/body-incomplete200 responses remain pending, and failed known-header persistence remains recoverable', async () => {
  const caller = new AbortController(), body = new ReadableStream<Uint8Array>({start(controller) {controller.enqueue(new TextEncoder().encode('{'));}});
  const h = setup(async () => {queueMicrotask(() => caller.abort()); return new Response(body, {headers: {'content-type': 'application/json'}});});
  await h.adapter.lookup({model: 'MWT5284', signal: caller.signal}); await h.drain(); assert.ok((await h.gate.status()).state.pending);
  const failed = setup(async () => {failed.fixture.failNextCommit(); return new Response(null, {status: 429, headers: {'retry-after': '120'}});});
  assert.equal((await failed.adapter.lookup({model: 'MWT5284'})).status, 'unavailable'); await failed.drain();
  const before = await failed.gate.status(); assert.ok(before.state.pending); assert.equal(before.state.restriction, null);
  await failed.gate.recover(await proof(failed.gate, 'unknown-outcome-reviewed', NOW + 120_000), NOW);
  assert.equal((await failed.gate.status()).state.pending, null); assert.equal((await failed.gate.begin(NEXT, NOW + 1)).allowed, false);
});

test('finite waits beyond the public one-year bound keep their actual boundary, including HTTP-date', async () => {
  const longDate = new Date('2070-06-01T00:00:00Z');
  const legacyDate = `${['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][longDate.getUTCDay()]}, 01-Jun-70 00:00:00 GMT`;
  for (const [header, expected] of [['31536001', NOW + 31_536_001_000], [longDate.toUTCString(), longDate.getTime()], [legacyDate, longDate.getTime()]] as const) {
    const h = setup(async () => new Response(null, {status: 429, headers: {'retry-after': header}}));
    const result = await h.adapter.lookup({model: 'MWT5284'}); await h.drain();
    assert.equal(result.status, 'unavailable'); assert.equal('retryAfterSeconds' in result, false);
    assert.equal((await h.gate.status()).state.restriction?.until, expected);
    await h.gate.recover(await proof(h.gate, 'retry-boundary-reviewed'), NOW);
    assert.equal((await h.gate.status()).state.restriction?.until, expected);
    assert.equal((await h.gate.begin(NEXT, expected - 1)).allowed, false); assert.equal((await h.gate.begin(NEXT, expected)).allowed, true);
  }
});

test('valid unrepresentable merchant wait cannot be reset to a finite operator boundary or an auth acknowledgement', async () => {
  const h = setup(async () => new Response(null, {status: 429, headers: {'retry-after': '9'.repeat(100)}}));
  await h.adapter.lookup({model: 'MWT5284'}); await h.drain();
  assert.equal((await h.gate.status()).state.restriction?.until, 'indefinite');
  const auth = await proof(h.gate, 'authentication-refusal-reviewed');
  await assert.rejects(h.gate.recover(auth, NOW), {code: 'invalid-input'});
  await h.gate.recover(await proof(h.gate, 'retry-boundary-reviewed'), NOW);
  assert.equal((await h.gate.status()).state.restriction?.until, 'indefinite');
  assert.equal((await h.gate.begin(NEXT, NOW + 100 * 365 * 86_400_000)).allowed, false);
});

test('auth-refusal recovery has its own acknowledgement and never erases a separate known merchant floor', async () => {
  const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage);
  await gate.begin(FIRST, NOW); await gate.restrict(FIRST, NOW, {kind: 'retry-after', restriction: {until: NOW + 120_000, reason: 'rate-limited', advertised: true}});
  await gate.restrict(NEXT, NOW + 1, {kind: 'authentication-refused'});
  const before = JSON.stringify(await gate.status());
  await assert.rejects(gate.recover(await proof(gate, 'unknown-outcome-reviewed', NOW + 1), NOW + 1), {code: 'invalid-input'});
  assert.equal(JSON.stringify(await gate.status()), before);
  const input = await proof(gate, 'authentication-refusal-reviewed', NOW + 1), receipt = await gate.recover(input, NOW + 1);
  assert.equal(receipt.pendingId, null); assert.equal(receipt.disposition, 'authentication-refusal-reviewed');
  assert.deepEqual(await gate.recover(input, NOW + 2), receipt);
  const state = (await gate.status()).state; assert.equal(state.authenticationRefused, false); assert.equal(state.restriction?.until, NOW + 120_000);
  assert.equal((await gate.begin(NEXT, NOW + 119_999)).allowed, false); assert.equal((await gate.begin(NEXT, NOW + 120_000)).allowed, true);
  await gate.restrict(FIRST, NOW + 120_001, {kind: 'authentication-refused'});
  await gate.recover(await proof(gate, 'unknown-outcome-reviewed', NOW + 120_001), NOW + 120_001);
  assert.equal((await gate.status()).state.authenticationRefused, true, 'Pending recovery cannot clear the independent auth latch.');
});

test('eligible disabled/deadline metadata is partial; generic ineligible and successful zero-match stay ok', async () => {
  const options = {baseUrl: 'https://provider.example.org', policy: {reuseQueries: false, shareSearches: false, maxPage: 2}, request: async () => ({results: []})};
  const disabled = new SearchService(options);
  assert.equal((await disabled.search('AYA MWT5284 abaya', 'en', 1, 'web', {catalog: 'merchant-v1'})).status, 'partial');
  assert.equal((await disabled.search('black abaya', 'en', 1, 'web', {catalog: 'merchant-v1'})).status, 'ok');
  const deadline = new SearchService({...options, catalog: {merchantId: 'aya', lookup: async () => ({status: 'not-attempted', reason: 'deadline'})}});
  assert.equal((await deadline.search('AYA MWT5284 abaya', 'en', 1, 'web', {catalog: 'merchant-v1'})).status, 'partial');
  const empty = new SearchService({...options, catalog: {merchantId: 'aya', lookup: async () => ({status: 'ok', products: [], observedAt: new Date().toISOString()})}});
  assert.equal((await empty.search('AYA MWT5284 abaya', 'en', 1, 'web', {catalog: 'merchant-v1'})).status, 'ok');
});
