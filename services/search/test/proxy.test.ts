import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import { canonicalIPAddress, ClientAddressError, ClientAddressPolicy, parseTrustedProxyIPs } from '../src/client-address.ts';
import { ClientRateLimiter } from '../src/rate-limit.ts';
import { createDitharServer } from '../src/server.ts';
import { SearchService } from '../src/search.ts';

test('proxy trust accepts only a bounded explicit list of exact IP literals', () => {
  assert.deepEqual(parseTrustedProxyIPs(undefined), []);
  assert.deepEqual(parseTrustedProxyIPs(''), []);
  assert.deepEqual(parseTrustedProxyIPs('127.0.0.1, ::1'), ['127.0.0.1', '::1']);
  for (const value of ['*', 'private_ranges', 'localhost', '10.0.0.0/8', '127.0.0.1:8787', '[::1]', '::/0',
    '0.0.0.0', '::', '255.255.255.255', '224.0.0.1', 'ff02::1', 'fe80::1%eth0', '127.000.0.1', '']) {
    assert.throws(() => new ClientAddressPolicy([value]), /exact unicast IP literals/, value);
  }
  assert.throws(() => new ClientAddressPolicy(parseTrustedProxyIPs('127.0.0.1,,::1')));
  assert.throws(() => new ClientAddressPolicy(Array(17).fill('127.0.0.1')), /at most 16/);
  assert.throws(() => parseTrustedProxyIPs('1'.repeat(1025)), /too long/);
});

test('canonical address identity unifies IPv6 aliases and IPv4-mapped IPv6 without accepting URL syntax', () => {
  for (const value of ['2001:DB8::1', '2001:db8:0:0:0:0:0:1']) assert.equal(canonicalIPAddress(value), '2001:db8::1');
  for (const value of ['192.0.2.7', '::ffff:192.0.2.7', '0:0:0:0:0:FFFF:c000:207']) assert.equal(canonicalIPAddress(value), '192.0.2.7');
  for (const value of ['https://8.8.8.8', '8.8.8.8:80', '[2001:db8::1]', '8.8.8.8, 1.1.1.1', 'unknown', '134744072',
    'fe80::1%eth0', ' 8.8.8.8', '8.8.8.8\r\n', '8.8.8.8/32', 'for=8.8.8.8', undefined]) assert.equal(canonicalIPAddress(value), null);
});

test('untrusted peers cannot choose identity using any forwarding header or neighboring trusted address', () => {
  const headers = ['X-Dithar-Client-IP', '8.8.8.8', 'X-Dithar-Client-IP', '1.1.1.1', 'Forwarded', 'for=9.9.9.9',
    'X-Forwarded-For', '9.9.9.9', 'X-Real-IP', '9.9.9.9', 'CF-Connecting-IP', '9.9.9.9'];
  assert.equal(new ClientAddressPolicy().resolve('::ffff:127.0.0.1', headers), '127.0.0.1');
  assert.equal(new ClientAddressPolicy(['127.0.0.2']).resolve('127.0.0.1', headers), '127.0.0.1');
});

test('a trusted peer must supply one bare address in the dedicated header, never a chain or fallback header', () => {
  const policy = new ClientAddressPolicy(['127.0.0.1']);
  assert.equal(policy.resolve('::ffff:127.0.0.1', ['X-Dithar-Client-IP', '2001:DB8::1']), '2001:db8::1');
  const rejected = [[], ['X-Forwarded-For', '8.8.8.8'], ['Forwarded', 'for=8.8.8.8'],
    ['X-Dithar-Client-IP', '8.8.8.8', 'x-dithar-client-ip', '8.8.8.8'],
    ['X-Dithar-Client-IP', '8.8.8.8, 1.1.1.1'], ['X-Dithar-Client-IP', '8.8.8.8:443'],
    ['X-Dithar-Client-IP', '[2001:db8::1]'], ['X-Dithar-Client-IP', ''], ['X-Dithar-Client-IP', 'client.example.org']];
  for (const headers of rejected) assert.throws(() => policy.resolve('127.0.0.1', headers), ClientAddressError);
});

test('limiter preserves active penalties at capacity, reuses expired slots and supplies bounded retry time', () => {
  const limiter = new ClientRateLimiter(1, 2);
  assert.deepEqual(limiter.take('client-a', 0), {allowed: true});
  assert.deepEqual(limiter.take('client-b', 1000), {allowed: true});
  assert.deepEqual(limiter.take('client-c', 1500), {allowed: false, retryAfter: 59});
  assert.deepEqual(limiter.take('client-a', 2000), {allowed: false, retryAfter: 58});
  assert.deepEqual(limiter.take('client-c', 60_000), {allowed: true});
  assert.deepEqual(limiter.take('client-b', 60_000), {allowed: false, retryAfter: 1});
  assert.deepEqual(limiter.take('client-b', 61_000), {allowed: true});
  assert.throws(() => new ClientRateLimiter(0));
});

async function start(t: {after: (fn: () => Promise<void>) => void}, trustedProxyIPs: readonly string[], maxPerMinute = 2): Promise<Server> {
  const server = createDitharServer({search: new SearchService(), trustedProxyIPs, maxPerMinute});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return server;
}

async function get(server: Server, headers: string[] = [], method = 'GET'): Promise<{status: number; headers: IncomingHttpHeaders; body: string}> {
  const address = server.address(); assert.ok(address && typeof address === 'object');
  return new Promise((resolve, reject) => {
    const req = request({hostname: '127.0.0.1', port: address.port, path: '/health', method, headers: ['Host', `127.0.0.1:${address.port}`, ...headers], agent: false}, (res) => {
      let body = '';
      res.setEncoding('utf8'); res.on('data', (chunk: string) => { body += chunk; });
      res.once('end', () => resolve({status: res.statusCode!, headers: res.headers, body}));
    });
    req.once('error', reject); req.end();
  });
}

test('real HTTP requests through a trusted peer have independent client quotas despite forged standard headers', async (t) => {
  const server = await start(t, ['127.0.0.1']);
  const alice = (spoofed: string) => ['X-Dithar-Client-IP', '192.0.2.1', 'X-Forwarded-For', spoofed, 'Forwarded', `for=${spoofed}`, 'X-Real-IP', spoofed];
  assert.equal((await get(server, alice('8.8.8.8'))).status, 200);
  assert.equal((await get(server, alice('1.1.1.1'))).status, 200);
  const limited = await get(server, alice('9.9.9.9'));
  assert.equal(limited.status, 429); assert.ok(Number(limited.headers['retry-after']) > 0);
  assert.equal((await get(server, ['X-Dithar-Client-IP', '192.0.2.2'])).status, 200);
});

test('real HTTP rejects missing, repeated and chained trusted-proxy identities before serving the endpoint', async (t) => {
  const server = await start(t, ['127.0.0.1']);
  for (const headers of [[], ['X-Forwarded-For', '192.0.2.1'], ['X-Dithar-Client-IP', '192.0.2.1, 192.0.2.2'],
    ['X-Dithar-Client-IP', '192.0.2.1', 'x-dithar-client-ip', '192.0.2.2'], ['X-Dithar-Client-IP', '192.0.2.1:443']]) {
    const response = await get(server, headers);
    assert.equal(response.status, 400, JSON.stringify(headers));
    assert.equal(JSON.parse(response.body).error, 'invalid-proxy-client-ip');
  }
  assert.equal((await get(server, ['X-Dithar-Client-IP', '192.0.2.1'])).status, 200);
});

test('real HTTP cannot reset a client quota with IPv6 spelling or IPv4-mapped aliases', async (t) => {
  const server = await start(t, ['127.0.0.1']);
  for (const [first, second, third] of [
    ['2001:db8:0:0:0:0:0:1', '2001:DB8::1', '2001:db8::1'],
    ['192.0.2.5', '::ffff:192.0.2.5', '0:0:0:0:0:ffff:c000:205'],
  ]) {
    assert.equal((await get(server, ['X-Dithar-Client-IP', first])).status, 200);
    assert.equal((await get(server, ['X-Dithar-Client-IP', second])).status, 200);
    assert.equal((await get(server, ['X-Dithar-Client-IP', third])).status, 429);
  }
});

test('real HTTP cannot gain trusted-proxy status or evade its own quota by supplying the dedicated header', async (t) => {
  for (const trust of [[], ['127.0.0.2']]) {
    const server = await start(t, trust);
    assert.equal((await get(server, ['X-Dithar-Client-IP', '192.0.2.1'])).status, 200);
    assert.equal((await get(server, ['X-Dithar-Client-IP', '192.0.2.2'])).status, 200);
    assert.equal((await get(server, ['X-Dithar-Client-IP', '192.0.2.3'])).status, 429);
  }
});

test('browser preflights obey the same trusted identity and request quota boundary', async (t) => {
  const server = await start(t, ['127.0.0.1']);
  assert.equal((await get(server, [], 'OPTIONS')).status, 400);
  const headers = ['X-Dithar-Client-IP', '192.0.2.1'];
  assert.equal((await get(server, headers, 'OPTIONS')).status, 204);
  assert.equal((await get(server, headers)).status, 200);
  assert.equal((await get(server, headers, 'OPTIONS')).status, 429);
});
