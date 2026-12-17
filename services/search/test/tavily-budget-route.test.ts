import assert from 'node:assert/strict';
import {test} from 'node:test';
import {TavilyLedger} from '../deploy/tavily-ledger.ts';
import {authorizeTavilyBudgetRequest, handleTavilyBudgetRequest} from '../deploy/tavily-budget-route.ts';
import {PROVIDER_BUDGET_PATH} from '../src/provider-budget.ts';
import {ACCOUNT, START, id, MemoryStorage, setup} from './tavily-ledger.fixture.ts';

const runtimeToken = 'a'.repeat(64), adminToken = 'b'.repeat(64);
const tokens = {runtimeToken, adminToken};
const origin = 'https://budget.invalid';
function request(body: unknown, token = runtimeToken, overrides: RequestInit = {}) {
  return new Request(origin + PROVIDER_BUDGET_PATH, {method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`}, body: JSON.stringify(body), ...overrides});
}
const initialization = {allowanceId: 'allocation_20261117', creditLimit: 8, expiresAt: START + 86_400_000,
  freePlan: true, paygoDisabled: true, verificationReceipt: 'fixture:verified-account'};

test('only the original dedicated bearer token authorizes the private route', async () => {
  const {ledger, storage} = await setup();
  const headerFixtures: Record<string, string>[] = [{}, {Authorization: 'Bearer ' + 'c'.repeat(64)}, {'x-nulaya-ingress-token': runtimeToken},
    {Authorization: `Bearer ${runtimeToken}, Bearer ${runtimeToken}`}];
  for (const headers of headerFixtures) {
    const before = storage.transactions;
    const response = await handleTavilyBudgetRequest(request({v: 1, op: 'status'}, runtimeToken, {headers}), ledger, tokens);
    assert.equal(response.status, 403); assert.equal(storage.transactions, before);
    assert.equal(response.headers.has('access-control-allow-origin'), false);
  }
  assert.equal(authorizeTavilyBudgetRequest(request({}), tokens), 'runtime');
  assert.equal(authorizeTavilyBudgetRequest(request({}, adminToken), tokens), 'admin');
});

test('identical or malformed credentials fail closed', async () => {
  const {ledger, storage} = await setup(); const before = storage.transactions;
  for (const configuration of [{runtimeToken, adminToken: runtimeToken}, {runtimeToken: ''}, {runtimeToken: 'short'}]) {
    assert.equal((await handleTavilyBudgetRequest(request({v: 1, op: 'status'}), ledger, configuration)).status, 403);
  }
  assert.equal(storage.transactions, before);
});

test('runtime authority cannot initialize, inspect recovery details, or reconcile', async () => {
  const {ledger, storage} = await setup(); const before = structuredClone(storage.value);
  for (const body of [{v: 1, op: 'initialize', initialization}, {v: 1, op: 'recovery-state'},
    {v: 1, op: 'reconcile', reconciliation: {}}, {v: 1, op: 'renew', renewal: {}}]) {
    assert.equal((await handleTavilyBudgetRequest(request(body), ledger, tokens)).status, 403);
    assert.deepEqual(storage.value, before);
  }
});

test('operator initialization is explicit, one time, and cannot be used for provider dispatch', async () => {
  const storage = new MemoryStorage(); const ledger = new TavilyLedger(storage, ACCOUNT, {now: () => START});
  const first = await handleTavilyBudgetRequest(request({v: 1, op: 'initialize', initialization}, adminToken), ledger, tokens);
  assert.deepEqual(await first.json(), {v: 1, initialized: true});
  assert.equal((await handleTavilyBudgetRequest(request({v: 1, op: 'initialize', initialization}, adminToken), ledger, tokens)).status, 409);
  assert.equal((await handleTavilyBudgetRequest(request({v: 1, op: 'reserve', credits: 1, attemptId: id(1)}, adminToken), ledger, tokens)).status, 403);
  assert.equal((await ledger.recoveryState()).used, 0);
});

test('runtime response envelopes match reserve, settlement, and safe status protocol', async () => {
  const {ledger} = await setup();
  const granted = await handleTavilyBudgetRequest(request({v: 1, op: 'reserve', credits: 1, attemptId: id(1)}), ledger, tokens);
  assert.deepEqual(await granted.json(), {v: 1, allowed: true, attemptId: id(1), leaseExpiresAt: START + 30_000});
  const repeated = await handleTavilyBudgetRequest(request({v: 1, op: 'reserve', credits: 1, attemptId: id(1)}), ledger, tokens);
  assert.deepEqual(await repeated.json(), {v: 1, allowed: false, reason: 'already-reserved'});
  const settled = await handleTavilyBudgetRequest(request({v: 1, op: 'settle', attemptId: id(1), outcome: {kind: 'complete'}}), ledger, tokens);
  assert.deepEqual(await settled.json(), {v: 1, settled: true});
  const health = await handleTavilyBudgetRequest(request({v: 1, op: 'status'}), ledger, tokens);
  const payload = await health.json();
  assert.equal(payload.status.state, 'ready'); assert.equal(payload.status.remaining, 7);
  const text = JSON.stringify(payload);
  assert.equal(text.includes(runtimeToken), false); assert.equal(text.includes(adminToken), false);
  assert.equal(text.includes(ACCOUNT), false); assert.equal(text.includes('fixture:verified'), false);
  assert.equal((await ledger.recoveryState()).used, 1);
});

test('caller cannot change account, credit cost, version, or include unrecognized fields', async () => {
  const {ledger, storage} = await setup(); const before = structuredClone(storage.value);
  for (const body of [{v: 2, op: 'status'}, {v: 1, op: 'status', account: 'another_account'},
    {v: 1, op: 'reserve', credits: 0, attemptId: id(1)}, {v: 1, op: 'reserve', credits: 2, attemptId: id(1)},
    {v: 1, op: 'reserve', credits: 1, attemptId: id(1), now: START + 100000},
    {v: 1, op: 'settle', attemptId: id(1), outcome: {kind: 'cooldown', retryAfterSeconds: -1}},
    {v: 1, op: 'settle', attemptId: id(1), outcome: {kind: 'complete', rawError: 'not accepted'}}]) {
    assert.equal((await handleTavilyBudgetRequest(request(body), ledger, tokens)).status, 400);
    assert.deepEqual(storage.value, before);
  }
});

test('unknown path, query suffix, and wrong method do not reach storage', async () => {
  const {ledger, storage} = await setup(); const before = storage.transactions;
  for (const [url, method, status] of [[origin + '/v1/search', 'POST', 404], [origin + PROVIDER_BUDGET_PATH + '?account=x', 'POST', 404],
    [origin + PROVIDER_BUDGET_PATH, 'GET', 405]] as const) {
    const response = await handleTavilyBudgetRequest(new Request(url, {method, headers: {Authorization: `Bearer ${runtimeToken}`}}), ledger, tokens);
    assert.equal(response.status, status);
  }
  assert.equal(storage.transactions, before);
});

test('JSON content type, UTF-8 decoding, and object shape are validated', async () => {
  const {ledger, storage} = await setup(); const before = storage.transactions;
  const cases: Array<[Request, number]> = [
    [request({v: 1, op: 'status'}, runtimeToken, {headers: {Authorization: `Bearer ${runtimeToken}`, 'Content-Type': 'text/plain'}}), 415],
    [request({v: 1, op: 'status'}, runtimeToken, {headers: {Authorization: `Bearer ${runtimeToken}`, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip'}}), 415],
    [request([], runtimeToken), 400], [request(null, runtimeToken), 400],
    [request({}, runtimeToken, {body: '{broken'}), 400],
    [request({}, runtimeToken, {body: new Uint8Array([0xc3, 0x28])}), 400],
  ];
  for (const [input, expected] of cases) assert.equal((await handleTavilyBudgetRequest(input, ledger, tokens)).status, expected);
  assert.equal(storage.transactions, before);
});

test('declared and actually streamed payloads over 2KiB are rejected before storage', async () => {
  const {ledger, storage} = await setup(); const before = storage.transactions;
  const oversized = request({v: 1, op: 'status'}, runtimeToken, {headers: {Authorization: `Bearer ${runtimeToken}`,
    'Content-Type': 'application/json', 'Content-Length': '2049'}});
  assert.equal((await handleTavilyBudgetRequest(oversized, ledger, tokens)).status, 413);
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({start(controller) {controller.enqueue(new Uint8Array(1500)); controller.enqueue(new Uint8Array(1000));},
    cancel() {cancelled = true;}});
  const streamed = request({}, runtimeToken, {body: stream, duplex: 'half'} as RequestInit & {duplex: 'half'});
  assert.equal((await handleTavilyBudgetRequest(streamed, ledger, tokens)).status, 413);
  assert.equal(cancelled, true); assert.equal(storage.transactions, before);
});

test('stalled input reaches a bounded deadline and never reserves credit', async () => {
  const {ledger, storage} = await setup(); const before = storage.transactions; let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({cancel() {cancelled = true;}});
  const input = request({}, runtimeToken, {body: stream, duplex: 'half'} as RequestInit & {duplex: 'half'});
  assert.equal((await handleTavilyBudgetRequest(input, ledger, {...tokens, bodyTimeoutMs: 20})).status, 408);
  assert.equal(cancelled, true); assert.equal(storage.transactions, before);
});

test('storage failures return only safe errors, never an acknowledged reservation', async () => {
  const {ledger, storage} = await setup(); storage.failWrite = true;
  const response = await handleTavilyBudgetRequest(request({v: 1, op: 'reserve', credits: 1, attemptId: id(1)}), ledger, tokens);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {v: 1, error: 'budget-unavailable'});
  storage.failWrite = false; assert.equal((await ledger.recoveryState()).used, 0);
});

test('admin recovery state supports revision-guarded closure without a refund', async () => {
  const {ledger, advance} = await setup(); await ledger.reserve(id(1)); advance(30_001);
  const response = await handleTavilyBudgetRequest(request({v: 1, op: 'recovery-state'}, adminToken), ledger, tokens);
  const snapshot = (await response.json()).recoveryState;
  const reconciliation = {expectedRevision: snapshot.revision, verificationReceipt: 'fixture:account-reviewed', closeAttemptIds: [id(1)],
    expectedBlocked: snapshot.blocked, clearBlocked: ['uncertainty'], expectedCooldownUntil: snapshot.cooldownUntil, clearCooldown: false};
  assert.equal((await handleTavilyBudgetRequest(request({v: 1, op: 'reconcile', reconciliation}, adminToken), ledger, tokens)).status, 200);
  assert.equal((await ledger.status()).state, 'ready'); assert.equal((await ledger.recoveryState()).used, 1);
  assert.equal((await handleTavilyBudgetRequest(request({v: 1, op: 'reconcile', reconciliation}, adminToken), ledger, tokens)).status, 409);
});

test('admin renewal has a strict envelope and rejects replay and overlapping periods', async () => {
  const {ledger, advance} = await setup();
  const next = {expectedRevision: (await ledger.recoveryState()).revision, initialization: {...initialization,
    allowanceId: 'allocation_20261217', expiresAt: START + 2 * 86_400_000, verificationReceipt: 'fixture:verified-next-period'}};
  assert.equal((await handleTavilyBudgetRequest(request({v: 1, op: 'renew', renewal: next}, adminToken), ledger, tokens)).status, 409);
  advance(86_400_000); next.expectedRevision = (await ledger.recoveryState()).revision;
  assert.equal((await handleTavilyBudgetRequest(request({v: 1, op: 'renew', renewal: next, account: 'cannot-change'}, adminToken), ledger, tokens)).status, 400);
  const renewed = await handleTavilyBudgetRequest(request({v: 1, op: 'renew', renewal: next}, adminToken), ledger, tokens);
  assert.deepEqual(await renewed.json(), {v: 1, renewed: true});
  assert.equal((await handleTavilyBudgetRequest(request({v: 1, op: 'renew', renewal: next}, adminToken), ledger, tokens)).status, 409);
});
