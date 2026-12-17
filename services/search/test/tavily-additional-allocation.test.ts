import assert from 'node:assert/strict';
import {test} from 'node:test';
import {TavilyLedger} from '../deploy/tavily-ledger.ts';
import {handleTavilyBudgetRequest} from '../deploy/tavily-budget-route.ts';
import {PROVIDER_BUDGET_PATH} from '../src/provider-budget.ts';
import {ACCOUNT, START, id, MemoryStorage, setup} from './tavily-ledger.fixture.ts';

const key = 'nulaya:tavily-account-ledger:v1';
const runtimeToken = 'a'.repeat(64), adminToken = 'b'.repeat(64);
const tokens = {runtimeToken, adminToken};
const additionId = 'production_addition_fixture_1';
const proof = 'fixture:free-quota-reviewed-with-unreflected-debits';
function request(body: unknown, token = adminToken) {
  return new Request('https://budget.invalid' + PROVIDER_BUDGET_PATH, {method: 'POST',
    headers: {'content-type': 'application/json', authorization: `Bearer ${token}`}, body: JSON.stringify(body)});
}
async function input(ledger: TavilyLedger, overrides: Record<string, unknown> = {}) {
  const state = await ledger.recoveryState();
  return {expectedAccount: ACCOUNT, expectedAllowanceId: state.allowanceId, expectedRevision: state.revision,
    expectedCreditLimit: state.creditLimit, allocationId: additionId, additionalCredits: 3,
    freePlan: true as const, paygoDisabled: true as const, verificationReceipt: proof, ...overrides};
}
const call = (ledger: TavilyLedger, allocation: unknown, token = adminToken) => handleTavilyBudgetRequest(
  request({v: 1, op: 'allocate-additional', allocation}, token), ledger, tokens);
const lookup = (ledger: TavilyLedger, allocationId = additionId, token = adminToken) => handleTavilyBudgetRequest(
  request({v: 1, op: 'allocation-receipt', allocationId}, token), ledger, tokens);

test('an explicit admin addition makes exhausted same-period credit usable without refunding either prior debit', async () => {
  const {ledger} = await setup(2);
  for (const n of [1, 2]) {assert.equal((await ledger.reserve(id(n))).allowed, true); await ledger.settle(id(n), {kind: 'complete'});}
  assert.equal((await ledger.status()).state, 'exhausted');
  const response = await call(ledger, await input(ledger));
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.equal(body.allocated, true); assert.equal(body.allocationReceipt.origin.creditLimit, 2);
  assert.equal(body.allocationReceipt.addition.creditLimit, 5);
  const after = await ledger.recoveryState();
  assert.equal(after.used, 2); assert.equal(after.lifetimeUsed, 2); assert.equal(after.creditLimit, 5);
  assert.equal((await ledger.reserve(id(1))).allowed, false);
  assert.equal((await ledger.reserve(id(3))).allowed, true);
  assert.equal((await ledger.recoveryState()).used, 3);
});

test('runtime and unrecognized credentials cannot allocate or inspect an allocation receipt', async () => {
  const {ledger, storage} = await setup(); const allocation = await input(ledger);
  for (const token of [runtimeToken, 'c'.repeat(64), '']) {
    const before = storage.transactions;
    assert.equal((await call(ledger, allocation, token)).status, 403);
    assert.equal((await lookup(ledger, additionId, token)).status, 403);
    assert.equal(storage.transactions, before);
  }
  const before = storage.transactions;
  for (const op of ['allocate-additional', 'allocation-receipt']) {
    const response = await handleTavilyBudgetRequest(request({v: 1, op, allocation, allocationId: additionId}), ledger,
      {runtimeToken: adminToken, adminToken});
    assert.equal(response.status, 403);
  }
  assert.equal(storage.transactions, before);
});

test('addition preserves pending and settled attempts, all restrictions, cooldown, rate history and original verification', async () => {
  const {ledger, storage, advance} = await setup(10);
  for (const n of [1, 2, 3]) await ledger.reserve(id(n));
  await ledger.settle(id(1), {kind: 'complete'});
  await ledger.settle(id(1), {kind: 'auth-blocked'});
  await ledger.settle(id(1), {kind: 'quota-blocked'});
  await ledger.settle(id(2), {kind: 'usage-blocked'});
  await ledger.settle(id(2), {kind: 'cooldown', retryAfterSeconds: 120});
  advance(30_001); await ledger.status();
  const allocation = await input(ledger); const before = structuredClone(storage.records);
  assert.equal((await call(ledger, allocation)).status, 200);
  const prior = before.get(key) as any, after = storage.value as any;
  assert.deepEqual(after, {...prior, creditLimit: prior.creditLimit + 3, revision: prior.revision + 1});
  for (const [name, value] of before) if (name !== key) assert.deepEqual(storage.records.get(name), value);
  assert.deepEqual(new Set(after.blocked), new Set(['auth-blocked', 'quota-blocked', 'usage-blocked', 'uncertainty']));
  assert.equal((await ledger.status()).state, 'auth-blocked');
});

test('stale account, allowance, revision and prior limit are conflicts with no writes', async () => {
  const {ledger, storage} = await setup(8); await ledger.reserve(id(1)); await ledger.settle(id(1), {kind: 'complete'});
  const allocation = await input(ledger);
  for (const change of [{expectedAccount: 'different_account'}, {expectedAllowanceId: 'different_allowance'},
    {expectedRevision: allocation.expectedRevision - 1}, {expectedCreditLimit: 7}]) {
    const before = structuredClone(storage.records);
    assert.equal((await call(ledger, {...allocation, ...change})).status, 409);
    assert.deepEqual(storage.records, before);
  }
});

test('both envelope and allocation shape reject unauthorized fields and malformed values', async () => {
  const {ledger, storage} = await setup(); const allocation = await input(ledger);
  const bad = [{...allocation, additionalCredits: 0}, {...allocation, additionalCredits: -1}, {...allocation, additionalCredits: 1.5},
    {...allocation, additionalCredits: Number.MAX_SAFE_INTEGER}, {...allocation, additionalCredits: 993},
    {...allocation, freePlan: false}, {...allocation, paygoDisabled: false}, {...allocation, allocationId: 'short'},
    {...allocation, allocationId: allocation.expectedAllowanceId}, {...allocation, expiresAt: START + 2 * 86_400_000},
    {...allocation, verificationReceipt: ''}, {...allocation, expectedRevision: 0}, {...allocation, expectedCreditLimit: 0},
    null, [], Object.fromEntries(Object.entries(allocation).filter(([name]) => name !== 'verificationReceipt'))];
  for (const value of bad) {
    const before = structuredClone(storage.records);
    assert.equal((await call(ledger, value)).status, 400);
    assert.deepEqual(storage.records, before);
  }
  for (const body of [{v: 1, op: 'allocate-additional', allocation, extra: true},
    {v: 1, op: 'allocation-receipt', allocationId: additionId, extra: true},
    {v: 1, op: 'allocation-receipt', allocationId: {}}, {v: 1, op: 'allocation-receipt', allocationId: 'short'}]) {
    assert.equal((await handleTavilyBudgetRequest(request(body), ledger, tokens)).status, 400);
  }
});

test('direct allocation rejects inherited, accessor and symbol-bearing inputs before a transaction', async () => {
  const {ledger, storage} = await setup(); const allocation = await input(ledger);
  const inherited = Object.create(allocation);
  const accessor = {...allocation}; Object.defineProperty(accessor, 'additionalCredits', {get: () => 3, enumerable: true});
  const symbol = {...allocation, [Symbol('extra')]: true};
  for (const value of [inherited, accessor, symbol]) {
    const before = storage.transactions;
    await assert.rejects(() => ledger.allocateAdditional(value), {code: 'invalid-input'});
    assert.equal(storage.transactions, before);
  }
});

test('only the existing 1000-credit ceiling is enforced; no permanent acceptance cap is invented', async () => {
  const {ledger} = await setup(78);
  assert.equal((await call(ledger, await input(ledger, {additionalCredits: 922}))).status, 200);
  assert.equal((await ledger.recoveryState()).creditLimit, 1000);
  assert.equal((await call(ledger, await input(ledger, {allocationId: 'production_addition_fixture_2', additionalCredits: 1,
    verificationReceipt: 'fixture:second-proof'}))).status, 400);
});

test('replay of an ID, changed replay or reused proof cannot increase the limit twice', async () => {
  const {ledger, storage} = await setup(); const allocation = await input(ledger);
  const granted = await call(ledger, allocation); assert.equal(granted.status, 200);
  const original = (await granted.json()).allocationReceipt; const before = structuredClone(storage.records);
  assert.equal((await call(ledger, allocation)).status, 409);
  assert.equal((await call(ledger, await input(ledger, {additionalCredits: 4, verificationReceipt: 'fixture:changed-replay'}))).status, 409);
  assert.equal((await call(ledger, await input(ledger, {allocationId: 'production_addition_fixture_2'}))).status, 409);
  assert.deepEqual(storage.records, before);
  const recovered = await lookup(ledger);
  assert.equal(recovered.status, 200); assert.deepEqual((await recovered.json()).allocationReceipt, original);
  assert.deepEqual(storage.records, before);
});

test('initialization proof cannot authorize a new allocation', async () => {
  const {ledger, storage} = await setup(); const before = structuredClone(storage.records);
  assert.equal((await call(ledger, await input(ledger, {verificationReceipt: 'fixture:verified-account-allowance'}))).status, 409);
  assert.deepEqual(storage.records, before);
});

test('receipts retain the original acceptance limit and form immutable links across later additions', async () => {
  const {ledger, storage} = await setup(8);
  const first = (await (await call(ledger, await input(ledger))).json()).allocationReceipt;
  const firstBytes = JSON.stringify(storage.records.get(key + ':addition:' + additionId));
  const second = await call(ledger, await input(ledger, {allocationId: 'production_addition_fixture_2', additionalCredits: 5,
    verificationReceipt: 'fixture:second-proof'}));
  assert.equal(second.status, 200);
  const receipt = (await second.json()).allocationReceipt;
  assert.deepEqual(receipt.origin, first.origin); assert.equal(receipt.origin.creditLimit, 8);
  assert.equal(receipt.addition.previousAllocationId, additionId);
  assert.equal(receipt.addition.previousCreditLimit, 11); assert.equal(receipt.addition.creditLimit, 16);
  assert.equal(JSON.stringify(storage.records.get(key + ':addition:' + additionId)), firstBytes);
});

test('a bound expiry denial latches before clock rollback without an intervening status or recovery call', async () => {
  const {ledger, storage, advance, setNow} = await setup(8, 1000); const allocation = await input(ledger);
  advance(1000); const before = structuredClone(storage.records);
  assert.equal((await call(ledger, allocation)).status, 409);
  const prior = before.get(key) as any, expired = structuredClone(storage.records), state = expired.get(key) as any;
  assert.deepEqual(state, {...prior, windowExpired: true, revision: prior.revision + 1, lastObservedAt: START + 1000});
  assert.equal(expired.size, before.size);
  const rebound = {...allocation, expectedRevision: state.revision};
  assert.equal((await call(ledger, rebound)).status, 409); assert.deepEqual(storage.records, expired);
  setNow(START + 500);
  assert.equal((await call(ledger, rebound)).status, 409); assert.deepEqual(storage.records, expired);
});

test('stale or wrongly bound requests do not write even when their supplied clock is past expiry', async () => {
  const {ledger, storage, advance} = await setup(8, 1000); const allocation = await input(ledger);
  advance(1000); const before = structuredClone(storage.records);
  for (const change of [{expectedAccount: 'different_account'}, {expectedAllowanceId: 'different_allowance'},
    {expectedRevision: allocation.expectedRevision + 1}, {expectedCreditLimit: 7}]) {
    assert.equal((await call(ledger, {...allocation, ...change})).status, 409);
    assert.deepEqual(storage.records, before);
  }
});

test('failed expiry-latch storage writes cannot commit partial state or an allocation', async () => {
  const {ledger, storage, advance, setNow} = await setup(8, 1000); const allocation = await input(ledger);
  advance(1000); const before = structuredClone(storage.records); storage.failAfterPut = 1;
  assert.equal((await call(ledger, allocation)).status, 503); assert.deepEqual(storage.records, before);
  storage.failAfterPut = 0;
  assert.equal((await call(ledger, allocation)).status, 409);
  const latched = structuredClone(storage.records), state = latched.get(key) as any;
  assert.equal(state.windowExpired, true); assert.equal(state.creditLimit, 8); assert.equal(state.used, 0);
  assert.equal(latched.size, before.size);
  setNow(START + 500);
  assert.equal((await call(ledger, {...allocation, expectedRevision: state.revision})).status, 409);
  assert.deepEqual(storage.records, latched);
});

test('concurrent different additions based on one revision have exactly one winner', async () => {
  const {ledger, storage} = await setup(); const allocation = await input(ledger);
  const results = await Promise.all([call(ledger, allocation), call(ledger, {...allocation,
    allocationId: 'production_addition_fixture_2', verificationReceipt: 'fixture:second-proof'})]);
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  assert.equal((await ledger.recoveryState()).creditLimit, 11);
  assert.equal([...storage.records.keys()].filter(name => name.startsWith(key + ':addition:')).length, 1);
});

test('a reservation or settlement winning the transaction invalidates the stale allocation revision', async () => {
  for (const operation of ['reserve', 'settle'] as const) {
    const {ledger, storage} = await setup();
    if (operation === 'settle') await ledger.reserve(id(1));
    const allocation = await input(ledger);
    const first = operation === 'reserve' ? ledger.reserve(id(1)) : ledger.settle(id(1), {kind: 'complete'});
    const [, response] = await Promise.all([first, call(ledger, allocation)]);
    assert.equal(response.status, 409); assert.equal((await ledger.recoveryState()).creditLimit, 8);
    assert.equal([...storage.records.keys()].some(name => name.startsWith(key + ':addition:')), false);
  }
});

test('exceptions after every first-allocation write roll back credit, header, receipt, proof and head together', async () => {
  for (let position = 1; position <= 5; position++) {
    const {ledger, storage} = await setup(); const allocation = await input(ledger); const before = structuredClone(storage.records);
    storage.failAfterPut = position;
    assert.equal((await call(ledger, allocation)).status, 503);
    assert.deepEqual(storage.records, before);
    storage.failAfterPut = 0;
    assert.equal((await lookup(ledger)).status, 404);
    assert.equal((await call(ledger, allocation)).status, 200);
  }
});

test('exceptions after every subsequent-allocation write preserve the first receipt and active total', async () => {
  for (let position = 1; position <= 4; position++) {
    const {ledger, storage} = await setup(); await call(ledger, await input(ledger));
    const allocation = await input(ledger, {allocationId: 'production_addition_fixture_2', verificationReceipt: 'fixture:second-proof'});
    const before = structuredClone(storage.records); storage.failAfterPut = position;
    assert.equal((await call(ledger, allocation)).status, 503); assert.deepEqual(storage.records, before);
    storage.failAfterPut = 0;
    assert.equal((await lookup(ledger, 'production_addition_fixture_2')).status, 404);
  }
});

test('corrupt or incomplete audit links fail closed without changing the active ledger', async () => {
  for (const corrupt of ['origin', 'head', 'receipt', 'proof', 'limit']) {
    const {ledger, storage} = await setup(); await call(ledger, await input(ledger));
    if (corrupt === 'origin') storage.records.delete(key + ':origin:allocation_20261117');
    if (corrupt === 'head') storage.records.delete(key + ':addition-head:allocation_20261117');
    if (corrupt === 'receipt') storage.records.delete(key + ':addition:' + additionId);
    if (corrupt === 'proof') storage.records.delete(key + ':addition-proof:' + proof);
    if (corrupt === 'limit') (storage.value as any).creditLimit++;
    const allocation = await input(ledger, {allocationId: 'production_addition_fixture_2', verificationReceipt: 'fixture:second-proof'});
    const before = structuredClone(storage.records);
    assert.equal((await call(ledger, allocation)).status, 503); assert.deepEqual(storage.records, before);
  }
});

test('receipt lookup stays bounded and read-only even after many additions', async () => {
  const {ledger, storage} = await setup(1);
  for (let n = 1; n <= 40; n++) await ledger.allocateAdditional(await input(ledger,
    {allocationId: 'fixture_addition_' + n, additionalCredits: 1, verificationReceipt: 'fixture:proof-' + n}));
  let reads = 0, writes = 0;
  const observed = new TavilyLedger({transaction: work => storage.transaction(tx => work({
    get: async key => {reads++; return tx.get(key);}, put: async (key, value) => {writes++; return tx.put(key, value);},
  }))}, ACCOUNT, {now: () => START});
  const before = structuredClone(storage.records); const response = await lookup(observed, 'fixture_addition_40');
  assert.equal(response.status, 200); assert.equal(reads, 4); assert.equal(writes, 0);
  assert.ok((await response.text()).length < 4096); assert.deepEqual(storage.records, before);
});

test('an unknown receipt or uninitialized ledger never creates an allowance', async () => {
  const {ledger, storage} = await setup(); const before = structuredClone(storage.records);
  assert.equal((await lookup(ledger, 'fixture_unknown_addition')).status, 404); assert.deepEqual(storage.records, before);
  const empty = new MemoryStorage(); const uninitialized = new TavilyLedger(empty, ACCOUNT, {now: () => START});
  assert.equal((await lookup(uninitialized)).status, 404);
  assert.equal((await call(uninitialized, await input(ledger))).status, 503);
  assert.equal(empty.records.size, 0);
});

test('next-period renewal preserves receipts, original debits, replay restrictions and reconciliation semantics', async () => {
  const {ledger, storage, advance} = await setup(8, 1000);
  await ledger.reserve(id(1)); await ledger.settle(id(1), {kind: 'complete'});
  await call(ledger, await input(ledger)); const receiptBefore = await (await lookup(ledger)).json();
  advance(1000); const beforeRenew = await ledger.recoveryState();
  await ledger.renew({expectedRevision: beforeRenew.revision, initialization: {allowanceId: 'fixture_next_period',
    creditLimit: 8, expiresAt: START + 2000, freePlan: true, paygoDisabled: true, verificationReceipt: 'fixture:actual-next-free-period'}});
  assert.equal((await ledger.recoveryState()).lifetimeUsed, 1);
  assert.equal((await ledger.recoveryState()).used, 0);
  assert.equal((await ledger.reserve(id(1))).allowed, false);
  assert.deepEqual(await (await lookup(ledger)).json(), receiptBefore);
  const before = structuredClone(storage.records);
  assert.equal((await call(ledger, await input(ledger, {verificationReceipt: 'fixture:another-proof'}))).status, 409);
  assert.equal((await call(ledger, await input(ledger, {allocationId: 'fixture_next_period_addition'}))).status, 409);
  assert.deepEqual(storage.records, before);
  const current = await ledger.recoveryState();
  await ledger.reconcile({expectedRevision: current.revision, verificationReceipt: 'fixture:reconciliation-no-refund',
    closeAttemptIds: [], expectedBlocked: [], clearBlocked: [], expectedCooldownUntil: 0, clearCooldown: false});
  assert.equal((await ledger.recoveryState()).creditLimit, 8); assert.equal((await ledger.recoveryState()).lifetimeUsed, 1);
  assert.deepEqual(await (await lookup(ledger)).json(), receiptBefore);
});
