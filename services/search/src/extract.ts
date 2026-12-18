import { createHash } from 'node:crypto';
import type { Product, Offer } from '../../../packages/core/index.ts';
import { MAX_PRODUCT_IMAGES, normalizeDigits, normalizeGtin, priceValidity, sanitizeUrl } from '../../../packages/core/index.ts';
import { publicURL } from './network.ts';
import { htmlAttributes, htmlElements, stripMarkup } from './html.ts';

type Obj = Record<string, unknown>;
const object = (v: unknown): Obj | undefined => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : undefined;
const list = (v: unknown): unknown[] => v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24);
const typed = (v: Obj, type: string) => list(v['@type']).some((t) => typeof t === 'string' && t.split(/[/#]/).at(-1) === type);

function decodeEntities(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|apos|nbsp);/g, (s) => ({'&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' '}[s]!))
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_s, n: string) => {
      const point = Number.parseInt(n[0].toLowerCase() === 'x' ? n.slice(1) : n, n[0].toLowerCase() === 'x' ? 16 : 10);
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
    });
}

export function cleanText(v: unknown, max = 400): string {
  if (typeof v !== 'string') return '';
  const plain = stripMarkup(decodeEntities(v)).replace(/[^\x20-\x7e\x80-\u{10ffff}]|[\u202a-\u202e\u2066-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim();
  return plain.slice(0, max);
}

// A product name is text, one language-tagged value, or one nested name.
// Two different strings are not one title, so that product stays hidden.
function literalText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  const record = object(value);
  if (!record) return undefined;
  const typed = record['@value'];
  const plain = record.value;
  const nested = record.name;
  if (plain !== undefined && plain !== typed && plain !== nested) return undefined;
  if (typeof typed === 'string' && (nested === undefined || nested === typed)) return typed;
  if (typed === undefined && typeof nested === 'string') return nested;
  return undefined;
}

function firstLiteral(value: unknown, max: number): string {
  for (const entry of list(value)) {
    const text = cleanText(literalText(entry), max);
    if (text) return text;
  }
  return '';
}

// Storefronts emit Eastern Arabic and Persian digits. The Arabic decimal separator is not a comma.
function foldIndicDigits(value: string): string {
  return normalizeDigits(value).replaceAll('٫', '.');
}

/** Strict decimal money parser. No floating-point multiplication or ambiguous comma separators. */
function structuredHalalas(value: unknown): number | null {
  // A JSON-LD list is one price only when every entry is that same amount.
  // A nested list, an empty list, or two amounts is not an exact price.
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    let agreed: number | null = null;
    for (const entry of value) {
      if (Array.isArray(entry)) return null;
      const amount = structuredHalalas(entry);
      if (amount === null || (agreed !== null && amount !== agreed)) return null;
      agreed = amount;
    }
    return agreed;
  }
  // Offer.price is text or a number. A JSON-LD typed literal uses @value.
  // A QuantitativeValue that carries value stays rejected so a unit price cannot look exact.
  const record = typeof value === 'string' || typeof value === 'number' ? undefined : object(value);
  const typed = record?.['@value'];
  const text = typeof value === 'string' || typeof value === 'number' ? String(value)
    : record && record.value === undefined && !conditionalPrice(record) && !isReferencePrice(record) &&
      record.minValue === undefined && record.maxValue === undefined && record.lowPrice === undefined &&
      record.highPrice === undefined && (typeof typed === 'string' || typeof typed === 'number') ? String(typed)
    : undefined;
  if (text === undefined) return null;
  const raw = foldIndicDigits(text.trim());
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split('.');
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
}

/** Strict decimal money parser. No floating-point multiplication or ambiguous comma separators. */
export function decimalHalalas(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const raw = normalizeDigits(String(value).trim()).replaceAll('٫', '.');
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split('.');
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
}

/** Keep source, saved provenance and URL-derived identities on the same tracking-free URL. */
export function canonicalSourceURL(input: string, base?: string): URL {
  const checked = publicURL(input, base);
  const canonical = sanitizeUrl(checked.href);
  return canonical ? new URL(canonical) : checked;
}

// A declared link is one string, one @id, or one @value. Two different strings stay unsafe.
function linkText(value: unknown): string | undefined {
  if (typeof value === 'string') return value || undefined;
  const record = object(value);
  if (!record) return undefined;
  const id = record['@id'];
  const typed = record['@value'];
  if (typeof id === 'string' && id && (typed === undefined || typed === id)) return id;
  if (id === undefined && typeof typed === 'string' && typed) return typed;
  return undefined;
}

function safeLink(value: unknown, base: string): string | undefined {
  const text = linkText(value);
  if (!text) return undefined;
  try { return canonicalSourceURL(text, base).href; } catch { return undefined; }
}

function validGTIN(raw: unknown): string | undefined {
  return typeof raw === 'string' ? normalizeGtin(raw) ?? undefined : undefined;
}

function stockToken(value: string): Offer['availability'] {
  switch (value.trim().replace(/\/+$/, '').split(/[/#]/).at(-1)?.toLowerCase()) {
    case 'instock': case 'limitedavailability': return 'in-stock';
    case 'outofstock': case 'soldout': case 'discontinued': return 'out-of-stock';
    case 'preorder': case 'presale': case 'backorder': return 'preorder';
    default: return 'unknown';
  }
}

function stock(value: unknown): Offer['availability'] {
  if (typeof value === 'string') return stockToken(value);
  // A one-value list is that token. Empty, nested, and two different tokens stay unknown.
  if (Array.isArray(value)) return value.length === 1 && !Array.isArray(value[0]) ? stock(value[0]) : 'unknown';
  // JSON-LD may point at one schema.org availability node. Disagreeing codes stay unknown.
  const record = object(value);
  if (!record) return 'unknown';
  const found = new Set<Exclude<Offer['availability'], 'unknown'>>();
  for (const field of ['@id', 'identifier', 'name', '@value'] as const) {
    if (typeof record[field] !== 'string') continue;
    const token = stockToken(record[field]);
    if (token !== 'unknown') found.add(token);
  }
  return found.size === 1 ? [...found][0] : 'unknown';
}

function productReview(raw: unknown, sourceUrl: string, observedAt: string): Offer['review'] | undefined {
  const rating = object(raw);
  if (!rating) return undefined;
  // JSON-LD often uses numeric strings, but booleans/arrays/null are not ratings.
  const numeric = (value: unknown): number => {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
      const raw = foldIndicDigits(value.trim());
      return /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : NaN;
    }
    // A typed rating is one @value. A bare value, or two different numbers, is not a rating.
    const record = object(value);
    if (!record || (record.value !== undefined && record.value !== record['@value'])) return NaN;
    const typed = record['@value'];
    if (typeof typed === 'number' || typeof typed === 'string') return numeric(typed);
    return NaN;
  };
  const value = numeric(rating.ratingValue);
  const count = numeric(rating.reviewCount ?? rating.ratingCount);
  const scale = rating.bestRating === undefined ? 5 : numeric(rating.bestRating);
  const worst = rating.worstRating === undefined ? 1 : numeric(rating.worstRating);
  if (!Number.isFinite(value) || !Number.isFinite(scale) || scale <= 0 || scale > 100 || !Number.isFinite(worst) || worst < 0 || worst >= scale || value < worst || value > scale || !Number.isSafeInteger(count) || count <= 0 || count > 100_000_000) return undefined;
  return {value, count, scale, scope: 'product', sourceUrl, observedAt};
}

const offerConditions = ['eligibleCustomerType', 'eligibleQuantity', 'eligibleTransactionVolume',
  'validForMemberTier', 'eligibleRegion', 'ineligibleRegion'] as const;
const hasConditions = (value: Obj | undefined): boolean => Boolean(value && offerConditions.some(key => value[key] !== undefined));
const conditionalPrice = (value: Obj | undefined): boolean => hasConditions(value) || Boolean(value &&
  ['billingDuration', 'billingIncrement', 'billingStart', 'referenceQuantity', 'unitCode', 'unitText',
    'priceComponent', 'priceComponentType'].some(key => value[key] !== undefined));
function schemaToken(value: string): string {
  return value.trim().replace(/\/+$/, '').split(/[/#]/).at(-1)?.toLowerCase() ?? '';
}

// SalePrice is the current single-item price. Another type, or two different types, is a reference.
function priceTypeToken(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    if (value.length === 0) return undefined;
    let agreed: string | undefined;
    for (const entry of value) {
      if (Array.isArray(entry)) return undefined;
      const token = priceTypeToken(entry);
      if (!token || (agreed !== undefined && token !== agreed)) return undefined;
      agreed = token;
    }
    return agreed;
  }
  if (typeof value === 'string') return schemaToken(value) || undefined;
  const record = object(value);
  if (!record) return undefined;
  const found = new Set<string>();
  for (const field of ['@id', 'identifier', 'name', '@value'] as const) {
    if (typeof record[field] !== 'string') continue;
    const token = schemaToken(record[field]);
    if (token) found.add(token);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

const isReferencePrice = (value: Obj | undefined): boolean => value?.priceType !== undefined && priceTypeToken(value.priceType) !== 'saleprice';

// ISO currency and country codes are case-insensitive. Storefronts often emit "sar" or "sa".
function isoLetters(value: unknown, length: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const code = value.trim().toUpperCase();
  return code.length === length && /^[A-Z]+$/.test(code) ? code : undefined;
}

// Schema.org allows a code as text, one repeated code, or one object.
// Two different codes, a nested list, or a URL fail closed. The whole text must be the code.
function structuredCode(value: unknown, length: number, fields: string[]): string | undefined {
  const direct = isoLetters(value, length);
  if (direct) return direct;
  if (Array.isArray(value)) {
    if (value.length === 0) return undefined;
    let agreed: string | undefined;
    for (const entry of value) {
      if (Array.isArray(entry)) return undefined;
      const code = structuredCode(entry, length, fields);
      if (!code || (agreed !== undefined && code !== agreed)) return undefined;
      agreed = code;
    }
    return agreed;
  }
  const record = object(value);
  if (!record) return undefined;
  // A bare value is not a JSON-LD code; do not ignore a conflicting second declaration.
  if (record.value !== undefined) return undefined;
  const codes = [...new Set([...fields, '@id', '@value'].map((field) => isoLetters(record[field], length)).filter((code): code is string => Boolean(code)))];
  return codes.length === 1 ? codes[0] : undefined;
}

function matchingPriceSpecification(spec: Obj | undefined, price: unknown, currency: string): Obj | undefined {
  if (!spec || isReferencePrice(spec) || conditionalPrice(spec)) return undefined;
  return (price == null || spec.price === undefined || structuredHalalas(spec.price) === structuredHalalas(price)) &&
    (spec.priceCurrency === undefined || structuredCode(spec.priceCurrency, 3, ['currency', 'identifier', 'name']) === currency) ? spec : undefined;
}

type PriceWindow = { status: 'active' | 'expired' | 'future' | 'invalid'; validUntil?: string };

function dateText(raw: unknown): string | undefined {
  const record = object(raw);
  if (!record) return undefined;
  const typed = record['@value'];
  const plain = record.value;
  if (typeof typed === 'string' && (plain === undefined || plain === typed)) return typed;
  if (typed === undefined && typeof plain === 'string') return plain;
  return undefined;
}

/** Intersect declared current-price windows, retaining expiry for later cached comparisons. */
function priceWindow(sources: Array<Obj | undefined>, observedAt: string): PriceWindow {
  const now = Date.parse(observedAt);
  if (!Number.isFinite(now)) return { status: 'invalid' };
  let begins = -Infinity;
  let ends = Infinity;
  let validUntil: string | undefined;
  for (const source of sources) {
    for (const field of ['validFrom', 'validThrough', 'priceValidUntil'] as const) {
      const raw = source?.[field];
      if (raw === undefined) continue;
      // A JSON-LD date is text, one value object, or one of those in a list.
      // Two dates, or a nested list, are not one date.
      const one = Array.isArray(raw) && raw.length === 1 && !Array.isArray(raw[0]) ? raw[0] : raw;
      const text = typeof one === 'string' ? one : dateText(one);
      if (text === undefined) return { status: 'invalid' };
      // Eastern Arabic and Persian digits are the same calendar value. The stored
      // date stays ASCII so a client can still tell whether the price is current.
      // An Arabic comma or slash is not an ISO separator, and surrounding spaces stay invalid.
      const folded = foldIndicDigits(text);
      // Keep the core's Saudi calendar-day expiry semantics; starts use that day's midnight.
      const timestamp = /^\d{4}-\d{2}-\d{2}$/.test(folded)
        ? `${folded}T${field === 'validFrom' ? '00:00:00.000' : '23:59:59.999'}+03:00` : folded;
      if (priceValidity(timestamp, now) === 'unknown') return { status: 'invalid' };
      const boundary = Date.parse(timestamp);
      if (field === 'validFrom') begins = Math.max(begins, boundary);
      else if (boundary < ends) { ends = boundary; validUntil = folded; }
    }
  }
  if (begins > ends) return { status: 'invalid' };
  return { status: now < begins ? 'future' : now > ends ? 'expired' : 'active',
    ...(validUntil !== undefined ? { validUntil } : {}) };
}

// A delivery minimum leaves the single-item price usable.
const hasShippingMinimum = (...nodes: Array<Obj | undefined>) =>
  nodes.some(node => node?.freeShippingThreshold !== undefined);

function shippingFromOffer(offer: Obj, currency: string, observedAt: string): Offer['shipping'] {
  const unknown = {amountHalalas: null};
  // Do not discard an unresolved method and treat a remaining quote as the only choice.
  const choices = list(offer.shippingDetails);
  const detail = choices.length === 1 ? object(choices[0]) : undefined;
  if (!detail || hasConditions(offer) || hasConditions(detail) ||
      (detail.doesNotShip !== undefined && detail.doesNotShip !== false)) return unknown;
  const destination = object(detail.shippingDestination);
  if (!destination || structuredCode(destination.addressCountry, 2, ['identifier', 'name']) !== 'SA' ||
      ['addressRegion', 'addressLocality', 'streetAddress', 'postalCode', 'postalCodePrefix', 'postalCodeRange']
        .some(key => destination[key] !== undefined)) return unknown;
  const rate = object(detail.shippingRate);
  if (!rate || hasShippingMinimum(offer, detail, rate) || structuredCode(rate.currency, 3, ['currency', 'identifier', 'name']) !== currency ||
      conditionalPrice(rate) || isReferencePrice(rate) || rate.maxValue !== undefined || rate.minValue !== undefined) return unknown;
  const amountHalalas = structuredHalalas(rate.value);
  if (amountHalalas === null || (amountHalalas !== 0 && rate.valueAddedTaxIncluded !== true)) return unknown;
  const window = priceWindow([detail, rate], observedAt);
  if (window.status !== 'active') return unknown;
  return {amountHalalas, destination: 'SA', ...(window.validUntil ? {validUntil: window.validUntil} : {})};
}

// These demonstrated non-brand entities must not supply a product brand name.
// This finite set is not a Schema.org hierarchy or a full JSON-LD validator.
const nonBrandSchemaTypes = new Set(['Product', 'ProductGroup', 'ProductModel', 'IndividualProduct', 'Vehicle',
  'Offer', 'AggregateOffer', 'OfferCatalog', 'Person', 'ImageObject', 'WebPage']);

// An explicit unrelated entity is not evidence for a Product photo.
// Preserve ImageObject and untyped declarations; this is a finite set, not a schema hierarchy.
const nonImageSchemaTypes = new Set(['Product', 'ProductGroup', 'ProductModel', 'IndividualProduct', 'Vehicle',
  'Offer', 'AggregateOffer', 'OfferCatalog', 'Person', 'Brand', 'Organization', 'WebPage']);

type SchemaTypeContext = {
  prefixes: ReadonlySet<string>;
  terms: ReadonlyMap<string, string | null>;
  // Absent keeps legacy bare names; false records explicit null/foreign/unsupported @vocab.
  vocab?: boolean;
};
const schemaNamespace = /^https?:\/\/schema\.org[/#]$/i;

// Only absolute Schema.org IRIs or one declared compact prefix; no recursive term expansion.
function explicitSchemaType(value: unknown, prefixes: ReadonlySet<string>): string {
  if (typeof value !== 'string') return '';
  const normalized = value.trim().replace(/\/+$/, '');
  const absolute = normalized.match(/^https?:\/\/schema\.org[/#]([^/#]+)$/i);
  const colon = normalized.indexOf(':');
  return absolute ? absolute[1] : colon >= 0 && prefixes.has(normalized.slice(0, colon)) ? normalized.slice(colon + 1) : '';
}

function isKnownSchemaType(value: unknown, context: SchemaTypeContext, types: ReadonlySet<string>): boolean {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().replace(/\/+$/, '');
  const name = normalized.includes(':') ? explicitSchemaType(normalized, context.prefixes)
    : context.terms.has(normalized) ? context.terms.get(normalized) ?? ''
    : context.vocab === false ? '' : normalized;
  return types.has(name);
}

function declaredTypeContext(context: unknown, inherited: SchemaTypeContext): SchemaTypeContext {
  const prefixes = new Set(inherited.prefixes);
  const terms = new Map(inherited.terms);
  let vocab = inherited.vocab;
  for (const entry of Array.isArray(context) ? context : [context]) {
    // Do not fetch or guess bindings supplied by a remote/unsupported context.
    const record = object(entry);
    if (!record) { prefixes.clear(); terms.clear(); vocab = undefined; continue; }
    for (const [prefix, definition] of Object.entries(record)) {
      if (prefix.startsWith('@')) continue;
      const mapping = object(definition);
      const target = typeof definition === 'string' ? definition : mapping?.['@id'];
      const explicitPrefix = typeof definition === 'string' || mapping?.['@prefix'] === true;
      if (explicitPrefix && typeof target === 'string' && schemaNamespace.test(target)) prefixes.add(prefix);
      else prefixes.delete(prefix);
    }
    // Resolve one declared namespace prefix after declarations, regardless of key order.
    if (Object.hasOwn(record, '@vocab')) {
      const vocabulary = record['@vocab'];
      const compact = typeof vocabulary === 'string' ? vocabulary.match(/^([^:]+):$/) : null;
      vocab = typeof vocabulary === 'string' && (schemaNamespace.test(vocabulary) || !!(compact && prefixes.has(compact[1])));
    }
    // Resolve direct aliases after prefixes so object-key order cannot change their meaning.
    // Explicit null/foreign/unsupported mappings suppress the legacy unbound bare-name shorthand.
    for (const [term, definition] of Object.entries(record)) {
      if (term.startsWith('@')) continue;
      const target = typeof definition === 'string' ? definition : object(definition)?.['@id'];
      terms.set(term, explicitSchemaType(target, prefixes) || null);
    }
  }
  return {prefixes, terms, vocab};
}

export type Extraction = {products: Product[]; warnings: string[]; method: 'json-ld'};

/** Reads declared structured facts only. Does not execute scripts or guess prices from snippets. */
export function extractProducts(html: string, sourceUrl: string, observedAt = new Date().toISOString()): Extraction {
  const source = canonicalSourceURL(sourceUrl);
  const nodes: Obj[] = [];
  const classifiedNodes = new WeakSet<Obj>();
  const idMap = new Map<string, Obj>();
  const idSpellings = new Map<string, { value: string; facts: number }>();
  const ambiguousIds = new Set<string>();
  const nonBrandNodes = new WeakSet<Obj>();
  const nonBrandIds = new Set<string>();
  const nonImageNodes = new WeakSet<Obj>();
  const nonImageIds = new Set<string>();
  // Resolve graph references as identifiers only; this never fetches their URLs.
  const idKey = (id: string): string => {
    try { const resolved = new URL(id, source.href).href; return sanitizeUrl(resolved) ?? resolved; } catch { return id; }
  };
  const stableSpelling = (id: string): string => {
    try {
      const resolved = new URL(id, source.href).href;
      const canonical = sanitizeUrl(resolved);
      const queryStart = id.indexOf('?');
      const fragmentStart = id.indexOf('#');
      if (!canonical || canonical === resolved || queryStart < 0 || (fragmentStart >= 0 && fragmentStart < queryStart)) return id;
      // Retain relative/absolute identifier spelling, removing only the tracking query.
      // A relative '?utm_source=x#product' therefore retains '#product', not a new absolute ID.
      return id.slice(0, queryStart) + new URL(canonical).search + (fragmentStart >= 0 ? id.slice(fragmentStart) : '') || '#';
    } catch { return id; }
  };
  const warnings = new Set<string>();
  const walk = (value: unknown, depth: number, inheritedContext: SchemaTypeContext = {prefixes: new Set(), terms: new Map()}) => {
    if (depth > 16 || nodes.length > 2000) return;
    if (Array.isArray(value)) { for (const item of value.slice(0, 2000)) walk(item, depth + 1, inheritedContext); return; }
    const node = object(value);
    if (!node) return;
    nodes.push(node);
    const context = node['@context'] === undefined ? inheritedContext : declaredTypeContext(node['@context'], inheritedContext);
    const nonBrandType = list(node['@type']).some(type => isKnownSchemaType(type, context, nonBrandSchemaTypes));
    const nonImageType = list(node['@type']).some(type => isKnownSchemaType(type, context, nonImageSchemaTypes));
    if (nonBrandType) nonBrandNodes.add(node);
    if (nonImageType) nonImageNodes.add(node);
    classifiedNodes.add(node);
    if (typeof node['@id'] === 'string') {
      const key = idKey(node['@id']);
      if (nonBrandType) nonBrandIds.add(key);
      if (nonImageType) nonImageIds.add(key);
      const facts = Object.keys(node).filter(field => !['@id', '@type', '@context'].includes(field)).length;
      const priorSpelling = idSpellings.get(key);
      const spelling = stableSpelling(node['@id']);
      // One graph identity must yield one saved ID. Prefer the actual definition's
      // spelling over reference stubs so existing ordinary product/offer IDs survive.
      if (!priorSpelling || facts > priorSpelling.facts || (facts === priorSpelling.facts &&
          (spelling.length < priorSpelling.value.length ||
            (spelling.length === priorSpelling.value.length && spelling < priorSpelling.value)))) {
        idSpellings.set(key, { value: spelling, facts });
      }
      const merged: Obj = Object.assign(Object.create(null), idMap.get(key));
      // JSON-LD can split one definition across nodes, including typed references.
      // Merge complementary facts; conflicting evidence must never be last-wins.
      for (const [field, fact] of Object.entries(node)) {
        if (field === '@context') continue;
        if (field === '@type') {
          merged[field] = Array.from(new Set([...list(merged[field]), ...list(fact)]));
        } else if (field !== '@id' && merged[field] !== undefined && JSON.stringify(merged[field]) !== JSON.stringify(fact)) {
          const priorID = object(merged[field])?.['@id'];
          const nextID = object(fact)?.['@id'];
          if (!(typeof priorID === 'string' && typeof nextID === 'string' && idKey(priorID) === idKey(nextID))) {
            ambiguousIds.add(key); warnings.add('ambiguous-structured-data');
          }
        } else merged[field] = fact;
      }
      idMap.set(key, merged);
    }
    for (const [key, child] of Object.entries(node)) if (key !== '@context') walk(child, depth + 1, context);
  };
  let scripts = 0;
  for (const element of htmlElements(html, 'script')) {
    // A charset parameter does not make the script a different data format.
    if (cleanText(htmlAttributes(element.attributes).get('type'), 100).toLowerCase().split(';')[0].trim() !== 'application/ld+json') continue;
    if (++scripts > 100) { warnings.add('structured-data-limit'); break; }
    const text = element.text.trim();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      // Decode only after the raw text is not JSON. Valid JSON that contains entities keeps its structure.
      const decoded = decodeEntities(text);
      if (decoded === text) { warnings.add('invalid-structured-data'); continue; }
      try { data = JSON.parse(decoded); } catch { warnings.add('invalid-structured-data'); continue; }
    }
    try { walk(data, 0); } catch { warnings.add('invalid-structured-data'); }
  }
  const resolve = (v: unknown): Obj | undefined => {
    const obj = object(v);
    if (!obj) return undefined;
    if (typeof obj['@id'] === 'string') {
      const key = idKey(obj['@id']);
      if (ambiguousIds.has(key)) return undefined;
      const definition = idMap.get(key);
      if (!definition || !Object.keys(definition).some(field => field !== '@id' && field !== '@type')) return undefined;
      return { ...definition, '@id': idSpellings.get(key)?.value ?? obj['@id'] };
    }
    return obj;
  };
  // The idMap contains only classified nodes; resolve rejects ambiguous and factless identities.
  // A pure reference adds no uninspected local type, context, or facts.
  const classifiedOrKnownReference = (record: Obj): boolean => {
    if (classifiedNodes.has(record)) return true;
    const keys = Object.keys(record);
    return keys.length === 1 && keys[0] === '@id' && typeof record['@id'] === 'string' && resolve(record) !== undefined;
  };
  const nonImageEntity = (node: Obj | undefined): boolean => Boolean(node && (nonImageNodes.has(node) ||
    (typeof node['@id'] === 'string' && nonImageIds.has(idKey(node['@id'])))));
  // A price specification is one node. A one-value list is that node.
  // Two specifications, or a nested list, stay unread so a list price cannot replace the checkout price.
  const oneNode = (value: unknown): unknown => Array.isArray(value) && value.length === 1 && !Array.isArray(value[0]) ? value[0] : value;
  // A size or color is one text, one @value, one name, or one node in this graph.
  // A one-value list is that text. Two values, a bare value, or an ambiguous identity stay unread.
  const variantLiteral = (value: unknown, max: number): string => {
    if (Array.isArray(value)) return value.length === 1 && !Array.isArray(value[0]) ? variantLiteral(value[0], max) : '';
    const record = object(value);
    const ambiguous = !!record && typeof record['@id'] === 'string' && ambiguousIds.has(idKey(record['@id']));
    const node = ambiguous ? undefined : resolve(value) ?? value;
    return cleanText(literalText(node), max);
  };
  // A sku is one text, one @value, one name, or one node in this graph.
  // A list, a bare value, or an ambiguous identity stays unread, so it cannot collapse two prices.
  const skuText = (value: unknown): string => {
    const record = object(value);
    const ambiguous = !!record && typeof record['@id'] === 'string' && ambiguousIds.has(idKey(record['@id']));
    const node = ambiguous ? undefined : resolve(value) ?? value;
    return cleanText(literalText(node), 150);
  };
  // A GTIN is one text, one @value, one name, or one node in this graph, then a check digit.
  // A list, a bare value, or an ambiguous identity stays unread, so it cannot collapse two prices.
  const gtinText = (value: unknown): string | undefined => {
    const record = object(value);
    const ambiguous = !!record && typeof record['@id'] === 'string' && ambiguousIds.has(idKey(record['@id']));
    const node = ambiguous ? undefined : resolve(value) ?? value;
    return validGTIN(literalText(node));
  };
  // An mpn uses the same one-text rule as a sku.
  // A list, a bare value, or an ambiguous identity stays unread, so it cannot collapse two prices.
  const mpnText = skuText;
  // An offer or product address can be one fragment id in this graph.
  // Its address is one @value or one url string. A second hop stays unread.
  // A list of addresses, a missing id, and two disagreeing addresses stay unread.
  // An absolute or relative address stays as written.
  const urlSource = (value: unknown): unknown => {
    const only = Array.isArray(value) && value.length === 1 && !Array.isArray(value[0]) ? object(value[0]) : undefined;
    const referenced = only && typeof only['@id'] === 'string' && only['@id'].trim().startsWith('#') ? only : value;
    const record = object(referenced);
    if (!record || typeof record['@id'] !== 'string' || !record['@id'].trim().startsWith('#')) return value;
    if (ambiguousIds.has(idKey(record['@id']))) return {};
    const resolved = resolve(record);
    if (!resolved) return {};
    if (resolved.value !== undefined && resolved.value !== resolved['@value']) return {};
    const typed = resolved['@value'];
    const linked = resolved.url;
    if (linked !== undefined && typed !== undefined && linked !== typed) return {};
    if (typeof typed === 'string' && typed.trim()) return typed;
    if (typeof linked === 'string' && linked.trim()) return linked;
    if (linked !== undefined) return {};
    const id = typeof resolved['@id'] === 'string' ? resolved['@id'].trim() : '';
    if (/^https?:\/\//i.test(id)) return id;
    return {};
  };
  const products: Product[] = [];
  const productsById = new Map<string, Product>();
  // Product, ProductModel, and IndividualProduct are sellable items.
  // A lone ProductGroup with an exact offer is too. A group that only wraps a
  // variant which already has a price stays out, so that variant remains the one product.
  // A size stub is not that variant, and Vehicle is not a product.
  const sellableType = (node: Obj) => typed(node, 'Product') || typed(node, 'ProductModel') || typed(node, 'IndividualProduct') || typed(node, 'ProductGroup');
  const wrapsPricedVariant = (node: Obj) => list(node.hasVariant).some((entry) => {
    const variant = resolve(entry);
    if (!variant || variant === node) return false;
    if (!(typed(variant, 'Product') || typed(variant, 'ProductModel') || typed(variant, 'IndividualProduct'))) return false;
    return list(variant.offers).some((offer) => {
      const priced = resolve(offer) ?? object(offer);
      return !!priced && priced.price != null;
    });
  });
  for (const rawProduct of nodes.filter((node) => sellableType(node) && !(typed(node, 'ProductGroup') && wrapsPricedVariant(node))).slice(0, 50)) {
    const product = resolve(rawProduct);
    if (!product) continue;
    // A product title is the first text or language-tagged value.
    // One graph id is that text. Two disagreeing nodes, a nested list, and a missing id stay hidden.
    const title = firstLiteral(list(product.name).map((entry) => {
      if (Array.isArray(entry)) return entry;
      const record = object(entry);
      const ambiguous = !!record && typeof record['@id'] === 'string' && ambiguousIds.has(idKey(record['@id']));
      return ambiguous ? undefined : resolve(entry) ?? entry;
    }), 250);
    if (!title) continue;
    const declaredURL = safeLink(urlSource(product.url), source.href);
    // Cross-origin advertised products can be shown, but fetched-page provenance never changes.
    const productURL = declaredURL ?? source.href;
    const id = 'product-' + hash(source.href + '\n' + (cleanText(product['@id']) || skuText(product.sku) || title));
    // Repeated SKU/title identities may carry conflicting prices or distinct variants.
    // Process their offers before deduplicating; first-wins would hide that evidence.
    const existingProduct = productsById.get(id);
    // A brand is one name, one @value, or one brand node in this graph.
    // An ambiguous identity contributes nothing, so a local name cannot leak.
    const brandSource = oneNode(product.brand);
    const brandRecord = object(brandSource);
    // Objects beyond the bounded walk have no trustworthy local type context.
    // Preserve the raw canonical role before resolve() chooses a saved ID spelling.
    const brandUnreadable = !!brandRecord && (
      (typeof brandRecord['@id'] === 'string' && nonBrandIds.has(idKey(brandRecord['@id']))) ||
      !classifiedOrKnownReference(brandRecord));
    const brandAmbiguous = !!brandRecord && typeof brandRecord['@id'] === 'string' && ambiguousIds.has(idKey(brandRecord['@id']));
    const brandNode = brandAmbiguous || brandUnreadable ? undefined : resolve(brandSource) ?? brandSource;
    // A referenced product, offer, person or image name is not brand evidence.
    // Keep untyped legacy names and organization subtypes; this is not a schema validator.
    const brandEntity = object(brandNode);
    const unrelatedBrandEntity = brandEntity && (nonBrandNodes.has(brandEntity) ||
      (typeof brandEntity['@id'] === 'string' && nonBrandIds.has(idKey(brandEntity['@id']))));
    const brand = unrelatedBrandEntity ? '' : cleanText(literalText(brandNode));
    // A one-value rating list is that rating. Two ratings, a nested list, and an unresolved id stay unread.
    // A rating number may be one graph id. A list of numbers, a bare value, and a second hop stay unread.
    const linkRatingFact = (value: unknown): unknown => {
      const only = Array.isArray(value) && value.length === 1 ? object(value[0]) : undefined;
      const referenced = only && typeof only['@id'] === 'string' ? only : value;
      const record = object(referenced);
      if (!record || typeof record['@id'] !== 'string') return value;
      if (ambiguousIds.has(idKey(record['@id']))) return Number.NaN;
      return resolve(record) ?? Number.NaN;
    };
    const linkRating = (rating: Obj | undefined): Obj | undefined => {
      if (!rating) return rating;
      let changed = false;
      const next: Obj = {...rating};
      for (const field of ['ratingValue', 'reviewCount', 'ratingCount', 'bestRating', 'worstRating'] as const) {
        if (next[field] === undefined) continue;
        const linked = linkRatingFact(next[field]);
        if (linked !== next[field]) { next[field] = linked; changed = true; }
      }
      return changed ? next : rating;
    };
    const review = productReview(linkRating(resolve(oneNode(product.aggregateRating))), source.href, observedAt);
    type Terms = { parentConditional: boolean; shippingMinimum: boolean };
    const rawOffers: Array<{ offer: Obj; parent?: Obj } & Terms> = [];
    const rootTerms = { parentConditional: false, shippingMinimum: hasShippingMinimum(product) };
    const childTerms = (node: Obj, inherited: Terms): Terms => {
      const spec = resolve(oneNode(node.priceSpecification));
      return {
        parentConditional: inherited.parentConditional || conditionalPrice(node) || conditionalPrice(spec),
        shippingMinimum: inherited.shippingMinimum || hasShippingMinimum(node, spec),
      };
    };
    const pushAggregate = (offer: Obj, inherited = rootTerms) => {
      const children = list(offer.offers).map(resolve).filter((x): x is Obj => Boolean(x));
      if (children.length) {
        const terms = childTerms(offer, inherited);
        rawOffers.push(...children.map(child => ({ offer: child, parent: offer, ...terms })));
      } else { rawOffers.push({ offer, ...inherited }); warnings.add('price-range-not-exact'); }
    };
    // Keep restrictions with their own branch when unwrapping catalog entries.
    const pushEntry = (raw: unknown, inherited: Terms, parent?: Obj, depth = 0) => {
      let offer = resolve(raw);
      if (!offer || offer === parent) return;
      let terms = inherited;
      if (typed(offer, 'ListItem')) {
        if (hasShippingMinimum(offer)) terms = { ...terms, shippingMinimum: true };
        offer = resolve(offer.item);
        if (!offer || offer === parent) return;
      }
      if (typed(offer, 'OfferCatalog')) {
        if (depth > 3) return;
        const children = childTerms(offer, terms);
        for (const entry of [...list(offer.offers), ...list(offer.itemListElement)]) {
          pushEntry(entry, children, offer, depth + 1);
        }
      } else if (typed(offer, 'AggregateOffer')) pushAggregate(offer, terms);
      else rawOffers.push({ offer, parent, ...terms });
    };
    for (const raw of list(product.offers)) pushEntry(raw, rootTerms);
    const offers: Offer[] = rawOffers.slice(0, 30).flatMap(({ offer, parent, parentConditional, shippingMinimum }) => {
      const priceSpec = resolve(oneNode(offer.priceSpecification));
      const referencePrice = isReferencePrice(priceSpec);
      const unsupportedPrice = parentConditional || conditionalPrice(offer) || (!referencePrice && conditionalPrice(priceSpec));
      // A list/reference, membership, instalment or per-unit price is not an
      // unconditional single-item checkout amount. A direct current Offer.price
      // can coexist with a separate reference-price specification.
      const usablePriceSpec = !referencePrice && !conditionalPrice(priceSpec) ? priceSpec : undefined;
      const range = typed(offer, 'AggregateOffer') || offer.lowPrice !== undefined || offer.highPrice !== undefined;
      // A price or currency @id is one node in this graph. An ambiguous identity contributes nothing.
      // Strings, numbers, and lists stay as written. This does not follow a link URL.
      const linkedFact = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(entry => Array.isArray(entry) ? entry : linkedFact(entry));
        const node = object(value);
        if (!node || typeof node['@id'] !== 'string') return value;
        if (ambiguousIds.has(idKey(node['@id']))) return {};
        return resolve(node) ?? value;
      };
      const linkSpec = (spec: Obj | undefined): Obj | undefined => {
        if (!spec) return spec;
        const price = spec.price === undefined ? undefined : linkedFact(spec.price);
        const priceCurrency = spec.priceCurrency === undefined ? undefined : linkedFact(spec.priceCurrency);
        if ((price === undefined || price === spec.price) && (priceCurrency === undefined || priceCurrency === spec.priceCurrency)) return spec;
        return {...spec, ...(price !== undefined ? {price} : {}), ...(priceCurrency !== undefined ? {priceCurrency} : {})};
      };
      const offerPrice = offer.price == null ? undefined : linkedFact(offer.price);
      const linkedSpec = linkSpec(usablePriceSpec);
      const linkedParentSpec = linkSpec(resolve(oneNode(parent?.priceSpecification)));
      let amountHalalas = range || unsupportedPrice ? null : structuredHalalas(offerPrice ?? linkedSpec?.price);
      if (unsupportedPrice || (referencePrice && offer.price == null)) warnings.add('conditional-price-unverified');
      const rawCurrency = offer.priceCurrency ?? linkedSpec?.priceCurrency;
      const currencyValue = rawCurrency == null ? undefined : linkedFact(rawCurrency);
      const currency = structuredCode(currencyValue, 3, ['currency', 'identifier', 'name']) ?? 'UNKNOWN';
      if (currency === 'UNKNOWN') { amountHalalas = null; warnings.add('currency-unknown'); }
      const matchingPriceSpec = matchingPriceSpecification(linkedSpec, offerPrice, currency);
      const matchingParentSpec = matchingPriceSpecification(linkedParentSpec, offerPrice ?? linkedSpec?.price, currency);
      // A price date @id is one node in this graph. An ambiguous identity contributes nothing.
      const linkDates = (node: Obj | undefined): Obj | undefined => {
        if (!node) return node;
        let changed = false;
        const next: Obj = {...node};
        for (const field of ['validFrom', 'validThrough', 'priceValidUntil'] as const) {
          if (node[field] === undefined) continue;
          const linked = linkedFact(node[field]);
          if (linked !== node[field]) { next[field] = linked; changed = true; }
        }
        return changed ? next : node;
      };
      const validity = priceWindow([linkDates(parent), linkDates(matchingParentSpec), linkDates(offer), linkDates(matchingPriceSpec)], observedAt);
      if (validity.status !== 'active') {
        amountHalalas = null;
        warnings.add(validity.status === 'expired' ? 'price-expired' :
          validity.status === 'future' ? 'price-not-yet-valid' : 'price-expiry-invalid');
      }
      // A price tax flag is one boolean, one agreeing @value, or one node in this graph.
      // A one-value list is that flag. A bare value, two flags, a second hop, and an ambiguous identity stay unknown.
      const typedFlag = (value: unknown): boolean | undefined => {
        const only = Array.isArray(value) && value.length === 1 && !Array.isArray(value[0]) ? value[0] : value;
        if (only === true || only === false) return only;
        if (Array.isArray(only)) return undefined;
        const record = object(only);
        if (!record) return undefined;
        let fact = record;
        if (typeof record['@id'] === 'string') {
          if (ambiguousIds.has(idKey(record['@id']))) return undefined;
          const resolved = resolve(record);
          if (!resolved) return undefined;
          fact = resolved;
        }
        if (fact.value !== undefined && fact.value !== fact['@value']) return undefined;
        return fact['@value'] === true || fact['@value'] === false ? fact['@value'] : undefined;
      };
      const vatFlag = typedFlag(matchingPriceSpec?.valueAddedTaxIncluded);
      // The rate is not assumed when tax is excluded; totals stay unknown without a declared rate.
      const vat: Offer['price']['vat'] = vatFlag === true ? 'included' : vatFlag === false ? 'excluded' : 'unknown';
      const declaredOfferURL = safeLink(urlSource(offer.url), source.href);
      if (offer.url !== undefined && !declaredOfferURL) {
        warnings.add('unsafe-offer-url');
        return [];
      }
      if (!declaredOfferURL && product.url !== undefined && !declaredURL) {
        warnings.add('unsafe-product-url');
        return [];
      }
      const url = declaredOfferURL ?? productURL;
      const host = source.hostname.replace(/^www\./, '');
      if (new URL(url).hostname.replace(/^www\./, '') !== host) {
        warnings.add('cross-store-offer-unverified');
        return [];
      }
      // A one-value item list is that product. Two items, a nested list, and an unresolved id stay unread.
      const item = offer.itemOffered === undefined ? product : resolve(oneNode(offer.itemOffered));
      if (!item) { warnings.add('unresolved-offer-item'); return []; }
      // Without an explicit itemOffered, local offer identifiers describe this
      // offer's variant, not the ancestor Product's default variant. Read them
      // as one record: missing or malformed local facts must not borrow a
      // different parent SKU, MPN or GTIN. Explicit itemOffered stays authoritative.
      const identityItem = offer.itemOffered === undefined &&
        ['sku', 'mpn', 'gtin', 'gtin8', 'gtin12', 'gtin13', 'gtin14'].some(field => Object.hasOwn(offer, field)) ? offer : item;
      const gtins = new Set([identityItem.gtin, identityItem.gtin8, identityItem.gtin12, identityItem.gtin13, identityItem.gtin14]
        .map(gtinText).filter((value): value is string => value !== undefined));
      // Conflicting valid identifiers cannot establish one offer. Dropping only
      // the GTIN could still let brand/MPN or SKU manufacture an exact match.
      if (gtins.size > 1) { warnings.add('ambiguous-structured-data'); return []; }
      const gtin = gtins.values().next().value;
      const mpn = mpnText(identityItem.mpn);
      const offerSku = skuText(offer.sku);
      const merchantSku = skuText(identityItem.sku ?? offer.sku);
      const color = variantLiteral(item.color, 80);
      // A garment length is one QuantitativeValue with an explicit, agreeing inch or centimetre unit.
      // New centimetre evidence also needs an explicit garment-length name/reference; a generic size is ambiguous.
      // Size codes, bare values, other units, ranges, two values and ambiguous identities stay unread.
      // The number is not copied into the size text, so the screen does not show it twice.
      const length = ((): { value: number; unit: 'in' | 'cm' } | undefined => {
        const only = Array.isArray(item.size) && item.size.length === 1 && !Array.isArray(item.size[0]) ? item.size[0] : item.size;
        if (Array.isArray(only)) return undefined;
        const record = object(only);
        if (!record) return undefined;
        let fact = record;
        if (typeof record['@id'] === 'string') {
          if (ambiguousIds.has(idKey(record['@id']))) return undefined;
          // A local value on the reference is not a graph definition. Only a bare id may resolve.
          if (['value', '@value', 'unitCode', 'unitText', 'minValue', 'maxValue'].some((field) => record[field] !== undefined)) return undefined;
          const resolved = resolve(record);
          if (!resolved) return undefined;
          fact = resolved;
        }
        // Explicitly named measurements must describe garment length, never body/chest dimensions.
        if (fact.valueReference !== undefined) {
          const measurement = typeof fact.valueReference === 'string' ? fact.valueReference
            : object(fact.valueReference)?.['@id'];
          if (typeof measurement !== 'string' ||
              !/^https?:\/\/schema\.org\/WearableMeasurementLength\/?$/i.test(measurement.trim())) return undefined;
        }
        if (fact.name !== undefined) {
          const label = cleanText(literalText(fact.name), 80).toLowerCase();
          if (!new Set(['length', 'garment length', 'dress length', 'abaya length', 'الطول',
            'طول العباءة', 'طول العباية', 'طول الثوب', 'طول الفستان']).has(label)) return undefined;
        }
        if (fact.minValue !== undefined || fact.maxValue !== undefined) return undefined;
        const hasValue = fact.value !== undefined;
        const hasTyped = fact['@value'] !== undefined;
        if (hasValue && hasTyped && fact.value !== fact['@value']) return undefined;
        if (!hasValue && !hasTyped) return undefined;
        const raw = hasValue ? fact.value : fact['@value'];
        if (typeof raw !== 'number' && typeof raw !== 'string') return undefined;
        const codeOf = (value: unknown): 'in' | 'cm' | undefined => {
          if (typeof value !== 'string') return undefined;
          const token = value.trim();
          // Foreign URLs ending in a known code are not unit identifiers.
          if (/^(?:inh|https?:\/\/schema\.org\/inh\/?)$/i.test(token)) return 'in';
          if (/^(?:cmt|https?:\/\/schema\.org\/cmt\/?)$/i.test(token)) return 'cm';
          return undefined;
        };
        const textOf = (value: unknown): 'in' | 'cm' | undefined => {
          if (typeof value !== 'string') return undefined;
          const token = value.trim().toLowerCase();
          if (new Set(['in', 'inch', 'inches', 'بوصة']).has(token)) return 'in';
          if (new Set(['cm', 'centimeter', 'centimeters', 'centimetre', 'centimetres', 'سم', 'سنتيمتر']).has(token)) return 'cm';
          return undefined;
        };
        const code = codeOf(fact.unitCode), text = textOf(fact.unitText);
        if (fact.unitCode !== undefined && !code || fact.unitText !== undefined && !text) return undefined;
        if (code && text && code !== text) return undefined;
        const unit = code ?? text;
        if (!unit) return undefined;
        // Preserve the accepted legacy inch contract, but do not infer a new centimetre dimension from unit alone.
        if (unit === 'cm' && fact.name === undefined && fact.valueReference === undefined) return undefined;
        if (typeof raw === 'string' && !/^\d{1,4}(?:\.\d+)?$/.test(foldIndicDigits(raw.trim()))) return undefined;
        const parsed = typeof raw === 'number' ? raw : Number(foldIndicDigits(raw.trim()));
        if (!Number.isFinite(parsed) || parsed <= 0 || parsed > (unit === 'in' ? 1000 : 2540)) return undefined;
        return { value: parsed, unit };
      })();
      const size = length === undefined ? variantLiteral(item.size, 80) : '';
      // Preserve existing inch identities; centimetres carry an explicit unit discriminator.
      const offerIdentity = JSON.stringify([cleanText(offer['@id'], 500), offerSku, gtin, mpn, merchantSku, color, size,
        ...(length ? length.unit === 'in' ? [length.value] : ['cm', length.value] : [])]);
      // A shipping-details @id is one delivery node in this graph. Its rate @id is one amount node.
      // Its currency @id, destination @id, destination country @id, and rate amount @id are one node each.
      // A one-value list is that rate, that destination, or that amount.
      // A list of amounts, a bare value, a range, and a second hop stay unread.
      // A tax-included flag is one true, one agreeing @value, or one node. A bare value and a second hop stay unread.
      // Two rates, two delivery nodes, two destinations, a destination string list, or an ambiguous identity contribute nothing.
      const offerWithLinkedShippingRate = (): Obj => {
        const oneRecord = (value: unknown): unknown => Array.isArray(value) && value.length === 1 && !Array.isArray(value[0]) && object(value[0]) ? value[0] : value;
        // An ambiguous amount contributes nothing, so a local disagreeing number cannot leak.
        const linkAmount = (value: unknown): unknown => {
          const only = Array.isArray(value) && value.length === 1 && !Array.isArray(value[0]) ? object(value[0]) : undefined;
          const referenced = only && typeof only['@id'] === 'string' ? only : value;
          const record = object(referenced);
          if (!record || typeof record['@id'] !== 'string') return value;
          if (ambiguousIds.has(idKey(record['@id']))) return {};
          const resolved = resolve(record);
          if (!resolved || resolved.minValue !== undefined || resolved.maxValue !== undefined) return {};
          return resolved;
        };
        // An ambiguous tax flag contributes nothing, so a local disagreeing true cannot leak.
        const taxIncluded = (value: unknown): boolean => {
          const only = Array.isArray(value) && value.length === 1 && !Array.isArray(value[0]) ? value[0] : value;
          if (only === true) return true;
          if (Array.isArray(only)) return false;
          const record = object(only);
          if (!record) return false;
          let fact = record;
          if (typeof record['@id'] === 'string') {
            if (ambiguousIds.has(idKey(record['@id']))) return false;
            const resolved = resolve(record);
            if (!resolved) return false;
            fact = resolved;
          }
          return fact['@value'] === true && (fact.value === undefined || fact.value === true);
        };
        let changed = false;
        const shippingDetails = list(offer.shippingDetails).map(detail => {
          const linkedDetail = linkedFact(detail);
          const node = object(linkedDetail);
          if (!node || node.shippingRate === undefined) {
            if (linkedDetail === detail) return detail;
            changed = true;
            return linkedDetail;
          }
          const rawDestination = oneRecord(node.shippingDestination);
          const destinationRecord = object(rawDestination);
          const linkedDestination = destinationRecord && typeof destinationRecord['@id'] === 'string' ? linkedFact(rawDestination) : rawDestination;
          const destinationSame = linkedDestination === rawDestination && rawDestination === node.shippingDestination;
          const destination = object(destinationSame ? rawDestination : linkedDestination);
          const linkedCountry = destination?.addressCountry === undefined ? undefined : linkedFact(destination.addressCountry);
          const countrySame = linkedCountry === undefined || linkedCountry === destination?.addressCountry;
          const linkedRate = oneRecord(linkedFact(node.shippingRate));
          const rate = object(linkedRate);
          const linkedCurrency = rate?.currency === undefined ? undefined : linkedFact(rate.currency);
          const currencySame = linkedCurrency === undefined || linkedCurrency === rate?.currency;
          const linkedValue = rate?.value === undefined ? undefined : linkAmount(rate.value);
          const valueSame = linkedValue === undefined || linkedValue === rate?.value;
          const taxSame = !rate || rate.valueAddedTaxIncluded === true || !taxIncluded(rate.valueAddedTaxIncluded);
          if (linkedDetail === detail && linkedRate === node.shippingRate && currencySame && valueSame && countrySame && destinationSame && taxSame) return detail;
          changed = true;
          const nextRate = !rate || (currencySame && valueSame && taxSame) ? linkedRate : {
            ...rate,
            ...(currencySame ? {} : {currency: linkedCurrency}),
            ...(valueSame ? {} : {value: linkedValue}),
            ...(taxSame ? {} : {valueAddedTaxIncluded: true}),
          };
          const baseDestination = destinationSame ? node.shippingDestination : linkedDestination;
          const nextDestination = !destination || countrySame ? baseDestination : {...destination, addressCountry: linkedCountry};
          return {...node, shippingRate: nextRate, ...(nextDestination === node.shippingDestination ? {} : {shippingDestination: nextDestination})};
        });
        return changed ? {...offer, shippingDetails} : offer;
      };
      // An availability @id is one stock node in this graph. A one-value list is that token.
      // An ambiguous identity contributes nothing, so a local disagreeing token cannot leak.
      const linkedAvailability = linkedFact(offer.availability);
      // A return policy is one declared description, or a name when that description is absent, plus one same-store link.
      // A one-value list is that policy, that sentence, or that link. A category address is not the policy text.
      // Two policies, two sentences, a bare value, a second hop, a fragment, a cross-store link, and an ambiguous identity stay unread.
      // The offer's own policy wins, even when it cannot be read. The offered item is next.
      // The page product is used only when both of those fields are absent.
      const returnPolicy = ((): Offer['returnPolicy'] | undefined => {
        const one = (value: unknown): unknown => Array.isArray(value) && value.length === 1 && !Array.isArray(value[0]) ? value[0] : value;
        const prose = (value: unknown): string | undefined => {
          const only = one(value);
          if (Array.isArray(only)) return undefined;
          const record = object(only);
          let fact: unknown = only;
          if (record && typeof record['@id'] === 'string') {
            if (ambiguousIds.has(idKey(record['@id']))) return undefined;
            const resolved = resolve(record);
            if (!resolved) return undefined;
            fact = resolved;
          }
          const text = cleanText(literalText(fact));
          if (!text || /^https?:\/\/(?:www\.)?schema\.org\//i.test(text)) return undefined;
          return text;
        };
        const linkOf = (value: unknown): string | undefined => {
          const only = one(value);
          if (Array.isArray(only)) return undefined;
          const read = (candidate: unknown): string | undefined => {
            if (typeof candidate !== 'string') return undefined;
            const raw = candidate.trim();
            if (!raw || raw.startsWith('#')) return undefined;
            return safeLink(raw, source.href);
          };
          if (typeof only === 'string') return read(only);
          const record = object(only);
          if (!record) return undefined;
          let fact = record;
          if (typeof record['@id'] === 'string') {
            if (ambiguousIds.has(idKey(record['@id']))) return undefined;
            const resolved = resolve(record);
            if (!resolved) return record.value !== undefined || record['@value'] !== undefined ? undefined : read(record['@id']);
            fact = resolved;
          }
          if (fact.value !== undefined && fact.value !== fact['@value']) return undefined;
          if (fact['@value'] !== undefined) return read(fact['@value']);
          if (typeof fact.url === 'string') return read(fact.url);
          return read(fact['@id']);
        };
        const declaredPolicy = offer.hasMerchantReturnPolicy !== undefined ? offer.hasMerchantReturnPolicy
          : item.hasMerchantReturnPolicy !== undefined ? item.hasMerchantReturnPolicy
          : product.hasMerchantReturnPolicy;
        const onlyPolicy = one(declaredPolicy);
        if (Array.isArray(onlyPolicy)) return undefined;
        const policyRecord = object(onlyPolicy);
        if (!policyRecord) return undefined;
        let policy = policyRecord;
        if (typeof policyRecord['@id'] === 'string') {
          if (ambiguousIds.has(idKey(policyRecord['@id']))) return undefined;
          const resolved = resolve(policyRecord);
          if (!resolved) return undefined;
          policy = resolved;
        }
        const text = policy.description !== undefined ? prose(policy.description) : prose(policy.name);
        const policyLink = linkOf(policy.merchantReturnLink);
        if (!text || !policyLink) return undefined;
        let linkHost = '';
        try { linkHost = new URL(policyLink).hostname.replace(/^www\./, ''); } catch { return undefined; }
        if (linkHost !== host) return undefined;
        return {text: {ar: text, en: text}, sourceUrl: policyLink, observedAt};
      })();
      const result: Offer = {
        id: 'offer-' + hash(id + '\n' + offerIdentity + '\n' + url), productId: id,
        merchant: {id: host, name: {ar: host, en: host}, websiteUrl: source.origin},
        url, identity: {...(gtin ? {gtin} : {}), ...(brand ? {brand} : {}), ...(mpn ? {mpn} : {}), ...(merchantSku ? {merchantSku} : {})},
        variant: {...(color ? {color} : {}), ...(size ? {size} : {}),
          ...(length?.unit === 'in' ? {lengthInches: length.value} : length?.unit === 'cm' ? {lengthCm: length.value} : {})},
        price: {amountHalalas, currency, vat, ...(validity.validUntil !== undefined ? {validUntil: validity.validUntil} : {})},
        shipping: parentConditional || shippingMinimum || hasShippingMinimum(priceSpec)
          ? {amountHalalas: null} : shippingFromOffer(offerWithLinkedShippingRate(), currency, observedAt),
        availability: stock(linkedAvailability), observedAt, verification: 'merchant-page', ...(review ? {review} : {}), ...(returnPolicy ? {returnPolicy} : {}),
      };
      return [result];
    });
    const uniqueOffers = new Map<string, Offer>((existingProduct?.offers ?? []).map(offer => [offer.id, offer]));
    for (const offer of offers) {
      const existing = uniqueOffers.get(offer.id);
      if (!existing) uniqueOffers.set(offer.id, offer);
      else if (JSON.stringify(existing) !== JSON.stringify(offer)) {
        // Unnamed variants on one URL cannot safely support a stable price watch.
        existing.price.amountHalalas = null; existing.shipping.amountHalalas = null; existing.availability = 'unknown';
        warnings.add('ambiguous-offer-variants');
      }
    }
    if (existingProduct) {
      existingProduct.offers = [...uniqueOffers.values()].slice(0, 30);
      continue;
    }
    const imageURLs: string[] = [];
    // Only this Product's declared images. Never manufacture a larger URL, borrow
    // another Product's pictures, or imply a photo matches a selected offer variant.
    // A typed image is one @value or one non-fragment @id. An ambiguous identity contributes nothing.
    // Resolve one declared image address only; local role/context checks apply before resolution.
    const imageAddress = (value: unknown): string | undefined => {
      const one = Array.isArray(value) && value.length === 1 && !Array.isArray(value[0]) ? value[0] : value;
      if (Array.isArray(one)) return undefined;
      if (typeof one === 'string') return one || undefined;
      const record = object(one);
      if (!record || !classifiedOrKnownReference(record) || nonImageEntity(record)) return undefined;
      if (typeof record['@id'] === 'string' && ambiguousIds.has(idKey(record['@id']))) return undefined;
      const node = typeof record['@id'] === 'string' ? resolve(record) ?? record : record;
      if (node.value !== undefined && node.value !== node['@value']) return undefined;
      const id = typeof node['@id'] === 'string' && node['@id'] ? node['@id'] : undefined;
      const typedValue = node['@value'];
      if (typedValue !== undefined) {
        if (typeof typedValue !== 'string' || !typedValue) return undefined;
        if (!id || id === typedValue || id.includes('#')) return typedValue;
        return undefined;
      }
      for (const field of ['contentUrl', 'url'] as const) {
        const item = node[field];
        if (typeof item === 'string' && item) return item;
      }
      return id && !id.includes('#') ? id : undefined;
    };
    for (const rawImage of list(product.image).slice(0, 2000)) {
      if (typeof rawImage === 'string' && nonImageIds.has(idKey(rawImage))) continue;
      const direct = object(rawImage);
      // Check the original object, not the clone returned by resolve().
      if (direct && (!classifiedOrKnownReference(direct) || nonImageEntity(direct))) continue;
      const ambiguous = !!direct && typeof direct['@id'] === 'string' && ambiguousIds.has(idKey(direct['@id']));
      const imageObject = ambiguous ? undefined : resolve(rawImage) ?? direct;
      const declaredId = direct && classifiedNodes.has(direct) && !ambiguous && typeof direct['@id'] === 'string' && !direct['@id'].includes('#') ? direct['@id'] : undefined;
      const candidates = typeof rawImage === 'string' ? [rawImage] : [imageAddress(imageObject?.contentUrl), imageAddress(imageObject?.url), imageAddress(imageObject?.['@value']), declaredId];
      const imageURL = candidates
        .filter(value => typeof value !== 'string' || !nonImageIds.has(idKey(value)))
        .map(value => {
          const linked = sanitizeUrl(safeLink(value, source.href));
          return linked && !nonImageIds.has(idKey(linked)) &&
            !(typeof value === 'string' && value.includes('#') && linked === source.href) ? linked : null;
        }).find(Boolean);
      if (imageURL && !imageURLs.includes(imageURL)) imageURLs.push(imageURL);
      if (imageURLs.length === MAX_PRODUCT_IMAGES) break;
    }
    const fabric = variantLiteral(product.material, 100);
    const color = variantLiteral(product.color, 80);
    const category = variantLiteral(product.category, 100);
    const extracted: Product = {id, title: {ar: title, en: title}, ...(brand ? {brand} : {}), ...(fabric ? {fabric} : {}), ...(color ? {color} : {}), ...(category ? {category} : {}), ...(imageURLs.length ? {imageUrl: imageURLs[0], imageUrls: imageURLs} : {}), sourceUrl: source.href, observedAt, offers: [...uniqueOffers.values()]};
    products.push(extracted);
    productsById.set(id, extracted);
  }
  if (!products.length) warnings.add('no-supported-product-data');
  return {products, warnings: [...warnings], method: 'json-ld'};
}
