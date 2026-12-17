import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { searchWeb } from './api.ts';
import { searchFailureNotice } from './search-failure-notice.ts';

const originalFetch = globalThis.fetch;
const originalOrigin = process.env.EXPO_PUBLIC_API_URL;
beforeEach(() => { process.env.EXPO_PUBLIC_API_URL = 'https://api.example.org'; });
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalOrigin === undefined) delete process.env.EXPO_PUBLIC_API_URL;
  else process.env.EXPO_PUBLIC_API_URL = originalOrigin;
});

async function failedSearch() {
  try { await searchWeb('black abaya', 'en', 1, undefined, 'web'); }
  catch (error) {
    assert.ok(error instanceof Error);
    return { error: error as Error & { retryAfter?: unknown }, notice: searchFailureNotice(error) };
  }
  assert.fail('Expected the actual API client to reject the HTTP response');
}

test('actual HTTP 429 preserves exact numeric waits and produces bilingual notices without rounding down', async () => {
  for (const [header, seconds, english, arabic] of [
    ['120', 120, '2 minutes', 'دقيقتين'],
    ['3600', 3600, '1 hour', 'ساعة واحدة'],
    ['121', 121, '121 seconds', '١٢١ ثانية'],
    ['103', 103, '103 seconds', '١٠٣ ثوانٍ'],
    ['6180', 6180, '103 minutes', '١٠٣ دقائق'],
    ['370800', 370800, '103 hours', '١٠٣ ساعات'],
    ['10800', 10800, '3 hours', '٣ ساعات'],
    ['1', 1, '1 second', 'ثانية واحدة'],
    ['2', 2, '2 seconds', 'ثانيتين'],
  ] as const) {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return new Response(null, { status: 429, headers: { 'Retry-After': header } }); };
    const { error, notice } = await failedSearch();
    assert.equal(error.message, 'HTTP_429');
    assert.deepEqual(error.retryAfter, { kind: 'known', seconds });
    assert.ok(notice.en.includes(english), notice.en);
    assert.ok(notice.ar.includes(arabic), notice.ar);
    assert.match(notice.en, /^When this search failed,/);
    assert.match(notice.ar, /^عند تعذّر هذا البحث/);
    assert.doesNotMatch(notice.en, /countdown|seconds left|automatically|Wait a little/i);
    assert.equal(calls, 1, 'One requested search must not automatically retry');
    assert.deepEqual(searchFailureNotice(error), notice, 'Stored errors retain both locale strings');
  }
});

test('HTTP-date waits use the observation clock and accept the three HTTP date forms', async (context) => {
  context.mock.method(Date, 'now', () => Date.UTC(2026, 10, 17, 19, 20, 0));
  for (const header of [
    'Tue, 17 Nov 2026 19:22:00 GMT',
    'Tuesday, 17-Nov-26 19:22:00 GMT',
    'Tue Nov 17 19:22:00 2026',
  ]) {
    globalThis.fetch = async () => new Response(null, { status: 429, headers: { 'Retry-After': header } });
    const { error, notice } = await failedSearch();
    assert.deepEqual(error.retryAfter, { kind: 'known', seconds: 120 });
    assert.match(notice.en, /requested a wait of 2 minutes/);
    assert.match(notice.ar, /طلبت الخدمة الانتظار لمدة دقيقتين/);
  }
});

test('zero and elapsed HTTP-date waits do not invent a positive retry delay', async (context) => {
  context.mock.method(Date, 'now', () => Date.UTC(2026, 10, 17, 19, 20, 0));
  for (const header of ['0', 'Tue, 17 Nov 2026 19:19:00 GMT']) {
    globalThis.fetch = async () => new Response(null, { status: 429, headers: { 'Retry-After': header } });
    const { error, notice } = await failedSearch();
    assert.deepEqual(error.retryAfter, { kind: 'known', seconds: 0 });
    assert.match(notice.en, /You can try again/);
    assert.match(notice.ar, /يمكنك المحاولة مجددًا/);
    assert.doesNotMatch(notice.en, /2 seconds|wait of|Wait a little/);
  }
});

test('missing and malformed Retry-After remain unknown without exposing raw headers or bodies', async () => {
  for (const header of [null, '', '-1', '1.5', '1e2', 'Infinity', '2026-11-17', 'private-secret diagnostic',
    'Wed, 31 Feb 2027 19:22:00 GMT', 'Tue, 17 Nov 2026 19:60:00 GMT', 'Wed, 17 Nov 2026 19:22:00 GMT']) {
    globalThis.fetch = async () => new Response('private-body-secret invalid-json', {
      status: 429, headers: header === null ? {} : { 'Retry-After': header },
    });
    const { error, notice } = await failedSearch();
    assert.deepEqual(error.retryAfter, { kind: 'unknown' }, String(header));
    assert.match(notice.en, /Too many searches.*Try again later/);
    assert.match(notice.ar, /طلبات البحث كثيرة.*حاولي لاحقًا/);
    assert.doesNotMatch(JSON.stringify({ error, notice }), /private-|Infinity|invalid-json/);
    assert.doesNotMatch(notice.en, /2 seconds|wait of|Wait a little/);
  }
});

test('unrepresentable waits are distinct from unknown and are never shortened to a small wait', async (context) => {
  context.mock.method(Date, 'now', () => Date.UTC(2026, 10, 17, 19, 20, 0));
  for (const header of ['9'.repeat(80), '31536001', 'Tue, 17 Nov 2099 19:22:00 GMT']) {
    // 17 November 2099 is a Tuesday; it is syntactically valid but outside the public bound.
    globalThis.fetch = async () => new Response(null, { status: 429, headers: { 'Retry-After': header } });
    const { error, notice } = await failedSearch();
    assert.deepEqual(error.retryAfter, { kind: 'unrepresentable' });
    assert.match(notice.en, /Try again later/);
    assert.doesNotMatch(notice.en, /2 seconds|wait of|Wait a little|\d/);
  }
});

test('Retry-After metadata is limited to HTTP429 and the existing HTTP error classifications survive', async () => {
  for (const status of [400, 401, 408, 500, 503, 504]) {
    globalThis.fetch = async () => new Response(null, { status, headers: { 'Retry-After': '120' } });
    const { error, notice } = await failedSearch();
    assert.equal(error.message, 'HTTP_' + status);
    assert.equal(error.retryAfter, undefined);
    assert.doesNotMatch(notice.en, /2 minutes|requested a wait/);
  }
});

test('a notice rejects forged or invalid typed wait metadata instead of trusting it', () => {
  for (const retryAfter of [null, [], { kind: 'known', seconds: -1 }, { kind: 'known', seconds: 1.5 },
    { kind: 'known', seconds: NaN }, { kind: 'known', seconds: Infinity }, { kind: 'known', seconds: 31536001 },
    { kind: 'known', seconds: '120' }, { kind: 'unknown', seconds: 120 }, { kind: 'unrepresentable', seconds: 2 }]) {
    const notice = searchFailureNotice({ message: 'HTTP_429', retryAfter });
    assert.match(notice.en, /Too many searches.*Try again later/);
    assert.doesNotMatch(notice.en, /requested a wait|Wait a little/);
  }
});

test('mixed HTTP200 partial search retains useful rows and coverage when optional cooldown metadata is present', async () => {
  const observedAt = new Date().toISOString();
  globalThis.fetch = async () => Response.json({
    status: 'partial',
    results: [{ id: 'merchant-result', title: 'Black abaya', url: 'https://shop.example.org/abaya',
      snippet: 'A public product page', engines: ['fixture'], observedAt, verification: 'search-result' }],
    nextPage: 2,
    warnings: ['provider-rate-limited'],
    providerCooldown: { allRequestsLimited: false, retryAfterSeconds: 120 },
    coverage: { sources: [{ source: 'web', status: 'partial', queriedLanguages: ['ar', 'en'] }],
      queriedLanguages: ['ar', 'en'], queries: ['black abaya'] },
  });
  const result = await searchWeb('black abaya', 'en', 1, undefined, 'web');
  assert.equal(result.status, 'partial');
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].url, 'https://shop.example.org/abaya');
  assert.equal(result.results[0].observedAt, observedAt);
  assert.equal(result.nextPage, 2);
  assert.deepEqual(result.warnings, ['provider-rate-limited']);
  assert.deepEqual(result.coverage.sources, [{ source: 'web', status: 'partial', queriedLanguages: ['ar', 'en'] }]);
  assert.equal(result.coverage.complete, false);
  assert.equal('providerCooldown' in result, false, 'The current UI does not consume this optional envelope field');
});

test('real loopback HTTP429 reaches the actual API and notice without an automatic two-second retry', async () => {
  let calls = 0;
  const server = createServer((request, response) => {
    if (new URL(request.url ?? '/', 'http://127.0.0.1').pathname === '/v1/search') calls++;
    response.writeHead(429, { 'Retry-After': '120', 'Content-Type': 'application/json' });
    response.end('{"error":"synthetic-provider-limit"}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const globals = globalThis as typeof globalThis & { __DEV__?: boolean };
  const originalDev = globals.__DEV__;
  globals.__DEV__ = true;
  process.env.EXPO_PUBLIC_API_URL = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  globalThis.fetch = originalFetch;
  try {
    // Preview tooling can probe the listener without making a product search.
    const preview = await originalFetch(process.env.EXPO_PUBLIC_API_URL + '/');
    await preview.arrayBuffer();
    const { error, notice } = await failedSearch();
    assert.deepEqual(error.retryAfter, { kind: 'known', seconds: 120 });
    assert.match(notice.en, /requested a wait of 2 minutes/);
    assert.match(notice.ar, /الانتظار لمدة دقيقتين/);
    await delay(2100);
    assert.equal(calls, 1, 'No automatic retry runs after the unrelated old two-second admission hint');
    assert.deepEqual((await failedSearch()).error.retryAfter, { kind: 'known', seconds: 120 });
    assert.equal(calls, 2, 'An explicit caller retry remains an explicit request');
  } finally {
    if (originalDev === undefined) delete globals.__DEV__; else globals.__DEV__ = originalDev;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
