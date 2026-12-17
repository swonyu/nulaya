import test from 'node:test';
import assert from 'node:assert/strict';
import {createTavilyProvider, TavilyProviderError} from '../src/tavily.ts';
import type {ProviderOutcome} from '../src/provider-budget.ts';

const context = {source: 'web', language: 'ar', page: 1} as const;
function url() {return new URL('https://api.tavily.com/search?q=abaya&language=ar&pageno=1&format=json&categories=general&safesearch=1');}
const json = () => new Response('{"results":[]}', {headers: {'content-type': 'application/json'}});
const grant = () => ({allowed: true as const, attemptId: crypto.randomUUID(), leaseExpiresAt: Date.now() + 30_000});
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

test('a successful result is not released before durable settlement acknowledges', async () => {
  let finish!: () => void; let settled = false, returned = false;
  const gate = new Promise<void>(resolve => {finish = resolve;});
  const provider = createTavilyProvider({apiKey: 'tvly-OFFLINE-DURABLE-TEST', budget: {kind: 'durable-account-gate', reserve: async () => grant(),
    settle: async input => {assert.deepEqual(input.outcome, {kind: 'complete'}); assert.equal(input.signal.aborted, false); settled = true; await gate;}},
    fetchImpl: async () => json()});
  const pending = provider.request(url(), context).then(value => {returned = true; return value;});
  await flush(); assert.equal(settled, true); assert.equal(returned, false);
  finish(); assert.deepEqual(await pending, {results: []});
});

test('ordinary nine-second provider timeout settles a bounded cooldown using a fresh signal', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.now()});
  let fetches = 0; let outcome: ProviderOutcome | undefined;
  const provider = createTavilyProvider({apiKey: 'tvly-OFFLINE-DURABLE-TEST', budget: {kind: 'durable-account-gate', reserve: async () => grant(),
    settle: async input => {assert.equal(input.signal.aborted, false); outcome = input.outcome;}},
    fetchImpl: async () => {fetches++; return new Promise<Response>(() => {});}});
  const pending = provider.request(url(), context);
  const rejected = assert.rejects(pending, error => error instanceof TavilyProviderError && error.code === 'provider-timeout');
  await flush(); assert.equal(fetches, 1); t.mock.timers.tick(9_000); await rejected;
  assert.deepEqual(outcome, {kind: 'cooldown', retryAfterSeconds: 60});
  assert.equal(provider.state().requiresManualReset, false);
});

test('two hanging settlement attempts are bounded at 1000 ms total and locally block further dispatch without refund', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.now()});
  let reserves = 0, fetches = 0, settlements = 0;
  const provider = createTavilyProvider({apiKey: 'tvly-OFFLINE-DURABLE-TEST', budget: {kind: 'durable-account-gate',
    reserve: async () => {reserves++; return grant();}, settle: async () => {settlements++; return new Promise<void>(() => {});}},
    fetchImpl: async () => {fetches++; return json();}});
  const pending = provider.request(url(), context);
  const rejected = assert.rejects(pending, error => error instanceof TavilyProviderError && error.code === 'provider-budget-unavailable');
  await flush(); assert.equal(settlements, 1); t.mock.timers.tick(500); await flush();
  assert.equal(settlements, 2); t.mock.timers.tick(500); await rejected;
  await assert.rejects(provider.request(url(), context), error => error instanceof TavilyProviderError && error.code === 'provider-budget-unavailable');
  assert.equal(reserves, 1); assert.equal(fetches, 1); assert.equal(settlements, 2); assert.equal(provider.state().requiresManualReset, true);
});

test('settlement replay snapshots exact ID and outcome before an awaited callback can mutate its input', async () => {
  const attempt = grant(); let reserves = 0, fetches = 0;
  const seen: Array<{attemptId: string; outcome: ProviderOutcome}> = [];
  const provider = createTavilyProvider({apiKey: 'tvly-OFFLINE-DURABLE-TEST', budget: {kind: 'durable-account-gate',
    reserve: async () => {reserves++; return attempt;}, settle: async input => {
      seen.push({attemptId: input.attemptId, outcome: structuredClone(input.outcome)});
      if (seen.length === 1) {
        Object.assign(input.outcome, {kind: 'auth-blocked', retryAfterSeconds: 999});
        await flush(); throw new Error('synthetic lost acknowledgement');
      }
    }}, fetchImpl: async () => {fetches++; throw new Error('synthetic transport timeout');}});
  await assert.rejects(provider.request(url(), context), error => error instanceof TavilyProviderError && error.code === 'provider-http-error');
  assert.deepEqual(seen, [0, 1].map(() => ({attemptId: attempt.attemptId, outcome: {kind: 'cooldown', retryAfterSeconds: 60}})));
  assert.equal(reserves, 1); assert.equal(fetches, 1); assert.equal(provider.state().requiresManualReset, false);
});

test('invalid durable grant cannot dispatch and an already-aborted reservation cannot leak a rejection', async () => {
  let fetches = 0;
  const malformed = createTavilyProvider({apiKey: 'tvly-OFFLINE-DURABLE-TEST', budget: {kind: 'durable-account-gate',
    reserve: async () => ({allowed: true, attemptId: 'bad', leaseExpiresAt: Date.now() + 30_000}), settle: async () => {}},
    fetchImpl: async () => {fetches++; return json();}});
  await assert.rejects(malformed.request(url(), context), error => error instanceof TavilyProviderError && error.code === 'provider-budget-unavailable');
  const controller = new AbortController();
  const aborted = createTavilyProvider({apiKey: 'tvly-OFFLINE-DURABLE-TEST', budget: {kind: 'durable-account-gate',
    reserve: () => {controller.abort(); return Promise.reject(new Error('synthetic private rejection'));}, settle: async () => {}},
    fetchImpl: async () => {fetches++; return json();}});
  await assert.rejects(aborted.request(url(), {...context, signal: controller.signal}), error => error instanceof TavilyProviderError && error.code === 'provider-aborted');
  await flush(); assert.equal(fetches, 0);
});

/** Holds the first grant, lets the next request finish, then releases the grant. */
async function overtakenGrant(response: () => Response, expected: ProviderOutcome, thrown: TavilyProviderError['code'], failSettlement = false) {
  let release!: (value: ReturnType<typeof grant>) => void;
  const held = new Promise<ReturnType<typeof grant>>(resolve => { release = resolve; });
  let reserves = 0, fetches = 0;
  const settled: Array<{attemptId: string; outcome: ProviderOutcome}> = [];
  const provider = createTavilyProvider({apiKey: 'tvly-OFFLINE-DURABLE-TEST', budget: {kind: 'durable-account-gate',
    reserve: () => { reserves++; return reserves === 1 ? held : Promise.resolve(grant()); },
    settle: async input => {
      settled.push({attemptId: input.attemptId, outcome: structuredClone(input.outcome)});
      if (failSettlement) throw new Error('synthetic lost acknowledgement');
    }},
    fetchImpl: async () => { fetches++; return response(); }});
  const waitingRejected = assert.rejects(provider.request(url(), context), error => error instanceof TavilyProviderError && error.code === thrown);
  await flush();
  assert.equal(reserves, 1);
  await assert.rejects(provider.request(url(), context), error => error instanceof TavilyProviderError && error.code === thrown);
  const heldGrant = grant();
  release(heldGrant);
  await waitingRejected;
  assert.equal(reserves, 2);
  assert.equal(fetches, 1);
  const heldSettlement = settled.find(item => item.attemptId === heldGrant.attemptId);
  assert.ok(heldSettlement);
  assert.deepEqual(heldSettlement.outcome, expected);
  return provider;
}

test('a granted attempt that never calls the provider does not settle complete after a sibling auth block', async () => {
  const provider = await overtakenGrant(
    () => new Response('{}', {status: 401, headers: {'content-type': 'application/json'}}),
    {kind: 'auth-blocked'}, 'provider-auth-blocked');
  assert.equal(provider.state().requiresManualReset, true);
});

test('a granted attempt that never calls the provider does not settle complete after a sibling quota block', async () => {
  const provider = await overtakenGrant(
    () => new Response('{}', {status: 432, headers: {'content-type': 'application/json'}}),
    {kind: 'quota-blocked'}, 'provider-quota-blocked');
  assert.equal(provider.state().requiresManualReset, true);
});

test('a granted attempt that never calls the provider settles the sibling cooldown instead of complete', async () => {
  const provider = await overtakenGrant(
    () => new Response('{}', {status: 429, headers: {'content-type': 'application/json', 'retry-after': '60'}}),
    {kind: 'cooldown', retryAfterSeconds: 60}, 'provider-cooldown');
  assert.equal(provider.state().requiresManualReset, false);
});

test('a granted attempt that never calls the provider settles uncertainty when acknowledgement is already lost', async () => {
  const provider = await overtakenGrant(() => json(), {kind: 'uncertainty'}, 'provider-budget-unavailable', true);
  assert.equal(provider.state().requiresManualReset, true);
});

test('a granted attempt that never calls the provider does not settle complete after unexpected sibling credit use', async () => {
  const provider = await overtakenGrant(
    () => new Response('{"results":[],"usage":{"credits":2}}', {headers: {'content-type': 'application/json'}}),
    {kind: 'usage-blocked'}, 'provider-unexpected-credit-usage');
  assert.equal(provider.state().requiresManualReset, true);
});

test('a dispatched credit count written as a digit string above one settles usage-blocked', async () => {
  let fetches = 0;
  let outcome: ProviderOutcome | undefined;
  const provider = createTavilyProvider({apiKey: 'tvly-OFFLINE-DURABLE-TEST', budget: {kind: 'durable-account-gate', reserve: async () => grant(),
    settle: async input => { outcome = structuredClone(input.outcome); }},
    fetchImpl: async () => { fetches++; return new Response('{"results":[],"usage":{"credits":"2"}}', {headers: {'content-type': 'application/json'}}); }});
  await assert.rejects(provider.request(url(), context), error => error instanceof TavilyProviderError && error.code === 'provider-unexpected-credit-usage');
  assert.equal(fetches, 1);
  assert.deepEqual(outcome, {kind: 'usage-blocked'});
  assert.equal(provider.state().requiresManualReset, true);
});

test('a dispatched credit count written as a decimal string above one settles usage-blocked', async () => {
  let fetches = 0;
  let outcome: ProviderOutcome | undefined;
  const provider = createTavilyProvider({apiKey: 'tvly-OFFLINE-DURABLE-TEST', budget: {kind: 'durable-account-gate', reserve: async () => grant(),
    settle: async input => { outcome = structuredClone(input.outcome); }},
    fetchImpl: async () => { fetches++; return new Response('{"results":[],"usage":{"credits":"2.0"}}', {headers: {'content-type': 'application/json'}}); }});
  await assert.rejects(provider.request(url(), context), error => error instanceof TavilyProviderError && error.code === 'provider-unexpected-credit-usage');
  assert.equal(fetches, 1);
  assert.deepEqual(outcome, {kind: 'usage-blocked'});
  assert.equal(provider.state().requiresManualReset, true);
});
