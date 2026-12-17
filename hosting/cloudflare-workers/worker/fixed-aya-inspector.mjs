import {AccessError, publicURL} from '../vendor/nulaya/services/search/src/network.ts';
import {RobotsPolicy} from '../vendor/nulaya/services/search/src/robots.ts';
import {OriginRequestCooldown} from '../vendor/nulaya/services/search/src/provider-cooldown.ts';
import {headerOptsOut, pageOptsOut, MAX_PRODUCT_HTML_BYTES, inspectionCacheUntil} from '../vendor/nulaya/services/search/src/inspect.ts';
import {canonicalSourceURL, extractProducts} from '../vendor/nulaya/services/search/src/extract.ts';

export const AYA_ORIGIN = 'https://www.aya.app';
export const AYA_CAPABILITY = 'limited-aya-product-pages-not-probed';
export const SEERA_ORIGIN = 'https://seerashop.com';
export const SEERA_CAPABILITY = 'limited-seera-product-pages-not-probed';
// Private immutable descriptors: no request or environment can add an origin.
const AYA_SOURCE = Object.freeze({origin: AYA_ORIGIN, name: 'Aya', path: /^\/(?:(?:ar|en)\/)?products\/([^/]{1,600})$/});
const SEERA_SOURCE = Object.freeze({origin: SEERA_ORIGIN, name: 'Seera', path: /^\/products\/([^/]{1,600})$/});
const FIXED_SOURCES = Object.freeze([AYA_SOURCE, SEERA_SOURCE]);
const MAX_CACHE_BYTES = 1_048_576;
const MAX_CACHE_ENTRIES = 32;
const MAX_RESULT_BYTES = 262_144;
const encoder = new TextEncoder();

/** A fixed, operator-selected origin is a separate trust model from Node IP pinning. */
function fixedProductURL(input, source) {
  const url = publicURL(input);
  if (url.origin !== source.origin) throw new AccessError('inspection-source-not-supported', 'Only supported ' + source.name + ' product links can be inspected by this service.');
  // Check the original path before URL normalization can erase dot segments.
  const rawMatch = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+([^?#]*)/i.exec(input);
  if (!rawMatch) throw new AccessError('inspection-path-not-supported', 'Use an original ' + source.name + ' product page link.');
  const rawPath = rawMatch[1] || '/';
  if (/%(?:2e|2f|5c|25)/i.test(rawPath) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(rawPath))
    throw new AccessError('inspection-path-not-supported', 'Use an original ' + source.name + ' product page link.');
  const match = source.path.exec(url.pathname);
  let slug;
  try {slug = match && decodeURIComponent(match[1]);} catch { /* invalid percent encoding is rejected below */ }
  if (!slug || slug.length > 200 || !/^[\p{L}\p{N}\p{M}_-]+$/u.test(slug))
    throw new AccessError('inspection-path-not-supported', 'Use an original ' + source.name + ' product page link.');
  const canonical = canonicalSourceURL(url.href);
  if (canonical.search) throw new AccessError('inspection-query-not-supported', 'This product link contains an unsupported option. Open the original page to check it.');
  return canonical;
}

export function ayaProductURL(input) {return fixedProductURL(input, AYA_SOURCE);}
export function seeraProductURL(input) {return fixedProductURL(input, SEERA_SOURCE);}

function cancelled(signal) {
  return new AccessError(signal?.reason?.name === 'TimeoutError' ? 'timeout' : 'request-cancelled',
    signal?.reason?.name === 'TimeoutError' ? 'The source took too long to respond.' : 'The inspection was cancelled.');
}

/** Consumes rejected or late work without dispatching a retry. */
function abortable(work, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(cancelled(signal));
    signal.addEventListener('abort', abort, {once: true});
    Promise.resolve(work).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

function cancelBody(response) {try {void response.body?.cancel().catch(() => {});} catch { /* already locked */ }}

/** Capture a known retry floor even if its body or caller later fails. */
function observeRateResponse(response, url, observeResponse) {
  try {
    if (typeof observeResponse !== 'function' || !(response instanceof Response) || response.redirected ||
        response.url && response.url !== url.href || (response.status !== 429 && response.status !== 503)) return;
    let bytes = 0;
    for (const [name, value] of response.headers) bytes += encoder.encode(name + ': ' + value + '\r\n').byteLength;
    if (bytes <= 16_384) observeResponse(response.status, response.headers.get('retry-after') ?? undefined);
  } catch { /* optional observation cannot replace transport validation */ }
}

/** GET only, no redirects, no caller headers, no resolver or untrusted origin input. */
async function fetchFixedProduct(input, options, transport, source, observeResponse) {
  const robotsURL = source.origin + '/robots.txt';
  const url = input === robotsURL ? new URL(robotsURL) : fixedProductURL(input, source);
  if (url.href !== input) throw new AccessError('inspection-path-not-supported', 'Use a canonical ' + source.name + ' product link.');
  const maxBytes = options.maxBytes;
  const timeoutMs = options.timeoutMs;
  if (!Number.isInteger(maxBytes) || maxBytes <= 0 || maxBytes > MAX_PRODUCT_HTML_BYTES ||
      !Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 15_000)
    throw new AccessError('inspection-limits-invalid', 'Inspection limits are unavailable.');
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new DOMException('Inspection deadline elapsed.', 'TimeoutError')), timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline.signal]) : deadline.signal;
  let response, reader;
  const abortRead = () => {if (reader) void reader.cancel().catch(() => {}); else if (response) cancelBody(response);};
  signal.addEventListener('abort', abortRead, {once: true});
  try {
    if (signal.aborted) throw cancelled(signal);
    const request = new Request(url.href, {method: 'GET', redirect: 'manual', cache: 'no-store', signal,
      headers: {'user-agent': 'DitharBot/0.1 (product comparison; respects robots.txt)',
        accept: url.href === robotsURL ? 'text/plain' : 'text/html,application/xhtml+xml;q=0.9',
        'accept-encoding': 'identity'}});
    const work = Promise.resolve().then(() => {
      if (signal.aborted) throw cancelled(signal);
      options.beforeDispatch?.(url);
      return transport(request);
    });
    // A non-cooperative injected transport cannot leave an unconsumed late body.
    void work.then(value => {
      observeRateResponse(value, url, observeResponse);
      if (signal.aborted) cancelBody(value);
    }, () => {});
    response = await abortable(work, signal);
    if (!(response instanceof Response)) throw new AccessError('source-invalid-response', 'The source returned an invalid response.');
    if (response.redirected || (response.url && response.url !== url.href) || (response.status >= 300 && response.status < 400))
      throw new AccessError('source-redirect-not-supported', 'This source redirects to another page. Open its original link to check it.');
    let headerBytes = 0;
    for (const [name, value] of response.headers) headerBytes += encoder.encode(name + ': ' + value + '\r\n').byteLength;
    if (headerBytes > 16_384) throw new AccessError('source-headers-too-large', 'The source response is too large to inspect.');
    const headers = Object.fromEntries(response.headers);
    if (headers['content-encoding'] && headers['content-encoding'].trim().toLowerCase() !== 'identity')
      throw new AccessError('unsupported-content-encoding', 'This source response encoding is not supported.');
    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)) || Number(declared) > maxBytes))
      throw new AccessError('response-too-large', 'The source is too large to inspect.');
    // Non-success bodies are unnecessary for robots/status policy and are not retained.
    if (response.status !== 200) {cancelBody(response); return {status: response.status, headers, body: '', url: url.href};}
    const chunks = []; let length = 0;
    if (response.body) {
      reader = response.body.getReader();
      for (;;) {
        const {value, done} = await abortable(reader.read(), signal);
        if (signal.aborted) throw cancelled(signal);
        if (done) break;
        length += value.byteLength;
        if (length > maxBytes) throw new AccessError('response-too-large', 'The source is too large to inspect.');
        chunks.push(value);
      }
    }
    const bytes = new Uint8Array(length); let at = 0;
    for (const chunk of chunks) {bytes.set(chunk, at); at += chunk.byteLength;}
    if (signal.aborted) throw cancelled(signal);
    return {status: response.status, headers, body: new TextDecoder().decode(bytes), url: url.href};
  } catch (error) {
    if (reader) void reader.cancel().catch(() => {}); else if (response) cancelBody(response);
    if (signal.aborted) throw cancelled(signal);
    throw error;
  } finally {
    clearTimeout(timer); signal.removeEventListener('abort', abortRead);
    try {reader?.releaseLock();} catch { /* pending cancellation owns the reader until it settles */ }
  }
}

export function fetchAya(input, options, transport = request => globalThis.fetch(request)) {
  return fetchFixedProduct(input, options, transport, AYA_SOURCE);
}
export function fetchSeera(input, options, transport = request => globalThis.fetch(request)) {
  return fetchFixedProduct(input, options, transport, SEERA_SOURCE);
}

export function limitedInspectionUnavailable(url, warning = 'inspection-source-not-supported', merchants = 'Aya') {
  return {status: 'unavailable', sourceUrl: url.href, observedAt: new Date().toISOString(), products: [],
    warnings: [warning], message: 'Inspection is limited to supported ' + merchants + ' product pages. You can still open the original page.'};
}

/** Original extraction and robots policy, with a truthful bounded get-only reader. */
class FixedProductInspector {
  #source;
  cache = new Map();
  cacheBytes = 0;
  robotsCache = new Map();
  robotsCooldowns = new OriginRequestCooldown(FIXED_SOURCES.length);
  cooldowns = new OriginRequestCooldown(FIXED_SOURCES.length);
  active = false;
  lastRequestAt = 0;
  constructor({transport = request => globalThis.fetch(request), minHostIntervalMs = 1000, timeoutMs = 15_000,
    onPolicyUnavailable} = {}, source) {
    if (source !== AYA_SOURCE && source !== SEERA_SOURCE && source !== FIXED_SOURCES)
      throw new Error('Unsupported fixed inspection source.');
    this.#source = source;
    this.transport = transport; this.minHostIntervalMs = minHostIntervalMs; this.timeoutMs = timeoutMs;
    this.onPolicyUnavailable = onPolicyUnavailable;
    if (!Number.isInteger(minHostIntervalMs) || minHostIntervalMs < 0 || minHostIntervalMs > 60_000 ||
        !Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 15_000) throw new Error('Invalid inspection bounds.');
  }
  async inspect(input, {signal: callerSignal} = {}) {
    const origin = this.#source === FIXED_SOURCES ? publicURL(input).origin : undefined;
    const source = this.#source === FIXED_SOURCES
      ? FIXED_SOURCES.find(candidate => candidate.origin === origin) : this.#source;
    if (!source) throw new AccessError('inspection-source-not-supported', 'Only supported merchant product links can be inspected by this service.');
    const url = fixedProductURL(input, source);
    if (callerSignal?.aborted) throw cancelled(callerSignal);
    const cached = this.cache.get(url.href);
    if (cached && cached.expires > Date.now()) return structuredClone(cached.value);
    if (cached) {this.cache.delete(url.href); this.cacheBytes -= cached.bytes;}
    if (this.cooldowns.waiting(url.origin)) throw new AccessError('source-throttled', 'Please wait before checking another page from this store.');
    if (this.active) throw new AccessError('inspection-busy', 'Another product page is being checked.');
    if (Date.now() - this.lastRequestAt < this.minHostIntervalMs)
      throw new AccessError('source-throttled', 'Please wait a moment before checking another page from this store.');
    this.active = true; this.lastRequestAt = Date.now();
    const started = Date.now(), deadlineAt = started + this.timeoutMs;
    const controller = new AbortController();
    const expire = () => controller.abort(new DOMException('Inspection deadline elapsed.', 'TimeoutError'));
    const timer = setTimeout(expire, this.timeoutMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
    // An inner fetch can settle at the deadline before this timer's callback.
    // Check the same absolute deadline before publishing or retaining policy.
    const isActive = () => {
      if (!signal.aborted && Date.now() >= deadlineAt) expire();
      return !signal.aborted;
    };
    const result = {status: 'unavailable', sourceUrl: url.href, observedAt: new Date().toISOString(), products: [], warnings: []};
    try {
      const get = (target, opts) => {
        if (!isActive()) throw cancelled(signal);
        const remaining = deadlineAt - Date.now();
        if (remaining <= 0) throw new AccessError('timeout', 'The source took too long to respond.');
        return fetchFixedProduct(target, {...opts, signal, timeoutMs: Math.min(opts.timeoutMs, remaining),
          beforeDispatch: targetURL => {
            if (this.cooldowns.waiting(targetURL.origin)) throw new AccessError('source-throttled', 'Please wait before checking another page from this store.');
            robots.requireRetryAllowed(targetURL);
            opts.beforeDispatch?.(targetURL);
          }}, this.transport, source,
          (status, retryAfter) => {
            const cooldowns = target === source.origin + '/robots.txt' ? this.robotsCooldowns : this.cooldowns;
            cooldowns.observe(source.origin, status, retryAfter);
          });
      };
      // RobotsPolicy only consumes get(). No fake resolver/address or SafeHttpClient cast is supplied.
      // Copy its bounded cache so cancellation cannot install a negative policy for a later request.
      const robots = new RobotsPolicy({get}, {onUnavailable: diagnostic => {
        // The source label is immutable configuration, never a shopper URL or path.
        // Cancellation must not install or report a negative policy for later work.
        if (isActive() && typeof this.onPolicyUnavailable === 'function')
          return this.onPolicyUnavailable(Object.freeze({merchant: source === AYA_SOURCE ? 'aya' : 'seera', ...diagnostic}));
      }});
      robots.cache = new Map(this.robotsCache);
      // A received rate-limit wait is independent from an unreadable or cancelled policy.
      robots.cooldowns = this.robotsCooldowns;
      try {await robots.requireAllowed(url);} finally {if (isActive()) this.robotsCache = robots.cache;}
      if (!isActive()) throw cancelled(signal);
      const response = await get(url.href, {maxBytes: MAX_PRODUCT_HTML_BYTES, timeoutMs: 15_000});
      this.cooldowns.observe(url.origin, response.status, response.headers['retry-after']);
      if (!isActive()) throw cancelled(signal);
      result.observedAt = new Date().toISOString();
      if ([401, 403, 429].includes(response.status)) {
        result.status = 'blocked'; result.warnings.push('source-access-limited');
        result.message = 'This store limits automated access. Open its original page to check the details.'; return result;
      }
      if (response.status !== 200) {result.warnings.push('source-http-error'); return result;}
      if (!/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(response.headers['content-type'] ?? '')) {
        result.status = 'unsupported'; result.warnings.push('unsupported-content-type'); return result;
      }
      if (headerOptsOut(response.headers['x-robots-tag']) || pageOptsOut(response.body)) {
        result.status = 'blocked'; result.warnings.push('source-robots-directive'); return result;
      }
      const extracted = extractProducts(response.body, url.href, result.observedAt);
      if (!isActive()) throw cancelled(signal);
      result.products = extracted.products;
      result.warnings = [...extracted.warnings, 'merchant-reported-snapshot', 'confirm-price-and-delivery-at-checkout'];
      result.status = result.products.length ? 'ok' : 'unsupported';
      const bytes = encoder.encode(JSON.stringify(result)).byteLength;
      if (bytes > MAX_RESULT_BYTES) return {...result, status: 'unavailable', products: [],
        warnings: ['inspection-result-too-large'], message: 'This product page contains too much structured data to inspect safely.'};
      const expires = inspectionCacheUntil(response.headers, Date.now(), started);
      if (result.status === 'ok' && expires !== undefined && expires > Date.now()) {
        while (this.cache.size >= MAX_CACHE_ENTRIES || this.cacheBytes + bytes > MAX_CACHE_BYTES) {
          const key = this.cache.keys().next().value, old = this.cache.get(key);
          if (!old) break; this.cache.delete(key); this.cacheBytes -= old.bytes;
        }
        this.cache.set(url.href, {expires, bytes, value: structuredClone(result)});
        this.cacheBytes += bytes;
      }
      return result;
    } catch (error) {
      const code = !isActive() ? cancelled(signal).code : error instanceof AccessError ? error.code : 'source-network-error';
      return {...result, status: ['robots-blocked', 'blocked-address', 'blocked-url', 'invalid-url'].includes(code) ? 'blocked' : 'unavailable',
        products: [], warnings: [code], message: signal.aborted ? cancelled(signal).message : error instanceof AccessError ? error.message : 'The store could not be reached. You can still open its original page.'};
    } finally {clearTimeout(timer); this.active = false;}
  }
}


export class FixedAyaInspector extends FixedProductInspector {
  constructor(options = {}) {super(options, AYA_SOURCE);}
}
export class FixedSeeraInspector extends FixedProductInspector {
  constructor(options = {}) {super(options, SEERA_SOURCE);}
}

/** Production shares the original cache/admission bounds across both fixed origins. */
export class FixedMerchantInspector extends FixedProductInspector {
  constructor(options = {}) {super(options, FIXED_SOURCES);}
}
