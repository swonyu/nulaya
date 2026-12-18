/**
 * Dithar's dependency-free shopping domain.
 * Amounts are integer halalas. Missing information stays missing.
 * This module performs no network, storage, analytics, or device operations.
 */

export type Language = 'ar' | 'en';
export type SearchSource = 'web' | 'instagram' | 'x';
export type SearchScope = 'all' | SearchSource;
/** An explicit client capability; its absence preserves indexed-only search. */
export type CatalogMode = 'merchant-v1';
export type CatalogSearchOptions = Readonly<{ catalog?: CatalogMode }>;
export type MerchantCatalogResult = {
  id: string; title: string; url: string; snippet: ''; domain: string;
  engines: []; observedAt: string; source: 'web'; verification: 'catalog-result';
  provenance: { kind: 'merchant-catalog'; merchantId: 'aya' };
};
/** Optional direct-catalog observation, separate from indexed-source coverage. */
export type CatalogCoverage =
  | { version: CatalogMode; status: 'ok'; merchantId: 'aya'; resultCount: number }
  | { version: CatalogMode; status: 'unavailable'; merchantId: 'aya'; resultCount: 0;
      reason: 'rate-limited'; retryAfterSeconds?: number }
  | { version: CatalogMode; status: 'unavailable'; merchantId: 'aya'; resultCount: 0;
      reason: 'timeout' | 'invalid-response' | 'request-failed'; retryAfterSeconds?: never }
  | { version: CatalogMode; status: 'not-attempted'; resultCount: 0;
      reason: 'ineligible' | 'disabled' | 'deadline'; merchantId?: 'aya' };
export type ThemePreference = 'system' | 'light' | 'dark';
export type LocalizedText = { ar: string; en: string };
export type Availability = 'in-stock' | 'out-of-stock' | 'preorder' | 'unknown';
export type Verification = 'merchant-page' | 'merchant-feed' | 'snapshot' | 'demo';

export interface ReviewEvidence {
  value: number;
  count: number;
  scale: number;
  scope: 'product' | 'merchant';
  sourceUrl: string;
  observedAt: string;
}

export interface Merchant {
  id: string;
  name: LocalizedText;
  websiteUrl: string;
}

export interface Offer {
  id: string;
  productId: string;
  merchant: Merchant;
  url: string;
  /** An MPN is a manufacturer identifier, not a merchant's private SKU. */
  identity: { gtin?: string; brand?: string; mpn?: string; merchantSku?: string };
  /** One explicit merchant garment length, preserving its unit; never inferred from size. */
  variant: { color?: string; size?: string; lengthInches?: number; lengthCm?: number };
  price: {
    amountHalalas: number | null;
    currency: string;
    vat: 'included' | 'excluded' | 'unknown';
    /** 1,500 = 15%. Do not assume a rate when a source did not establish it. */
    vatRateBps?: number;
    /** An explicit instant, or a merchant's valid-through date evaluated in Saudi time. */
    validUntil?: string;
  };
  shipping: {
    /** The quoted, final shipping charge for this destination, including its tax. */
    amountHalalas: number | null;
    /** A verified threshold for a single item's VAT-inclusive price. */
    freeAboveHalalas?: number;
    destination?: string;
    /** A shipping promotion can end before the listed item price changes. */
    validUntil?: string;
  };
  availability: Availability;
  observedAt: string;
  verification: Verification;
  /** A later completed inspection could not confirm this saved option. Historical fields stay intact. */
  sourceConfirmation?: 'unconfirmed';
  review?: ReviewEvidence;
  returnPolicy?: { text: LocalizedText; sourceUrl: string; observedAt: string };
}

export interface Product {
  id: string;
  title: LocalizedText;
  brand?: string;
  category?: string;
  fabric?: string;
  color?: string;
  tags?: string[];
  imageUrl?: string;
  /** Declared source photos; their order does not establish an offer's selected variant. */
  imageUrls?: string[];
  sourceUrl: string;
  observedAt: string;
  offers: Offer[];
}

export interface WebSearchResult {
  id: string;
  title: string;
  url: string;
  snippet: string;
  domain: string;
  engines: string[];
  observedAt: string;
  verification: 'search-result';
}

export const DEFAULT_FRESHNESS_MS = 24 * 60 * 60 * 1000;
export const MAX_COMPARE_ITEMS = 4;
export const MAX_PRODUCT_IMAGES = 8;

export function localize(value: LocalizedText, language: Language): string {
  return value[language]?.trim() || value[language === 'ar' ? 'en' : 'ar']?.trim() || '';
}

export function normalizeDigits(value: string): string {
  return value.replace(/[٠-٩۰-۹]/g, digit => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x6f0 ? code - 0x6f0 : code - 0x660);
  });
}

/** Search-only normalization: never use it to merge product identifiers. */
export function normalizeSearch(value: unknown): string {
  if (typeof value !== 'string') return '';
  return normalizeDigits(value.normalize('NFKC'))
    .toLocaleLowerCase('en')
    .replace(/[\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Accepts structured numeric amounts, not free-text search snippets. */
export function parseMoneyToHalalas(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    const scaled = value * 100;
    const rounded = Math.round(scaled);
    return Number.isSafeInteger(rounded) && Math.abs(scaled - rounded) <= Number.EPSILON * Math.max(1, Math.abs(scaled)) * 2
      ? rounded : null;
  }
  if (typeof value !== 'string') return null;
  const amount = normalizeDigits(value.trim()).replace(/٫/g, '.').replace(/٬/g, ',');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount)) return null;
  const [whole, fraction = ''] = amount.replace(/,/g, '').split('.');
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(result) ? result : null;
}

export function isHalalas(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export type TotalIssue = 'missing-price' | 'invalid-price' | 'unsupported-currency' |
  'unknown-vat' | 'missing-vat-rate' | 'invalid-vat-rate' | 'unknown-shipping' |
  'invalid-shipping' | 'invalid-free-threshold' | 'amount-overflow' | 'shipping-destination-unconfirmed' |
  'stale-source' | 'unknown-source-date' | 'future-source-date' | 'price-expired' | 'unknown-price-expiry' | 'source-unconfirmed';

export interface PriceTotal {
  status: 'complete' | 'partial' | 'unavailable';
  currency: 'SAR';
  itemHalalas: number | null;
  /** VAT added to an exclusive item price; zero when already included. */
  additionalVatHalalas: number | null;
  shippingHalalas: number | null;
  totalHalalas: number | null;
  freeShippingApplied: boolean;
  issues: TotalIssue[];
}

export function calculateTotal(offer: Offer, options: { destination?: string; now?: number; maxAgeMs?: number } = {}): PriceTotal {
  const issues: TotalIssue[] = [];
  if (offer.sourceConfirmation === 'unconfirmed') issues.push('source-unconfirmed');
  let itemHalalas: number | null = null;
  let additionalVatHalalas: number | null = null;
  let shippingHalalas: number | null = null;
  let freeShippingApplied = false;
  const supportedCurrency = offer.price.currency?.toUpperCase() === 'SAR';
  if (!supportedCurrency) issues.push('unsupported-currency');
  if (offer.price.amountHalalas == null) issues.push('missing-price');
  else if (!isHalalas(offer.price.amountHalalas)) issues.push('invalid-price');
  else if (supportedCurrency) itemHalalas = offer.price.amountHalalas;

  if (offer.price.vat === 'included') additionalVatHalalas = 0;
  else if (offer.price.vat === 'excluded') {
    const rate = offer.price.vatRateBps;
    if (rate == null) issues.push('missing-vat-rate');
    else if (!Number.isInteger(rate) || rate < 0 || rate > 10000) issues.push('invalid-vat-rate');
    else if (itemHalalas !== null) {
      additionalVatHalalas = Number((BigInt(itemHalalas) * BigInt(rate) + 5000n) / 10000n);
      if (!Number.isSafeInteger(additionalVatHalalas)) {
        additionalVatHalalas = null;
        issues.push('amount-overflow');
      }
    }
  } else issues.push('unknown-vat');

  const threshold = offer.shipping.freeAboveHalalas;
  const validThreshold = threshold === undefined || isHalalas(threshold);
  if (!validThreshold) issues.push('invalid-free-threshold');
  const taxInclusiveItem = itemHalalas !== null && additionalVatHalalas !== null
    ? itemHalalas + additionalVatHalalas : null;
  if (validThreshold && threshold !== undefined && taxInclusiveItem !== null &&
      Number.isSafeInteger(taxInclusiveItem) && taxInclusiveItem >= threshold) {
    shippingHalalas = 0;
    freeShippingApplied = true;
  } else if (offer.shipping.amountHalalas == null) issues.push('unknown-shipping');
  else if (!isHalalas(offer.shipping.amountHalalas)) issues.push('invalid-shipping');
  else shippingHalalas = offer.shipping.amountHalalas;
  if (options.destination !== undefined && !destinationMatches(offer.shipping.destination, options.destination)) {
    issues.push('shipping-destination-unconfirmed'); shippingHalalas = null; freeShippingApplied = false;
  }
  if (!supportedCurrency) { shippingHalalas = null; additionalVatHalalas = null; freeShippingApplied = false; }
  // Arithmetic remains usable for historical observations. Current UI totals pass an explicit clock.
  if (options.now !== undefined) {
    const freshness = sourceFreshness(offer.observedAt, options.now, options.maxAgeMs);
    if (freshness === 'stale') issues.push('stale-source');
    else if (freshness === 'future') issues.push('future-source-date');
    else if (freshness === 'unknown') issues.push('unknown-source-date');
    if (shippingHalalas !== null && priceValidity(offer.shipping.validUntil, options.now) !== 'valid') {
      issues.push('unknown-shipping'); shippingHalalas = null; freeShippingApplied = false;
    }
    const validity = priceValidity(offer.price.validUntil, options.now);
    if (validity === 'expired') issues.push('price-expired');
    else if (validity === 'unknown') issues.push('unknown-price-expiry');
  }

  let totalHalalas: number | null = null;
  if (issues.length === 0 && itemHalalas !== null && additionalVatHalalas !== null && shippingHalalas !== null) {
    const sum = itemHalalas + additionalVatHalalas + shippingHalalas;
    if (Number.isSafeInteger(sum)) totalHalalas = sum;
    else issues.push('amount-overflow');
  }
  return {
    status: totalHalalas !== null ? 'complete' : itemHalalas !== null ? 'partial' : 'unavailable',
    currency: 'SAR', itemHalalas, additionalVatHalalas, shippingHalalas, totalHalalas,
    freeShippingApplied, issues,
  };
}

export function formatSar(halalas: number | null | undefined, language: Language = 'ar'): string {
  if (!isHalalas(halalas)) return language === 'ar' ? 'السعر غير متاح' : 'Price unavailable';
  const amount = new Intl.NumberFormat(language === 'ar' ? 'ar-SA' : 'en-SA', {
    maximumFractionDigits: 2,
    minimumFractionDigits: halalas % 100 === 0 ? 0 : 2,
  }).format(halalas / 100);
  // SAMA places the symbol to the numeral's left in both languages.
  // Isolate this span so surrounding Arabic cannot reverse its order.
  return '\u2066\u20c1\u00a0' + amount + '\u2069';
}

export type Freshness = 'fresh' | 'stale' | 'unknown' | 'future';

export function sourceFreshness(observedAt: string, now: number = Date.now(), maxAgeMs = DEFAULT_FRESHNESS_MS): Freshness {
  // Require a timestamp with a timezone, not browser-dependent date parsing.
  if (typeof observedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(observedAt)) return 'unknown';
  const timestamp = Date.parse(observedAt);
  if (!Number.isFinite(timestamp) || !Number.isFinite(now) || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) return 'unknown';
  const [year, month, day] = observedAt.slice(0, 10).split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth || Number(observedAt.slice(11, 13)) > 23 ||
      Number(observedAt.slice(14, 16)) > 59 || Number(observedAt.slice(17, 19)) > 59) return 'unknown';
  if (timestamp > now + 5 * 60 * 1000) return 'future';
  return now - timestamp <= maxAgeMs ? 'fresh' : 'stale';
}

/** A date-only offer remains valid through that Saudi calendar day. */
export function priceValidity(validUntil: string | undefined, now = Date.now()): 'valid' | 'expired' | 'unknown' {
  if (validUntil === undefined) return 'valid';
  if (typeof validUntil !== 'string' || !Number.isFinite(now)) return 'unknown';
  const timestamp = /^\d{4}-\d{2}-\d{2}$/.test(validUntil)
    ? `${validUntil}T23:59:59.999+03:00` : validUntil;
  if (sourceFreshness(timestamp, now) === 'unknown') return 'unknown';
  return Date.parse(timestamp) < now ? 'expired' : 'valid';
}

const destinationAliases = [
  ['SA', 'Saudi Arabia', 'Saudi', 'KSA', 'السعودية', 'المملكة العربية السعودية'],
  ['Riyadh', 'الرياض'], ['Jeddah', 'جدة', 'جده'], ['Dammam', 'الدمام'],
  ['Makkah', 'Mecca', 'مكة', 'مكه', 'مكة المكرمة'], ['Madinah', 'Medina', 'المدينة', 'المدينة المنورة'],
  ['Other', 'مدينة أخرى'],
].map(group => group.map(normalizeSearch));

export function destinationMatches(scope: string | undefined, destination: string): boolean {
  const actual = normalizeSearch(scope);
  const requested = normalizeSearch(destination);
  if (!actual || !requested) return false;
  const scopeIndex = destinationAliases.findIndex(group => group.includes(actual));
  const requestedIndex = destinationAliases.findIndex(group => group.includes(requested));
  if (scopeIndex === 0 && requestedIndex >= 0) return true;
  if (scopeIndex === destinationAliases.length - 1 || requestedIndex === destinationAliases.length - 1) return false;
  if (scopeIndex > 0 && scopeIndex === requestedIndex) return true;
  return actual === requested && actual !== 'other';
}

function identifier(value: string | undefined): string {
  return typeof value === 'string' ? value.normalize('NFKC').trim().toLocaleLowerCase('en') : '';
}
function productIdentifier(value: string | undefined): string {
  // Manufacturer and merchant identifiers may be case-sensitive.
  return typeof value === 'string' ? value.normalize('NFKC').trim() : '';
}

/** A GTIN must pass its check digit, not merely resemble a barcode. */
export function normalizeGtin(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const digits = normalizeDigits(value).replace(/[ -]/g, '');
  if (!/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(digits) || /^0+$/.test(digits)) return null;
  const body = digits.slice(0, -1);
  let sum = 0;
  for (let i = body.length - 1, weight = 3; i >= 0; i--, weight = weight === 3 ? 1 : 3) {
    sum += Number(body[i]) * weight;
  }
  if ((10 - sum % 10) % 10 !== Number(digits.at(-1))) return null;
  return digits.padStart(14, '0');
}

export type ListedGarmentLength = Readonly<{ value: number; unit: 'in' | 'cm'; centimeters: number }>;

/** Read exactly one explicit length. Size codes and conflicting units are not measurements. */
export function listedGarmentLength(variant: unknown): ListedGarmentLength | null {
  if (!record(variant)) return null;
  const inches = variant.lengthInches, cm = variant.lengthCm;
  if ((inches !== undefined) === (cm !== undefined)) return null;
  const unit = inches !== undefined ? 'in' : 'cm';
  const value = unit === 'in' ? inches : cm;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 ||
      value > (unit === 'in' ? 1000 : 2540)) return null;
  return { value, unit, centimeters: unit === 'in' ? value * 2.54 : value };
}

/** Suppress only arithmetic noise from conversion/subtraction, not display-sized differences.
 * Four machine epsilons allow the two input conversions and subtraction to accumulate error.
 * At the largest accepted length (2540 cm), the bound is below 0.000000000003 cm.
 */
export function garmentLengthDifferenceCm(leftCm: number, rightCm: number): number {
  const difference = leftCm - rightCm;
  const errorBound = 4 * Number.EPSILON * Math.max(Math.abs(leftCm), Math.abs(rightCm), 1);
  return Number.isFinite(difference) && Math.abs(difference) <= errorBound ? 0 : difference;
}

function variantConflict(a: Offer['variant'], b: Offer['variant']): boolean {
  for (const key of ['color', 'size'] as const) {
    if (identifier(a[key]) && identifier(b[key]) && identifier(a[key]) !== identifier(b[key])) return true;
  }
  const left = listedGarmentLength(a), right = listedGarmentLength(b);
  if (!left || !right) return false;
  // Original-unit evidence stays strict; only cross-unit arithmetic needs the machine-scale guard.
  return left.unit === right.unit ? left.value !== right.value
    : garmentLengthDifferenceCm(left.centimeters, right.centimeters) !== 0;
}

function explicitVariantMatch(a: Offer['variant'], b: Offer['variant']): boolean {
  if (variantConflict(a, b) || !identifier(a.color) || !identifier(b.color)) return false;
  const sizeKnown = Boolean(identifier(a.size)) && Boolean(identifier(b.size));
  const left = listedGarmentLength(a), right = listedGarmentLength(b);
  const lengthKnown = !!left && !!right;
  if (!sizeKnown && !lengthKnown) return false;
  // An extra known dimension on just one offer leaves an unresolved variant.
  if ((a.size !== undefined) !== (b.size !== undefined) || !!left !== !!right) return false;
  return true;
}

export interface OfferMatch {
  kind: 'exact' | 'similar' | 'different' | 'unknown';
  basis: 'same-offer' | 'gtin' | 'brand-mpn' | 'merchant-sku' | null;
  reason: string;
}

export function matchOffers(a: Offer, b: Offer): OfferMatch {
  if (variantConflict(a.variant, b.variant)) return { kind: 'different', basis: null, reason: 'Selected variants differ.' };
  const sameListing = a.id === b.id && a.merchant.id === b.merchant.id && a.url === b.url;
  // A reused listing or shared barcode cannot override conflicting manufacturer evidence.
  // Store SKUs are local identifiers and may differ across retailers.
  for (const key of ['gtin', 'brand', 'mpn', 'merchantSku'] as const) {
    if (key === 'merchantSku' && !sameListing) continue;
    const normalize = key === 'gtin' ? normalizeGtin : key === 'brand' ? identifier : productIdentifier;
    const left = normalize(a.identity[key]), right = normalize(b.identity[key]);
    if (left && right && left !== right) {
      return { kind: 'different', basis: null, reason: 'Known product identifiers disagree.' };
    }
  }
  if (sameListing) return { kind: 'exact', basis: 'same-offer', reason: 'The selected offer itself.' };
  const gtinA = normalizeGtin(a.identity.gtin);
  const gtinB = normalizeGtin(b.identity.gtin);
  if (gtinA && gtinB) {
    return { kind: 'exact', basis: 'gtin', reason: 'Matching merchant-declared GTINs with valid check digits.' };
  }
  const sameBrandMpn = Boolean(identifier(a.identity.brand)) && Boolean(productIdentifier(a.identity.mpn)) &&
    identifier(a.identity.brand) === identifier(b.identity.brand) && productIdentifier(a.identity.mpn) === productIdentifier(b.identity.mpn);
  if (sameBrandMpn && explicitVariantMatch(a.variant, b.variant)) {
    return { kind: 'exact', basis: 'brand-mpn', reason: 'Matching brand, manufacturer identifier and explicit variant.' };
  }
  const hostA = safeHostname(a.merchant.websiteUrl);
  const hostB = safeHostname(b.merchant.websiteUrl);
  if (a.merchant.id === b.merchant.id && hostA !== null && hostA === hostB &&
      productIdentifier(a.identity.merchantSku) && productIdentifier(a.identity.merchantSku) === productIdentifier(b.identity.merchantSku) &&
      explicitVariantMatch(a.variant, b.variant)) {
    return { kind: 'exact', basis: 'merchant-sku', reason: 'Same merchant SKU and explicit variant.' };
  }
  if (sameBrandMpn || a.productId === b.productId) {
    return { kind: 'similar', basis: null, reason: 'Related listings; the exact variant is not established.' };
  }
  return { kind: 'unknown', basis: null, reason: 'Insufficient identifiers to establish an exact match.' };
}

export type EligibilityIssue = 'unverified-source' | 'stale-source' | 'unknown-source-date' |
  'future-source-date' | 'not-in-stock' | 'incomplete-total' | 'different-variant' | 'invalid-source-url' |
  'merchant-url-mismatch' | 'shipping-destination-unconfirmed' | 'price-expired' | 'unknown-price-expiry' | 'source-unconfirmed' | 'ambiguous-match';

export function offerEligibility(offer: Offer, options: { now?: number; maxAgeMs?: number; reference?: Offer; destination?: string } = {}): EligibilityIssue[] {
  const now = options.now ?? Date.now();
  const reasons: EligibilityIssue[] = [];
  if (offer.sourceConfirmation === 'unconfirmed') reasons.push('source-unconfirmed');
  if (!['merchant-page', 'merchant-feed', 'snapshot'].includes(offer.verification)) reasons.push('unverified-source');
  const freshness = sourceFreshness(offer.observedAt, now, options.maxAgeMs);
  if (freshness === 'stale') reasons.push('stale-source');
  else if (freshness === 'unknown') reasons.push('unknown-source-date');
  else if (freshness === 'future') reasons.push('future-source-date');
  if (offer.availability !== 'in-stock') reasons.push('not-in-stock');
  if (calculateTotal(offer).status !== 'complete' || priceValidity(offer.shipping.validUntil, now) !== 'valid') reasons.push('incomplete-total');
  if (!sanitizeUrl(offer.url) || !sanitizeUrl(offer.merchant.websiteUrl)) reasons.push('invalid-source-url');
  else if (safeHostname(offer.url) !== safeHostname(offer.merchant.websiteUrl)) reasons.push('merchant-url-mismatch');
  if (!destinationMatches(offer.shipping.destination, options.destination ?? 'SA')) reasons.push('shipping-destination-unconfirmed');
  const validity = priceValidity(offer.price.validUntil, now);
  if (validity === 'expired') reasons.push('price-expired');
  else if (validity === 'unknown') reasons.push('unknown-price-expiry');
  if (options.reference && matchOffers(options.reference, offer).kind !== 'exact') reasons.push('different-variant');
  return reasons;
}

export interface ComparisonRow {
  offer: Offer;
  total: PriceTotal;
  match: OfferMatch;
  eligible: boolean;
  issues: EligibilityIssue[];
}

export function comparisonOfferKey(offer: Offer): string {
  return [offer.merchant.id, offer.id, offer.url].join('\u0000');
}

// Product aliases can retain different snapshots of the same merchant offer.
// Include every input to identity, eligibility and price, ignoring display copy.
function comparisonEvidence(offer: Offer): string {
  const {identity, variant, price, shipping} = offer;
  return JSON.stringify([
    offer.merchant.websiteUrl, identity.gtin, identity.brand, identity.mpn, identity.merchantSku,
    variant.color, variant.size, variant.lengthInches, variant.lengthCm, price.currency, price.amountHalalas,
    price.vat, price.vatRateBps, price.validUntil, shipping.destination, shipping.amountHalalas,
    shipping.freeAboveHalalas, shipping.validUntil, offer.availability, offer.observedAt, offer.verification, offer.sourceConfirmation,
  ]);
}

export function compareOffers(offers: Offer[], options: { reference?: Offer; now?: number; maxAgeMs?: number; destination?: string } = {}) {
  const now = options.now ?? Date.now();
  const unique = new Map<string, Offer>();
  const conflicts = new Set<string>();
  for (const offer of offers) {
    const key = comparisonOfferKey(offer);
    const prior = unique.get(key);
    if (!prior) unique.set(key, offer);
    else if (comparisonEvidence(prior) !== comparisonEvidence(offer)) conflicts.add(key);
  }
  const reference = options.reference ?? offers.find(offer => !conflicts.has(comparisonOfferKey(offer)));
  const ambiguousReference = reference !== undefined && conflicts.has(comparisonOfferKey(reference));
  const rows: ComparisonRow[] = Array.from(unique.values(), offer => {
    const issues = offerEligibility(offer, { ...options, reference, now });
    if (ambiguousReference || conflicts.has(comparisonOfferKey(offer))) issues.push('ambiguous-match');
    return { offer, total: calculateTotal(offer, { destination: options.destination ?? 'SA', now, maxAgeMs: options.maxAgeMs }), match: reference ? matchOffers(reference, offer) :
      { kind: 'unknown' as const, basis: null, reason: 'No reference offer.' }, eligible: issues.length === 0, issues };
  });
  // Missing variant dimensions can make two pairwise matches disagree. Every
  // otherwise comparable offer linked to this cohort must agree with every member.
  const candidates = rows.filter(row => row.issues.every(issue => issue === 'different-variant'));
  const ambiguous = rows.some(member => member.eligible && candidates.some(candidate =>
    (matchOffers(member.offer, candidate.offer).kind === 'exact') !== candidate.eligible));
  if (ambiguous) {
    for (const row of rows) {
      if (!row.eligible) continue;
      row.eligible = false;
      row.issues.push('ambiguous-match');
    }
  }
  rows.sort((a, b) => Number(b.eligible) - Number(a.eligible) ||
    (a.total.totalHalalas ?? Infinity) - (b.total.totalHalalas ?? Infinity) || a.offer.id.localeCompare(b.offer.id));
  const eligible = rows.filter(row => row.eligible);
  const merchantCount = new Set(eligible.map(row => safeHostname(row.offer.merchant.websiteUrl))).size;
  const hasTrueComparison = eligible.length >= 2 && merchantCount >= 2;
  const lowest = eligible[0]?.total.totalHalalas;
  const winners = hasTrueComparison ? eligible.filter(row => row.total.totalHalalas === lowest) : [];
  const bestOfferIds = winners.map(row => row.offer.id);
  const bestOfferKeys = winners.map(row => comparisonOfferKey(row.offer));
  return { referenceId: reference?.id ?? null, rows, hasTrueComparison, matchingCount: eligible.length,
    bestOfferId: bestOfferIds[0] ?? null, bestOfferIds, bestOfferKeys };
}

export function validReview(review: ReviewEvidence | undefined, scope?: ReviewEvidence['scope'], now = Date.now()): review is ReviewEvidence {
  return Boolean(review && Number.isFinite(review.value) && Number.isFinite(review.scale) && review.scale > 0 &&
    review.value >= 0 && review.value <= review.scale && Number.isInteger(review.count) && review.count > 0 &&
    (review.scope === 'product' || review.scope === 'merchant') && (!scope || review.scope === scope) &&
    sanitizeUrl(review.sourceUrl) && sourceFreshness(review.observedAt, now) !== 'unknown' && sourceFreshness(review.observedAt, now) !== 'future');
}

/** Never blends merchant reputation into product quality. */
export function productRating(product: Product, now = Date.now()): { value: number; count: number; sourceUrl: string; observedAt: string; scope: 'product' } | null {
  const eligible = product.offers.flatMap(offer => offer.verification !== 'demo' && validReview(offer.review, 'product', now) ? [offer.review] : []);
  // Present one identified source rather than pooling overlapping reviews.
  eligible.sort((a, b) => b.count - a.count || Date.parse(b.observedAt) - Date.parse(a.observedAt));
  const review = eligible[0];
  return review ? { value: review.value / review.scale * 5, count: review.count, sourceUrl: review.sourceUrl, observedAt: review.observedAt, scope: 'product' } : null;
}

const synonyms = [
  ['abaya', 'abayas', 'عباية', 'عبايات', 'عباءة', 'عباءات'],
  ['black', 'أسود', 'اسود', 'سوداء'], ['beige', 'بيج'], ['brown', 'بني', 'بنية'],
  ['navy', 'navy blue', 'كحلي'], ['white', 'أبيض', 'ابيض', 'بيضاء'], ['green', 'أخضر', 'اخضر', 'خضراء'],
  ['sage', 'sage green', 'ساج', 'أخضر رمادي', 'أخضر مريمي', 'مريمي'], ['olive', 'olive green', 'زيتي', 'زيتوني'],
  ['burgundy', 'عنابي', 'نبيذي'], ['pink', 'وردي', 'وردية'], ['blush', 'blush pink', 'وردي فاتح'],
  ['lilac', 'بنفسجي فاتح', 'ليلكي', 'ليلاك'], ['blue', 'أزرق', 'ازرق', 'زرقاء'], ['grey', 'gray', 'رمادي'],
  ['colored', 'coloured', 'colorful', 'colourful', 'ملونة', 'ملون', 'ملونه', 'ألوان'],
  ['multicolor', 'multicolour', 'متعددة الألوان', 'متعدد الألوان'],
  ['patterned', 'منقوشة', 'نقشات'],
  ['crepe', 'كريب'], ['linen', 'كتان'], ['silk', 'حرير'], ['cotton', 'قطن'],
  ['travel', 'سفر'],
  ['work', 'office', 'دوام', 'للدوام', 'عملية', 'عملي'],
  ['occasion', 'occasions', 'مناسبة', 'مناسبات', 'للمناسبات'],
].map(group => group.map(normalizeSearch));

/** Match a normalized text field with the shared Arabic/English search vocabulary. */
export function queryMatches(haystack: string, query: string): boolean {
  const tokens = normalizeSearch(query).split(' ').filter(Boolean);
  const groups: string[][] = [];
  for (let i = 0; i < tokens.length;) {
    let chosen: string[] | undefined;
    let consumed = 1;
    // Match phrases before individual words: "أخضر مريمي" means sage, not any green.
    for (let length = Math.min(3, tokens.length - i); length >= 1; length--) {
      const phrase = tokens.slice(i, i + length).join(' ');
      chosen = synonyms.find(values => values.includes(phrase));
      if (chosen) { consumed = length; break; }
    }
    const group = chosen ?? [tokens[i]];
    const key = group[0];
    const shadeFamilies: Record<string, string[]> = {
      green: ['sage', 'olive'], blue: ['navy'], pink: ['blush'],
      colored: ['beige', 'brown', 'navy', 'white', 'green', 'sage', 'olive', 'burgundy', 'pink', 'blush', 'lilac', 'blue', 'grey', 'multicolor'],
    };
    const shades = (shadeFamilies[key] ?? []).flatMap(name => synonyms.find(values => values[0] === name) ?? []);
    groups.push([...group, ...shades]); i += consumed;
  }
  return groups.every(group => group.some(alternative => haystack.includes(alternative)));
}

export interface ProductFilters {
  query?: string;
  category?: string;
  fabric?: string;
  color?: string;
  sizes?: string[];
  maxPriceSar?: number;
  maxTotalHalalas?: number;
  minRating?: number;
  onlyInStock?: boolean;
  onlyKnownTotals?: boolean;
  merchantIds?: string[];
  destination?: string;
}

function productSearchText(product: Product): string {
  return normalizeSearch([product.title.ar, product.title.en, product.brand, product.category, product.fabric,
    product.color, ...(product.tags ?? []), ...product.offers.flatMap(offer => [offer.merchant.name.ar,
      offer.merchant.name.en, offer.variant.color, offer.variant.size])].filter(Boolean).join(' '));
}

export function filterProducts(products: Product[], filters: ProductFilters = {}, now = Date.now()): Product[] {
  return products.filter(product => {
    if (filters.query && !queryMatches(productSearchText(product), filters.query)) return false;
    for (const field of ['category', 'fabric', 'color'] as const) {
      if (filters[field] && !queryMatches(normalizeSearch(product[field] ?? ''), filters[field]!)) return false;
    }
    if (filters.minRating !== undefined && (!(filters.minRating >= 0 && filters.minRating <= 5) ||
      (productRating(product, now)?.value ?? -1) < filters.minRating)) return false;
    // Every offer-level constraint must hold on the SAME offer.
    const hasOfferFilter = Boolean(filters.merchantIds?.length || filters.sizes?.length || filters.onlyInStock ||
      filters.maxPriceSar !== undefined || filters.maxTotalHalalas !== undefined || filters.onlyKnownTotals);
    if (!hasOfferFilter) return true;
    return product.offers.some(offer => {
      if (filters.merchantIds?.length && !filters.merchantIds.includes(offer.merchant.id)) return false;
      if (filters.sizes?.length && !filters.sizes.some(size => Boolean(identifier(offer.variant.size)) && identifier(size) === identifier(offer.variant.size) ||
        Number.isFinite(offer.variant.lengthInches) && normalizeDigits(size) === String(offer.variant.lengthInches))) return false;
      if (filters.onlyInStock && (offer.availability !== 'in-stock' || offer.sourceConfirmation === 'unconfirmed')) return false;
      if (filters.maxPriceSar !== undefined) {
        const budget = parseMoneyToHalalas(filters.maxPriceSar);
        if (budget === null || offer.price.currency.toUpperCase() !== 'SAR' || !isHalalas(offer.price.amountHalalas) ||
          offer.price.amountHalalas > budget) return false;
      }
      if (filters.maxTotalHalalas === undefined && !filters.onlyKnownTotals) return true;
      const total = calculateTotal(offer, { destination: filters.destination ?? 'SA', now });
      if (filters.maxTotalHalalas !== undefined && (!isHalalas(filters.maxTotalHalalas) || total.totalHalalas === null ||
        total.totalHalalas > filters.maxTotalHalalas || offerEligibility(offer, { now, destination: filters.destination }).length > 0)) return false;
      if (filters.onlyKnownTotals && (total.status !== 'complete' || offerEligibility(offer, { now, destination: filters.destination }).length > 0)) return false;
      return true;
    });
  });
}

export type ProductSort = 'relevance' | 'price-asc' | 'price-desc' | 'total-asc' | 'rating' | 'newest';

export function sortProducts(products: Product[], sort: ProductSort, now = Date.now(), destination = 'SA'): Product[] {
  if (sort === 'relevance' || products.length < 2) return products.slice();

  function price(product: Product): number | null {
    const candidates = product.offers.filter(offer => offer.price.currency.toUpperCase() === 'SAR' &&
      isHalalas(offer.price.amountHalalas)).map(offer => offer.price.amountHalalas as number);
    return candidates.length ? Math.min(...candidates) : null;
  }
  function total(product: Product): number | null {
    const candidates = product.offers.filter(offer => offerEligibility(offer, { now, destination }).length === 0)
      .map(offer => calculateTotal(offer, { destination, now }).totalHalalas as number);
    return candidates.length ? Math.min(...candidates) : null;
  }
  function sortValue(product: Product): number | null {
    switch (sort) {
      case 'price-asc':
      case 'price-desc':
        return price(product);
      case 'total-asc':
        return total(product);
      case 'rating':
        return productRating(product, now)?.value ?? null;
      case 'newest': {
        const freshness = sourceFreshness(product.observedAt, now);
        return freshness === 'unknown' || freshness === 'future' ? null : Date.parse(product.observedAt);
      }
      default:
        return null;
    }
  }

  const descending = sort === 'price-desc' || sort === 'rating' || sort === 'newest';
  const indexed = products.map(product => ({ product, value: sortValue(product) }));
  // Array.sort is stable. Ties and unavailable values keep their input order.
  indexed.sort((a, b) => {
    if (a.value === b.value) return 0;
    if (a.value === null) return 1;
    if (b.value === null) return -1;
    return descending ? b.value - a.value : a.value - b.value;
  });
  return indexed.map(item => item.product);
}

export interface PriceWatch {
  id: string;
  productId: string;
  offerId: string;
  merchantId: string;
  sourceUrl: string;
  identity: Offer['identity'];
  variant: Offer['variant'];
  destination: string;
  targetTotalHalalas: number;
}

export function evaluatePriceAlert(watch: PriceWatch, offer: Offer, now = Date.now()):
  { triggered: boolean; reason: 'target-met' | 'above-target' | 'different-offer' | 'different-variant' | 'unverified-total' | 'unverified-identity' | 'invalid-target'; totalHalalas: number | null } {
  if (!isHalalas(watch.targetTotalHalalas)) return { triggered: false, reason: 'invalid-target', totalHalalas: null };
  if (watch.productId !== offer.productId || watch.offerId !== offer.id || watch.merchantId !== offer.merchant.id ||
      !sanitizeUrl(watch.sourceUrl) || sanitizeUrl(watch.sourceUrl) !== sanitizeUrl(offer.url)) {
    return { triggered: false, reason: 'different-offer', totalHalalas: null };
  }
  if (!normalizeGtin(watch.identity.gtin) && !identifier(watch.identity.merchantSku) &&
      !(identifier(watch.identity.brand) && identifier(watch.identity.mpn))) return { triggered: false, reason: 'unverified-identity', totalHalalas: null };
  for (const key of ['gtin', 'brand', 'mpn', 'merchantSku'] as const) {
    const expected = key === 'gtin' ? normalizeGtin(watch.identity[key]) ?? identifier(watch.identity[key]) :
      key === 'brand' ? identifier(watch.identity[key]) : productIdentifier(watch.identity[key]);
    const actual = key === 'gtin' ? normalizeGtin(offer.identity[key]) ?? identifier(offer.identity[key]) :
      key === 'brand' ? identifier(offer.identity[key]) : productIdentifier(offer.identity[key]);
    if (expected && expected !== actual) {
      return { triggered: false, reason: 'different-offer', totalHalalas: null };
    }
  }
  if (variantConflict(watch.variant, offer.variant) || JSON.stringify(canonicalVariant(watch.variant)) !== JSON.stringify(canonicalVariant(offer.variant))) {
    return { triggered: false, reason: 'different-variant', totalHalalas: null };
  }
  if (offerEligibility(offer, { now, destination: watch.destination }).length > 0) return { triggered: false, reason: 'unverified-total', totalHalalas: null };
  const totalHalalas = calculateTotal(offer, { destination: watch.destination, now }).totalHalalas!;
  return { triggered: totalHalalas <= watch.targetTotalHalalas,
    reason: totalHalalas <= watch.targetTotalHalalas ? 'target-met' : 'above-target', totalHalalas };
}

function canonicalVariant(variant: Offer['variant']) {
  return { color: identifier(variant.color), size: identifier(variant.size),
    lengthInches: variant.lengthInches ?? null, lengthCm: variant.lengthCm ?? null };
}

function cleanedIds(ids: readonly string[]): string[] {
  return Array.from(new Set(ids.filter(id => typeof id === 'string' && id.trim().length > 0)));
}

export function updateFavoriteIds(ids: readonly string[], id: string, selected?: boolean): string[] {
  const current = cleanedIds(ids);
  if (typeof id !== 'string' || !id.trim()) return current;
  const add = selected ?? !current.includes(id);
  return add ? Array.from(new Set([...current, id])) : current.filter(item => item !== id);
}

export function updateCompareIds(ids: readonly string[], id: string, max = MAX_COMPARE_ITEMS): { ids: string[]; limitReached: boolean } {
  const cap = Number.isInteger(max) && max >= 1 && max <= 20 ? max : MAX_COMPARE_ITEMS;
  const current = cleanedIds(ids).slice(0, cap);
  if (current.includes(id)) return { ids: current.filter(item => item !== id), limitReached: false };
  if (typeof id !== 'string' || !id.trim()) return { ids: current, limitReached: false };
  return current.length >= cap ? { ids: current, limitReached: true } : { ids: [...current, id], limitReached: false };
}

const trackingParameters = new Set(['fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid', 'igshid', 'srsltid']);

/** Client-side URL hygiene. A server fetching it must ALSO validate DNS and every redirect. */
export function sanitizeUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 4096 || /[^\x21-\x7e\x80-\uffff]|[\\\u202a-\u202e\u2066-\u2069]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return null;
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    // IANA's .alt and infrastructure .arpa (including home.arpa) are not public
    // shopping hosts. Also reject the conventional local .localdomain namespace.
    if (!hostname.includes('.') || hostname.includes(':') || /^\d+(?:\.\d+){3}$/.test(hostname) ||
      /(?:^|\.)(?:localhost|local|localdomain|internal|invalid|test|lan|home|onion|alt|arpa)$/.test(hostname)) return null;
    if (!hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
    url.hostname = hostname;
    for (const name of Array.from(url.searchParams.keys())) {
      if (name.toLowerCase().startsWith('utm_') || trackingParameters.has(name.toLowerCase())) url.searchParams.delete(name);
    }
    return url.toString();
  } catch { return null; }
}

export function safeHostname(value: string): string | null {
  const safe = sanitizeUrl(value);
  return safe ? new URL(safe).hostname.replace(/^www\./, '') : null;
}

/** Safe source photos in primary-first order. Does not infer angles, sizes or variants. */
export function productImageUrls(product: Pick<Product, 'imageUrl' | 'imageUrls'>): string[] {
  const images: string[] = [];
  const candidates: unknown[] = [product.imageUrl,
    ...(Array.isArray(product.imageUrls) ? product.imageUrls.slice(0, MAX_PRODUCT_IMAGES) : [])];
  for (const candidate of candidates) {
    const url = sanitizeUrl(candidate);
    if (url && !images.includes(url)) images.push(url);
    if (images.length === MAX_PRODUCT_IMAGES) break;
  }
  return images;
}

export const MAX_SEARCH_QUERY_LENGTH = 180;

/** Keep complete code points inside a UTF-16-unit budget; discard isolated surrogate units. */
export function truncateUtf16(value: string, maxLength: number): string {
  const limit = Number.isFinite(maxLength) ? Math.max(0, Math.floor(maxLength)) : 0;
  let result = '';
  for (const character of value) {
    const first = character.charCodeAt(0);
    if (character.length === 1 && first >= 0xd800 && first <= 0xdfff) continue;
    if (result.length + character.length > limit) break;
    result += character;
  }
  return result;
}

/** One-line public share text; preserve Arabic and complete Unicode code points. */
export function shareDisplayText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  const text = truncateUtf16(value.replace(/[^\x20-\x7e\xa0-\uffff]|[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufff9-\ufffb]/g, ' ')
    .replace(/\s+/g, ' ').trim(), maxLength).trimEnd();
  // Require a visible base character. Keep joiners and marks in meaningful text.
  // Braille Pattern Blank (U+2800) is classified as a symbol rather than a space.
  return /[^\p{Default_Ignorable_Code_Point}\p{C}\p{M}\p{Z}\u2800]/u.test(text) ? text : '';
}

export function cleanQuery(query: unknown): string {
  if (typeof query !== 'string') return '';
  const normalized = truncateUtf16(query, query.length).normalize('NFKC')
    .replace(/[^\x20-\x7e\x80-\uffff]/g, ' ').trim().replace(/\s+/g, ' ');
  return truncateUtf16(normalized, MAX_SEARCH_QUERY_LENGTH).trimEnd();
}

/** Broad public-web queries; deliberately not restricted to a merchant allowlist. */
export function buildWebQueries(query: string, language: Language = 'ar'): string[] {
  const cleaned = cleanQuery(query);
  if (!cleaned) return [];
  const arabic = `${cleaned} عبايات السعودية`;
  const english = `${cleaned} abaya Saudi Arabia`;
  return Array.from(new Set([cleaned, ...(language === 'ar' ? [arabic, english] : [english, arabic])]));
}

export function isSearchScope(value: unknown): value is SearchScope {
  return value === 'all' || value === 'web' || value === 'instagram' || value === 'x';
}

/** The exact indexed-search model policy, shared without changing its token rules. */
export function modelTerms(value: string): RegExpMatchArray[] {
  return [...value.matchAll(/(?<![\p{L}\p{N}])([a-z]{1,12})[-_]?([0-9٠-٩۰-۹]{2,12})([a-z]{0,4})(?![\p{L}\p{N}])/giu)];
}

/** A label immediately before a model code, including an optional opening quote. */
export const modelLabelBeforeCode = /(?<!\p{L})(?:model|sku|code|style|موديل|الموديل|رمز|كود)\s*[:#-]?\s*["'“”]?$/iu;

export function requestedModelTerms(query: string): RegExpMatchArray[] {
  return modelTerms(query).filter(term => {
    if (modelLabelBeforeCode.test(query.slice(0, term.index))) return true;
    const prefix = term[1].toLowerCase();
    // A season plus a year describes a collection, not a mandatory SKU. Keep
    // this narrow: MWT2026 remains a model; "model SS26" is explicit as well.
    const season = /^(?:ramadan|ramadhan|eid|ss|aw|fw|spring|summer|autumn|fall|winter)$/.test(prefix);
    if (season && !term[3] && [2, 4].includes(term[2].length)) return false;
    return !['xs', 's', 'm', 'l', 'xl', 'xxl', 'xxxl', 'eu', 'uk', 'us', 'size', 'sar', 'aed', 'usd'].includes(prefix);
  });
}

export function modelCodes(value: string, requested = false): string[] {
  const terms = requested ? requestedModelTerms(value.normalize('NFKC')) : modelTerms(value.normalize('NFKC'));
  return [...new Set(terms.map(match => (match[1] + match[2] + match[3]).toLowerCase()
    .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) - (digit <= '٩' ? 0x660 : 0x6f0)))))];
}


export type MerchantCatalogIntent = { merchantId: 'aya'; model: string; modelCode: string };

/** One explicit supported merchant and one model; never infer a merchant from a result. */
export function merchantCatalogIntent(query: unknown, source: SearchScope, page = 1): MerchantCatalogIntent | undefined {
  if (typeof query !== 'string' || page !== 1 || (source !== 'web' && source !== 'all')) return undefined;
  const normalized = query.normalize('NFKC').replace(/[^\x20-\x7e\x80-\u{10ffff}]|[\u202a-\u202e\u2066-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim();
  const merchantText = normalized.replace(/[\u064b-\u065f\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا');
  if (normalized.length < 2 || normalized.length > 200 ||
      !/(?<![\p{L}\p{N}_.-])(?:aya|ايا|(?:https?:\/\/)?(?:www\.)?aya\.app)(?![\p{L}\p{N}_.-])/iu.test(merchantText)) return undefined;
  const terms = requestedModelTerms(normalized), codes = modelCodes(normalized, true);
  if (codes.length !== 1 || terms.length === 0) return undefined;
  return { merchantId: 'aya', model: terms[0][0], modelCode: codes[0] };
}

export function isCatalogMode(value: unknown): value is CatalogMode {
  return value === 'merchant-v1';
}

/** Match the fixed merchant product path before URL normalization can hide it. */
export function merchantCatalogProductURL(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const safe = sanitizeUrl(value);
  if (!safe) return undefined;
  try {
    const original = new URL(value);
    if (original.origin !== 'https://www.aya.app') return undefined;
    const rawMatch = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+([^?#]*)/i.exec(value);
    if (!rawMatch) return undefined;
    const rawPath = rawMatch[1] || '/';
    if (/%(?:2e|2f|5c|25)/i.test(rawPath) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(rawPath)) return undefined;
    const url = new URL(safe);
    const match = /^\/(?:(?:ar|en)\/)?products\/([^/]{1,600})$/.exec(url.pathname);
    const slug = match ? decodeURIComponent(match[1]) : '';
    if (!slug || slug.length > 200 || !/^[\p{L}\p{N}\p{M}_-]+$/u.test(slug) || url.search) return undefined;
    url.hash = '';
    return url.href;
  } catch { return undefined; }
}

/** A discovery link only. Extra prices, stock, variants and source fields are discarded. */
export function projectMerchantCatalogResult(raw: unknown): MerchantCatalogResult | null {
  if (!record(raw) || raw.verification !== 'catalog-result' || raw.source !== 'web' ||
      !record(raw.provenance) || raw.provenance.kind !== 'merchant-catalog' || raw.provenance.merchantId !== 'aya' ||
      !isSafeEntityId(raw.id) || typeof raw.title !== 'string' || raw.snippet !== '' ||
      !Array.isArray(raw.engines) || raw.engines.length !== 0 || typeof raw.observedAt !== 'string' ||
      raw.observedAt.length > 40 || ['unknown', 'future'].includes(sourceFreshness(raw.observedAt))) return null;
  const url = merchantCatalogProductURL(raw.url);
  const title = truncateUtf16(raw.title.replace(/[^\x20-\x7e\x80-\uffff]|[\u202a-\u202e\u2066-\u2069]/g, ' ').trim(), 400);
  if (!url || !title) return null;
  return { id: raw.id, title, url, snippet: '', domain: new URL(url).hostname.replace(/^www\./, ''),
    engines: [], observedAt: raw.observedAt, source: 'web', verification: 'catalog-result',
    provenance: { kind: 'merchant-catalog', merchantId: 'aya' } };
}

/** Reject contradictory arms rather than inventing successful catalog coverage. */
export function projectCatalogCoverage(raw: unknown): CatalogCoverage | null {
  if (!record(raw) || !isCatalogMode(raw.version) || !Number.isInteger(raw.resultCount) ||
      typeof raw.resultCount !== 'number' || raw.resultCount < 0 || raw.resultCount > 60) return null;
  if (raw.status === 'ok') {
    return raw.merchantId === 'aya' && raw.reason === undefined && raw.retryAfterSeconds === undefined
      ? { version: 'merchant-v1', status: 'ok', merchantId: 'aya', resultCount: raw.resultCount } : null;
  }
  if (raw.resultCount !== 0) return null;
  if (raw.status === 'unavailable') {
    if (raw.merchantId !== 'aya' || !['timeout', 'rate-limited', 'invalid-response', 'request-failed'].includes(raw.reason as string) ||
        (raw.retryAfterSeconds !== undefined && (raw.reason !== 'rate-limited' || typeof raw.retryAfterSeconds !== 'number' ||
          !Number.isSafeInteger(raw.retryAfterSeconds) || raw.retryAfterSeconds < 0 || raw.retryAfterSeconds > 31_536_000))) return null;
    if (raw.reason === 'rate-limited') return { version: 'merchant-v1', status: 'unavailable', merchantId: 'aya', resultCount: 0,
      reason: 'rate-limited', ...(raw.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: raw.retryAfterSeconds as number }) };
    return { version: 'merchant-v1', status: 'unavailable', merchantId: 'aya', resultCount: 0,
      reason: raw.reason as 'timeout' | 'invalid-response' | 'request-failed' };
  }
  if (raw.status === 'not-attempted' && ['ineligible', 'disabled', 'deadline'].includes(raw.reason as string) &&
      (raw.merchantId === undefined || raw.merchantId === 'aya') && raw.retryAfterSeconds === undefined) {
    return { version: 'merchant-v1', status: 'not-attempted', resultCount: 0,
      reason: raw.reason as Extract<CatalogCoverage, { status: 'not-attempted' }>['reason'],
      ...(raw.merchantId === 'aya' ? { merchantId: 'aya' as const } : {}) };
  }
  return null;
}

/** Classify the validated destination, never a title, snippet or provider-supplied label. */
export function searchSourceForUrl(value: unknown): SearchSource | null {
  const safe = sanitizeUrl(value);
  if (!safe) return null;
  const host = new URL(safe).hostname;
  const matches = (domain: string) => host === domain || host.endsWith('.' + domain);
  if (matches('instagram.com')) return 'instagram';
  if (matches('x.com') || matches('twitter.com')) return 'x';
  return 'web';
}

/** Provider syntax is only a hint: callers must also filter validated result hosts. */
export function scopeSearchQuery(query: string, scope: SearchScope): string {
  if (!isSearchScope(scope)) throw new Error('INVALID_SOURCE');
  const value = query.trim();
  if (!value || scope === 'all') return value;
  const suffix = scope === 'instagram' ? 'site:instagram.com' : scope === 'x'
    ? '(site:x.com OR site:twitter.com)'
    : '-site:instagram.com -site:x.com -site:twitter.com';
  return value.toLowerCase().endsWith(suffix.toLowerCase()) ? value : `${value} ${suffix}`;
}

export function externalSearchLinks(query: string, language: Language = 'ar', source: SearchScope = 'all'): Array<{ provider: 'Google' | 'Bing' | 'DuckDuckGo'; url: string }> {
  const cleaned = cleanQuery(query);
  if (!cleaned || !isSearchScope(source)) return [];
  const search = scopeSearchQuery(`${cleaned} ${language === 'ar' ? 'عبايات السعودية' : 'abaya Saudi Arabia'}`, source);
  return [
    { provider: 'Google', url: `https://www.google.com/search?${new URLSearchParams({ q: search, hl: language, gl: 'sa' })}` },
    { provider: 'Bing', url: `https://www.bing.com/search?${new URLSearchParams({ q: search, setlang: language })}` },
    { provider: 'DuckDuckGo', url: `https://duckduckgo.com/?${new URLSearchParams({ q: search })}` },
  ];
}

/** Conversion only. Body height is not a reliable brand-specific size recommendation. */
export function inchesToCentimeters(inches: number): number | null {
  return Number.isFinite(inches) && inches >= 0 && inches <= 1000 ? Math.round(inches * 2.54 * 10) / 10 : null;
}

export function centimetersToInches(centimeters: number): number | null {
  return Number.isFinite(centimeters) && centimeters >= 0 && centimeters <= 2540 ? Math.round(centimeters / 2.54 * 10) / 10 : null;
}

const reservedKeys = new Set(['__proto__', 'prototype', 'constructor']);
export function isSafeEntityId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 300 && value.trim() === value &&
    !reservedKeys.has(value) && !/[^\x20-\x7e\x80-\uffff]|[\u202a-\u202e\u2066-\u2069]/.test(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
    !Object.keys(value).some(key => reservedKeys.has(key));
}

function textValue(value: unknown, max: number, nonempty = false): value is string {
  return typeof value === 'string' && value.length <= max && (!nonempty || Boolean(value.trim())) &&
    !/[^\t\n\r\x20-\x7e\x80-\uffff]|[\u202a-\u202e\u2066-\u2069]/.test(value);
}

function optionalText(value: unknown, max: number): boolean { return value === undefined || textValue(value, max); }
function localizedText(value: unknown): value is LocalizedText {
  return record(value) && textValue(value.ar, 4000) && textValue(value.en, 4000) && Boolean(value.ar.trim() || value.en.trim());
}
function timestampValue(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && sourceFreshness(value) !== 'unknown';
}
function reviewValue(value: unknown): boolean {
  return record(value) && typeof value.value === 'number' && Number.isFinite(value.value) && typeof value.scale === 'number' &&
    Number.isFinite(value.scale) && value.scale > 0 && value.scale <= 100 && value.value >= 0 && value.value <= value.scale &&
    typeof value.count === 'number' && Number.isSafeInteger(value.count) && value.count > 0 &&
    (value.scope === 'product' || value.scope === 'merchant') && Boolean(sanitizeUrl(value.sourceUrl)) && timestampValue(value.observedAt);
}

/** Runtime boundary for untrusted API payloads and persisted local state. */
export function validateOffer(value: unknown): value is Offer {
  if (!record(value) || !isSafeEntityId(value.id) || !isSafeEntityId(value.productId) || !record(value.merchant) ||
      !isSafeEntityId(value.merchant.id) || !localizedText(value.merchant.name) || !sanitizeUrl(value.merchant.websiteUrl) ||
      !sanitizeUrl(value.url) || !record(value.identity) || !record(value.variant) || !record(value.price) ||
      !record(value.shipping) || !timestampValue(value.observedAt)) return false;
  for (const key of ['gtin', 'brand', 'mpn', 'merchantSku']) if (!optionalText(value.identity[key], 300)) return false;
  for (const key of ['color', 'size']) if (!optionalText(value.variant[key], 100)) return false;
  if ((value.variant.lengthInches !== undefined || value.variant.lengthCm !== undefined) &&
      !listedGarmentLength(value.variant)) return false;
  if (value.price.amountHalalas !== null && !isHalalas(value.price.amountHalalas)) return false;
  if (typeof value.price.currency !== 'string' || !/^(?:[A-Z]{3}|UNKNOWN)$/.test(value.price.currency)) return false;
  if (value.price.vat !== 'included' && value.price.vat !== 'excluded' && value.price.vat !== 'unknown') return false;
  if (value.price.vatRateBps !== undefined && (typeof value.price.vatRateBps !== 'number' || !Number.isInteger(value.price.vatRateBps) ||
      value.price.vatRateBps < 0 || value.price.vatRateBps > 10000)) return false;
  if (value.price.validUntil !== undefined && (typeof value.price.validUntil !== 'string' || priceValidity(value.price.validUntil) === 'unknown')) return false;
  if (value.shipping.amountHalalas !== null && !isHalalas(value.shipping.amountHalalas)) return false;
  if (value.shipping.freeAboveHalalas !== undefined && !isHalalas(value.shipping.freeAboveHalalas)) return false;
  if (!optionalText(value.shipping.destination, 100)) return false;
  if (value.shipping.validUntil !== undefined && (typeof value.shipping.validUntil !== 'string' || priceValidity(value.shipping.validUntil) === 'unknown')) return false;
  if (!['in-stock', 'out-of-stock', 'preorder', 'unknown'].includes(value.availability as string) ||
      !['merchant-page', 'merchant-feed', 'snapshot', 'demo'].includes(value.verification as string)) return false;
  if (value.sourceConfirmation !== undefined && value.sourceConfirmation !== 'unconfirmed') return false;
  if (value.review !== undefined && !reviewValue(value.review)) return false;
  if (value.returnPolicy !== undefined && (!record(value.returnPolicy) || !localizedText(value.returnPolicy.text) ||
      !sanitizeUrl(value.returnPolicy.sourceUrl) || !timestampValue(value.returnPolicy.observedAt))) return false;
  return true;
}

/** No casting before validation: nested values are checked before they reach rendering. */
export function validateProduct(value: unknown): value is Product {
  if (!record(value) || !isSafeEntityId(value.id) || !localizedText(value.title) || !sanitizeUrl(value.sourceUrl) ||
      !timestampValue(value.observedAt) || !Array.isArray(value.offers) || value.offers.length > 100) return false;
  for (const key of ['brand', 'category', 'fabric', 'color']) if (!optionalText(value[key], 300)) return false;
  if (value.imageUrl !== undefined && !sanitizeUrl(value.imageUrl)) return false;
  if (value.imageUrls !== undefined && (!Array.isArray(value.imageUrls) || value.imageUrls.length > MAX_PRODUCT_IMAGES ||
      Array.from(value.imageUrls).some(url => !sanitizeUrl(url)))) return false;
  if (value.tags !== undefined && (!Array.isArray(value.tags) || value.tags.length > 50 || !value.tags.every(tag => textValue(tag, 100)))) return false;
  return value.offers.every(offer => validateOffer(offer) && offer.productId === value.id) &&
    new Set(value.offers.map(offer => offer.id)).size === value.offers.length;
}

/** Whitelists the stored schema; extra server properties never enter persisted state. */
export function projectProduct(value: unknown): Product | null {
  if (!validateProduct(value)) return null;
  const result: Product = { id: value.id, title: { ar: value.title.ar, en: value.title.en },
    sourceUrl: sanitizeUrl(value.sourceUrl)!, observedAt: value.observedAt,
    offers: value.offers.map(offer => {
      const item: Offer = { id: offer.id, productId: offer.productId,
        merchant: { id: offer.merchant.id, name: { ar: offer.merchant.name.ar, en: offer.merchant.name.en }, websiteUrl: sanitizeUrl(offer.merchant.websiteUrl)! },
        url: sanitizeUrl(offer.url)!, identity: {}, variant: {},
        price: { amountHalalas: offer.price.amountHalalas, currency: offer.price.currency, vat: offer.price.vat },
        shipping: { amountHalalas: offer.shipping.amountHalalas }, availability: offer.availability,
        observedAt: offer.observedAt, verification: offer.verification };
      if (offer.sourceConfirmation === 'unconfirmed') item.sourceConfirmation = 'unconfirmed';
      for (const key of ['gtin', 'brand', 'mpn', 'merchantSku'] as const) if (offer.identity[key] !== undefined) item.identity[key] = offer.identity[key];
      for (const key of ['color', 'size'] as const) if (offer.variant[key] !== undefined) item.variant[key] = offer.variant[key];
      if (offer.variant.lengthInches !== undefined) item.variant.lengthInches = offer.variant.lengthInches;
      if (offer.variant.lengthCm !== undefined) item.variant.lengthCm = offer.variant.lengthCm;
      if (offer.price.vatRateBps !== undefined) item.price.vatRateBps = offer.price.vatRateBps;
      if (offer.price.validUntil !== undefined) item.price.validUntil = offer.price.validUntil;
      if (offer.shipping.freeAboveHalalas !== undefined) item.shipping.freeAboveHalalas = offer.shipping.freeAboveHalalas;
      if (offer.shipping.destination !== undefined) item.shipping.destination = offer.shipping.destination;
      if (offer.shipping.validUntil !== undefined) item.shipping.validUntil = offer.shipping.validUntil;
      if (offer.review) item.review = { value: offer.review.value, count: offer.review.count, scale: offer.review.scale,
        scope: offer.review.scope, sourceUrl: sanitizeUrl(offer.review.sourceUrl)!, observedAt: offer.review.observedAt };
      if (offer.returnPolicy) item.returnPolicy = { text: { ar: offer.returnPolicy.text.ar, en: offer.returnPolicy.text.en },
        sourceUrl: sanitizeUrl(offer.returnPolicy.sourceUrl)!, observedAt: offer.returnPolicy.observedAt };
      return item;
    }) };
  for (const key of ['brand', 'category', 'fabric', 'color'] as const) if (value[key] !== undefined) result[key] = value[key];
  if (value.imageUrl !== undefined) result.imageUrl = sanitizeUrl(value.imageUrl)!;
  if (value.imageUrls !== undefined) result.imageUrls = Array.from(new Set(value.imageUrls.map(url => sanitizeUrl(url)!)));
  if (value.tags !== undefined) result.tags = [...value.tags];
  return result;
}
