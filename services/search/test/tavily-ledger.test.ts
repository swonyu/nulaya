import assert from 'node:assert/strict';
import {test} from 'node:test';
import {TavilyLedger} from '../deploy/tavily-ledger.ts';
import {ACCOUNT, START, id, MemoryStorage, setup} from './tavily-ledger.fixture.ts';

test('an observed expired attempt persists uncertainty across a new ledger instance', async () => {
  const {storage, ledger, advance} = await setup();
  await ledger.reserve(id(1)); advance(30_001);
  assert.equal((await ledger.status()).state, 'uncertainty');
  const reopened = new TavilyLedger(storage, ACCOUNT, {now: () => START});
  assert.equal((await reopened.status()).state, 'uncertainty');
});

test('a stored debit with a missing attempt record fails closed', async () => {
  const {storage, ledger} = await setup();
  await ledger.reserve(id(1));
  delete (storage.value as {pending: Record<string, unknown>}).pending[id(1)];
  assert.equal((await ledger.status()).state, 'unavailable');
});

test('operator closure preserves uncertainty of historical outcome instead of recording provider completion', async () => {
  const {storage, ledger, advance} = await setup();
  await ledger.reserve(id(1)); advance(30_001);
  await ledger.status();
  const snapshot = await ledger.recoveryState();
  await ledger.reconcile({expectedRevision: snapshot.revision, verificationReceipt: 'fixture:reviewed-uncertain-attempt',
    closeAttemptIds: [id(1)], expectedBlocked: snapshot.blocked, clearBlocked: snapshot.blocked,
    expectedCooldownUntil: snapshot.cooldownUntil, clearCooldown: false});
  assert.notEqual((storage.value as {settled: Record<string, {kind?: string}>}).settled[id(1)]?.kind, 'complete');
  assert.equal((await ledger.recoveryState()).used, 1);
});

test('a late authenticated block after operator closure tightens state', async () => {
  const {ledger, advance} = await setup();
  await ledger.reserve(id(1)); advance(30_001); await ledger.status();
  const snapshot = await ledger.recoveryState();
  await ledger.reconcile({expectedRevision: snapshot.revision, verificationReceipt: 'fixture:reviewed-uncertain-attempt',
    closeAttemptIds: [id(1)], expectedBlocked: snapshot.blocked, clearBlocked: snapshot.blocked,
    expectedCooldownUntil: snapshot.cooldownUntil, clearCooldown: false});
  await ledger.settle(id(1), {kind: 'auth-blocked'});
  assert.equal((await ledger.status()).state, 'auth-blocked');
});

test('missing state never initializes itself and corrupt state cannot be replaced', async () => {
  const storage = new MemoryStorage();
  const ledger = new TavilyLedger(storage, ACCOUNT, {now: () => START});
  assert.equal((await ledger.status()).state, 'uninitialized');
  await assert.rejects(ledger.reserve(id(1)), {code: 'uninitialized'});
  assert.equal(storage.value, undefined);
  storage.value = {corrupt: true};
  await assert.rejects(ledger.initialize({allowanceId: 'another_allocation', creditLimit: 8, expiresAt: START + 1000,
    freePlan: true, paygoDisabled: true, verificationReceipt: 'fixture:new-proof'}), {code: 'already-initialized'});
  assert.deepEqual(storage.value, {corrupt: true});
});

test('two independent clients racing the last credit receive one grant', async () => {
  const {storage, ledger} = await setup(1);
  const other = new TavilyLedger(storage, ACCOUNT, {now: () => START});
  const decisions = await Promise.all([ledger.reserve(id(1)), other.reserve(id(2))]);
  assert.equal(decisions.filter(decision => decision.allowed).length, 1);
  assert.equal((await ledger.recoveryState()).used, 1);
});

test('eight pending attempts is an account-wide bound and denied work is not charged', async () => {
  const {ledger} = await setup(20);
  const decisions = await Promise.all(Array.from({length: 10}, (_, index) => ledger.reserve(id(index + 1))));
  assert.equal(decisions.filter(decision => decision.allowed).length, 8);
  assert.equal((await ledger.status()).state, 'busy');
  assert.equal((await ledger.recoveryState()).used, 8);
});

test('lost-grant replay is denied before a second dispatch and cannot debit again', async () => {
  const {ledger} = await setup(); let dispatches = 0;
  for (let index = 0; index < 2; index++) if ((await ledger.reserve(id(1))).allowed) dispatches++;
  assert.equal(dispatches, 1);
  await ledger.settle(id(1), {kind: 'complete'});
  assert.equal((await ledger.reserve(id(1))).allowed, false);
  assert.equal((await ledger.recoveryState()).used, 1);
});

test('a storage commit failure yields no dispatch grant and no debit', async () => {
  const {storage, ledger} = await setup(); const before = structuredClone(storage.value);
  storage.failWrite = true;
  await assert.rejects(ledger.reserve(id(1)), /fixture storage failure/);
  assert.deepEqual(storage.value, before);
  storage.failWrite = false;
  assert.equal((await ledger.reserve(id(1))).allowed, true);
});

test('complete is idempotent, consumes its credit, and permits the next allocated call', async () => {
  const {storage, ledger} = await setup(2);
  await ledger.reserve(id(1)); await ledger.settle(id(1), {kind: 'complete'});
  const before = structuredClone(storage.value);
  await ledger.settle(id(1), {kind: 'complete'});
  assert.deepEqual(storage.value, before);
  assert.equal((await ledger.reserve(id(2))).allowed, true);
  await ledger.settle(id(2), {kind: 'complete'});
  assert.equal((await ledger.status()).state, 'exhausted');
});

test('933-second cooldown survives reconstruction and replay does not extend it', async () => {
  const {storage, ledger, advance} = await setup();
  await ledger.reserve(id(1)); await ledger.settle(id(1), {kind: 'cooldown', retryAfterSeconds: 933});
  const before = await ledger.recoveryState(); advance(1000);
  await ledger.settle(id(1), {kind: 'cooldown', retryAfterSeconds: 933});
  assert.equal((await ledger.recoveryState()).cooldownUntil, before.cooldownUntil);
  assert.equal((await ledger.recoveryState()).revision, before.revision);
  const reopened = new TavilyLedger(storage, ACCOUNT, {now: () => START + 2000});
  assert.equal((await reopened.status()).retryAfterSeconds, 931);
  assert.equal((await reopened.reserve(id(2))).allowed, false);
});

test('multiple fault latches persist and late success cannot clear any of them', async () => {
  const {ledger} = await setup();
  await ledger.reserve(id(1)); await ledger.reserve(id(2));
  await ledger.settle(id(1), {kind: 'auth-blocked'});
  await ledger.settle(id(2), {kind: 'quota-blocked'});
  await ledger.settle(id(1), {kind: 'complete'});
  assert.deepEqual((await ledger.recoveryState()).blocked.sort(), ['auth-blocked', 'quota-blocked']);
  assert.equal((await ledger.reserve(id(3))).allowed, false);
});

test('settlement retry persists a different expired pending attempt', async () => {
  const {storage, ledger, advance} = await setup();
  await ledger.reserve(id(1)); await ledger.settle(id(1), {kind: 'complete'});
  await ledger.reserve(id(2)); advance(30_001);
  await ledger.settle(id(1), {kind: 'complete'});
  assert.equal((await new TavilyLedger(storage, ACCOUNT, {now: () => START}).status()).state, 'uncertainty');
});

test('an expired allocation never renews after clock rollback or restart', async () => {
  const {storage, ledger, advance} = await setup(); advance(86_400_001);
  assert.equal((await ledger.status()).state, 'expired');
  const reopened = new TavilyLedger(storage, ACCOUNT, {now: () => START});
  assert.equal((await reopened.status()).state, 'expired');
  assert.equal((await reopened.reserve(id(1))).allowed, false);
});

test('a changed account cannot read or reconstruct the existing allowance', async () => {
  const {storage, ledger} = await setup(); await ledger.reserve(id(1));
  const other = new TavilyLedger(storage, 'different_account_b', {now: () => START});
  assert.equal((await other.status()).state, 'unavailable');
  await assert.rejects(other.reserve(id(2)), {code: 'unavailable'});
  assert.equal((await ledger.recoveryState()).used, 1);
});

test('stale operator revision and early pending closure both refuse without changing state', async () => {
  const {storage, ledger} = await setup(); const original = await ledger.recoveryState();
  await ledger.reserve(id(1)); const before = structuredClone(storage.value);
  await assert.rejects(ledger.reconcile({expectedRevision: original.revision, verificationReceipt: 'fixture:operator-review',
    closeAttemptIds: [], expectedBlocked: [], clearBlocked: [], expectedCooldownUntil: 0, clearCooldown: false}), {code: 'revision-conflict'});
  assert.deepEqual(storage.value, before);
  const current = await ledger.recoveryState();
  await assert.rejects(ledger.reconcile({expectedRevision: current.revision, verificationReceipt: 'fixture:operator-review',
    closeAttemptIds: [id(1)], expectedBlocked: [], clearBlocked: [], expectedCooldownUntil: 0, clearCooldown: false}), {code: 'invalid-input'});
  assert.deepEqual(storage.value, before);
});

test('operator review cannot clear an unreviewed expired attempt or refund either credit', async () => {
  const {ledger, advance} = await setup(); await ledger.reserve(id(1)); await ledger.reserve(id(2)); advance(30_001);
  const snapshot = await ledger.recoveryState();
  await ledger.reconcile({expectedRevision: snapshot.revision, verificationReceipt: 'fixture:one-attempt-only',
    closeAttemptIds: [id(1)], expectedBlocked: snapshot.blocked, clearBlocked: ['uncertainty'],
    expectedCooldownUntil: snapshot.cooldownUntil, clearCooldown: false});
  assert.equal((await ledger.status()).state, 'uncertainty');
  assert.equal((await ledger.recoveryState()).used, 2);
});

test('operator can clear one reviewed latch without clearing another or restoring credit', async () => {
  const {ledger} = await setup(); await ledger.reserve(id(1));
  await ledger.settle(id(1), {kind: 'auth-blocked'}); await ledger.settle(id(1), {kind: 'quota-blocked'});
  const snapshot = await ledger.recoveryState();
  await ledger.reconcile({expectedRevision: snapshot.revision, verificationReceipt: 'fixture:credential-reviewed',
    closeAttemptIds: [], expectedBlocked: snapshot.blocked, clearBlocked: ['auth-blocked'],
    expectedCooldownUntil: snapshot.cooldownUntil, clearCooldown: false});
  await ledger.settle(id(1), {kind: 'auth-blocked'});
  assert.deepEqual((await ledger.recoveryState()).blocked, ['quota-blocked']);
  assert.equal((await ledger.recoveryState()).used, 1);
});

test('malformed persisted records fail closed and remain untouched', async () => {
  const mutate = [
    (s: any) => {s.extra = {untrusted: 'x'.repeat(150_000)};},
    (s: any) => {s.used = 0;}, (s: any) => {s.revision = 0;},
    (s: any) => {s.pending[id(1)] = -1;}, (s: any) => {s.pending = new Date();},
    (s: any) => {s.settled[id(1)] = [1, 0];}, (s: any) => {s.blocked = ['unknown'];},
    (s: any) => {s.lastObservedAt = Number.NaN;}, (s: any) => {s.windowExpired = 'false';},
  ];
  for (const change of mutate) {
    const {storage, ledger} = await setup(); await ledger.reserve(id(1)); change(storage.value);
    const before = structuredClone(storage.value);
    assert.equal((await ledger.status()).state, 'unavailable');
    await assert.rejects(ledger.reserve(id(2)), {code: 'unavailable'});
    assert.deepEqual(storage.value, before);
  }
});

test('maximum allocated history remains bounded even with every outcome class', async () => {
  const {storage, ledger} = await setup(1000);
  const state = storage.value as any;
  state.used = 1000; state.lifetimeUsed = 1000; state.revision = 1001;
  state.settled = Object.fromEntries(Array.from({length: 1000}, (_, index) => [id(index + 1), [127, 31_536_000]]));
  state.blocked = ['auth-blocked', 'quota-blocked', 'usage-blocked', 'uncertainty'];
  state.cooldownUntil = START + 31_536_000_000;
  assert.ok(Buffer.byteLength(JSON.stringify(state), 'utf8') < 65_000);
  assert.equal((await ledger.status()).state, 'auth-blocked');
  assert.equal((await ledger.recoveryState()).used, 1000);
});

test('initialization validates fixed free-only allowance and rejects extra policy fields', async () => {
  for (const override of [{creditLimit: 1001}, {creditLimit: 0}, {paygoDisabled: false}, {freePlan: false},
    {expiresAt: START + 33 * 86_400_000}, {newAccount: 'other-account'}, {verificationReceipt: ''}]) {
    const storage = new MemoryStorage(); const ledger = new TavilyLedger(storage, ACCOUNT, {now: () => START});
    await assert.rejects(ledger.initialize({allowanceId: 'allocation_20261117', creditLimit: 8, expiresAt: START + 1000,
      freePlan: true, paygoDisabled: true, verificationReceipt: 'fixture:verified', ...override} as any), {code: 'invalid-input'});
    assert.equal(storage.value, undefined);
  }
});

test('rolling account minute limit denies before debit and opens only at the real boundary', async () => {
  const {ledger, advance} = await setup(100);
  for (let index = 1; index <= 60; index++) {assert.equal((await ledger.reserve(id(index))).allowed, true); await ledger.settle(id(index), {kind: 'complete'});}
  assert.deepEqual(await ledger.reserve(id(61)), {allowed: false, reason: 'cooldown', retryAfterSeconds: 60});
  assert.equal((await ledger.status()).state, 'cooldown');
  assert.equal((await ledger.recoveryState()).used, 60);
  advance(59_999);
  assert.deepEqual(await ledger.reserve(id(61)), {allowed: false, reason: 'cooldown', retryAfterSeconds: 1});
  advance(1);
  assert.equal((await ledger.reserve(id(61))).allowed, true);
  assert.equal((await ledger.recoveryState()).used, 61);
});

test('rolling reservation history survives reconstruction and clock rollback', async () => {
  const {ledger, storage} = await setup(100);
  for (let index = 1; index <= 60; index++) {await ledger.reserve(id(index)); await ledger.settle(id(index), {kind: 'complete'});}
  const reopened = new TavilyLedger(storage, ACCOUNT, {now: () => START + 5000});
  assert.deepEqual(await reopened.reserve(id(61)), {allowed: false, reason: 'cooldown', retryAfterSeconds: 55});
  const backwards = new TavilyLedger(storage, ACCOUNT, {now: () => START - 1000});
  assert.deepEqual(await backwards.reserve(id(61)), {allowed: false, reason: 'cooldown', retryAfterSeconds: 60});
  assert.equal((await ledger.recoveryState()).used, 60);
});

test('multiple clients racing the last rolling-minute slot receive one grant', async () => {
  const {ledger, storage} = await setup(100);
  for (let index = 1; index <= 59; index++) {await ledger.reserve(id(index)); await ledger.settle(id(index), {kind: 'complete'});}
  const clients = Array.from({length: 4}, () => new TavilyLedger(storage, ACCOUNT, {now: () => START}));
  const results = await Promise.all(clients.map((client, index) => client.reserve(id(60 + index))));
  assert.equal(results.filter(result => result.allowed).length, 1);
  assert.equal((await ledger.recoveryState()).used, 60);
  assert.equal((await ledger.recoveryState()).recentReservationCount, 60);
});
