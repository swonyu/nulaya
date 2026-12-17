import test from 'node:test';
import assert from 'node:assert/strict';
import {MerchantCatalogState, CATALOG_STATE_KEY, catalogStateHash} from '../src/merchant-catalog-state.ts';
import type {CatalogRecovery} from '../src/merchant-catalog-state.ts';
import {createMerchantCatalogAdapter} from '../src/merchant-catalog.ts';
import {merchantCatalogProductURL} from '../../../packages/core/index.ts';
import {catalogFixtureStorage} from './catalog-fixture-storage.ts';
import {handleTavilyBudgetRequest} from '../deploy/tavily-budget-route.ts';
import type {TavilyLedger} from '../deploy/tavily-ledger.ts';
const NOW = Date.parse('2026-11-18T03:40:00Z');
const ID = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002';
async function recovery(gate: MerchantCatalogState, retryNotBefore: number | 'indefinite' = NOW + 60_000): Promise<CatalogRecovery> {
  const status = await gate.status();
  assert.ok(status.state.pending);
  return {recoveryId: `cr_${status.state.revision}_${OTHER}`, expectedRevision: status.state.revision,
    expectedPendingId: status.state.pending.id, expectedStateSha256: status.stateSha256, evidenceSha256: 'e'.repeat(64),
    acknowledgement: 'unknown-outcome-reviewed', retryNotBefore};
}
const serialized = (fixture: ReturnType<typeof catalogFixtureStorage>) => JSON.stringify([...fixture.snapshot()]);

test('catalog status is read-only; begin persists only a bounded control record and touches no provider-ledger key', async () => {
  const fixture = catalogFixtureStorage(); fixture.seed('unrelated-provider-ledger', {used: 30, revision: 61, limit: 78});
  const before = fixture.snapshot().get('unrelated-provider-ledger'), gate = new MerchantCatalogState(fixture.storage);
  assert.equal((await gate.status()).state.revision, 0); assert.equal(fixture.keysWritten.length, 0);
  assert.equal((await gate.begin(ID, NOW)).allowed, true);
  const {state, stateSha256} = await gate.status();
  assert.equal(state.revision, 1); assert.equal(state.pending?.id, ID); assert.equal(stateSha256, catalogStateHash(state));
  assert.deepEqual(fixture.snapshot().get('unrelated-provider-ledger'), before);
  assert.ok(fixture.keysRead.every(key => key === CATALOG_STATE_KEY)); assert.ok(fixture.keysWritten.every(key => key === CATALOG_STATE_KEY));
  assert.ok(Buffer.byteLength(JSON.stringify(state)) < 1024);
  assert.equal(JSON.stringify(state).includes('MWT5284'), false);
});

test('concurrent begin is atomic and a fresh state object still blocks unresolved pending after restart', async () => {
  const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage);
  const results = await Promise.all([gate.begin(ID, NOW), gate.begin(OTHER, NOW)]);
  assert.equal(results.filter(result => result.allowed).length, 1);
  const before = serialized(fixture), restarted = new MerchantCatalogState(fixture.storage);
  const result = await restarted.begin(OTHER, NOW + 600_000);
  assert.equal(result.allowed, false); assert.equal(result.state.pending?.id, ID); assert.equal(serialized(fixture), before);
});

test('known finish is exact-ID atomic; wrong finish and failed commit cannot partially clear the pending marker', async () => {
  const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage);
  await gate.begin(ID, NOW); const before = serialized(fixture);
  await assert.rejects(gate.finish(OTHER, NOW, null), {code: 'state-conflict'}); assert.equal(serialized(fixture), before);
  fixture.failNextCommit(); await assert.rejects(gate.finish(ID, NOW, {until: NOW + 120_000, reason: 'rate-limited', advertised: true}));
  assert.equal(serialized(fixture), before);
  const restarted = new MerchantCatalogState(fixture.storage); assert.equal((await restarted.begin(OTHER, NOW + 1)).allowed, false);
  const finished = await gate.finish(ID, NOW, {until: NOW + 120_000, reason: 'rate-limited', advertised: true});
  assert.equal(finished.pending, null); assert.equal(finished.revision, 2);
  assert.equal((await restarted.begin(OTHER, NOW + 119_999)).allowed, false);
  assert.equal((await restarted.begin(OTHER, NOW + 120_000)).allowed, true);
});

test('unavailable/malformed storage and an unsuccessful pre-dispatch commit fail closed', async () => {
  const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage);
  fixture.failReads(true); await assert.rejects(gate.begin(ID, NOW)); fixture.failReads(false);
  fixture.failNextCommit(); await assert.rejects(gate.begin(ID, NOW)); assert.equal(fixture.snapshot().size, 0);
  fixture.seed(CATALOG_STATE_KEY, {v: 1, pending: null});
  const before = serialized(fixture); await assert.rejects(gate.begin(ID, NOW), {code: 'state-unavailable'}); assert.equal(serialized(fixture), before);
});

test('operator recovery requires exact state/revision/pending binding and explicit evidence/unknown acknowledgement', async () => {
  const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage);
  await gate.begin(ID, NOW); const correct = await recovery(gate), before = serialized(fixture);
  const invalid = [
    {...correct, expectedStateSha256: 'a'.repeat(64)}, {...correct, expectedPendingId: OTHER},
    {...correct, expectedRevision: correct.expectedRevision + 1, recoveryId: `cr_${correct.expectedRevision + 1}_${OTHER}`},
    {...correct, evidenceSha256: ''}, {...correct, acknowledgement: 'assumed-success'}, {...correct, retryNotBefore: NOW - 1},
    {...correct, unexpected: 'data'},
  ];
  for (const input of invalid) {await assert.rejects(gate.recover(input as CatalogRecovery, NOW)); assert.equal(serialized(fixture), before);}
  const receipt = await gate.recover(correct, NOW + 1), after = serialized(fixture);
  assert.equal(receipt.fromRevision, 1); assert.equal(receipt.toRevision, 2);
  assert.equal((await gate.status()).state.pending, null);
  assert.equal((await gate.begin(OTHER, NOW + 59_999)).allowed, false);
  assert.deepEqual(await gate.recover(correct, NOW + 2), receipt); assert.equal(serialized(fixture), after);
  await assert.rejects(gate.recover({...correct, evidenceSha256: 'b'.repeat(64)}, NOW + 3), {code: 'state-conflict'});
  assert.equal(serialized(fixture), after);
});

test('recovery commits atomically, never shortens a known wait, and recovery IDs cannot be reused at a new revision', async () => {
  const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage);
  await gate.begin(ID, NOW);
  const initial = (await gate.status()).state;
  fixture.seed(CATALOG_STATE_KEY, {...initial, restriction: {until: NOW + 120_000, reason: 'rate-limited', advertised: true}});
  const input = await recovery(gate, NOW + 10_000), before = serialized(fixture);
  fixture.failNextCommit(); await assert.rejects(gate.recover(input, NOW + 1)); assert.equal(serialized(fixture), before);
  await gate.recover(input, NOW + 1);
  assert.deepEqual((await gate.status()).state.restriction, {until: NOW + 120_000, reason: 'rate-limited', advertised: true});
  assert.equal((await gate.begin(OTHER, NOW + 119_999)).allowed, false);
  assert.equal((await gate.begin(OTHER, NOW + 120_000)).allowed, true);
  const next = await recovery(gate, NOW + 180_000), snapshot = serialized(fixture);
  await assert.rejects(gate.recover({...next, recoveryId: input.recoveryId}, NOW + 120_001), {code: 'invalid-input'});
  assert.equal(serialized(fixture), snapshot);
});

test('indefinite and unknown advertised restrictions remain conservatively blocked in a recreated gate', async () => {
  for (const restriction of [{until: 'indefinite' as const, reason: 'rate-limited' as const, advertised: true},
    {until: NOW + 60_000, reason: 'rate-limited' as const, advertised: false}]) {
    const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage);
    await gate.begin(ID, NOW); await gate.finish(ID, NOW, restriction);
    const restarted = new MerchantCatalogState(fixture.storage), before = serialized(fixture);
    assert.equal((await restarted.begin(OTHER, NOW + 59_999)).allowed, false); assert.equal(serialized(fixture), before);
  }
});

test('real adapter writes429 restriction before returning and another adapter instance makes no new merchant call', async () => {
  const fixture = catalogFixtureStorage(); let calls = 0;
  const make = () => createMerchantCatalogAdapter({merchantId: 'aya', endpoint: 'https://www.aya.app/api/ucp/mcp',
    profileURL: 'https://nulaya-fixture.example/source/nulaya-catalog-profile.json', productURL: merchantCatalogProductURL,
    now: () => NOW, gate: new MerchantCatalogState(fixture.storage), fetchImpl: async () => {calls++; return new Response(null, {status: 429, headers: {'retry-after': '120'}});}});
  assert.deepEqual(await make().lookup({model: 'MWT5284'}), {status: 'unavailable', reason: 'rate-limited', retryAfterSeconds: 120});
  const before = serialized(fixture);
  assert.deepEqual(await make().lookup({model: 'ZX1234'}), {status: 'unavailable', reason: 'rate-limited', retryAfterSeconds: 120});
  assert.equal(calls, 1); assert.equal(serialized(fixture), before);
});

test('adapter settlement write failure preserves unknown pending; restart stays blocked until CAS recovery', async () => {
  const fixture = catalogFixtureStorage(); let calls = 0;
  const make = () => createMerchantCatalogAdapter({merchantId: 'aya', endpoint: 'https://www.aya.app/api/ucp/mcp',
    profileURL: 'https://nulaya-fixture.example/source/nulaya-catalog-profile.json', productURL: merchantCatalogProductURL,
    now: () => NOW, gate: new MerchantCatalogState(fixture.storage), fetchImpl: async () => {
      calls++; fixture.failNextCommit(); return new Response(null, {status: 429, headers: {'retry-after': '120'}});
    }});
  assert.deepEqual(await make().lookup({model: 'MWT5284'}), {status: 'unavailable', reason: 'request-failed'});
  const gate = new MerchantCatalogState(fixture.storage); assert.ok((await gate.status()).state.pending);
  assert.deepEqual(await make().lookup({model: 'MWT5284'}), {status: 'unavailable', reason: 'request-failed'}); assert.equal(calls, 1);
  await gate.recover(await recovery(gate, NOW + 120_000), NOW);
  assert.equal((await gate.status()).state.pending, null); assert.equal((await gate.begin(OTHER, NOW + 119_999)).allowed, false);
});

test('existing private route authorizes only admin catalog operations and preserves old op behavior', async () => {
  let callbacks = 0, ledgerCalls = 0;
  const ledger = new Proxy({}, {get: () => async () => {ledgerCalls++; return {};}}) as TavilyLedger;
  const options = {runtimeToken: 'a'.repeat(64), adminToken: 'b'.repeat(64), catalogAdministration: async () => {
    callbacks++; return new Response('{}', {headers: {'content-type': 'application/json'}});
  }};
  const call = (op: string, token?: string, extra: Record<string, string> = {}, body?: string) => handleTavilyBudgetRequest(new Request('https://nulaya-search.example.org/__nulaya/provider-budget/v1',
    {method: 'POST', headers: {'content-type': 'application/json', ...(token ? {authorization: 'Bearer ' + token} : {}), ...extra}, body: body ?? JSON.stringify({v: 1, op})}), ledger, options);
  for (const op of ['catalog-state', 'catalog-recover']) {
    assert.equal((await call(op)).status, 403); assert.equal((await call(op, options.runtimeToken)).status, 403);
    assert.equal(callbacks, 0); assert.equal(ledgerCalls, 0);
  }
  assert.equal((await call('catalog-state', options.adminToken)).status, 200); assert.equal(callbacks, 1); assert.equal(ledgerCalls, 0);
  assert.equal((await call('unrecognized', options.adminToken)).status, 400); assert.equal(callbacks, 1);
  assert.equal((await call('catalog-state', options.adminToken, {'content-type': 'text/plain'})).status, 415);
  assert.equal((await call('catalog-state', options.adminToken, {}, '{')).status, 400);
  assert.equal((await call('catalog-state', options.adminToken, {}, 'x'.repeat(2049))).status, 413);
  assert.equal(callbacks, 1); assert.equal(ledgerCalls, 0);
  assert.equal((await call('status', options.adminToken)).status, 200); assert.equal(ledgerCalls, 1); assert.equal(callbacks, 1);
  assert.equal((await handleTavilyBudgetRequest(new Request('https://nulaya-search.example.org/__nulaya/provider-budget/v1', {method: 'POST',
    headers: {'content-type': 'application/json', authorization: 'Bearer ' + options.adminToken}, body: JSON.stringify({v: 1, op: 'catalog-state'})}), ledger,
    {...options, catalogAdministration: async () => {throw new Error('fixture failure');}})).status, 503);
});
