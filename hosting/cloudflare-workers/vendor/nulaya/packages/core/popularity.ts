/** Public Saudi-store popularity evidence, never a national sales ranking. */
export const POPULARITY_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export const POPULARITY_MAX_ITEMS = 12;
/** Sunday 00:00 in Riyadh; calendar weeks avoid skipping the first scheduled refresh. */
export function popularityWeekStart(now: number): number {
  const local = new Date(now + 3 * 60 * 60 * 1000);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - local.getUTCDay()) - 3 * 60 * 60 * 1000;
}
export const POPULARITY_SOURCES = [
  {id: 'seera', name: {ar: 'سيرة', en: 'Seera'}, url: 'https://seerashop.com/', origin: 'https://seerashop.com'},
  {id: 'aya', name: {ar: 'ايا', en: 'Aya'}, url: 'https://www.aya.app/collections/best-seller-on-aya', origin: 'https://www.aya.app'},
] as const;
export type PopularitySourceId = typeof POPULARITY_SOURCES[number]['id'];
export type PopularityItem = {id: string; title: string; url: string; imageUrl?: string};
export type PopularitySource = {
  id: PopularitySourceId; status: 'current' | 'stale' | 'unavailable';
  checkedAt: string | null; lastAttemptAt: string | null; items: PopularityItem[];
};
export type PopularityFeed = {
  version: 1; market: 'SA'; basis: 'merchant-bestseller-lists'; nationalRanking: false;
  salesPeriod: 'not-published'; refreshIntervalDays: 7; sources: PopularitySource[];
};
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
export function popularityText(v: unknown, max = 240): string {
  return typeof v === 'string' ? v.replace(/[^\x20-\x7e\x80-\uffff]|[\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}
export function popularityProductUrl(value: unknown, id: PopularitySourceId): string | null {
  const source = POPULARITY_SOURCES.find(s => s.id === id);
  if (!source || typeof value !== 'string' || value.length > 2048) return null;
  try {
    const u = new URL(value, source.origin);
    if (u.origin !== source.origin || u.username || u.password || !/^\/products\/[^/]+\/?$/.test(u.pathname)) return null;
    const handle = decodeURIComponent(u.pathname.split('/')[2]);
    if (!handle || /[^\x21-\x7e\x80-\uffff]|[\\/]/.test(handle) || handle === '.' || handle === '..') return null;
    // Collection popularity applies to the product, not a selected size/variant.
    u.search = ''; u.hash = '';
    return u.href;
  } catch { return null; }
}
export function popularityImageUrl(value: unknown, id: PopularitySourceId): string | undefined {
  const source = POPULARITY_SOURCES.find(s => s.id === id);
  if (!source || typeof value !== 'string' || value.length > 2048) return undefined;
  try {
    const u = new URL(value, source.origin);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash ||
      !(u.origin === source.origin && u.pathname.startsWith('/cdn/shop/') ||
        u.hostname === 'cdn.shopify.com' && u.pathname.startsWith('/s/files/'))) return undefined;
    // Drop trackers and use one bounded display size.
    const version = u.searchParams.get('v');
    u.search = ''; if (version && /^\d{1,20}$/.test(version)) u.searchParams.set('v', version);
    u.searchParams.set('width', '480');
    return u.href;
  } catch { return undefined; }
}
function date(v: unknown, now: number): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString() === v && ms <= now ? v : null;
}
/** Fail closed on invented geography, scores, periods, origins, duplicates and future dates. */
export function parsePopularityFeed(input: unknown, now = Date.now()): PopularityFeed {
  if (!Number.isFinite(now) || !object(input) || input.version !== 1 || input.market !== 'SA' ||
    input.basis !== 'merchant-bestseller-lists' || input.nationalRanking !== false ||
    input.salesPeriod !== 'not-published' || input.refreshIntervalDays !== 7 || !Array.isArray(input.sources) ||
    input.sources.length !== POPULARITY_SOURCES.length) throw new Error('INVALID_POPULARITY_FEED');
  const seen = new Set<string>();
  const sources = input.sources.map(raw => {
    if (!object(raw) || !POPULARITY_SOURCES.some(s => s.id === raw.id) || seen.has(String(raw.id)) ||
      !['current', 'stale', 'unavailable'].includes(String(raw.status)) || !Array.isArray(raw.items) ||
      raw.items.length > POPULARITY_MAX_ITEMS) throw new Error('INVALID_POPULARITY_SOURCE');
    const id = raw.id as PopularitySourceId;
    seen.add(id);
    const checkedAt = raw.checkedAt === null ? null : date(raw.checkedAt, now);
    const lastAttemptAt = raw.lastAttemptAt === null ? null : date(raw.lastAttemptAt, now);
    if (raw.checkedAt !== null && !checkedAt || raw.lastAttemptAt !== null && !lastAttemptAt ||
      checkedAt && (!lastAttemptAt || lastAttemptAt < checkedAt) ||
      raw.status !== 'unavailable' && !checkedAt || raw.status === 'unavailable' && (checkedAt || raw.items.length) ||
      raw.status !== 'unavailable' && !raw.items.length) throw new Error('INVALID_POPULARITY_DATES');
    const itemUrls = new Set<string>(), itemIds = new Set<string>();
    const items = raw.items.map((item): PopularityItem => {
      if (!object(item)) throw new Error('INVALID_POPULARITY_ITEM');
      const title = popularityText(item.title), url = popularityProductUrl(item.url, id);
      if (!title || title !== item.title || !url || url !== item.url || itemUrls.has(url) ||
        typeof item.id !== 'string' || itemIds.has(String(item.id)) || !new RegExp('^popular-' + id + '-[a-f0-9]{24}$').test(item.id))
        throw new Error('INVALID_POPULARITY_ITEM');
      itemUrls.add(url); itemIds.add(item.id);
      const imageUrl = popularityImageUrl(item.imageUrl, id);
      if (item.imageUrl !== undefined && (!imageUrl || imageUrl !== item.imageUrl)) throw new Error('INVALID_POPULARITY_IMAGE');
      return {id: item.id, title, url, ...(imageUrl ? {imageUrl} : {})};
    });
    const status = raw.status === 'current' && checkedAt && now - Date.parse(checkedAt) >= POPULARITY_WEEK_MS
      ? 'stale' : raw.status as PopularitySource['status'];
    return {id, status, checkedAt, lastAttemptAt, items};
  });
  return {version: 1, market: 'SA', basis: 'merchant-bestseller-lists', nationalRanking: false,
    salesPeriod: 'not-published', refreshIntervalDays: 7, sources};
}
export function emptyPopularityFeed(): PopularityFeed {
  return {version: 1, market: 'SA', basis: 'merchant-bestseller-lists', nationalRanking: false,
    salesPeriod: 'not-published', refreshIntervalDays: 7,
    sources: POPULARITY_SOURCES.map(s => ({id: s.id, status: 'unavailable', checkedAt: null, lastAttemptAt: null, items: []}))};
}
