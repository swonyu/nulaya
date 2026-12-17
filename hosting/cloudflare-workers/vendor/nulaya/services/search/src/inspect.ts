import { searchSourceForUrl } from '../../../packages/core/index.ts';
import type { Product } from '../../../packages/core/index.ts';
import { AccessError, SafeHttpClient, publicURL } from './network.ts';
import { RobotsPolicy } from './robots.ts';
import {OriginRequestCooldown} from './provider-cooldown.ts';
import { canonicalSourceURL, cleanText, extractProducts } from './extract.ts';
import { htmlAttributes, htmlElements } from './html.ts';

/** Keep existing restrictions and recognize the whole-page `none` directive.
 * A named preview parameter's value is distinct from a crawler-prefixed rule.
 * Reference: https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag
 */
export function headerOptsOut(value: string | undefined): boolean {
  const header = value ?? '';
  if (/noindex|nofollow|noarchive|nosnippet/i.test(header)) return true;
  return header.split(',').some(entry => {
    const rule = entry.trim();
    if (/^none$/i.test(rule)) return true;
    const scoped = /^(\*|[a-z][a-z0-9_-]*)\s*:\s*none$/i.exec(rule);
    return !!scoped && !/^(?:max-image-preview|max-snippet|max-video-preview|unavailable_after)$/i.test(scoped[1]);
  });
}

export function pageOptsOut(html: string): boolean {
  for (const element of htmlElements(html, 'meta')) {
    const attrs = new Map([...htmlAttributes(element.attributes)].map(([name, value]) =>
      [name, cleanText(value, 1000).toLowerCase()]));
    // Attribute data is decoded as text only; scripts and styles are never evaluated.
    if (['robots', 'ditharbot'].includes(attrs.get('name') ?? '') && /(?:^|[\s,])(?:noindex|noarchive|nosnippet|none)(?:$|[\s,])/.test(attrs.get('content') ?? '')) return true;
  }
  return false;
}

export type InspectionResponse = {
  status: 'ok' | 'blocked' | 'unsupported' | 'unavailable'; sourceUrl: string; observedAt: string;
  products: Product[]; warnings: string[]; message?: string;
};

// Large storefront templates can exceed 2 MiB even when their Product JSON-LD is small.
// This is an HTML input ceiling; returned structured API data remains separately bounded.
export const MAX_PRODUCT_HTML_BYTES = 8 * 1024 * 1024;

const SOCIAL_LINK_MESSAGE = 'Instagram and X links can be opened or saved. Product details are not inspected from social platforms.';

function requireProductSource(input: string): void {
  const source = searchSourceForUrl(input);
  if (source === 'instagram' || source === 'x') throw new AccessError('social-link-only', SOCIAL_LINK_MESSAGE);
}


/** A shared inspection cache must not retain private/revalidation-only data.
 * Unsupported freshness metadata disables reuse without suppressing the
 * permitted response to its current caller. Every expiry remains <= 10 minutes.
 */
export function inspectionCacheUntil(
  headers: Record<string, string | undefined>, receivedAt = Date.now(), requestStarted = receivedAt,
): number | undefined {
  if (!Number.isSafeInteger(receivedAt) || receivedAt < 0 || !Number.isSafeInteger(requestStarted) ||
      requestStarted < 0 || requestStarted > receivedAt) return undefined;
  const get = (name: string) => {
    const values = Object.entries(headers).filter(([key, value]) => key.toLowerCase() === name && value !== undefined)
      .map(([, value]) => value!);
    return values.length ? values.join(',') : undefined;
  };
  try {
    // This cache does not key by selected request headers; even a named Vary
    // is unsupported, and wildcard Vary can never match a later request.
    if (get('vary')?.trim()) return undefined;
    const controls = new Map<string, string | undefined>();
    for (const part of (get('cache-control') ?? '').split(',')) {
      if (!part.trim()) continue;
      const match = /^\s*([^=\s]+)(?:\s*=\s*(.*?))?\s*$/.exec(part);
      if (!match) return undefined;
      const name = match[1].toLowerCase();
      if (['private', 'no-store', 'no-cache'].includes(name)) return undefined;
      if (['max-age', 's-maxage'].includes(name)) {
        if (controls.has(name)) return undefined;
        controls.set(name, match[2]);
      }
    }
    if (/(?:^|,)\s*no-cache(?:\s*(?:,|$))/i.test(get('pragma') ?? '')) return undefined;
    const milliseconds = (raw: string | undefined) => {
      const text = raw?.replace(/^"(.*)"$/, '$1');
      if (typeof text !== 'string' || !/^\d+$/.test(text)) throw new Error('Invalid cache age');
      const value = Number(text);
      if (!Number.isSafeInteger(value) || !Number.isSafeInteger(value * 1000)) throw new Error('Invalid cache age');
      return value * 1000;
    };
    const httpDate = (raw: string) => {
      const text = raw.trim(), value = Date.parse(text);
      if (!Number.isFinite(value) || new Date(value).toUTCString() !== text) throw new Error('Invalid cache date');
      return value;
    };
    const date = get('date'), age = get('age'), expires = get('expires');
    const responseDate = date === undefined ? receivedAt : httpDate(date);
    const correctedAge = Math.max(0, receivedAt - responseDate,
      (age === undefined ? 0 : milliseconds(age)) + receivedAt - requestStarted);
    let lifetime = 600_000;
    if (controls.has('max-age')) lifetime = milliseconds(controls.get('max-age'));
    if (controls.has('s-maxage')) lifetime = milliseconds(controls.get('s-maxage'));
    else if (!controls.has('max-age') && expires !== undefined) lifetime = Math.max(0, httpDate(expires) - responseDate);
    const remaining = Math.min(600_000, Math.max(0, lifetime - correctedAge));
    const until = receivedAt + remaining;
    return remaining > 0 && Number.isSafeInteger(until) && until <= 8_640_000_000_000_000 ? until : undefined;
  } catch { return undefined; }
}

type InspectionOutcome = {value: InspectionResponse; expires?: number};
type InspectionFlight = {
  work: Promise<InspectionOutcome>; controller: AbortController;
  consumers: number; settled: boolean; published: boolean;
};
const inspectionCancelled = () => new AccessError('request-cancelled', 'The inspection was cancelled.');

export class ProductInspector {
  client: SafeHttpClient;
  robots: RobotsPolicy;
  cache = new Map<string, {expires: number; value: InspectionResponse}>();
  inFlight = new Map<string, InspectionFlight>();
  hostLastRequest = new Map<string, number>();
  cooldowns = new OriginRequestCooldown(500);
  minHostIntervalMs: number;
  constructor(options: {client?: SafeHttpClient; minHostIntervalMs?: number} = {}) {
    const client = options.client ?? new SafeHttpClient();
    // Guard both DNS and HTTP for every page/robots redirect without mutating an injected client.
    this.client = new SafeHttpClient({
      resolve: (host) => { requireProductSource('https://' + host); return client.resolve(host); },
      transport: (url, requestOptions) => {
        requireProductSource(url.href);
        // This synchronous boundary also covers robots redirects. A policy
        // checked before an await cannot authorize traffic after a new refusal.
        if (this.cooldowns.waiting(url.origin)) throw new AccessError('source-throttled', 'Please wait before checking another page from this store.');
        this.robots.requireRetryAllowed(url);
        return client.transport(url, requestOptions);
      },
    });
    this.robots = new RobotsPolicy(this.client);
    this.minHostIntervalMs = options.minHostIntervalMs ?? 1000;
  }
  async inspect(input: string, {signal}: {signal?: AbortSignal} = {}): Promise<InspectionResponse> {
    if (signal?.aborted) throw inspectionCancelled();
    const url = publicURL(input);
    const source = searchSourceForUrl(url.href);
    if (source === 'instagram' || source === 'x') return {
      status: 'unsupported', sourceUrl: url.href, observedAt: new Date().toISOString(), products: [],
      warnings: ['social-link-only'], message: SOCIAL_LINK_MESSAGE,
    };
    url.href = canonicalSourceURL(url.href).href;
    const cached = this.cache.get(url.href);
    if (cached && cached.expires > Date.now()) return structuredClone(cached.value);
    if (cached) this.cache.delete(url.href);
    const pending = this.inFlight.get(url.href);
    if (pending) {
      // The previous producer still owns its I/O until cleanup settles. A new
      // caller must not join an abandoned producer or start overlapping work.
      if (pending.controller.signal.aborted)
        throw new AccessError('inspection-busy', 'A previous check of this page is finishing. Please try again shortly.');
      return this.waitForInspection(url.href, pending, signal);
    }
    if (this.cooldowns.waiting(url.origin)) throw new AccessError('source-throttled', 'Please wait before checking another page from this store.');
    const last = this.hostLastRequest.get(url.origin) ?? 0;
    if (Date.now() - last < this.minHostIntervalMs) throw new AccessError('source-throttled', 'Please wait a moment before checking another page from this store.');
    if (this.hostLastRequest.size >= 500) this.hostLastRequest.delete(this.hostLastRequest.keys().next().value!);
    this.hostLastRequest.set(url.origin, Date.now());
    const flight: InspectionFlight = {
      controller: new AbortController(), consumers: 0, settled: false, published: false,
      // Attach the first interested caller before dispatching any shared work.
      work: Promise.resolve().then(() => this.run(url, flight.controller.signal)).finally(() => {
        flight.settled = true;
        if (this.inFlight.get(url.href) === flight) this.inFlight.delete(url.href);
      }),
    };
    this.inFlight.set(url.href, flight);
    return this.waitForInspection(url.href, flight, signal);
  }
  private async waitForInspection(key: string, flight: InspectionFlight, signal?: AbortSignal): Promise<InspectionResponse> {
    if (signal?.aborted) throw inspectionCancelled();
    flight.consumers++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      flight.consumers--;
      if (!flight.consumers && !flight.settled) flight.controller.abort();
    };
    signal?.addEventListener('abort', release, {once: true});
    try {
      // Retain admission while existing transport/policy work performs its
      // bounded cleanup; cancelling one consumer never cancels another.
      const {value, expires} = await flight.work;
      if (signal?.aborted) throw inspectionCancelled();
      if (!flight.published && !flight.controller.signal.aborted) {
        flight.published = true;
        if (value.status === 'ok' && expires !== undefined && expires > Date.now()) {
          if (this.cache.size >= 100) this.cache.delete(this.cache.keys().next().value!);
          this.cache.set(key, {expires, value});
        }
      }
      return structuredClone(value);
    } finally {
      signal?.removeEventListener('abort', release);
      release();
    }
  }
  private async run(url: URL, signal: AbortSignal): Promise<InspectionOutcome> {
    const result: InspectionResponse = {status: 'unavailable', sourceUrl: url.href, observedAt: new Date().toISOString(), products: [], warnings: []};
    let expires: number | undefined;
    const finish = () => ({value: result, expires});
    const started = Date.now();
    const requireActive = () => {if (signal.aborted) throw inspectionCancelled();};
    try {
      requireActive();
      const response = await this.client.get(url.href, {
        timeoutMs: 15_000, maxBytes: MAX_PRODUCT_HTML_BYTES,
        beforeDispatch: requireActive,
        beforeRequest: (target) => {
          requireActive();
          if (this.cooldowns.waiting(target.origin)) throw new AccessError('source-throttled', 'Please wait before checking another page from this store.');
          return this.robots.requireAllowed(target, {signal});
        },
      });
      const responseURL = canonicalSourceURL(response.url);
      this.cooldowns.observe(responseURL.origin, response.status, response.headers['retry-after']);
      requireActive();
      result.sourceUrl = responseURL.href;
      result.observedAt = new Date().toISOString();
      if ([401, 403, 429].includes(response.status)) {
        result.status = 'blocked'; result.warnings.push('source-access-limited');
        result.message = 'This store limits automated access. Open its original page to check the details.'; return finish();
      }
      if (response.status !== 200) {
        result.warnings.push('source-http-error'); result.message = 'This product page is not available right now.'; return finish();
      }
      const type = response.headers['content-type'] ?? '';
      if (!/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(type)) {
        result.status = 'unsupported'; result.warnings.push('unsupported-content-type'); return finish();
      }
      if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') {
        result.status = 'unsupported'; result.warnings.push('unsupported-content-encoding'); return finish();
      }
      if (headerOptsOut(response.headers['x-robots-tag'])) {
        result.status = 'blocked'; result.warnings.push('source-robots-directive'); return finish();
      }
      // Honor page-specific opt-outs even when robots.txt permits access.
      if (pageOptsOut(response.body)) {
        result.status = 'blocked'; result.warnings.push('source-robots-directive'); return finish();
      }
      const extracted = extractProducts(response.body, response.url, result.observedAt);
      result.products = extracted.products;
      result.warnings = [...extracted.warnings, 'merchant-reported-snapshot', 'confirm-price-and-delivery-at-checkout'];
      result.status = result.products.length ? 'ok' : 'unsupported';
      expires = inspectionCacheUntil(response.headers, Date.now(), started);
      return finish();
    } catch (error) {
      const code = error instanceof AccessError ? error.code : 'source-network-error';
      result.status = code === 'social-link-only' ? 'unsupported'
        : ['robots-blocked', 'blocked-address', 'blocked-url', 'invalid-url'].includes(code) ? 'blocked' : 'unavailable';
      result.warnings.push(code);
      result.message = error instanceof AccessError ? error.message : 'The store could not be reached. You can still open its original page.';
      return finish();
    }
  }
}
