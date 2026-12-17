import test from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request} from 'node:http';
import {createDitharServer} from '../src/server.ts';
import {SearchService} from '../src/search.ts';
import type {SearchOptions} from '../src/search.ts';
import type {SearchScope} from '../../../packages/core/index.ts';

async function fixture(t: TestContext, block = false) {
  const service = new SearchService();
  const response = await service.search('linen abaya', 'en', 1, 'web');
  const calls: unknown[][] = [];
  let release!: () => void, started!: () => void;
  const held = new Promise<void>(r => {release = r;});
  const begin = new Promise<void>(r => {started = r;});
  service.search = async (q: string, language: 'ar'|'en', page?: number, source?: SearchScope, options?: SearchOptions) => {calls.push([q,language,page,source,options]); started(); if (block) await held; return structuredClone(response);};
  const server = createDitharServer({search: service, corsOrigins: ['https://app.example.org'], trustedProxyIPs: [], maxPerMinute: 100});
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  t.after(async () => {release(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r()));});
  const url = `http://127.0.0.1:${address.port}/v1/search`;
  const post = (body: unknown, init: RequestInit = {}) => fetch(url, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), ...init});
  return {url, post, calls, begin, server, release};
}
test('standalone POST preserves legacy GET search parameters and result with bare URL', async t => {
  const f = await fixture(t);
  const post = await f.post({q: 'linen abaya', language: 'en', source: 'web', page: 1});
  const get = await fetch(f.url + '?q=linen%20abaya&language=en&source=web&page=1');
  assert.equal(post.status, 200); assert.deepEqual(await post.json(), await get.json());
  assert.deepEqual(f.calls.map(args => args.slice(0, 4)), Array(2).fill(['linen abaya', 'en', 1, 'web']));
  assert.ok((f.calls[0][4] as SearchOptions).signal instanceof AbortSignal);
});
test('standalone POST rejects invalid JSON/types/media/size before search', async t => {
  const f = await fixture(t);
  for (const [body, status] of [[{}, 400], [{q: 4}, 400], [{q: 'x'}, 400], [{q: 'abaya', page: '1'}, 400], [{q: 'abaya', source: 'bad'}, 400], [{q: 'abaya', language: null}, 400], [{q: 'abaya', catalog: 'bad'}, 400], [{q: 'abaya', surprise: true}, 400]] as const) {
    assert.equal((await f.post(body)).status, status);
  }
  for (const [body, media, status] of [['{', 'application/json', 400], ['[]', 'application/json', 400], ['{}', 'text/plain', 415], ['x'.repeat(8193), 'application/json', 413]] as const) {
    assert.equal((await f.post({}, {body, headers: {'content-type': media}})).status, status);
  }
  assert.equal((await fetch(f.url + '?q=secret', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{"q":"abaya"}'})).status, 400);
  assert.equal(f.calls.length, 0);
});
test('standalone POST cancellation and forced connection shutdown abort request-owned work', {timeout: 5000}, async t => {
  const f = await fixture(t, true);
  const req = request(f.url, {method: 'POST', headers: {'content-type': 'application/json'}});
  req.on('error', () => {}); req.end('{"q":"abaya","source":"web"}');
  await f.begin;
  // The active connection is already known; server shutdown closes it without new search work.
  f.server.closeAllConnections();
  await new Promise(r => setTimeout(r, 20));
  const options = f.calls[0][4] as SearchOptions;
  assert.equal(options.signal?.aborted, true); assert.ok(Number.isFinite(options.deadlineAt));
  assert.equal(f.calls.length, 1); req.destroy();
});
test('aborted incomplete POST body never enters search, and preflight is allowed', async t => {
  const f = await fixture(t);
  const req = request(f.url, {method: 'POST', headers: {'content-type': 'application/json'}});
  req.on('error', () => {}); req.write('{"q":'); req.destroy();
  await new Promise(r => setTimeout(r, 20)); assert.equal(f.calls.length, 0);
  const preflight = await fetch(f.url, {method: 'OPTIONS', headers: {origin: 'https://app.example.org', 'access-control-request-method': 'POST', 'access-control-request-headers': 'Content-Type'}});
  assert.equal(preflight.status, 204); assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
});
test('standalone fully reads bounded chunked bodies before dispatch and counts UTF-8 bytes', async t => {
  const f = await fixture(t); const body = Buffer.from('{"q":"عباية"}');
  for (const [extra, expected] of [[0, 200], [1, 413]]) {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(f.url, {method: 'POST', headers: {'content-type': 'application/json'}}, res => {res.resume(); res.once('end', () => resolve(res.statusCode!));});
      req.on('error', reject); req.write(body); req.write(Buffer.alloc(8192 - body.length, 32)); if (extra) req.write(' '); req.end();
    });
    assert.equal(status, expected);
  }
  assert.equal(f.calls.length, 1);
});

test('standalone catalog opt-in is forwarded for POST and GET while omission stays absent', async t => {
  const f = await fixture(t);
  const body = {q: 'abaya', language: 'en', source: 'web', page: 1};
  assert.equal((await f.post({...body, catalog: 'merchant-v1'})).status, 200);
  assert.equal((await fetch(f.url + '?q=abaya&language=en&source=web&page=1&catalog=merchant-v1')).status, 200);
  assert.equal((await f.post(body)).status, 200);
  assert.equal((await fetch(f.url + '?q=abaya&language=en&source=web&page=1')).status, 200);
  assert.deepEqual(f.calls.map(args => args.slice(0, 4)), Array(4).fill(['abaya', 'en', 1, 'web']));
  for (const args of f.calls.slice(0, 2)) assert.equal((args[4] as SearchOptions).catalog, 'merchant-v1');
  for (const args of f.calls.slice(2)) assert.equal(Object.hasOwn(args[4] as SearchOptions, 'catalog'), false);
});
test('standalone catalog rejects unsupported or repeated GET opt-ins before search', async t => {
  const f = await fixture(t);
  for (const catalog of ['catalog=bad', 'catalog=', 'catalog=merchant-v1&catalog=merchant-v1', 'catalog=merchant-v1&catalog=bad']) {
    const response = await fetch(f.url + '?q=abaya&' + catalog);
    assert.equal(response.status, 400);
    assert.equal((await response.json() as {error: string}).error, 'invalid-catalog');
  }
  assert.equal(f.calls.length, 0);
});
