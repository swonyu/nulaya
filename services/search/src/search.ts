import { createHash } from 'node:crypto';
import { ProviderQueryCache, type Observed } from './provider-query-cache.ts';
import { externalSearchLinks as sharedExternalSearchLinks, isSearchScope, scopeSearchQuery, searchSourceForUrl, modelTerms, requestedModelTerms, modelCodes, merchantCatalogIntent, merchantCatalogProductURL } from '../../../packages/core/index.ts';
import type { SearchScope, SearchSource, CatalogCoverage, CatalogMode, MerchantCatalogResult } from '../../../packages/core/index.ts';
import { AccessError, nodeTransport, publicURL, timeLimit } from './network.ts';
import { cleanText } from './extract.ts';
import { ProviderCooldownError, observedProviderCooldown, retryAfterSeconds, summarizeProviderCooldowns, type ProviderCooldown } from './provider-cooldown.ts';
import type {CatalogOutcome, MerchantCatalogAdapter} from './merchant-catalog.ts';
import {hasExplicitProviderError} from './provider-envelope.ts';
import {createSearchControl, withSearchSignal} from './search-control.ts';

export type SearchLanguage = 'ar' | 'en';
export type WebResult = {
  id: string; title: string; url: string; snippet: string; domain: string;
  source: SearchSource; engines: string[]; observedAt: string; verification: 'search-result';
};
export type SearchResult = WebResult | MerchantCatalogResult;
export type SearchOptions = Readonly<{catalog?: CatalogMode; signal?: AbortSignal; deadlineAt?: number}>;
export type SearchResponse = {
  status: 'ok' | 'partial' | 'unconfigured' | 'unavailable'; query: string; language: SearchLanguage;
  results: SearchResult[]; nextPage: number | null; observedAt: string;
  externalSearch: Array<{provider: string; url: string}>; warnings: string[];
  providerCooldown?: ProviderCooldown;
  coverage: {
    kind: 'public-web'; merchantAllowlist: false; complete: false; indexedPagesOnly: boolean;
    source: SearchScope; queriedLanguages: string[]; queries: string[];
    sources: Array<{source: SearchSource; status: 'ok' | 'partial' | 'unavailable' | 'unconfigured'; queriedLanguages: string[]}>;
    catalog?: CatalogCoverage;
  };
};
export type IndexedSearchResponse = Omit<SearchResponse, 'results' | 'coverage'> & {
  results: WebResult[];
  coverage: Omit<SearchResponse['coverage'], 'indexedPagesOnly' | 'catalog'> & {indexedPagesOnly: true; catalog?: never};
};
/** Discard every projection at an owned cancellation boundary. */
function discardCancelledSearch(response: SearchResponse): void {
  response.status = 'unavailable'; response.results = []; response.nextPage = null;
  response.warnings = ['search-request-cancelled']; delete response.providerCooldown;
  response.coverage.indexedPagesOnly = true;
  response.coverage.queriedLanguages = [];
  response.coverage.sources = response.coverage.sources.map(item => ({...item, status: 'unavailable', queriedLanguages: []}));
  const catalog = response.coverage.catalog;
  if (catalog && catalog.status !== 'not-attempted') response.coverage.catalog = {
    version: 'merchant-v1', status: 'unavailable', reason: 'request-failed', resultCount: 0,
    merchantId: catalog.merchantId,
  };
}

export type ProviderJobContext = Readonly<{source: SearchSource; language: SearchLanguage; page: number; signal?: AbortSignal; exactModelMatch?: boolean}>;
export type ProviderRequest = (url: URL, context?: ProviderJobContext) => Promise<unknown>;
export type ProviderPolicy = Readonly<{reuseQueries: boolean; shareSearches: boolean; maxPage: number; requestTimeoutMs?: number}>;
type NormalizedQuery = {results: WebResult[]; failedEngines: boolean; filtered: boolean; sourceFiltered: boolean; relevanceFiltered: boolean; invalid: boolean};

export function validateQuery(input: string): string {
  const query = input.normalize('NFKC').replace(/[^\x20-\x7e\x80-\u{10ffff}]|[\u202a-\u202e\u2066-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (query.length < 2 || query.length > 200) throw new AccessError('invalid-query', 'Search must contain between 2 and 200 characters.');
  return query;
}

export function externalSearchLinks(query: string, language: SearchLanguage, source: SearchScope = 'all') {
  // Preserve the API's two existing fallback providers with shared safe, scoped queries.
  return sharedExternalSearchLinks(query, language, source).slice(0, 2);
}

export function expandedQueries(query: string): Array<{q: string; language: SearchLanguage}> {
  const substitutions: Array<[RegExp, string, string]> = [
    [/كريب|crepe/gi, 'كريب', 'crepe'], [/كتان|linen/gi, 'كتان', 'linen'],
    [/حرير|silk/gi, 'حرير', 'silk'], [/مطرز[ةه]?|embroidered/gi, 'مطرزة', 'embroidered'],
    [/اسود|أسود|سوداء|black/gi, 'سوداء', 'black'], [/بيج|beige/gi, 'بيج', 'beige'],
    [/أخضر\s+(?:رمادي|مريمي)|اخضر\s+(?:رمادي|مريمي)|ساج|sage\s+green|sage/gi, 'أخضر رمادي', 'sage'],
    [/زيتية|زيتي|olive/gi, 'زيتي', 'olive'],
    [/عنابية|عنابي|burgundy/gi, 'عنابي', 'burgundy'],
    [/وردي[ةه]?\s+فاتح[ةه]?|blush(?:\s+pink)?|light\s+pink/gi, 'وردي فاتح', 'blush'],
    [/وردية|وردي|pink/gi, 'وردي', 'pink'],
    [/بنفسجي[ةه]?\s+فاتح[ةه]?|ليلكية|ليلكي|ليلاك|lilac|light\s+purple/gi, 'بنفسجي فاتح', 'lilac'],
    [/كحلية|كحلي|navy\s+blue|navy/gi, 'كحلي', 'navy'],
    [/أزرق|ازرق|زرقاء|blue/gi, 'أزرق', 'blue'],
    [/بنية|بني|brown/gi, 'بني', 'brown'],
    [/رمادية|رمادي|gray|grey/gi, 'رمادي', 'grey'],
    [/أبيض|ابيض|بيضاء|white/gi, 'أبيض', 'white'],
    [/منقوش[ةه]|نقشات|patterned/gi, 'منقوشة', 'patterned'],
  ];
  let ar = query, en = query;
  for (const [pattern, arabic, english] of substitutions) {
    // Translate whole search terms only. Colour fragments inside shop names,
    // words, or underscore-delimited identifiers must remain unchanged.
    // These substitutions expand discovery queries; they never establish a
    // product colour or an exact product/variant match.
    const regex = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])(?:${pattern.source})(?![\\p{L}\\p{M}\\p{N}_])`, 'giu');
    const translate = (value: string, replacement: string) => {
      const codes = modelTerms(value);
      return value.replace(regex, (term, offset: number) => codes.some(code => offset >= code.index! && offset < code.index! + code[0].length) ? term : replacement);
    };
    ar = translate(ar, arabic); en = translate(en, english);
  }
  ar = /عباي|عباء/.test(ar) ? ar : `${ar} عباية`;
  en = /abay/i.test(en) ? en : `${en} abaya`;
  return [{q: `${ar} السعودية`, language: 'ar'}, {q: `${en} Saudi Arabia`, language: 'en'}];
}

export const defaultProviderRequest: ProviderRequest = async (url) => {
  const response = await nodeTransport(url, {maxBytes: 2_000_000, timeoutMs: 9000, headers: {accept: 'application/json'}});
  if (response.status === 429) throw new ProviderCooldownError(retryAfterSeconds(response.headers['retry-after']));
  if (response.status !== 200) throw new AccessError('provider-http-error', 'The search service is unavailable.');
  if (Buffer.byteLength(response.body) > 2_000_000) throw new AccessError('response-too-large', 'Search response exceeds the size limit.');
  try { return JSON.parse(response.body); } catch { throw new AccessError('provider-invalid-data', 'The search service returned unreadable data.'); }
};

// A source host is not proof of a public post or merchant profile. In particular,
// Instagram/X help, login and discovery pages often occur in indexed searches.
const instagramReserved = new Set(['about', 'accounts', 'ads', 'api', 'business', 'challenge', 'contact', 'creators', 'developer', 'developers', 'direct', 'directory', 'download', 'emails', 'explore', 'graphql', 'help', 'legal', 'login', 'oauth', 'p', 'popular', 'press', 'privacy', 'reel', 'reels', 'settings', 'share', 'signup', 'stories', 'terms', 'tv', 'web']);
const xReserved = new Set(['about', 'account', 'accounts', 'compose', 'download', 'explore', 'hashtag', 'help', 'home', 'i', 'intent', 'login', 'logout', 'messages', 'notifications', 'oauth', 'privacy', 'search', 'sessions', 'settings', 'share', 'signup', 'tos', 'widgets']);
const instagramHosts = new Set(['instagram.com', 'www.instagram.com']);
const xHosts = new Set(['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);
const instagramHandle = (value: string) => /^[a-z0-9._]{1,30}$/i.test(value) && !instagramReserved.has(value.toLowerCase());
const xHandle = (value: string) => /^[a-z0-9_]{1,15}$/i.test(value) && !xReserved.has(value.toLowerCase());
const pathParts = (url: URL) => url.pathname.replace(/\/$/, '').slice(1).split('/');

function publicSocialContent(url: URL, source: SearchSource): boolean {
  const parts = pathParts(url);
  if (source === 'instagram') {
    if (!instagramHosts.has(url.hostname)) return false;
    if (parts.length === 1) return instagramHandle(parts[0]);
    if (parts.length === 2 && ['p', 'reel', 'tv'].includes(parts[0])) return /^[a-z0-9_-]+$/i.test(parts[1]);
    // Also accept the public username-prefixed post form.
    return parts.length === 3 && instagramHandle(parts[0]) && ['p', 'reel', 'tv'].includes(parts[1]) && /^[a-z0-9_-]+$/i.test(parts[2]);
  }
  if (source === 'x') {
    if (!xHosts.has(url.hostname)) return false;
    if (parts.length === 1) return xHandle(parts[0]);
    if (parts.length === 2 && xHandle(parts[0])) return ['with_replies', 'media', 'likes', 'highlights', 'articles'].includes(parts[1]);
    if (parts.length === 4 && parts[0] === 'i' && parts[1] === 'web' && parts[2] === 'status') return /^\d+$/.test(parts[3]);
    return xHandle(parts[0]) && parts[1] === 'status' && /^\d+$/.test(parts[2] ?? '') &&
      (parts.length === 3 || parts.length === 5 && ['photo', 'video'].includes(parts[3]) && /^\d+$/.test(parts[4]));
  }
  return true;
}

function quoteModelTerms(query: string): {q: string; exactModelMatch?: true} {
  const terms = requestedModelTerms(query);
  if (!terms.length) return {q: query};
  // Leave generic quoted phrases and unmatched quotes under the existing
  // semantics. Only complete model tokens opt this request into exact_match.
  let onlyModelQuotes = true;
  const outsideQuotes = query.replace(/"([^"]*)"/g, (_quoted, inside: string) => {
    if (!terms.some(term => term[0] === inside)) onlyModelQuotes = false;
    return '';
  });
  if (!onlyModelQuotes || outsideQuotes.includes('"')) return {q: query};
  let q = '', cursor = 0;
  for (const term of terms) {
    const start = term.index!, end = start + term[0].length;
    const alreadyQuoted = query[start - 1] === '"' && query[end] === '"';
    q += query.slice(cursor, start) + (alreadyQuoted ? term[0] : `"${term[0]}"`);
    cursor = end;
  }
  return {q: q + query.slice(cursor), exactModelMatch: true};
}

function decodedPath(url: URL): string {
  try { return decodeURIComponent(url.pathname); } catch { return url.pathname; }
}

function abayaEvidence(text: string): boolean {
  const plain = text.normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/_/g, ' ');
  if (/(?<!\p{L})(?:abaayas?|abayas?|abayahs?|abayats?|abayehs?|abayes?)(?!\p{L})/u.test(plain)) return true;
  if (/(?<!\p{L})[وف]?(?:[بك]?ال|لل|[بكل])?عبا(?:يات|يا|يه|يت|ءات|ءه|ءت|ه)(?:ي|ك|نا|كم|كن|ها|ه|هم|هن|كما|هما)?(?!\p{L})/u.test(plain)) return true;
  // A women's bisht is a relevant garment description; a generic men's bisht
  // or the fabric/colour alone does not establish abaya relevance.
  return /(?<!\p{L})(?:bishts?|[وف]?(?:[بك]?ال|لل|[بكل])?(?:بشت|بشوت))(?!\p{L})/u.test(plain) &&
    /(?<!\p{L})(?:women(?:'s)?|ladies|female|(?:ال)?نسائيه?)(?!\p{L})/u.test(plain);
}

// These lexical cues improve discovery relevance; they do not verify a garment's
// material, colour, variant, price or availability. Alternatives within one
// dimension remain alternatives, while requested colour, fabric and pattern
// each need supporting text in the same observed result.
const attributePattern = (english: string, arabic: string) => new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}_])(?:(?:${english})|[وف]?(?:(?:ب|ك)?ال|لل|[بكل])?(?:${arabic}))(?![\\p{L}\\p{M}\\p{N}_])`, 'u');
const attributePatterns: Record<string, RegExp> = {
  black: attributePattern('black', 'اسود|سوداء|سودا|سود|سواد'), beige: attributePattern('beige', 'بيج|بيجي|بيجيه'),
  sage: attributePattern('sage(?:\\s+green)?', 'اخضر\\s+(?:ال)?(?:رمادي|مريمي)|ساج'), green: attributePattern('green', 'اخضر|خضراء'),
  olive: attributePattern('olive', 'زيتي|زيتيه'), burgundy: attributePattern('burgundy', 'عنابي|عنابيه'),
  pink: attributePattern('pink', 'وردي|ورديه'),
  blush: attributePattern('blush(?:\\s+pink)?|light\\s+pink', 'وردي(?:ه)?\\s+(?:ال)?فاتح(?:ه)?'),
  lilac: attributePattern('lilac|light\\s+purple', 'بنفسجي(?:ه)?\\s+(?:ال)?فاتح(?:ه)?|ليلكي|ليلكيه|ليلاك'),
  navy: attributePattern('navy(?: blue)?', 'كحلي|كحليه'), blue: attributePattern('blue', 'ازرق|زرقاء'),
  brown: attributePattern('brown', 'بني|بنيه'), grey: attributePattern('gray|grey', 'رمادي|رماديه'),
  white: attributePattern('white', 'ابيض|بيضاء'), purple: attributePattern('purple|mauve', 'موف|بنفسجي|بنفسجيه'),
  crepe: attributePattern('crepe|crêpe', 'كريب'), linen: attributePattern('linen', 'كتان|لينن|لنن'),
  silk: attributePattern('silk', 'حرير'), cotton: attributePattern('cotton', 'قطن'),
  chiffon: attributePattern('chiffon', 'شيفون'), velvet: attributePattern('velvet', 'مخمل|قطيفه'),
  patterned: attributePattern('patterned', 'منقوشه|نقشات'),
};
const colourAttributes = ['black', 'beige', 'sage', 'green', 'olive', 'burgundy', 'pink', 'blush', 'lilac', 'navy', 'blue', 'brown', 'grey', 'white', 'purple'];
const fabricAttributes = ['crepe', 'linen', 'silk', 'cotton', 'chiffon', 'velvet'];
const patternAttributes = ['patterned'];
// A plain/non-patterned item must not supply positive evidence for this facet.
// Remove only the explicitly negated occurrence; separate positive evidence stays.
const negatedPattern = new RegExp(
  '(?<![\\p{L}\\p{M}\\p{N}_])(?:non|not|without|except|غير|بدون|مو)[\\s\\p{Pd}]+(?:' +
  attributePatterns.patterned.source + ')', 'gu');
const colourFamilies: Record<string, readonly string[]> = {
  green: ['sage', 'olive'], pink: ['blush'], blue: ['navy'], purple: ['lilac'],
};

/** Prefer complete shade phrases over their contained words, without dropping a
 * separate generic alternative elsewhere in the same query or observation. */
function colourEvidence(text: string): string[] {
  const matches = colourAttributes.flatMap(key =>
    [...text.matchAll(new RegExp(attributePatterns[key].source, 'gu'))]
      .map(match => ({ key, start: match.index, end: match.index + match[0].length })));
  matches.sort((a, b) => a.start - b.start || b.end - a.end);
  const found = new Set<string>();
  let furthestEnd = -1;
  for (const match of matches) {
    if (match.end <= furthestEnd) continue;
    found.add(match.key); furthestEnd = match.end;
  }
  return [...found];
}
type AttributeRequirements = readonly (readonly string[])[];
function attributeText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه');
}
function requestedAttributes(query: string): AttributeRequirements {
  const plain = attributeText(query);
  // Do not reinterpret a negative natural-language request as a positive filter.
  if (/(?:^|\s)(?:non|not|without|except|غير|بدون|مو)(?:[\s\p{Pd}]|$)/u.test(plain)) return [];
  return [colourEvidence(plain), fabricAttributes.filter(key => attributePatterns[key].test(plain)),
    patternAttributes.filter(key => attributePatterns[key].test(plain))].filter(group => group.length);
}

function relevantResult(result: Pick<WebResult, 'title' | 'url' | 'snippet' | 'source'>, requiredModels: readonly string[], attributes: AttributeRequirements = []): boolean {
  const url = new URL(result.url), path = decodedPath(url);
  if (!publicSocialContent(url, result.source)) return false;
  // Search snippets are only topical evidence, never verified price or stock.
  // Query parameters do not supply category/model evidence for an unrelated page.
  if (!abayaEvidence(`${result.title} ${result.snippet} ${url.hostname} ${path}`)) return false;
  if (!requiredModels.length) {
    // Merchant hostnames, social handles and query parameters cannot supply
    // missing attribute evidence. A web product's descriptive path may.
    const text = attributeText(`${result.title} ${result.snippet} ${result.source === 'web' ? path : ''}`).replace(/_/g, ' ');
    const colours = new Set(colourEvidence(text));
    return attributes.every(group => group.some(key => colourAttributes.includes(key)
      ? colours.has(key) || (colourFamilies[key] ?? []).some(shade => colours.has(shade))
      : attributePatterns[key].test(key === 'patterned' ? text.replace(negatedPattern, ' ') : text)));
  }
  const identifiedModels = new Set(modelCodes(`${result.title} ${path}`));
  // A collection's related-product snippet cannot turn a different model into
  // an exact match. Keep this test independent of merchant/domain identity.
  return requiredModels.every(code => identifiedModels.has(code));
}

function normalizeLink(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = publicURL(value);
    // The client drops one trailing DNS dot, then collapses these campaign
    // parameters and keeps the first card. Match that identity so a blank
    // first row can take the later snippet.
    if (url.hostname.endsWith('.')) url.hostname = url.hostname.replace(/\.$/, '');
    for (const key of Array.from(url.searchParams.keys())) {
      const name = key.toLowerCase();
      if (name.startsWith('utm_') || ['fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid', 'igshid', 'srsltid'].includes(name)) url.searchParams.delete(key);
    }
    // X handles are case-insensitive; its lang option only changes the view of
    // the same profile. Do not remove variant or other merchant query data.
    const parts = pathParts(url);
    if (xHosts.has(url.hostname) && parts.length === 1 && xHandle(parts[0])) {
      url.pathname = '/' + parts[0].toLowerCase();
      url.searchParams.delete('lang');
    }
    return url.href;
  } catch { return undefined; }
}

export class SearchService {
  base?: URL;
  request: ProviderRequest;
  inFlight = new Map<string, Promise<SearchResponse>>();
  private queryCache = new ProviderQueryCache<NormalizedQuery>();
  private readonly policy: Required<ProviderPolicy>;
  private readonly usesDefaultProvider: boolean;
  private readonly catalog?: MerchantCatalogAdapter;
  private defaultProviderCooldown?: ProviderCooldownError;
  constructor(options: {baseUrl?: string; request?: ProviderRequest; policy?: ProviderPolicy; catalog?: MerchantCatalogAdapter} = {}) {
    const policy = options.policy ?? {reuseQueries: true, shareSearches: true, maxPage: 5};
    const requestTimeoutMs = policy.requestTimeoutMs ?? 9500;
    if (typeof policy.reuseQueries !== 'boolean' || typeof policy.shareSearches !== 'boolean'
        || !Number.isInteger(policy.maxPage) || policy.maxPage < 1 || policy.maxPage > 5
        || !Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 9500 || requestTimeoutMs > 10500)
      throw new Error('Invalid search-provider policy.');
    // Snapshot per instance. A caller changing its options cannot silently enable reuse.
    this.policy = Object.freeze({...policy, requestTimeoutMs});
    if (options.baseUrl) {
      let parsed: URL;
      try { parsed = new URL(options.baseUrl); } catch { throw new Error('SEARXNG_BASE_URL must be an absolute URL.'); }
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash)
        throw new Error('SEARXNG_BASE_URL must use http/https without credentials, query, or fragment.');
      this.base = parsed;
    }
    this.request = options.request ?? defaultProviderRequest;
    this.usesDefaultProvider = options.request === undefined || options.request === defaultProviderRequest;
    this.catalog = options.catalog;
  }
  get maxPage(): number { return this.policy.maxPage; }
  // Existing callers retain the indexed row type. Only explicit capability
  // options widen the return value to include catalog discovery rows.
  search(input: string, language: SearchLanguage, page?: number, source?: SearchScope): Promise<IndexedSearchResponse>;
  search(input: string, language: SearchLanguage, page: number | undefined, source: SearchScope | undefined, options: SearchOptions): Promise<SearchResponse>;
  async search(input: string, language: SearchLanguage, page = 1, source: SearchScope = 'all', options: SearchOptions = {}): Promise<SearchResponse> {
    const query = validateQuery(input);
    if (language !== 'ar' && language !== 'en') throw new AccessError('invalid-language', 'Language must be ar or en.');
    if (!Number.isInteger(page) || page < 1 || page > this.policy.maxPage)
      throw new AccessError('invalid-page', `Page must be from 1 to ${this.policy.maxPage}.`);
    if (!isSearchScope(source)) throw new AccessError('invalid-source', 'Source must be all, web, instagram or x.');
    if (options.catalog !== undefined && options.catalog !== 'merchant-v1') throw new AccessError('invalid-catalog', 'Unsupported catalog option.');
    // A request-owned cancellation/deadline must not control another caller.
    if (options.signal || options.deadlineAt !== undefined) {
      const control = createSearchControl(options);
      try {
        const stores: Array<() => void> = [];
        const value = await this.run(query, language, page, source, options, control.signal, stores);
        // Cached reads are safe; new observations remain private until this
        // caller's indexed/catalog producers have all settled without abort.
        if (control.signal?.aborted) discardCancelledSearch(value);
        else for (const store of stores) store();
        return structuredClone(value);
      }
      finally { control.dispose(); }
    }
    if (!this.policy.shareSearches) return structuredClone(await this.run(query, language, page, source, options));
    const key = JSON.stringify([query, language, page, source, options.catalog ?? null]);
    const pending = this.inFlight.get(key);
    if (pending) return structuredClone(await pending);
    const work = this.run(query, language, page, source, options).finally(() => {
      if (this.inFlight.get(key) === work) this.inFlight.delete(key);
    });
    this.inFlight.set(key, work);
    return structuredClone(await work);
  }
  private async requestJob(url: URL, context: ProviderJobContext, requiredModels: readonly string[] = [], attributes: AttributeRequirements = [], stores?: Array<() => void>): Promise<Observed<NormalizedQuery>> {
    const source = context.source;
    const load = async (observedAt: string): Promise<NormalizedQuery> => {
      // Timeout and payload validation complete before any result can enter the cache.
      // Check inside load: safe cached observations remain available during a
      // backend cooldown. This single record is local to the configured service.
      if (this.usesDefaultProvider && this.defaultProviderCooldown?.waiting()) throw this.defaultProviderCooldown;
      // Observe provider refusals even if this caller stops waiting first.
      // Late error metadata may strengthen a cooldown; late rows never publish.
      const request = async () => {
        try { return await this.request(url, context); }
        catch (error) {
          const cooldown = observedProviderCooldown(error);
          if (!cooldown) throw error;
          if (this.usesDefaultProvider && cooldown.waiting()
              && (!this.defaultProviderCooldown || (cooldown.retryAt! > (this.defaultProviderCooldown.retryAt ?? 0))))
            this.defaultProviderCooldown = cooldown;
          // A later in-flight response may advertise a shorter wait than another
          // response already established. Keep public advice aligned with the
          // stronger gate, while an unknown duration must remain unknown.
          if (this.usesDefaultProvider && cooldown.retryAt !== undefined && this.defaultProviderCooldown?.waiting()
              && this.defaultProviderCooldown.retryAt! > cooldown.retryAt)
            throw this.defaultProviderCooldown;
          throw cooldown;
        }
      };
      const raw = await timeLimit(withSearchSignal(request, context.signal), this.policy.requestTimeoutMs, 'provider-timeout');
      if (hasExplicitProviderError(raw) || raw === null || typeof raw !== 'object' || !Array.isArray((raw as {results?: unknown}).results))
        throw new AccessError('provider-invalid-data', 'The search service returned unreadable data.');
      const data = raw as {results: unknown[]; unresponsive_engines?: unknown[]};
      const results = new Map<string, WebResult>();
      let sourceFiltered = false, invalid = false;
      for (const entry of data.results.slice(0, 60)) {
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) { invalid = true; continue; }
        const item = entry as Record<string, unknown>;
        const url = normalizeLink(item.url);
        const title = cleanText(item.title, 240);
        if (!url || !title) { invalid = true; continue; }
        const actualSource = searchSourceForUrl(url);
        if (actualSource !== source) {
          if (actualSource) sourceFiltered = true;
          else invalid = true;
          continue;
        }
        const engines = (Array.isArray(item.engines) ? item.engines : [item.engine]).map((e) => cleanText(e, 40)).filter(Boolean).slice(0, 8);
        const observation: WebResult = {id: 'web-' + createHash('sha256').update(url).digest('hex').slice(0, 24), title, url, source,
          snippet: cleanText(item.content, 500), domain: new URL(url).hostname.replace(/^www\./, ''), engines,
          observedAt, verification: 'search-result'};
        const existing = results.get(url);
        if (existing) {
          const mergedEngines = [...new Set([...existing.engines, ...engines])].slice(0, 8);
          const incomingRelevant = relevantResult(observation, requiredModels, attributes);
          if (incomingRelevant && !relevantResult(existing, requiredModels, attributes)) {
            // Keep a whole qualifying observation; a generic first duplicate
            // must not erase a later relevant title or indexed description.
            observation.engines = mergedEngines;
            results.set(url, observation);
          } else {
            existing.engines = mergedEngines;
            // Never manufacture model evidence by joining an unrelated title
            // with a different observation's related-product snippet.
            if (incomingRelevant && !existing.snippet && observation.snippet) existing.snippet = observation.snippet;
          }
          continue;
        }
        results.set(url, observation);
      }
      // Merge duplicate snippets before checking relevance, so a title-only
      // first row can still use the later indexed description of that page.
      const relevant = [...results.values()].filter(result => relevantResult(result, requiredModels, attributes));
      const relevanceFiltered = relevant.length < results.size;
      return {results: relevant,
        failedEngines: Array.isArray(data.unresponsive_engines) && data.unresponsive_engines.length > 0,
        // Keep rejection reasons distinct. An empty incomplete observation must
        // not suppress a same-input retry in providers that permit caching.
        filtered: sourceFiltered || invalid || relevanceFiltered, sourceFiltered, relevanceFiltered, invalid};
    };
    // Providers such as Tavily forbid reuse. Controlled reusable providers can
    // read safe observations, but never join another caller's pending request.
    if (!this.policy.reuseQueries || context.signal && !stores) {
      const started = Date.now(), observedAt = new Date(started).toISOString();
      return {...await load(observedAt), observedAt, expiresAt: started};
    }
    // Include the projection source: identical URLs must not share different source filters.
    return this.queryCache.get(JSON.stringify([url.href, source, requiredModels, attributes]), load,
      context.signal ? {sharePending: false, deferStore: store => stores!.push(store)} : undefined);
  }
  private async run(query: string, language: SearchLanguage, page: number, source: SearchScope, options: SearchOptions, signal = options.signal, stores?: Array<() => void>): Promise<SearchResponse> {
    const indexedOptions = {...options, signal};
    if (!options.catalog) return this.runIndexed(query, language, page, source, indexedOptions, stores);
    const intent = merchantCatalogIntent(query, source, page), required = modelCodes(query, true);
    const adapter = this.catalog;
    const eligible = !!intent && adapter?.merchantId === intent.merchantId;
    let catalogWork: Promise<CatalogOutcome> | undefined;
    if (eligible) {
      // Start with the indexed jobs, not after their timeout. This request has
      // one model, one supported merchant, and one bounded catalog operation.
      catalogWork = withSearchSignal(() => adapter!.lookup({model: intent!.modelCode.toUpperCase(), signal: options.signal, deadlineAt: options.deadlineAt}), signal)
        .catch(() => ({status: 'unavailable' as const, reason: 'request-failed' as const}));
    }
    const [response, completed] = await Promise.all([this.runIndexed(query, language, page, source, indexedOptions, stores), catalogWork]);
    // The indexed projection may finish while the catalog still owns work.
    // Cancellation during that interval must invalidate that early projection.
    if (signal?.aborted) discardCancelledSearch(response);
    const outcome = signal?.aborted ? {status: 'unavailable' as const, reason: 'request-failed' as const} : completed;
    let coverage: CatalogCoverage;
    if (!intent) coverage = {version: 'merchant-v1', status: 'not-attempted', reason: 'ineligible', resultCount: 0};
    else if (!adapter || !eligible) coverage = {version: 'merchant-v1', status: 'not-attempted', reason: 'disabled', merchantId: intent.merchantId, resultCount: 0};
    else if (outcome?.status === 'ok') coverage = {version: 'merchant-v1', status: 'ok', merchantId: adapter.merchantId, resultCount: 0};
    else if (outcome?.status === 'not-attempted') coverage = {version: 'merchant-v1', status: 'not-attempted', merchantId: adapter.merchantId, resultCount: 0, reason: outcome.reason};
    else if (outcome?.status === 'unavailable' && outcome.reason === 'rate-limited') coverage = {
      version: 'merchant-v1', status: 'unavailable', merchantId: adapter.merchantId, resultCount: 0, reason: 'rate-limited',
      ...(outcome.retryAfterSeconds === undefined ? {} : {retryAfterSeconds: outcome.retryAfterSeconds})};
    else coverage = {version: 'merchant-v1', status: 'unavailable', merchantId: adapter.merchantId, resultCount: 0,
      reason: outcome?.status === 'unavailable' ? outcome.reason : 'request-failed'};
    response.coverage.catalog = coverage;
    if (outcome?.status !== 'ok') {
      if (intent && response.status === 'ok') response.status = 'partial';
      return response;
    }
    const catalogRows = new Map<string, MerchantCatalogResult>();
    for (const item of outcome.products.slice(0, 10)) {
      const url = merchantCatalogProductURL(item.url), title = cleanText(item.title, 240);
      if (!url || !title || searchSourceForUrl(url) !== 'web') continue;
      const row: MerchantCatalogResult = {id: 'web-' + createHash('sha256').update(url).digest('hex').slice(0, 24), title, url,
        snippet: '', domain: new URL(url).hostname.replace(/^www\./, ''), source: 'web', engines: [],
        observedAt: outcome.observedAt, verification: 'catalog-result', provenance: {kind: 'merchant-catalog', merchantId: adapter!.merchantId}};
      // The same model and garment rules govern both channels. Descriptions,
      // related snippets, query parameters and requested URLs cannot supply a match.
      if (relevantResult(row, required)) catalogRows.set(url, row);
    }
    if (!catalogRows.size) return response;
    const queues = (source === 'all' ? ['web', 'instagram', 'x'] as const : ['web'] as const).map(scope => {
      const indexed = response.results.filter(row => row.source === scope && !catalogRows.has(row.url));
      return scope === 'web' ? [...catalogRows.values(), ...indexed] : indexed;
    });
    const merged: SearchResult[] = [];
    for (let index = 0; merged.length < 60 && queues.some(queue => index < queue.length); index++) {
      for (const queue of queues) if (queue[index] && merged.length < 60) merged.push(queue[index]);
    }
    response.results = merged;
    if (coverage.status === 'ok') coverage.resultCount = merged.filter(row => row.verification === 'catalog-result').length;
    response.coverage.indexedPagesOnly = !merged.some(row => row.verification === 'catalog-result');
    if (response.status === 'unavailable' || response.status === 'unconfigured') response.status = 'partial';
    response.observedAt = [response.observedAt, outcome.observedAt].sort()[0];
    // Keep the indexed pagination decision. A catalog-only result does not
    // assert that an indexed page2 exists; the catalog is page1-only.
    return response;
  }
  private async runIndexed(query: string, language: SearchLanguage, page: number, source: SearchScope, options: SearchOptions, stores?: Array<() => void>): Promise<SearchResponse> {
    const requiredModels = modelCodes(query, true);
    const attributes = requiredModels.length ? [] : requestedAttributes(query);
    const sources: SearchSource[] = source === 'all' ? ['web', 'instagram', 'x'] : [source];
    const jobs = sources.flatMap((jobSource) => expandedQueries(query).map((variant) => {
      const modelQuery = quoteModelTerms(variant.q);
      return {...variant, ...modelQuery, source: jobSource, q: scopeSearchQuery(modelQuery.q, jobSource)};
    }));
    const observedAt = new Date().toISOString();
    const response: SearchResponse = {
      status: this.base ? 'unavailable' : 'unconfigured', query, language, results: [], nextPage: null, observedAt,
      externalSearch: externalSearchLinks(query, language, source), warnings: [],
      coverage: {
        kind: 'public-web', merchantAllowlist: false, complete: false, indexedPagesOnly: true, source,
        queriedLanguages: [], queries: jobs.map((job) => job.q),
        sources: sources.map((jobSource) => ({source: jobSource, status: this.base ? 'unavailable' : 'unconfigured', queriedLanguages: []})),
      },
    };
    if (!this.base) { response.warnings.push('web-search-not-configured'); return response; }
    const outcomes = await Promise.allSettled(jobs.map(async (job) => {
      const url = new URL(this.base!.href);
      url.pathname = url.pathname.replace(/\/$/, '') + '/search';
      url.searchParams.set('q', job.q); url.searchParams.set('format', 'json');
      url.searchParams.set('language', job.language); url.searchParams.set('pageno', String(page));
      url.searchParams.set('safesearch', '1'); url.searchParams.set('categories', 'general');
      return this.requestJob(url, {source: job.source, language: job.language, page,
        ...(options.signal ? {signal: options.signal} : {}),
        ...(job.exactModelMatch ? {exactModelMatch: true} : {})}, requiredModels, attributes, stores);
    }));
    // A cancelled request cannot become a fresh partial or empty success, even
    // if an earlier sibling finished before cancellation. Worker callers retain
    // their existing HTTP499 decision after this unavailable result settles.
    if (options.signal?.aborted) {response.warnings.push('search-request-cancelled'); return response;}
    const buckets = new Map(sources.map((jobSource) => [jobSource, new Map<string, WebResult>()]));
    const languageOrder = new Map(sources.map((jobSource) => [jobSource, {ar: [] as WebResult[], en: [] as WebResult[]}]));
    const stats = new Map(sources.map((jobSource) => [jobSource, {successes: 0, failedEngines: false, filtered: false, relevanceFiltered: false, invalid: false, languages: new Set<string>()}]));
    let successes = 0, failedEngines = false, filteredResults = false, relevanceFiltered = false, invalidResults = false;
    for (const [index, outcome] of outcomes.entries()) {
      if (outcome.status !== 'fulfilled') continue;
      const job = jobs[index], stat = stats.get(job.source)!;
      successes++; stat.successes++; stat.languages.add(job.language);
      if (!response.coverage.queriedLanguages.includes(job.language)) response.coverage.queriedLanguages.push(job.language);
      const raw = outcome.value;
      if (raw.failedEngines) { failedEngines = true; stat.failedEngines = true; }
      if (raw.sourceFiltered) { stat.filtered = true; filteredResults = true; }
      if (raw.relevanceFiltered) { stat.relevanceFiltered = true; relevanceFiltered = true; }
      if (raw.invalid) { stat.invalid = true; invalidResults = true; }
      const results = buckets.get(job.source)!;
      for (const entry of raw.results) {
        const existing = results.get(entry.url);
        if (existing) {
          existing.engines = [...new Set([...existing.engines, ...entry.engines])].slice(0, 8);
          if (!existing.snippet && entry.snippet) existing.snippet = entry.snippet;
          continue;
        }
        languageOrder.get(job.source)![job.language].push(entry);
        results.set(entry.url, entry);
      }
    }
    response.coverage.sources = sources.map((jobSource) => {
      const stat = stats.get(jobSource)!;
      return {source: jobSource, status: stat.successes === 0 ? 'unavailable' : stat.successes < 2 || stat.failedEngines || stat.filtered || stat.relevanceFiltered || stat.invalid ? 'partial' : 'ok',
        queriedLanguages: [...stat.languages]};
    });
    // Round-robin before the shared cap so web volume cannot hide either social source.
    // Each source inserts the Arabic page and then the English page. Alternate
    // those pages when more than one source shares the cap, so a full first
    // page cannot hide the other language. One source keeps insertion order.
    const queues = sources.map((jobSource) => {
      const bucket = buckets.get(jobSource)!;
      if (sources.length === 1) return [...bucket.values()];
      const order = languageOrder.get(jobSource)!;
      const interleaved: WebResult[] = [];
      const span = Math.max(order.ar.length, order.en.length);
      for (let slot = 0; slot < span; slot++) {
        if (order.ar[slot]) interleaved.push(order.ar[slot]);
        if (order.en[slot]) interleaved.push(order.en[slot]);
      }
      return interleaved;
    });
    for (let index = 0; response.results.length < 60 && queues.some((queue) => index < queue.length); index++) {
      for (const queue of queues) if (queue[index] && response.results.length < 60) response.results.push(queue[index]);
    }
    response.status = successes === 0 ? 'unavailable' : successes < jobs.length || failedEngines || filteredResults || relevanceFiltered || invalidResults ? 'partial' : 'ok';
    const cooldown = summarizeProviderCooldowns(outcomes.filter(item => item.status === 'rejected').map(item => item.reason), jobs.length);
    if (cooldown) { response.providerCooldown = cooldown; response.warnings.push('provider-rate-limited'); }
    response.nextPage = response.results.length > 0 && page < this.policy.maxPage ? page + 1 : null;
    if (successes < jobs.length) response.warnings.push('some-search-requests-unavailable');
    if (failedEngines) response.warnings.push('some-search-engines-unavailable');
    if (filteredResults) response.warnings.push('source-result-filtered');
    if (relevanceFiltered) response.warnings.push('some-search-results-not-relevant');
    if (invalidResults) response.warnings.push('some-search-results-invalid');
    response.warnings.push('search-snippets-are-not-verified-prices');
    // A newly composed response must never renew an older provider observation.
    const fulfilled = outcomes.filter((item): item is PromiseFulfilledResult<Observed<NormalizedQuery>> => item.status === 'fulfilled');
    if (fulfilled.length) response.observedAt = fulfilled.map(item => item.value.observedAt).sort()[0];
    return response;
  }
}
