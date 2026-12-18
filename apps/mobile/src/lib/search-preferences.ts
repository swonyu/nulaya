import { cleanQuery, merchantCatalogProductURL, MAX_SEARCH_QUERY_LENGTH, normalizeDigits, truncateUtf16, type Language } from '../../../../packages/core/index.ts';
import { parseMeasurement } from './measurements.ts';
import { discoverShades } from './discover-options.ts';

/** Search suggestions only: they do not assert a shop's stock, fit or fabric properties. */
export const searchOptions = {
  fabric: [
    ['كريب', 'Crepe'], ['كتان', 'Linen'], ['مخمل', 'Velvet'],
    ['حرير', 'Silk'], ['قطن', 'Cotton'], ['ساتان', 'Satin'], ['نيدا', 'Nida'],
  ],
  color: [
    ...discoverShades.map(({ ar, en }) => [ar, en] as const),
    // Keep the full Search palette available beyond the shorter home selection.
    ['بنفسجي فاتح', 'Lilac'], ['أخضر رمادي', 'Sage'], ['وردي فاتح', 'Blush'],
    ['أزرق', 'Blue'], ['رمادي', 'Grey'],
  ],
  occasion: [
    ['يومية', 'Everyday'], ['للدوام', 'Work'], ['للجامعة', 'University'],
    ['مناسبات', 'Occasion'], ['سفر', 'Travel'],
  ],
  season: [['صيفية', 'Summer'], ['شتوية', 'Winter']],
  cut: [['فراشة', 'Butterfly'], ['بشت', 'Bisht'], ['كلوش', 'Flared']],
  closure: [['مفتوحة', 'Open front'], ['مغلقة', 'Closed front']],
} as const;

export type SearchPreferenceKey = keyof typeof searchOptions;
export type SearchPreferences = Record<SearchPreferenceKey | 'budget' | 'lengthCm', string>;
export const blankSearchPreferences: SearchPreferences = {
  fabric: '', color: '', occasion: '', season: '', cut: '', closure: '', budget: '', lengthCm: '',
};
export const searchPreferenceTitles: Record<SearchPreferenceKey, readonly [string, string]> = {
  fabric: ['القماش', 'Fabric'], color: ['الألوان والنقشات', 'Colours and patterns'],
  occasion: ['المناسبة', 'Occasion'], season: ['الموسم', 'Season'], cut: ['القَصّة', 'Cut'], closure: ['الإغلاق', 'Front opening'],
};

// Historical labels resolve to the same canonical colour, with clearer display copy.
// The ambiguous old word وردي remains Pink; explicit Blush is still its own choice.
const legacyColorNames = [
  ['سوداء', 'Black'], ['أخضر مريمي', 'Sage'], ['ساج', 'Sage'],
  ['ليلكي', 'Lilac'], ['ليلاك', 'Lilac'],
] as const;

export function searchPreferenceLabel(key: SearchPreferenceKey, value: string, language: Language) {
  const lookupValue = key === 'color'
    ? legacyColorNames.find(([label]) => label === value)?.[1] ?? value : value;
  const match = searchOptions[key].find(([ar, en]) => lookupValue === ar || lookupValue === en);
  return match ? match[language === 'ar' ? 0 : 1] : '';
}

/** Whole-riyal search preference. Reject the complete invalid input, never a plausible prefix. */
export function parseSearchBudget(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = normalizeDigits(value).trim();
  if (!normalized) return '';
  if (!/^[0-9]{1,5}$/.test(normalized)) return null;
  const amount = Number(normalized);
  return amount >= 1 && amount <= 99_999 ? String(amount) : null;
}

/** Optional centimetre search phrase. Same bounds and canonical form as a garment note, without storing one. */
export function parseSearchLength(value: unknown): string | null {
  // Note parsing trims newlines. A search length must reject the whole entry when a control is injected.
  if (typeof value === 'string' && /[^\x20-\x7e\x80-\uffff]/.test(value)) return null;
  const parsed = parseMeasurement('lengthCm', value);
  if (parsed.status === 'empty') return '';
  if (parsed.status === 'invalid') return null;
  return parsed.value;
}

export function buildSearchQuery(query: string, preferences: SearchPreferences, language: Language) {
  const keys = Object.keys(searchOptions) as SearchPreferenceKey[];
  const budget = parseSearchBudget(preferences.budget);
  if (budget === null) throw new RangeError('Search budget must be a whole-riyal amount from 1 to 99999, or blank.');
  const length = parseSearchLength(preferences.lengthCm);
  if (length === null) throw new RangeError('Search length must be from 30 to 220 cm, with at most two decimals, or blank.');
  const refinements = cleanQuery([
    ...keys.map(key => {
      const label = searchPreferenceLabel(key, preferences[key], language);
      return key === 'color' && label === 'نقشات' ? 'منقوشة' : label;
    }),
    budget ? language === 'ar' ? `حتى ${budget} ريال` : `up to ${budget} SAR` : '',
    length ? language === 'ar' ? `طول ${length} سم` : `length ${length} cm` : '',
  ].filter(Boolean).join(' '));
  // Preserve every selected refinement inside the exact bound used by the API client.
  // The exact submitted phrase is displayed above results; no invisible filters are implied.
  const available = Math.max(0, MAX_SEARCH_QUERY_LENGTH - refinements.length - (refinements ? 1 : 0));
  // Validate the complete input before cleaning/truncation can hide a selector or text.
  const trimmed = query.trim();
  const productURL = /^\S+$/u.test(trimmed) ? merchantCatalogProductURL(trimmed) : undefined;
  const base = truncateUtf16(productURL ?? cleanQuery(query), available).trimEnd();
  return cleanQuery([base, refinements].filter(Boolean).join(' '));
}
