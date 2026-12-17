import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSarRate, estimatedSarHalalas, createSarRateCache } from './fx-rates.ts';
const now = Date.parse('2026-11-18T10:00:00Z');
const row = { base: 'USD', quote: 'SAR', rate: 3.75, date: '2026-11-18' };
test('conversion rounds to halalas without changing source units or creating a zero-price estimate', () => {
  const rate = parseSarRate(row, 'USD', now);
  assert.equal(estimatedSarHalalas(12345, 'USD', rate, now), 46294);
  assert.equal(estimatedSarHalalas(0, 'USD', rate, now), 0);
  assert.equal(estimatedSarHalalas(1, 'USD', { ...row, rate: 0.0001, quote: 'SAR' }, now), null);
  for (const value of [null, NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER])
    assert.equal(estimatedSarHalalas(value, 'USD', rate, now), null);
  assert.deepEqual(row, { base: 'USD', quote: 'SAR', rate: 3.75, date: '2026-11-18' });
});
test('wrong direction, wrong currency, malformed, stale and future references are rejected', () => {
  for (const patch of [
    { base: 'SAR', quote: 'USD' }, { base: 'AED' }, { quote: 'AED' }, { rate: 0 }, { rate: -1 },
    { rate: Infinity }, { rate: '3.75' }, { rate: 1e9 }, { date: '2026-11-19' },
    { date: '2026-11-14' }, { date: '2026-02-30' }, { date: 'today' },
  ]) assert.equal(parseSarRate({ ...row, ...patch }, 'USD', now), null);
  assert.ok(parseSarRate({ ...row, date: '2026-11-15' }, 'USD', now));
  assert.equal(estimatedSarHalalas(10000, 'AED', parseSarRate(row, 'USD', now), now), null);
  assert.equal(parseSarRate(row, '../USD', now), null);
  assert.equal(parseSarRate(row, 'USD', Infinity), null);
});
test('Riyadh midnight is used for dated references', () => {
  assert.ok(parseSarRate({ ...row, date: '2026-11-19' }, 'USD', Date.parse('2026-11-18T21:00:00Z')));
  assert.equal(parseSarRate({ ...row, date: '2026-11-19' }, 'USD', Date.parse('2026-11-18T20:59:59Z')), null);
});
test('concurrent cards share one anonymous request and retain a six-hour cache', async () => {
  let calls = 0, clock = now;
  const cache = createSarRateCache((async (url: string | URL | Request, init?: RequestInit) => {
    calls++;
    assert.equal(url, 'https://api.frankfurter.dev/v2/rate/usd/sar');
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.body, undefined);
    return new Response(JSON.stringify(row), { status: 200 });
  }) as typeof fetch, () => clock);
  const values = await Promise.all(Array.from({ length: 20 }, () => cache.load('USD')));
  assert.equal(calls, 1); assert.ok(values.every(value => value?.rate === 3.75));
  clock += 5 * 3_600_000; await cache.load('USD'); assert.equal(calls, 1);
  clock += 3_600_000; await cache.load('USD'); assert.equal(calls, 2);
  await cache.load('SAR'); await cache.load('../USD'); assert.equal(calls, 2);
});
test('failed or malformed responses use backoff and never reuse an expired rate', async () => {
  for (const response of [
    () => new Response('x'.repeat(4097), { status: 200 }),
    () => new Response(JSON.stringify({ ...row, date: '2026-11-14' })),
    () => new Response(JSON.stringify({ ...row, quote: 'AED' })),
    () => { throw new Error('Offline'); },
  ]) {
    let calls = 0, clock = now;
    const cache = createSarRateCache((async () => { calls++; return response(); }) as typeof fetch, () => clock);
    assert.equal(await cache.load('USD'), null); assert.equal(await cache.load('USD'), null); assert.equal(calls, 1);
    clock += 600_000; assert.equal(await cache.load('USD'), null); assert.equal(calls, 2);
  }
});

test('rate limiting blocks other currencies too and respects a longer Retry-After', async () => {
  let calls = 0, clock = now;
  const cache = createSarRateCache((async () => {
    calls++; return new Response('', { status: 429, headers: { 'retry-after': '7200' } });
  }) as typeof fetch, () => clock);
  assert.equal(await cache.load('USD'), null);
  clock += 3_600_000;
  assert.equal(await cache.load('EUR'), null);
  assert.equal(await cache.load('USD'), null);
  assert.equal(calls, 1);
  clock += 3_600_000;
  await cache.load('EUR'); assert.equal(calls, 2);
});
test('an access denial stops further requests for the session', async () => {
  let calls = 0;
  const cache = createSarRateCache((async () => { calls++; return new Response('', { status: 403 }); }) as typeof fetch, () => now);
  await cache.load('USD'); await cache.load('EUR'); assert.equal(calls, 1);
});
test('a synchronous transport exception still obeys expiry and can recover', async () => {
  let calls = 0, clock = now;
  const cache = createSarRateCache((() => { calls++; throw new Error('Transport unavailable'); }) as typeof fetch, () => clock);
  await cache.load('USD'); clock += 600_000; await cache.load('USD'); assert.equal(calls, 2);
});
