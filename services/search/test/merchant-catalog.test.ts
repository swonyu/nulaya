import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createMerchantCatalogAdapter} from '../src/merchant-catalog.ts';
import {MerchantCatalogState} from '../src/merchant-catalog-state.ts';
import {merchantCatalogProductURL} from '../../../packages/core/index.ts';
import {catalogFixtureStorage} from './catalog-fixture-storage.ts';

const ENDPOINT = 'https://www.aya.app/api/ucp/mcp';
const PROFILE = 'https://nulaya-fixture.example/source/nulaya-catalog-profile.json';
const observed = JSON.parse(readFileSync(new URL('./fixtures/aya-search-synthetic.json', import.meta.url), 'utf8'));
const responseData = (products = observed.products) => ({ucp: {version: '2026-08-25', status: 'success',
  capabilities: {'dev.ucp.shopping.catalog.search': [{version: '2026-08-25'}]}}, products, messages: []});
function reply(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json', ...headers}});
}
function harness(action?: (request: {url: string; init: RequestInit; body: any; index: number}) => Response | Promise<Response>) {
  const calls: Array<{url: string; init: RequestInit; body: any; index: number}> = [];
  let clock = Date.parse('2026-11-18T03:40:00Z');
  const store = catalogFixtureStorage(), gate = new MerchantCatalogState(store.storage);
  const adapter = createMerchantCatalogAdapter({merchantId: 'aya', endpoint: ENDPOINT, profileURL: PROFILE, now: () => clock,
    productURL: merchantCatalogProductURL, gate,
    fetchImpl: async (url, init) => {
      const request = {url: String(url), init: init!, body: JSON.parse(String(init!.body)), index: calls.length};
      calls.push(request);
      return action ? action(request) : reply({jsonrpc: '2.0', id: request.body.id, result: {isError: false, structuredContent: responseData()}});
    }});
  return {adapter, calls, gate, store, now: () => clock, advance: (ms: number) => {clock += ms;}};
}

test('captured exact product projects only title and returned link using one negotiated search request', async () => {
  const {adapter, calls, now} = harness();
  const result = await adapter.lookup({model: 'MWT5284'});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, ENDPOINT);
  assert.equal(calls[0].init.method, 'POST'); assert.equal(calls[0].init.redirect, 'error');
  assert.deepEqual(calls[0].init.headers, {'accept': 'application/json', 'content-type': 'application/json'});
  assert.deepEqual(calls[0].body.params, {name: 'search_catalog', arguments: {
    meta: {'ucp-agent': {profile: PROFILE}}, catalog: {query: 'MWT5284', pagination: {limit: 10}}}});
  assert.deepEqual(result, {status: 'ok', products: [{title: observed.products[0].title, url: observed.products[0].url}], observedAt: new Date(now()).toISOString()});
  assert.equal(JSON.stringify(result).includes('price'), false); assert.equal(JSON.stringify(result).includes('availability'), false);
  assert.equal(JSON.stringify(result).includes('variants'), false);
});

test('query is the selected normalized model, never hardcoded to the live control', async () => {
  const {adapter, calls} = harness(request => reply({jsonrpc: '2.0', id: request.body.id,
    result: {structuredContent: responseData([{id: 'synthetic-product', title: 'Abaya ZX-1234', url: 'https://www.aya.app/products/zx-1234'}])}}));
  const result = await adapter.lookup({model: 'ZX1234'});
  assert.equal(calls[0].body.params.arguments.catalog.query, 'ZX1234'); assert.equal(result.status, 'ok');
  if (result.status === 'ok') assert.equal(result.products[0].url, 'https://www.aya.app/products/zx-1234');
});

test('empty catalog and absent online-store URL never manufacture a product URL', async () => {
  for (const products of [[], [{id: 'opaque', title: 'Abaya MWT5284', handle: 'mwt5284', variants: [{sku: 'MWT5284'}]}]]) {
    const {adapter, calls} = harness(request => reply({jsonrpc: '2.0', id: request.body.id, result: {structuredContent: responseData(products)}}));
    const result = await adapter.lookup({model: 'MWT5284'});
    assert.equal(calls.length, 1); assert.equal(result.status, 'ok');
    if (result.status === 'ok') assert.deepEqual(result.products, []);
  }
});

test('refused, malformed, mismatched, or unnegotiated payloads do not become catalog products', async () => {
  const mutations: Array<(body: any) => void> = [
    body => {body.jsonrpc = '1.0';}, body => {body.id = 'another-request';}, body => {body.error = {code: -32603};},
    body => {body.result.isError = true;}, body => {body.result.isError = 'false';}, body => {delete body.result.structuredContent;},
    body => {body.result.structuredContent.ucp.version = '1900-01-01';}, body => {body.result.structuredContent.ucp.status = 'requires_escalation';},
    body => {body.result.structuredContent.ucp.capabilities = {};}, body => {body.result.structuredContent.products = 'no';},
    body => {body.result.structuredContent.products = [null];}, body => {body.result.structuredContent.products[0].title = 42;},
    body => {body.result.structuredContent.messages = [{type: 'error', code: 'authorization_required'}];},
    body => {body.result.structuredContent.products = Array(11).fill(observed.products[0]);},
  ];
  for (const mutate of mutations) {
    const {adapter, calls} = harness(request => {
      const body = {jsonrpc: '2.0', id: request.body.id, result: {isError: false, structuredContent: responseData(structuredClone(observed.products))}};
      mutate(body); return reply(body);
    });
    const result = await adapter.lookup({model: 'MWT5284'});
    assert.equal(result.status, 'unavailable'); assert.equal(calls.length, 1); assert.equal('products' in result, false);
  }
});

test('only URLs returned by the catalog and accepted by merchant policy survive', async () => {
  const {adapter} = harness(request => reply({jsonrpc: '2.0', id: request.body.id, result: {structuredContent: responseData([
    {id: 'a', title: 'Abaya MWT5284', url: 'https://evil.example/products/mwt5284'},
    {id: 'b', title: 'Abaya MWT5284', url: 'https://www.aya.app/account/login'}, observed.products[0],
  ])}}));
  const result = await adapter.lookup({model: 'MWT5284'});
  assert.equal(result.status, 'ok'); if (result.status === 'ok') assert.equal(result.products.length, 1);
});

test('redirects and changed response origin are refused without a second request', async () => {
  for (const make of [() => new Response(null, {status: 302, headers: {location: 'https://evil.example/'}}), () => {
    const r = reply({}); Object.defineProperty(r, 'url', {value: 'https://evil.example/'}); return r;
  }]) {
    const {adapter, calls} = harness(make);
    assert.equal((await adapter.lookup({model: 'MWT5284'})).status, 'unavailable'); assert.equal(calls.length, 1);
  }
});

test('invalid content types, malformed JSON/UTF8, and both declared/streamed byte overflow fail closed', async () => {
  const responses = [new Response('{}', {headers: {'content-type': 'text/html'}}),
    new Response('{', {headers: {'content-type': 'application/json'}}),
    new Response(new Uint8Array([0xff]), {headers: {'content-type': 'application/json'}}),
    new Response('{}', {headers: {'content-type': 'application/json', 'content-length': '262145'}}),
    new Response(' '.repeat(262145), {headers: {'content-type': 'application/json'}})];
  for (const response of responses) {
    const {adapter, calls} = harness(() => response);
    const result = await adapter.lookup({model: 'MWT5284'});
    assert.deepEqual(result, {status: 'unavailable', reason: 'invalid-response'}); assert.equal(calls.length, 1);
  }
});

test('merchant429 stores independent Retry-After and never dispatches during the advertised wait', async () => {
  const h = harness(() => new Response(null, {status: 429, headers: {'retry-after': '120'}}));
  assert.deepEqual(await h.adapter.lookup({model: 'MWT5284'}), {status: 'unavailable', reason: 'rate-limited', retryAfterSeconds: 120});
  h.advance(10_000);
  assert.deepEqual(await h.adapter.lookup({model: 'ZX1234'}), {status: 'unavailable', reason: 'rate-limited', retryAfterSeconds: 110});
  assert.equal(h.calls.length, 1);
  h.advance(110_000); await h.adapter.lookup({model: 'ZX1234'}); assert.equal(h.calls.length, 2);
});

test('unknown429 wait suppresses locally without inventing public timing; unrepresentable wait is not shortened', async () => {
  for (const header of ['', '-3', 'not a date', '999999999999999999999']) {
    const h = harness(() => new Response(null, {status: 429, headers: header ? {'retry-after': header} : {}}));
    assert.deepEqual(await h.adapter.lookup({model: 'MWT5284'}), {status: 'unavailable', reason: 'rate-limited'});
    h.advance(59_000); await h.adapter.lookup({model: 'MWT5284'}); assert.equal(h.calls.length, 1);
    if (header.startsWith('999')) {h.advance(60_000); await h.adapter.lookup({model: 'MWT5284'}); assert.equal(h.calls.length, 1);}
    else {h.advance(1000); await h.adapter.lookup({model: 'MWT5284'}); assert.equal(h.calls.length, 2);}
  }
});

test('HTTP-date and zero Retry-After use safe actual waits, and503 preserves failure classification', async () => {
  const h = harness(() => new Response(null, {status: 429, headers: {'retry-after': new Date(Date.parse('2026-11-18T03:42:00Z')).toUTCString()}}));
  assert.deepEqual(await h.adapter.lookup({model: 'MWT5284'}), {status: 'unavailable', reason: 'rate-limited', retryAfterSeconds: 120});
  const zero = harness(() => new Response(null, {status: 429, headers: {'retry-after': '0'}}));
  assert.deepEqual(await zero.adapter.lookup({model: 'MWT5284'}), {status: 'unavailable', reason: 'rate-limited', retryAfterSeconds: 0});
  const unavailable = harness(() => new Response(null, {status: 503, headers: {'retry-after': '60'}}));
  assert.deepEqual(await unavailable.adapter.lookup({model: 'MWT5284'}), {status: 'unavailable', reason: 'request-failed'});
  await unavailable.adapter.lookup({model: 'MWT5284'}); assert.equal(unavailable.calls.length, 1);
});

test('authentication refusals stop this adapter instance without alternate auth or repeated dispatch', async () => {
  for (const status of [401, 403]) {
    const h = harness(() => new Response(null, {status}));
    assert.deepEqual(await h.adapter.lookup({model: 'MWT5284'}), {status: 'unavailable', reason: 'request-failed'});
    h.advance(3_600_000); await h.adapter.lookup({model: 'MWT5284'}); assert.equal(h.calls.length, 1);
  }
});

test('invalid model, cancelled input, and elapsed deadline dispatch nothing', async () => {
  const h = harness();
  for (const model of ['', 'MWT5284 other', 'https://evil.example/123', 'MWT', 'MWT5284\n'])
    assert.equal((await h.adapter.lookup({model})).status, 'unavailable');
  assert.deepEqual(await h.adapter.lookup({model: 'MWT5284', deadlineAt: h.now()}), {status: 'not-attempted', reason: 'deadline'});
  assert.deepEqual(await h.adapter.lookup({model: 'MWT5284', signal: AbortSignal.abort()}), {status: 'not-attempted', reason: 'deadline'});
  assert.equal(h.calls.length, 0);
});

test('remaining absolute deadline aborts a nonresponding transport, with no retry', async () => {
  const h = harness(() => new Promise<Response>(() => {}));
  const hold = setTimeout(() => {}, 1000);
  try {
    const started = performance.now();
    assert.deepEqual(await h.adapter.lookup({model: 'MWT5284', deadlineAt: h.now() + 25}), {status: 'unavailable', reason: 'timeout'});
    assert.ok(performance.now() - started < 500); assert.equal(h.calls.length, 1); assert.equal(h.calls[0].init.signal?.aborted, true);
  } finally {clearTimeout(hold);}
});

test('remaining absolute deadline also aborts a stalled response body', async () => {
  const h = harness(() => new Response(new ReadableStream({start(controller) {controller.enqueue(new TextEncoder().encode('{'));}}),
    {headers: {'content-type': 'application/json'}}));
  const hold = setTimeout(() => {}, 1000);
  try {
    assert.deepEqual(await h.adapter.lookup({model: 'MWT5284', deadlineAt: h.now() + 25}), {status: 'unavailable', reason: 'timeout'});
    assert.equal(h.calls.length, 1);
  } finally {clearTimeout(hold);}
});
