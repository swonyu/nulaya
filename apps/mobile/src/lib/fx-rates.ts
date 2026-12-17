export type SarRate = Readonly<{ base: string; quote: 'SAR'; rate: number; date: string }>;
export const FX_SOURCE_URL = 'https://frankfurter.dev/';
const DAY = 86_400_000;
const VALID_FOR_DAYS = 3;
const currencyCode = (value: string) => /^[A-Z]{3}$/.test(value) && value !== 'SAR';
const riyadhDay = (now: number) => new Date(now + 3 * 3_600_000).toISOString().slice(0, 10);

/** Reference conversion only. Never rewrite merchant prices, totals or targets. */
export function parseSarRate(input: unknown, currency: string, now = Date.now()): SarRate | null {
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime()) || !currencyCode(currency) || !input || typeof input !== 'object' || Array.isArray(input)) return null;
  const row = input as Record<string, unknown>;
  if (row.base !== currency || row.quote !== 'SAR' || typeof row.rate !== 'number' ||
    !Number.isFinite(row.rate) || row.rate <= 0 || row.rate > 1e8 ||
    typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) return null;
  const stamp = Date.parse(row.date + 'T00:00:00.000Z');
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== row.date) return null;
  const today = Date.parse(riyadhDay(now) + 'T00:00:00.000Z');
  if (stamp > today || today - stamp > VALID_FOR_DAYS * DAY) return null;
  return Object.freeze({ base: currency, quote: 'SAR', rate: row.rate, date: row.date });
}

export function estimatedSarHalalas(amountHundredths: number | null, currency: string, rate: SarRate | null, now = Date.now()): number | null {
  if (!Number.isSafeInteger(amountHundredths) || amountHundredths === null || amountHundredths < 0 ||
    !rate || !parseSarRate(rate, currency, now)) return null;
  const amount = Math.round(amountHundredths * rate.rate);
  return Number.isSafeInteger(amount) && amount >= 0 && (amountHundredths === 0 || amount > 0) ? amount : null;
}

/** One in-flight request per currency; six-hour success cache, ten-minute failure backoff.
 * Requests contain only a currency pair, never product links, searches or user data.
 * No background polling and no paid API key. Memory only, bounded to 32 currencies.
 */
export function createSarRateCache(fetcher: typeof fetch = fetch, clock = Date.now) {
  type Entry = { value: SarRate | null; expires: number; pending?: Promise<SarRate | null> };
  const cache = new Map<string, Entry>();
  let blockedUntil = 0;
  const load = (currency: string): Promise<SarRate | null> => {
    if (!currencyCode(currency)) return Promise.resolve(null);
    const now = clock(), old = cache.get(currency);
    if (old?.pending) return old.pending;
    if (old && now < old.expires) return Promise.resolve(old.value ? parseSarRate(old.value, currency, now) : null);
    if (now < blockedUntil) return Promise.resolve(null);
    if (cache.size >= 32 && !cache.has(currency)) {
      const evict = [...cache].find(([, entry]) => !entry.pending);
      if (!evict) return Promise.resolve(null);
      cache.delete(evict[0]);
    }
    const entry: Entry = { value: null, expires: 0 };
    cache.set(currency, entry);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    entry.pending = Promise.resolve().then(async () => {
      try {
        const response = await fetcher('https://api.frankfurter.dev/v2/rate/' + currency.toLowerCase() + '/sar',
          { method: 'GET', headers: { Accept: 'application/json' }, credentials: 'omit', redirect: 'error', signal: controller.signal });
        if (response.status === 403) blockedUntil = Infinity;
        if (response.status === 429) {
          const retry = response.headers.get('retry-after')?.trim() ?? '';
          const until = /^\d+$/.test(retry) ? clock() + Number(retry) * 1000 : Date.parse(retry);
          blockedUntil = Math.max(clock() + 3_600_000, Number.isFinite(until) ? until : 0);
        }
        if (!response.ok || Number(response.headers.get('content-length') || 0) > 4096) throw new Error('FX_UNAVAILABLE');
        const text = await response.text();
        if (text.length > 4096) throw new Error('FX_RESPONSE_TOO_LARGE');
        entry.value = parseSarRate(JSON.parse(text), currency, clock());
      } catch {
        entry.value = null;
      } finally {
        clearTimeout(timer);
        entry.expires = clock() + (entry.value ? 6 * 3_600_000 : 10 * 60_000);
        entry.pending = undefined;
      }
      return entry.value;
    });
    return entry.pending;
  };
  return { load };
}
