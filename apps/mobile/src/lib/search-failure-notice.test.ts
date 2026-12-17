import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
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

async function failedSearch(signal?: AbortSignal) {
  try {
    await searchWeb('black abaya', 'en', 1, signal, 'web');
  } catch (error) {
    return { error, notice: searchFailureNotice(error) };
  }
  assert.fail('Expected the actual search API client to reject this response');
}

test('actual HTTP 429 and 503 failures describe throttling and service capacity, without inventing a connection failure', async () => {
  for (const [status, english, arabic] of [
    [429, /Too many searches.*Try again later/, /طلبات البحث كثيرة.*حاولي لاحقًا/],
    [503, /busy or temporarily unavailable/, /مشغولة أو غير متاحة مؤقتًا/],
  ] as const) {
    globalThis.fetch = async () => new Response(null, { status });
    const { error, notice } = await failedSearch();
    assert.equal((error as Error).message, `HTTP_${status}`);
    assert.match(notice.en, english);
    assert.match(notice.ar, arabic);
    assert.doesNotMatch(notice.en, /connection|no matches/i);
  }
});

test('actual content-type, JSON, schema and response size failures remain unreadable-response outcomes', async () => {
  const responses = [
    () => new Response('<html>Unavailable</html>', { headers: { 'Content-Type': 'text/html' } }),
    () => new Response('{invalid', { headers: { 'Content-Type': 'application/json' } }),
    () => Response.json({ status: 'ok', results: 'invalid' }),
    () => new Response('{}', { headers: { 'Content-Type': 'application/json', 'Content-Length': '2000001' } }),
  ];
  for (const response of responses) {
    globalThis.fetch = async () => response();
    const { notice } = await failedSearch();
    assert.match(notice.en, /response the app could not read/);
    assert.match(notice.ar, /تعذّرت قراءة ردّ خدمة البحث/);
    assert.doesNotMatch(notice.en, /connection|no matches/i);
  }
});

test('the API client deadline produces a timeout while leaving its caller signal active', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const caller = new AbortController();
  globalThis.fetch = async (_input, init) => new Promise<Response>((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  });
  const pending = failedSearch(caller.signal);
  context.mock.timers.tick(22_000);
  const { error, notice } = await pending;
  assert.equal((error as Error).name, 'AbortError');
  assert.equal(caller.signal.aborted, false, 'The screen can distinguish the API deadline from its own cancellation');
  assert.match(notice.en, /took too long/);
  assert.match(notice.ar, /استغرق البحث وقتًا أطول/);
});

test('explicit caller cancellation remains visible to the screen guard', async () => {
  const caller = new AbortController();
  globalThis.fetch = async (_input, init) => new Promise<Response>((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  });
  const pending = failedSearch(caller.signal);
  caller.abort();
  const { error } = await pending;
  assert.equal((error as Error).name, 'AbortError');
  assert.equal(caller.signal.aborted, true, 'Cancellation must be suppressed by the screen, not displayed as a timeout');
});

test('unconfigured search does not attempt transport and remains distinct from unavailable service responses', async () => {
  delete process.env.EXPO_PUBLIC_API_URL;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new TypeError('Unexpected network access'); };
  const { notice } = await failedSearch();
  assert.equal(calls, 0);
  assert.match(notice.en, /not available in this version/);
  assert.match(notice.ar, /غير متاح في هذه النسخة/);
  process.env.EXPO_PUBLIC_API_URL = 'https://api.example.org';
  for (const status of ['unconfigured', 'unavailable'] as const) {
    globalThis.fetch = async () => Response.json({ status, results: [] });
    const response = await searchWeb('black abaya', 'en');
    const serviceNotice = searchFailureNotice(response.status);
    assert.match(serviceNotice.en, status === 'unconfigured' ? /not available in this version/ : /service is unavailable right now/);
    assert.doesNotMatch(serviceNotice.en, /connection|no matches/i);
  }
});

test('actual network failures and server deadlines retain different recovery messages without exposing raw errors', async () => {
  globalThis.fetch = async () => { throw new TypeError('Network request failed: private internal diagnostic'); };
  const { notice } = await failedSearch();
  assert.match(notice.en, /connection failed.*Check your connection/);
  assert.match(notice.ar, /تحقّقي من اتصالك/);
  assert.doesNotMatch(notice.en, /private internal diagnostic/);
  for (const status of [408, 504]) {
    globalThis.fetch = async () => new Response(null, { status });
    assert.match((await failedSearch()).notice.en, /took too long/);
  }
  globalThis.fetch = async () => new Response(null, { status: 502 });
  assert.match((await failedSearch()).notice.en, /service is unavailable right now/);
});

test('unrecognized errors do not invent network trouble, empty results or raw diagnostic text', () => {
  for (const error of [undefined, null, new Error('secret diagnostic'), { message: 'unexpected', name: 42 }]) {
    const notice = searchFailureNotice(error);
    assert.match(notice.en, /Search could not be completed/);
    assert.match(notice.ar, /تعذّر إكمال البحث/);
    assert.doesNotMatch(notice.en, /secret|unexpected|network|connection|no matches/i);
  }
});
