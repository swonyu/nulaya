import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createDitharServer } from '../src/server.ts';
import { SearchService } from '../src/search.ts';

async function start(maxPerMinute = 100) {
  // Explicit unconfigured service: fixture never reaches a provider or ledger.
  const server = createDitharServer({ search: new SearchService(), corsOrigins: ['https://app.example.org'],
    trustedProxyIPs: [], maxPerMinute });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port };
}
async function close(server: ReturnType<typeof createDitharServer>) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

test('actual allowed-origin rate-limit responses explicitly expose Retry-After without broadening CORS', async () => {
  const { server, url } = await start(1);
  try {
    const first = await fetch(url + '/health', { headers: { Origin: 'https://app.example.org' } });
    assert.equal(first.status, 200);
    await first.arrayBuffer();
    const limited = await fetch(url + '/v1/search?q=black%20abaya', { headers: { Origin: 'https://app.example.org' } });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('access-control-allow-origin'), 'https://app.example.org');
    assert.equal(limited.headers.get('access-control-expose-headers'), 'Retry-After');
    assert.equal(limited.headers.get('vary'), 'Origin');
    assert.match(limited.headers.get('retry-after') ?? '', /^\d+$/);
    assert.equal(limited.headers.get('cache-control'), 'no-store');
    assert.equal(limited.headers.get('access-control-allow-credentials'), null);
    assert.equal((await limited.json()).error, 'rate-limited');
  } finally { await close(server); }
});

test('disallowed and non-CORS requests retain their existing origin boundaries', async () => {
  const { server, url } = await start();
  try {
    const denied = await fetch(url + '/health', { headers: { Origin: 'https://other.example.org' } });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
    assert.equal(denied.headers.get('access-control-expose-headers'), null);
    await denied.arrayBuffer();
    const native = await fetch(url + '/v1/search?q=black%20abaya');
    assert.equal(native.status, 200);
    assert.equal(native.headers.get('access-control-allow-origin'), null);
    assert.equal(native.headers.get('access-control-expose-headers'), null);
    assert.equal((await native.json()).status, 'unconfigured');
    const preflight = await fetch(url + '/v1/search', { method: 'OPTIONS', headers: { Origin: 'https://app.example.org',
      'Access-Control-Request-Method': 'GET' } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://app.example.org');
    assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
    assert.equal(preflight.headers.get('access-control-allow-headers'), 'Content-Type');
  } finally { await close(server); }
});
