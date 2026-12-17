import test from 'node:test';
import assert from 'node:assert/strict';
import {TavilyBudgetClient} from '../src/tavily-budget-client.ts';
import {ENV, RUNTIME_TOKEN} from './tavily-runtime-fixture.ts';

const ready = {v: 1, status: {state: 'ready', remaining: 10, revision: 1, pending: 0}};
const json = (value: unknown) => new Response(JSON.stringify(value), {headers: {'content-type': 'application/json'}});
for (const origin of ['http://budget.example.org', 'https://127.0.0.1', 'https://user:pass@budget.example.org',
  'https://budget.example.org/other', 'https://budget.example.org/?secret=unsafe', 'https://budget.example.org/#unsafe']) {
  test('invalid configured budget origin makes no request: ' + origin, async () => {
    let calls = 0; const client = new TavilyBudgetClient({origin, token: RUNTIME_TOKEN, fetchImpl: async () => {calls++; return json(ready);}});
    assert.equal(client.configured, false); await assert.rejects(client.status(), /durable provider budget is unavailable/); assert.equal(calls, 0);
  });
}

test('runtime token is fixed, server-only, and cannot be redirected or placed in URL/body', async () => {
  const calls: Array<{url: string; init: RequestInit}> = [];
  const client = new TavilyBudgetClient({origin: ENV.TAVILY_BUDGET_ORIGIN, token: RUNTIME_TOKEN, fetchImpl: async (url, init) => {
    calls.push({url: String(url), init: init!}); return json(ready);
  }});
  await client.status(); assert.equal(calls.length, 1); const {url, init} = calls[0];
  assert.equal(url, ENV.TAVILY_BUDGET_ORIGIN + '/__nulaya/provider-budget/v1');
  assert.equal(init.redirect, 'error'); assert.equal(init.credentials, 'omit'); assert.equal(init.cache, 'no-store');
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + RUNTIME_TOKEN);
  assert.ok(!String(init.body).includes(RUNTIME_TOKEN)); assert.ok(!url.includes(RUNTIME_TOKEN));
  assert.ok(!JSON.stringify(client.state()).includes(RUNTIME_TOKEN));
});

for (const name of ['redirect', 'error', 'oversize', 'malformed', 'missing-revision', 'wrong-version'] as const) {
  test('invalid control response fails closed without retries: ' + name, async () => {
    let calls = 0;
    const client = new TavilyBudgetClient({origin: ENV.TAVILY_BUDGET_ORIGIN, token: RUNTIME_TOKEN, fetchImpl: async () => {
      calls++;
      if (name === 'error') return new Response('secret ' + RUNTIME_TOKEN, {status: 503});
      if (name === 'oversize') return new Response(' '.repeat(2049), {headers: {'content-type': 'application/json'}});
      if (name === 'malformed') return json({v: 1, status: {state: 'ready', remaining: -1}});
      if (name === 'missing-revision') return json({v: 1, status: {state: 'ready', remaining: 10, pending: 0}});
      if (name === 'wrong-version') return json({...ready, v: 2});
      const response = json(ready); Object.defineProperty(response, 'url', {value: 'https://elsewhere.example.org/'}); return response;
    }});
    await assert.rejects(client.status(), error => {
      assert.ok(error instanceof Error); assert.equal(error.message, 'The durable provider budget is unavailable.'); return true;
    });
    assert.equal(calls, 1); assert.equal(client.state().ledgerVerified, false);
  });
}

test('a hanging control request is bounded and its late body is cancelled', async () => {
  let release!: (response: Response) => void, cancelled = 0, calls = 0;
  const pending = new Promise<Response>(resolve => {release = resolve;});
  const client = new TavilyBudgetClient({origin: ENV.TAVILY_BUDGET_ORIGIN, token: RUNTIME_TOKEN, rpcTimeoutMs: 10,
    fetchImpl: async () => {calls++; return pending;}});
  await assert.rejects(client.status(), /durable provider budget is unavailable/); assert.equal(calls, 1);
  release(new Response(new ReadableStream({cancel() {cancelled++;}})));
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); assert.equal(cancelled, 1);
});

test('a mismatched/expired dispatch grant is never returned as permission', async () => {
  for (const mismatch of [true, false]) {
    let calls = 0;
    const client = new TavilyBudgetClient({origin: ENV.TAVILY_BUDGET_ORIGIN, token: RUNTIME_TOKEN, fetchImpl: async (_, init) => {
      calls++; const body = JSON.parse(String(init?.body));
      return body.op === 'status' ? json(ready) : json({v: 1, allowed: true,
        attemptId: mismatch ? crypto.randomUUID() : body.attemptId, leaseExpiresAt: mismatch ? Date.now() + 30_000 : Date.now() - 1});
    }});
    await assert.rejects(client.reserve({credits: 1, now: Date.now(), signal: new AbortController().signal}), /durable provider budget is unavailable/);
    assert.equal(calls, 2);
  }
});

test('already-aborted caller and invalid settlement never consume a control request', async () => {
  let calls = 0; const controller = new AbortController(); controller.abort();
  const client = new TavilyBudgetClient({origin: ENV.TAVILY_BUDGET_ORIGIN, token: RUNTIME_TOKEN, fetchImpl: async () => {calls++; return json(ready);}});
  await assert.rejects(client.reserve({credits: 1, now: Date.now(), signal: controller.signal}));
  await assert.rejects(client.settle({attemptId: 'not-an-id', outcome: {kind: 'complete'}, signal: new AbortController().signal}));
  assert.equal(calls, 0);
});
