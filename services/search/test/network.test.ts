import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublicAddress, publicURL, SafeHttpClient, AccessError } from '../src/network.ts';
import type { Transport } from '../src/network.ts';

const publicResolve = async () => [{address: '93.184.216.34', family: 4}];
const ok: Transport = async (url) => ({status: 200, headers: {'content-type': 'text/html'}, body: 'ok', url: url.href});

test('private, loopback, metadata, documentation and IPv6 transition addresses are rejected', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '100.64.0.1', '169.254.169.254', '172.31.255.1', '192.168.1.2', '192.0.2.1', '198.19.0.1', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1', '::ffff:8.8.8.8', '2001:db8::1', '2001:0db8::1', '2001:0000::1', '2002:0808:0808::1', '3fff:fff::1'])
    assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '93.184.216.34', '2606:4700:4700::1111', '2001:4860:4860::8888']) assert.equal(isPublicAddress(address), true, address);
});

test('URL parser rejects credential, scheme, encoded-IP, local and nonstandard-port attacks', () => {
  for (const url of ['http://shop.sa/p', 'file:///etc/passwd', 'https://user:password@shop.sa/p', 'https://127.1/p', 'https://2130706433/p', 'https://0x7f000001/p', 'https://[::1]/p', 'https://localhost./p', 'https://printer.local/p', 'https://shop.sa:8080/p', 'https://shop.sa\\@127.0.0.1/p', 'https://shop.sa/\n'])
    assert.throws(() => publicURL(url), AccessError, url);
  assert.equal(publicURL('https://shop.sa/abaya?size=56#reviews').href, 'https://shop.sa/abaya?size=56');
});

test('DNS results containing even one private address never reach transport', async () => {
  let requests = 0;
  const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}, {address: '10.0.0.1', family: 4}], transport: async () => { requests++; throw Error(); }});
  await assert.rejects(client.get('https://shop.sa/p'), {code: 'blocked-address'});
  assert.equal(requests, 0);
});

test('DNS resolution is pinned to transport address, never looked up again by transport', async () => {
  let resolutions = 0;
  const client = new SafeHttpClient({resolve: async () => { resolutions++; return publicResolve(); }, transport: async (url, options) => {
    assert.deepEqual(options.address, {address: '93.184.216.34', family: 4}); return ok(url, options);
  }});
  await client.get('https://shop.sa/p');
  assert.equal(resolutions, 1);
});

test('redirect to metadata address is stopped before second request', async () => {
  let requests = 0;
  const client = new SafeHttpClient({resolve: publicResolve, transport: async (url) => {
    requests++; return {status: 302, headers: {location: 'https://169.254.169.254/latest/meta-data/'}, body: '', url: url.href};
  }});
  await assert.rejects(client.get('https://shop.sa/p'), {code: 'blocked-address'});
  assert.equal(requests, 1);
});

test('redirect hostname resolving to a private address is stopped', async () => {
  let requests = 0;
  const client = new SafeHttpClient({resolve: async (host) => host === 'next.sa' ? [{address: '127.0.0.1', family: 4}] : publicResolve(), transport: async (url) => {
    requests++; return {status: 301, headers: {location: 'https://next.sa/p'}, body: '', url: url.href};
  }});
  await assert.rejects(client.get('https://shop.sa/p'), {code: 'blocked-address'});
  assert.equal(requests, 1);
});

test('relative redirects are resolved and beforeRequest gates every path', async () => {
  const gated: string[] = [];
  const client = new SafeHttpClient({resolve: publicResolve, transport: async (url, opts) => url.pathname === '/p'
    ? {status: 302, headers: {location: '/private'}, body: '', url: url.href} : ok(url, opts)});
  await assert.rejects(client.get('https://shop.sa/p', {beforeRequest: async (url) => {
    gated.push(url.pathname); if (url.pathname === '/private') throw new AccessError('robots-blocked', 'blocked');
  }}), {code: 'robots-blocked'});
  assert.deepEqual(gated, ['/p', '/private']);
});

test('oversized responses and redirect loops fail with explicit limits', async () => {
  const huge = new SafeHttpClient({resolve: publicResolve, transport: async (url) => ({status: 200, headers: {}, body: '123456', url: url.href})});
  await assert.rejects(huge.get('https://shop.sa/p', {maxBytes: 5}), {code: 'response-too-large'});
  const loop = new SafeHttpClient({resolve: publicResolve, transport: async (url) => ({status: 302, headers: {location: '/p'}, body: '', url: url.href})});
  await assert.rejects(loop.get('https://shop.sa/p', {maxRedirects: 2}), {code: 'too-many-redirects'});
});

test('a stalled DNS resolver times out within request budget', async () => {
  const client = new SafeHttpClient({resolve: () => new Promise(() => {}), transport: ok});
  await assert.rejects(client.get('https://shop.sa/p', {timeoutMs: 20}), {code: 'timeout'});
});
