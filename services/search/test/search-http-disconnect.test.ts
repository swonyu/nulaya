import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { get } from 'node:http';
import { createDitharServer } from '../src/server.ts';
import { SearchService } from '../src/search.ts';
import type { SearchOptions } from '../src/search.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {resolve = done;});
  return {promise, resolve};
}
async function fixture(t: TestContext, block: boolean) {
  const service = new SearchService();
  const response = await service.search('abaya', 'en', 1, 'web');
  const started = deferred(), release = deferred(), disconnected = deferred();
  let observed: SearchOptions | undefined;
  service.search = async (_query: string, _language: 'ar' | 'en', _page?: number,
    _source?: 'all' | 'web' | 'instagram' | 'x', options?: SearchOptions) => {
    observed = options; started.resolve();
    if (block) await release.promise;
    return structuredClone(response);
  };
  const server = createDitharServer({search: service, corsOrigins: [], trustedProxyIPs: [], maxPerMinute: 100});
  server.on('request', (_req, res) => res.once('close', disconnected.resolve));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address === 'object');
  t.after(async () => {
    release.resolve(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  return {url: `http://127.0.0.1:${address.port}/v1/search?q=abaya&language=en&source=web`,
    started, disconnected, release, observed: () => observed};
}

test('Node search passes a request-owned signal and deadline, and aborts on disconnect', {timeout: 5000}, async t => {
  const f = await fixture(t, true);
  const before = Date.now();
  const request = get(f.url);
  request.on('error', () => {});
  t.after(() => request.destroy());
  await f.started.promise;
  request.destroy();
  await f.disconnected.promise;
  const options = f.observed();
  assert.ok(options?.signal instanceof AbortSignal, 'Indexed search must receive the client lifecycle signal.');
  assert.equal(options.signal.aborted, true);
  assert.ok(Number.isFinite(options.deadlineAt) && options.deadlineAt! > before);
  assert.ok(options.deadlineAt! <= Date.now() + 20_000);
});

test('normal response completion does not abort the completed search signal', {timeout: 5000}, async t => {
  const f = await fixture(t, false);
  const response = await fetch(f.url);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, 'unconfigured');
  await f.disconnected.promise;
  assert.ok(f.observed()?.signal instanceof AbortSignal);
  assert.equal(f.observed()!.signal!.aborted, false);
});
