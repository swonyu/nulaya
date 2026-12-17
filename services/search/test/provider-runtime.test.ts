import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createSearchRuntime} from '../src/provider-runtime.ts';
import {createDitharServer} from '../src/server.ts';
import {ENV, RUNTIME_TOKEN, SYNTHETIC_KEY, fixture} from './tavily-runtime-fixture.ts';

const QUERY = 'عبايات ملونة';

test('explicit Tavily runtime verifies existing ledger before configuration and makes no live query during prepare/health', async () => {
  const data = await fixture(); const runtime = createSearchRuntime(ENV, data.dependencies);
  assert.equal(runtime.search.base, undefined);
  await runtime.prepare(); assert.ok(runtime.search.base);
  const health = await runtime.health();
  assert.deepEqual(health, {provider: 'tavily', providerMode: 'production-key-required', providerConfigured: true,
    publicWebSearch: 'configured-not-probed', providerRuntime: 'configured-not-probed', providerBudget: 'ready'});
  assert.equal(data.providerCalls.length, 0);
  assert.ok(data.controlCalls.length > 0 && data.controlCalls.every(call => call.body.op === 'status'));
  assert.ok(!JSON.stringify(health).includes(SYNTHETIC_KEY)); assert.ok(!JSON.stringify(health).includes(RUNTIME_TOKEN));
});

test('a missing ledger is not initialized by startup, env flags, health, or customer search; no Searx/keyless fallback', async () => {
  const data = await fixture({initialized: false});
  const runtime = createSearchRuntime({...ENV, TAVILY_FREE_PLAN: 'true', TAVILY_ALLOWANCE: '1000', TAVILY_KEYLESS: 'true'}, data.dependencies);
  await runtime.prepare(); const health = await runtime.health();
  assert.equal(health.providerConfigured, false); assert.equal(health.providerBudget, 'uninitialized');
  const response = await runtime.search.search(QUERY, 'ar'); assert.equal(response.status, 'unconfigured');
  assert.equal(data.providerCalls.length, 0); assert.equal(data.storage.values.size, 0);
  assert.ok(data.controlCalls.every(call => call.body.op === 'status'));
});

for (const field of ['TAVILY_API_KEY', 'TAVILY_BUDGET_ORIGIN', 'TAVILY_BUDGET_TOKEN'] as const) {
  test('missing ' + field + ' stays unconfigured even with a configured Searx URL', async () => {
    const data = await fixture(); const runtime = createSearchRuntime({...ENV, [field]: undefined}, data.dependencies);
    await runtime.prepare(); const health = await runtime.health();
    assert.equal(health.provider, 'tavily'); assert.equal(health.providerMode, 'production-key-required');
    assert.equal(health.providerConfigured, false); assert.equal(data.controlCalls.length, 0); assert.equal(data.providerCalls.length, 0);
    assert.equal((await runtime.search.search(QUERY, 'ar')).status, 'unconfigured');
  });
}

test('startup configuration selects one provider; unknown/keyless names fail safely without provider calls', async () => {
  const data = await fixture();
  for (const selected of ['keyless', 'tavily-keyless', 'automatic', ''])
    assert.throws(() => createSearchRuntime({...ENV, SEARCH_PROVIDER: selected}, data.dependencies), /Invalid SEARCH_PROVIDER/);
  const disabled = createSearchRuntime({...ENV, SEARCH_PROVIDER: 'disabled'}, data.dependencies);
  assert.equal((await disabled.health()).providerConfigured, false); assert.equal(disabled.search.base, undefined);
  const searx = createSearchRuntime({SEARXNG_BASE_URL: ENV.SEARXNG_BASE_URL}, data.dependencies);
  assert.equal((await searx.health()).provider, 'searxng'); assert.equal(searx.search.base?.origin, ENV.SEARXNG_BASE_URL);
  assert.equal(data.controlCalls.length, 0); assert.equal(data.providerCalls.length, 0);
});

test('actual ledger debit and settlement surround all six provider jobs and key stays server-side', async () => {
  const data = await fixture(); const runtime = createSearchRuntime(ENV, data.dependencies); await runtime.prepare();
  const response = await runtime.search.search(QUERY, 'en');
  assert.equal(response.status, 'ok'); assert.equal(response.results.length, 6); assert.equal(response.nextPage, null);
  assert.equal(data.providerCalls.length, 6); assert.equal(data.controlCalls.filter(call => call.body.op === 'reserve').length, 6);
  assert.equal(data.controlCalls.filter(call => call.body.op === 'settle').length, 6);
  const status = await data.ledger.status(); assert.equal(status.remaining, 994); assert.equal(status.pending, 0);
  assert.ok(data.providerCalls.every(call => call.url === 'https://api.tavily.com/search'
    && call.headers.get('authorization') === 'Bearer ' + SYNTHETIC_KEY && call.headers.get('x-tavily-access-mode') === null));
  assert.ok(data.controlCalls.every(call => call.url === ENV.TAVILY_BUDGET_ORIGIN + '/__nulaya/provider-budget/v1'
    && call.headers.get('authorization') === 'Bearer ' + RUNTIME_TOKEN));
  assert.ok(!JSON.stringify(response).includes(SYNTHETIC_KEY)); assert.ok(!JSON.stringify(response).includes(RUNTIME_TOKEN));
  assert.ok(!JSON.stringify(data.controlCalls.map(call => call.body)).includes(QUERY));
});

for (const status of [401, 432, 433]) {
  test('HTTP ' + status + ' latch survives fresh adapter/runtime creation and prevents further spend', async () => {
    const data = await fixture({providerReply: () => new Response(JSON.stringify({secret: SYNTHETIC_KEY}), {status,
      headers: {'content-type': 'application/json'}})});
    const first = createSearchRuntime(ENV, data.dependencies); await first.prepare();
    const response = await first.search.search(QUERY, 'ar', 1, 'web'); assert.equal(response.status, 'unavailable');
    const dispatched = data.providerCalls.length;
    assert.ok(dispatched >= 1 && dispatched <= 2, 'at most the already-granted jobs may dispatch');
    const remaining = (await data.ledger.status()).remaining!;
    assert.ok(remaining >= 998 && remaining <= 999);
    const expected = status === 401 ? 'auth-blocked' : 'quota-blocked';
    assert.equal((await first.health()).providerBudget, expected);
    const restarted = createSearchRuntime(ENV, data.dependencies); await restarted.prepare();
    assert.equal((await restarted.health()).providerBudget, expected);
    await restarted.search.search(QUERY, 'en', 1, 'web'); assert.equal(data.providerCalls.length, dispatched);
    assert.equal((await data.ledger.status()).remaining, remaining);
  });
}

test('ordinary transport failure consumes credit and persists bounded cooldown without permanent uncertainty', async t => {
  const start = Date.now(); t.mock.timers.enable({apis: ['Date'], now: start}); let failing = true;
  const data = await fixture({providerReply: () => {
    if (failing) throw new Error('synthetic transport error ' + SYNTHETIC_KEY);
    return new Response('{"results":[]}', {headers: {'content-type': 'application/json'}});
  }});
  const runtime = createSearchRuntime(ENV, data.dependencies); await runtime.prepare();
  assert.equal((await runtime.search.search(QUERY, 'ar', 1, 'web')).status, 'unavailable');
  const blocked = await data.ledger.status(); assert.equal(blocked.state, 'cooldown'); assert.equal(blocked.remaining, 998); assert.equal(blocked.pending, 0);
  assert.equal((await runtime.health()).providerBudget, 'cooldown');
  t.mock.timers.setTime(start + 60_001); failing = false;
  assert.equal((await runtime.health()).providerBudget, 'ready');
  assert.equal((await runtime.search.search(QUERY, 'ar', 1, 'web')).status, 'ok');
  assert.equal((await data.ledger.status()).remaining, 996);
});

test('uncommitted settlement leaves consumed pending; restart after lease expiry sees uncertainty and cannot dispatch', async t => {
  const start = Date.now(); t.mock.timers.enable({apis: ['Date'], now: start});
  const data = await fixture({failSettle: true}); const runtime = createSearchRuntime(ENV, data.dependencies); await runtime.prepare();
  assert.equal((await runtime.search.search(QUERY, 'ar', 1, 'web')).status, 'unavailable');
  assert.equal(data.providerCalls.length, 2); assert.equal((await data.ledger.status()).remaining, 998);
  assert.equal((await runtime.health()).providerRuntime, 'provider-budget-unavailable');
  t.mock.timers.setTime(start + 30_001);
  const restarted = createSearchRuntime(ENV, data.dependencies); await restarted.prepare();
  assert.equal((await restarted.health()).providerBudget, 'uncertainty');
  await restarted.search.search(QUERY, 'en', 1, 'web'); assert.equal(data.providerCalls.length, 2);
  assert.equal((await data.ledger.status()).remaining, 998);
});

test('one lost committed settlement reply recovers by exact replay without another dispatch or debit', async () => {
  const data = await fixture({lostSettlementRepliesPerAttempt: 1});
  const runtime = createSearchRuntime(ENV, data.dependencies); await runtime.prepare();
  const response = await runtime.search.search(QUERY, 'ar', 1, 'web');
  assert.equal(response.status, 'ok'); assert.equal(data.providerCalls.length, 2);
  const reserves = data.controlCalls.filter(call => call.body.op === 'reserve');
  const settlements = data.controlCalls.filter(call => call.body.op === 'settle');
  assert.equal(reserves.length, 2); assert.equal(settlements.length, 4);
  for (const reservation of reserves) {
    const replays = settlements.filter(call => call.body.attemptId === reservation.body.attemptId);
    assert.equal(replays.length, 2); assert.deepEqual(replays[0].body, replays[1].body);
  }
  const status = await data.ledger.status();
  assert.equal(status.state, 'ready'); assert.equal(status.remaining, 998); assert.equal(status.pending, 0);
  assert.equal((await runtime.health()).providerRuntime, 'configured-not-probed');
  assert.equal((await runtime.search.search(QUERY, 'en', 1, 'web')).status, 'ok');
  assert.equal(data.providerCalls.length, 4); assert.equal((await data.ledger.status()).remaining, 996);
});

test('two lost committed settlement replies retain the local block despite healthy durable status', async () => {
  const data = await fixture({lostSettlementRepliesPerAttempt: 2});
  const runtime = createSearchRuntime(ENV, data.dependencies); await runtime.prepare();
  assert.equal((await runtime.search.search(QUERY, 'ar', 1, 'web')).status, 'unavailable');
  assert.equal(data.providerCalls.length, 2);
  assert.equal(data.controlCalls.filter(call => call.body.op === 'reserve').length, 2);
  assert.equal(data.controlCalls.filter(call => call.body.op === 'settle').length, 4);
  const status = await data.ledger.status();
  assert.equal(status.state, 'ready'); assert.equal(status.remaining, 998); assert.equal(status.pending, 0);
  const health = await runtime.health();
  assert.equal(health.providerBudget, 'ready'); assert.equal(health.providerRuntime, 'provider-budget-unavailable');
  assert.equal((await runtime.search.search(QUERY, 'en', 1, 'web')).status, 'unavailable');
  assert.equal(data.providerCalls.length, 2); assert.equal((await data.ledger.status()).remaining, 998);
});

test('an exhausted or expired fixed allowance never silently resets at runtime', async t => {
  const start = Date.now(); t.mock.timers.enable({apis: ['Date'], now: start});
  const data = await fixture({credits: 2}); const runtime = createSearchRuntime(ENV, data.dependencies); await runtime.prepare();
  await runtime.search.search(QUERY, 'ar', 1, 'web'); assert.equal((await runtime.health()).providerBudget, 'exhausted');
  await runtime.search.search(QUERY, 'en', 1, 'web'); assert.equal(data.providerCalls.length, 2);
  t.mock.timers.setTime(start + 2 * 86_400_000);
  const restarted = createSearchRuntime(ENV, data.dependencies); await restarted.prepare();
  assert.equal((await restarted.health()).providerBudget, 'expired');
  await restarted.search.search(QUERY, 'ar', 1, 'web'); assert.equal(data.providerCalls.length, 2);
  assert.equal((await data.ledger.status()).remaining, 0);
});

test('HTTP server actually uses provider runtime and public health never exposes controls or claims live-provider success', async () => {
  const data = await fixture(); const server = createDitharServer({environment: ENV, providerDependencies: data.dependencies});
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string'); const base = `http://127.0.0.1:${address.port}`;
    const before = await (await fetch(base + '/health')).json();
    assert.equal(before.provider, 'tavily'); assert.equal(before.providerMode, 'production-key-required');
    assert.equal(before.providerConfigured, true); assert.equal(before.providerBudget, 'ready');
    assert.equal(before.publicWebSearch, 'configured-not-probed'); assert.equal(data.providerCalls.length, 0);
    const response = await fetch(base + '/v1/search?q=' + encodeURIComponent(QUERY) + '&language=en&source=web');
    assert.equal(response.status, 200); const body = await response.json(); assert.equal(body.status, 'ok'); assert.equal(body.nextPage, null);
    assert.equal(data.providerCalls.length, 2);
    const after = await (await fetch(base + '/health')).json(); assert.equal(after.publicWebSearch, 'configured-not-probed');
    assert.equal(after.providerBudget, 'ready');
    const text = JSON.stringify({before, after, body});
    for (const secret of [SYNTHETIC_KEY, RUNTIME_TOKEN, 'synthetic-owner-receipt']) assert.ok(!text.includes(secret));
    const pageTwo = await fetch(base + '/v1/search?q=' + encodeURIComponent(QUERY) + '&source=web&page=2');
    assert.equal(pageTwo.status, 400); assert.equal(data.providerCalls.length, 2);
  } finally {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));}
});
