import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createDitharServer} from '../src/server.ts';
import type {ServerOptions} from '../src/server.ts';
import {ENV, fixture} from './tavily-runtime-fixture.ts';

const invalidCases: Array<{page: string; params?: Record<string, string>; error: string; message: string}> = [
  {page: '2', error: 'invalid-page', message: 'Page must be from 1 to 1.'},
  {page: '6', error: 'invalid-page', message: 'Page must be from 1 to 1.'},
  {page: '1', params: {q: 'a'}, error: 'invalid-query', message: 'Search must contain between 2 and 200 characters.'},
  {page: '1', params: {language: 'zz'}, error: 'invalid-language', message: 'Language must be ar or en.'},
  {page: '1', params: {source: 'unknown'}, error: 'invalid-source', message: 'Source must be all, web, instagram or x.'},
];

async function serve(options: ServerOptions) {
  const server = createDitharServer({corsOrigins: [], trustedProxyIPs: [], ...options});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  // Startup's legitimate status read is separate from request-triggered work.
  await new Promise<void>(resolve => setImmediate(resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  return {
    get: (page: string, params: Record<string, string> = {}) => fetch(`http://127.0.0.1:${address.port}/v1/search?` +
      new URLSearchParams({q: 'abaya', language: 'en', source: 'web', page, ...params}), {signal: AbortSignal.timeout(3000)}),
    close: async () => {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));},
  };
}

test('invalid Tavily HTTP inputs do no extra ledger work after the legitimate startup check', async () => {
  const data = await fixture({initialized: false});
  const app = await serve({environment: ENV, providerDependencies: data.dependencies});
  try {
    assert.deepEqual(data.controlCalls.map(call => call.body.op), ['status']);
    for (const input of invalidCases) {
      const response = await app.get(input.page, input.params);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), {error: input.error, message: input.message});
      assert.equal(data.controlCalls.length, 1, 'Only the separate startup status read is allowed.');
    }
    const supported = await app.get('1');
    assert.equal(supported.status, 200);
    assert.equal((await supported.json()).status, 'unconfigured');
    assert.deepEqual(data.controlCalls.map(call => call.body.op), ['status', 'status']);
    assert.equal(data.providerCalls.length, 0);
  } finally {await app.close();}
});

test('invalid inputs stay invalid while a real request waits on the ledger, and valid admission remains bounded', async () => {
  const data = await fixture({initialized: false});
  let release!: () => void, entered!: () => void, controlCalls = 0;
  const blocked = new Promise<void>(resolve => {release = resolve;});
  const statusEntered = new Promise<void>(resolve => {entered = resolve;});
  const app = await serve({environment: ENV, maxSearches: 1, providerDependencies: {
    ...data.dependencies,
    budgetFetch: async (url, init) => {
      controlCalls++;
      if (controlCalls > 1) {entered(); await blocked;}
      return data.dependencies.budgetFetch(url, init);
    },
  }});
  let supported: Promise<Response> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    assert.equal(controlCalls, 1);
    supported = app.get('1');
    await Promise.race([statusEntered, new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Supported request did not reach its controlled status check.')), 1500);
    })]);
    clearTimeout(timeout);
    for (const input of invalidCases) {
      const invalid = await app.get(input.page, input.params);
      assert.equal(invalid.status, 400);
      assert.deepEqual(await invalid.json(), {error: input.error, message: input.message});
    }
    const extraSupported = await app.get('1');
    assert.equal(extraSupported.status, 503);
    assert.deepEqual(await extraSupported.json(), {error: 'busy'});
    assert.equal(controlCalls, 2, 'Rejected requests must not prepare another runtime operation.');
    release();
    const completed = await supported;
    assert.equal(completed.status, 200);
    assert.equal((await completed.json()).status, 'unconfigured');
    assert.equal(data.providerCalls.length, 0);
    assert.ok(data.controlCalls.every(call => call.body.op === 'status'));
  } finally {
    clearTimeout(timeout); release();
    if (supported) await supported.catch(() => {});
    await app.close();
  }
});

test('the actual default Searx HTTP runtime still permits page five and reports its own page limit', async () => {
  const app = await serve({environment: {SEARCH_PROVIDER: 'searxng'}});
  try {
    const supported = await app.get('5');
    assert.equal(supported.status, 200);
    assert.equal((await supported.json()).status, 'unconfigured');
    for (const page of ['0', '6']) {
      const response = await app.get(page);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), {error: 'invalid-page', message: 'Page must be from 1 to 5.'});
    }
  } finally {await app.close();}
});
