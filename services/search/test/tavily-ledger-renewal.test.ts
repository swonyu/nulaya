import assert from 'node:assert/strict';
import {test} from 'node:test';
import {TavilyLedger} from '../deploy/tavily-ledger.ts';
import type {LedgerRenewal} from '../deploy/tavily-ledger.ts';
import {ACCOUNT, START, id, setup} from './tavily-ledger.fixture.ts';

const KEY = 'nulaya:tavily-account-ledger:v1';
const FIRST = 'allocation_20261117';
const SECOND = 'allocation_20261217';
const archiveKey = (period = FIRST) => `${KEY}:allocation:${period}`;
const indexKey = (attemptId: string) => `${KEY}:attempt:${attemptId}`;
async function renewal(ledger: TavilyLedger, allowanceId = SECOND, expiresAt = START + 2 * 86_400_000): Promise<LedgerRenewal> {
  return {expectedRevision: (await ledger.recoveryState()).revision, initialization: {allowanceId, creditLimit: 100,
    expiresAt, freePlan: true, paygoDisabled: true, verificationReceipt: `fixture:verified-period-${allowanceId}`}};
}

test('only a non-overlapping explicitly verified next period can renew', async () => {
  const {ledger, storage, advance} = await setup();
  await ledger.reserve(id(1)); await ledger.settle(id(1), {kind: 'complete'});
  const tooSoon = await renewal(ledger), before = structuredClone(storage.records);
  await assert.rejects(ledger.renew(tooSoon), {code: 'period-conflict'});
  assert.deepEqual(storage.records, before);
  advance(86_400_000);
  const next = await renewal(ledger); await ledger.renew(next);
  const state = await ledger.recoveryState();
  assert.equal(state.allowanceId, SECOND); assert.equal(state.used, 0); assert.equal(state.lifetimeUsed, 1);
  const archive = storage.records.get(archiveKey()) as {used: number; lifetimeUsed: number; settled: Record<string, unknown>; account: string};
  assert.equal(archive.used, 1); assert.equal(archive.lifetimeUsed, 1); assert.equal(archive.account, ACCOUNT);
  assert.ok(archive.settled[id(1)]);
  await assert.rejects(ledger.renew(next), {code: 'revision-conflict'});
});

test('concurrent renewal requests produce one immutable archive and one winning allocation', async () => {
  const {ledger, storage, advance} = await setup(); advance(86_400_000);
  const first = await renewal(ledger), second = structuredClone(first);
  second.initialization.allowanceId = 'allocation_alternative'; second.initialization.verificationReceipt = 'fixture:another-proof';
  const other = new TavilyLedger(storage, ACCOUNT, {now: () => START + 86_400_000});
  const outcomes = await Promise.allSettled([ledger.renew(first), other.renew(second)]);
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal([...storage.records.keys()].filter(key => key.includes(':allocation:')).length, 1);
  assert.equal((await ledger.recoveryState()).allowanceId, SECOND);
});

test('previous allowance identifiers and previous evidence receipts cannot allocate again', async () => {
  const {ledger, advance} = await setup(); advance(86_400_000);
  const next = await renewal(ledger);
  await assert.rejects(ledger.renew({...next, initialization: {...next.initialization, allowanceId: FIRST}}), {code: 'period-conflict'});
  await assert.rejects(ledger.renew({...next, initialization: {...next.initialization,
    verificationReceipt: 'fixture:verified-account-allowance'}}), {code: 'period-conflict'});
  await ledger.renew(next); advance(86_400_000);
  const reused = await renewal(ledger, FIRST, START + 3 * 86_400_000);
  await assert.rejects(ledger.renew(reused), {code: 'period-conflict'});
  assert.equal((await ledger.recoveryState()).allowanceId, SECOND);
});

test('renewal rejects an elapsed next window and malformed free-only evidence', async () => {
  const {ledger, advance, storage} = await setup(); advance(86_400_000);
  const next = await renewal(ledger), before = structuredClone(storage.records);
  for (const override of [{expiresAt: START + 86_400_000}, {expiresAt: START + 34 * 86_400_000},
    {paygoDisabled: false}, {freePlan: false}, {creditLimit: 1001}, {verificationReceipt: ''}]) {
    await assert.rejects(ledger.renew({...next, initialization: {...next.initialization, ...override}} as LedgerRenewal), {code: 'invalid-input'});
    assert.deepEqual(storage.records, before);
  }
});

test('pending or unresolved outcomes must be separately reconciled before renewal', async () => {
  const {ledger, advance, storage} = await setup(8, 1000);
  await ledger.reserve(id(1)); advance(1000);
  const next = await renewal(ledger), before = structuredClone(storage.records);
  await assert.rejects(ledger.renew(next), {code: 'period-conflict'});
  assert.deepEqual(storage.records, before);
  await ledger.settle(id(1), {kind: 'uncertainty'});
  await assert.rejects(ledger.renew(await renewal(ledger)), {code: 'period-conflict'});
  assert.equal((await ledger.recoveryState()).used, 1);
});

test('renewal preserves account-wide blocks, cooldown and recent reservation timestamps', async () => {
  const {ledger, advance} = await setup(8, 1000);
  await ledger.reserve(id(1));
  for (const kind of ['auth-blocked', 'quota-blocked', 'usage-blocked'] as const) await ledger.settle(id(1), {kind});
  await ledger.settle(id(1), {kind: 'cooldown', retryAfterSeconds: 933});
  const before = await ledger.recoveryState(); advance(1000);
  await ledger.renew(await renewal(ledger));
  const after = await ledger.recoveryState();
  assert.deepEqual(after.blocked, before.blocked); assert.equal(after.cooldownUntil, before.cooldownUntil);
  assert.equal(after.recentReservationCount, 1); assert.equal(after.used, 0); assert.equal(after.lifetimeUsed, 1);
  assert.equal((await ledger.reserve(id(2))).allowed, false);
});

test('sixty recent calls remain throttled through the allocation boundary with new usage zero', async () => {
  const {ledger, advance} = await setup(100, 60_000); advance(59_000);
  for (let index = 1; index <= 60; index++) {await ledger.reserve(id(index)); await ledger.settle(id(index), {kind: 'complete'});}
  advance(1000); await ledger.renew(await renewal(ledger));
  assert.equal((await ledger.recoveryState()).used, 0);
  assert.equal((await ledger.recoveryState()).lifetimeUsed, 60);
  assert.deepEqual(await ledger.reserve(id(61)), {allowed: false, reason: 'cooldown', retryAfterSeconds: 59});
  advance(59_000);
  assert.equal((await ledger.reserve(id(61))).allowed, true);
  assert.equal((await ledger.recoveryState()).used, 1); assert.equal((await ledger.recoveryState()).lifetimeUsed, 61);
});

test('old attempt IDs cannot dispatch or debit a new allocation', async () => {
  const {ledger, advance, storage} = await setup();
  await ledger.reserve(id(1)); await ledger.settle(id(1), {kind: 'complete'}); advance(86_400_000);
  await ledger.renew(await renewal(ledger)); const archive = structuredClone(storage.records.get(archiveKey()));
  assert.deepEqual(await ledger.reserve(id(1)), {allowed: false, reason: 'already-reserved'});
  assert.equal((await ledger.recoveryState()).used, 0); assert.equal((await ledger.recoveryState()).lifetimeUsed, 1);
  await ledger.settle(id(1), {kind: 'complete'});
  assert.deepEqual(storage.records.get(archiveKey()), archive);
});

test('new late historical faults tighten the account without rewriting history or changing current usage', async () => {
  const {ledger, advance, storage} = await setup();
  await ledger.reserve(id(1)); await ledger.settle(id(1), {kind: 'complete'}); advance(86_400_000);
  await ledger.renew(await renewal(ledger)); const archive = structuredClone(storage.records.get(archiveKey()));
  await ledger.reserve(id(2)); await ledger.settle(id(2), {kind: 'complete'});
  await ledger.settle(id(1), {kind: 'auth-blocked'});
  const after = await ledger.recoveryState();
  assert.deepEqual(after.blocked, ['auth-blocked']); assert.equal(after.used, 1); assert.equal(after.lifetimeUsed, 2);
  assert.deepEqual(storage.records.get(archiveKey()), archive);
  await ledger.settle(id(1), {kind: 'auth-blocked'}); await ledger.settle(id(1), {kind: 'complete'});
  assert.equal((await ledger.recoveryState()).revision, after.revision);
  assert.deepEqual(storage.records.get(archiveKey()), archive);
});

test('a historical cooldown can only tighten account state and never repeats its relative delay', async () => {
  const {ledger, advance} = await setup();
  await ledger.reserve(id(1)); await ledger.settle(id(1), {kind: 'complete'}); advance(86_400_000);
  await ledger.renew(await renewal(ledger)); await ledger.settle(id(1), {kind: 'cooldown', retryAfterSeconds: 933});
  const snapshot = await ledger.recoveryState(); advance(1000);
  await ledger.settle(id(1), {kind: 'cooldown', retryAfterSeconds: 933});
  assert.equal((await ledger.recoveryState()).cooldownUntil, snapshot.cooldownUntil);
  assert.equal((await ledger.recoveryState()).used, 0);
});

test('missing current attempt index refuses renewal instead of allocating a fresh budget', async () => {
  const {ledger, advance, storage} = await setup();
  await ledger.reserve(id(1)); await ledger.settle(id(1), {kind: 'complete'}); advance(86_400_000);
  const next = await renewal(ledger); storage.records.delete(indexKey(id(1)));
  const before = structuredClone(storage.records);
  await assert.rejects(ledger.renew(next), {code: 'unavailable'});
  assert.deepEqual(storage.records, before); assert.equal(storage.records.has(archiveKey()), false);
});

test('missing or corrupt referenced archive/index fails closed without changing the new allowance', async () => {
  const {ledger, advance, storage} = await setup();
  await ledger.reserve(id(1)); await ledger.settle(id(1), {kind: 'complete'}); advance(86_400_000);
  await ledger.renew(await renewal(ledger));
  const original = structuredClone(storage.records);
  for (const mutate of [(records: Map<string, unknown>) => records.delete(archiveKey()),
    (records: Map<string, unknown>) => records.set(archiveKey(), {corrupt: true}),
    (records: Map<string, unknown>) => records.delete(indexKey(id(1))),
    (records: Map<string, unknown>) => records.set(indexKey(id(1)), {version: 1, account: 'foreign_account', allowanceId: FIRST})]) {
    storage.records = structuredClone(original); mutate(storage.records);
    const before = structuredClone(storage.records);
    await assert.rejects(ledger.settle(id(1), {kind: 'quota-blocked'}), {code: 'unavailable'});
    assert.deepEqual(storage.records, before);
  }
  storage.records = structuredClone(original); storage.records.delete(archiveKey());
  assert.equal((await ledger.status()).state, 'unavailable');
  await assert.rejects(ledger.reserve(id(2)), {code: 'unavailable'});
});

test('archive/current atomic write failure leaves the expired allocation intact', async () => {
  const {ledger, advance, storage} = await setup(); advance(86_400_000);
  const next = await renewal(ledger), before = structuredClone(storage.records); storage.failAfterPut = 2;
  await assert.rejects(ledger.renew(next), /fixture failure after a transactional write/);
  assert.deepEqual(storage.records, before); assert.equal(storage.records.has(archiveKey()), false);
  storage.failAfterPut = 0; await ledger.renew(next);
  assert.equal((await ledger.recoveryState()).allowanceId, SECOND);
});

test('reservation state and its cross-period index commit atomically', async () => {
  const {ledger, storage} = await setup(); const before = structuredClone(storage.records); storage.failAfterPut = 2;
  await assert.rejects(ledger.reserve(id(1)), /fixture failure after a transactional write/);
  assert.deepEqual(storage.records, before); assert.equal(storage.records.has(indexKey(id(1))), false);
  storage.failAfterPut = 0; assert.equal((await ledger.reserve(id(1))).allowed, true);
});

test('reconstructed ledger validates the prior-period link and preserves lifetime consumption', async () => {
  const {ledger, advance, storage} = await setup();
  await ledger.reserve(id(1)); await ledger.settle(id(1), {kind: 'complete'}); advance(86_400_000);
  await ledger.renew(await renewal(ledger));
  const reopened = new TavilyLedger(storage, ACCOUNT, {now: () => START + 86_400_000});
  assert.equal((await reopened.status()).state, 'ready');
  assert.equal((await reopened.recoveryState()).lifetimeUsed, 1);
  assert.equal((await reopened.reserve(id(1))).allowed, false);
});
