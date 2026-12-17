import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {TavilyLedger} from '../deploy/tavily-ledger.ts';
import type {LedgerStorage, LedgerTransaction} from '../deploy/tavily-ledger.ts';
import {handleTavilyBudgetRequest} from '../deploy/tavily-budget-route.ts';
import {TavilyBudgetClient} from '../src/tavily-budget-client.ts';
import {createTavilyProvider} from '../src/tavily.ts';
import {createSearchRuntime} from '../src/provider-runtime.ts';
import type {DurableBudgetDecision, ProviderOutcome} from '../src/provider-budget.ts';

const origin = 'https://budget.example.org';
const runtimeToken = 'a'.repeat(64), adminToken = 'b'.repeat(64);
const account = 'restart_budget_fixture_account';
const apiKey = 'tvly-SYNTHETIC-RESTART-TEST';
const requestURL = () => new URL('https://api.tavily.com/search?q=abaya&language=en&pageno=1&format=json&categories=general&safesearch=1');
const context = {source: 'web' as const, language: 'en' as const, page: 1};

class MemoryStorage implements LedgerStorage {
  data = new Map<string, unknown>();
  tail: Promise<unknown> = Promise.resolve();
  transaction<T>(work: (transaction: LedgerTransaction) => Promise<T>): Promise<T> {
    const run = this.tail.then(async () => {
      const draft = structuredClone(this.data);
      const result = await work({get: async <V>(key: string) => structuredClone(draft.get(key)) as V | undefined,
        put: async (key, value) => { draft.set(key, structuredClone(value)); }});
      this.data = draft; return result;
    });
    this.tail = run.catch(() => {}); return run;
  }
}

async function fixture(limit = 20) {
  const storage = new MemoryStorage();
  let now = Date.now();
  const ledger = new TavilyLedger(storage, account, {now: () => now});
  await ledger.initialize({allowanceId: 'restart_fixture_period', creditLimit: limit, expiresAt: now + 3_600_000,
    freePlan: true, paygoDisabled: true, verificationReceipt: 'synthetic:offline-restart-test'});
  const calls: string[] = [];
  const transport: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const body = await request.clone().json() as {op: string}; calls.push(body.op);
    return handleTavilyBudgetRequest(request, ledger, {runtimeToken, adminToken});
  };
  return {storage, ledger, transport, calls, advance: (ms: number) => {now += ms;}};
}

test('a fresh runtime preserves a real settled provider cooldown through the budget client', async () => {
  const f = await fixture(); let providerCalls = 0;
  const releases: Array<() => void> = [];
  const providerFetch: typeof fetch = async () => {
    providerCalls++;
    await new Promise<void>(resolve => {releases.push(resolve); if (releases.length === 2) releases.splice(0).forEach(done => done());});
    return new Response('Synthetic limit', {status: 429, headers: {'retry-after': '120'}});
  };
  const environment = {SEARCH_PROVIDER: 'tavily', TAVILY_API_KEY: apiKey, TAVILY_BUDGET_ORIGIN: origin, TAVILY_BUDGET_TOKEN: runtimeToken};
  const first = createSearchRuntime(environment, {providerFetch, budgetFetch: f.transport});
  await first.prepare(); const initial = await first.search.search('black abaya', 'en', 1, 'web');
  assert.equal(initial.providerCooldown?.allRequestsLimited, true); assert.equal(providerCalls, 2);
  const before = await f.ledger.recoveryState();
  const restarted = createSearchRuntime(environment, {providerFetch, budgetFetch: f.transport});
  await restarted.prepare(); const reply = await restarted.search.search('black abaya', 'en', 1, 'web');
  assert.equal(reply.status, 'unavailable');
  assert.equal(reply.providerCooldown?.allRequestsLimited, true);
  assert.ok(reply.providerCooldown!.retryAfterSeconds! > 0 && reply.providerCooldown!.retryAfterSeconds! <= 120);
  assert.equal(providerCalls, 2); assert.deepEqual(await f.ledger.recoveryState(), before);
  const health = await restarted.health(); assert.equal(health.providerBudget, 'cooldown');
  assert.equal(f.calls.filter(op => op === 'settle').length, 2);
});

for (const [kind, code] of [['auth-blocked', 'provider-auth-blocked'], ['quota-blocked', 'provider-quota-blocked'],
  ['usage-blocked', 'provider-unexpected-credit-usage'], ['uncertainty', 'provider-budget-unavailable']] as const) {
  test('fresh adapter retains durable ' + kind + ' instead of labelling it depletion or cooldown', async () => {
    const f = await fixture(); const id = randomUUID(); assert.equal((await f.ledger.reserve(id)).allowed, true);
    await f.ledger.settle(id, {kind}); const before = await f.ledger.recoveryState();
    const client = new TavilyBudgetClient({origin, token: runtimeToken, fetchImpl: f.transport});
    let dispatches = 0;
    const provider = createTavilyProvider({apiKey, budget: client.budget(), fetchImpl: async () => {dispatches++; throw new Error('No dispatch expected');}});
    await assert.rejects(provider.request(requestURL(), context), {code});
    assert.equal(dispatches, 0); assert.equal(client.state().status, kind); assert.equal(provider.state().status, code);
    assert.deepEqual(await f.ledger.recoveryState(), before); assert.equal(f.calls.filter(op => op === 'settle').length, 0);
  });
}

test('real account exhaustion and expiry are not converted to provider cooldown', async () => {
  for (const reason of ['exhausted', 'expired'] as const) {
    const f = await fixture(1);
    if (reason === 'exhausted') {const id = randomUUID(); await f.ledger.reserve(id); await f.ledger.settle(id, {kind: 'complete'});}
    else f.advance(3_600_001);
    const client = new TavilyBudgetClient({origin, token: runtimeToken, fetchImpl: f.transport});
    let calls = 0;
    const provider = createTavilyProvider({apiKey, budget: client.budget(), fetchImpl: async () => {calls++; throw new Error('No dispatch expected');}});
    await assert.rejects(provider.request(requestURL(), context), {code: 'provider-budget-exhausted'});
    assert.equal(calls, 0); assert.equal(client.state().status, reason);
    assert.equal((await f.ledger.status()).state, reason);
  }
});

test('pending capacity and replay retain distinct non-dispatch denial reasons', async () => {
  const f = await fixture(); const ids = Array.from({length: 8}, () => randomUUID());
  for (const id of ids) assert.equal((await f.ledger.reserve(id)).allowed, true);
  const client = new TavilyBudgetClient({origin, token: runtimeToken, fetchImpl: f.transport});
  let calls = 0;
  const provider = createTavilyProvider({apiKey, budget: client.budget(), fetchImpl: async () => {calls++; throw new Error('No dispatch expected');}});
  await assert.rejects(provider.request(requestURL(), context), {code: 'provider-budget-busy', retryAfterSeconds: 2});
  assert.equal(client.state().status, 'busy'); assert.equal(calls, 0);
  for (const id of ids) await f.ledger.settle(id, {kind: 'complete'});
  assert.deepEqual(await f.ledger.reserve(ids[0]), {allowed: false, reason: 'already-reserved'});
  assert.equal((await f.ledger.status()).remaining, 12);
});

test('budget client rejects unknown denial reasons and malformed waits before any provider dispatch', async () => {
  for (const decision of [{reason: 'ready', retryAfterSeconds: 2}, {reason: 'unknown'},
    {reason: 'cooldown', retryAfterSeconds: 0}, {reason: 'cooldown', retryAfterSeconds: -1},
    {reason: 'cooldown', retryAfterSeconds: 1.5}, {reason: 'cooldown', retryAfterSeconds: '2'}]) {
    const f = await fixture();
    const transport: typeof fetch = async (input, init) => {
      const op = (JSON.parse(String(init?.body)) as {op: string}).op;
      return op === 'reserve' ? Response.json({v: 1, allowed: false, ...decision}) : f.transport(input, init);
    };
    const client = new TavilyBudgetClient({origin, token: runtimeToken, fetchImpl: transport}); let calls = 0;
    const provider = createTavilyProvider({apiKey, budget: client.budget(), fetchImpl: async () => {calls++; throw new Error('No dispatch expected');}});
    await assert.rejects(provider.request(requestURL(), context), {code: 'provider-budget-unavailable'});
    assert.equal(client.state().status, 'unavailable'); assert.equal(calls, 0);
  }
});

test('unknown and excessive durable cooldown waits never become a shorter public promise', async () => {
  for (const wait of [undefined, 31_536_001]) {
    const f = await fixture();
    const transport: typeof fetch = async (input, init) => {
      const op = (JSON.parse(String(init?.body)) as {op: string}).op;
      return op === 'reserve' ? Response.json({v: 1, allowed: false, reason: 'cooldown', ...(wait ? {retryAfterSeconds: wait} : {})}) : f.transport(input, init);
    };
    const client = new TavilyBudgetClient({origin, token: runtimeToken, fetchImpl: transport}); let calls = 0;
    const provider = createTavilyProvider({apiKey, budget: client.budget(), fetchImpl: async () => {calls++; throw new Error('No dispatch expected');}});
    await assert.rejects(provider.request(requestURL(), context), (error: unknown) => {
      assert.equal((error as {code: string}).code, 'provider-cooldown');
      assert.equal((error as {retryAfterSeconds?: number}).retryAfterSeconds, undefined); return true;
    });
    assert.equal(calls, 0); assert.equal(provider.state().requiresManualReset, true);
  }
});

test('the first reasonless legacy denial remains conservative without a known provider classification', async () => {
  const f = await fixture();
  const transport: typeof fetch = async (input, init) => {
    const op = (JSON.parse(String(init?.body)) as {op: string}).op;
    return op === 'reserve' ? Response.json({v: 1, allowed: false, retryAfterSeconds: 30}) : f.transport(input, init);
  };
  const client = new TavilyBudgetClient({origin, token: runtimeToken, fetchImpl: transport}); let calls = 0;
  const provider = createTavilyProvider({apiKey, budget: client.budget(), fetchImpl: async () => {calls++; throw new Error('No dispatch expected');}});
  await assert.rejects(provider.request(requestURL(), context), {code: 'provider-budget-exhausted'});
  assert.equal(client.state().status, 'denied'); assert.equal(calls, 0);
});

test('a delayed cooldown refusal cannot replace a stronger concurrent authorization latch', async () => {
  let first!: (value: DurableBudgetDecision) => void, second!: (value: DurableBudgetDecision) => void;
  let reservations = 0, dispatches = 0, settlements = 0;
  const provider = createTavilyProvider({apiKey, budget: {kind: 'durable-account-gate',
    reserve: () => new Promise<DurableBudgetDecision>(resolve => {if (++reservations === 1) first = resolve; else second = resolve;}),
    settle: async (_input: {attemptId: string; outcome: ProviderOutcome; signal: AbortSignal}) => {settlements++;}},
    fetchImpl: async () => {dispatches++; throw new Error('No dispatch expected');}});
  const a = provider.request(requestURL(), context).then(() => undefined, error => error);
  const b = provider.request(requestURL(), context).then(() => undefined, error => error);
  first({allowed: false, reason: 'auth-blocked'}); const firstError = await a;
  second({allowed: false, reason: 'cooldown', retryAfterSeconds: 20}); const secondError = await b;
  assert.equal(firstError?.code, 'provider-auth-blocked'); assert.equal(secondError?.code, 'provider-auth-blocked');
  assert.equal(provider.state().status, 'provider-auth-blocked'); assert.equal(dispatches, 0); assert.equal(settlements, 0);
});
