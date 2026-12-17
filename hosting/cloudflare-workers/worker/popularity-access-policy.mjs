import {POPULARITY_SOURCES, POPULARITY_WEEK_MS} from '../vendor/nulaya/packages/core/popularity.ts';
import {robotsAllows} from '../vendor/nulaya/services/search/src/robots.ts';
import {retryAfterSeconds} from '../vendor/nulaya/services/search/src/provider-cooldown.ts';
import {headerOptsOut} from '../vendor/nulaya/services/search/src/inspect.ts';
import {htmlAttributes, htmlElements} from '../vendor/nulaya/services/search/src/html.ts';
import {cleanText} from '../vendor/nulaya/services/search/src/extract.ts';

export const POPULARITY_USER_AGENT = 'NulayaWeeklyDiscovery/1.0';
const MAX_ROBOTS_BYTES = 512_000;
const MAX_HTML_BYTES = 2_000_000;
const MAX_HEADER_BYTES = 8192;
const LOCAL_BACKOFF_MS = 60_000;
const MAX_TIME = 8_640_000_000_000_000;

export function popularityWait(work, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error('Popularity operation cancelled.'));
    signal.addEventListener('abort', abort, {once: true});
    Promise.resolve(work).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

export function popularityRetryFloor(status, value, now) {
  if (status !== 429 && status !== 503) return undefined;
  const seconds = retryAfterSeconds(value ?? undefined, now);
  // Reuse the reviewed parser. An over-display-bound or unrepresentable valid
  // wait is conservative indefinite suppression, never a shortened promise.
  const until = Math.max(now + LOCAL_BACKOFF_MS, now + (seconds ?? 0) * 1000);
  return Number.isSafeInteger(until) && until <= MAX_TIME ? until : 'indefinite';
}

export function laterPopularityFloor(left, right) {
  if (left === 'indefinite' || right === 'indefinite') return 'indefinite';
  return Math.max(left ?? 0, right ?? 0);
}

/** Public derived discovery is shared data. A restrictive or malformed cache
 * policy cannot authorize a new stored observation. Legacy records are handled
 * separately; no missing historical header is invented here. */
export function popularityCachePolicy(headers, now, requestStarted = now) {
  // Stored feed observations do not model request-header variants.
  if (headers.get('vary')?.trim()) throw new Error('Popularity page storage forbidden.');
  const controls = new Map();
  for (const part of (headers.get('cache-control') ?? '').split(',')) {
    const match = /^\s*([^=\s]+)(?:\s*=\s*(.*?))?\s*$/.exec(part);
    if (!match) continue;
    const name = match[1].toLowerCase();
    if (['private', 'no-store', 'no-cache'].includes(name)) throw new Error('Popularity page storage forbidden.');
    if (['max-age', 's-maxage', 'must-revalidate', 'proxy-revalidate'].includes(name)) {
      if (controls.has(name)) throw new Error('Ambiguous popularity cache policy.');
      controls.set(name, match[2]);
    }
  }
  if (/(?:^|,)\s*no-cache(?:\s*(?:,|$))/i.test(headers.get('pragma') ?? '')) throw new Error('Popularity page storage forbidden.');
  const seconds = raw => {
    const text = raw?.replace(/^"(.*)"$/, '$1');
    if (typeof text !== 'string' || !/^\d+$/.test(text)) throw new Error('Invalid popularity cache age.');
    const n = Number(text);
    if (!Number.isSafeInteger(n) || !Number.isSafeInteger(n * 1000)) throw new Error('Invalid popularity cache age.');
    return n * 1000;
  };
  const date = raw => {
    const n = Date.parse(raw);
    // The normal HTTP-date form is supported. Unsupported/malformed dates fail
    // closed instead of being normalized into a longer freshness lifetime.
    if (!Number.isFinite(n) || new Date(n).toUTCString() !== raw) throw new Error('Invalid popularity cache date.');
    return n;
  };
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(requestStarted) || requestStarted > now) throw new Error('Popularity cache clock unavailable.');
  const responseDate = headers.has('date') ? date(headers.get('date')) : now;
  const age = headers.has('age') ? seconds(headers.get('age')) : 0;
  const correctedAge = Math.max(0, now - responseDate, age + Math.max(0, now - requestStarted));
  let lifetime = POPULARITY_WEEK_MS;
  if (controls.has('max-age')) lifetime = seconds(controls.get('max-age'));
  if (controls.has('s-maxage')) lifetime = seconds(controls.get('s-maxage'));
  else if (!controls.has('max-age') && headers.has('expires')) lifetime = Math.max(0, date(headers.get('expires')) - responseDate);
  const remaining = Math.min(POPULARITY_WEEK_MS, Math.max(0, lifetime - correctedAge));
  const freshUntil = now + remaining;
  if (!Number.isSafeInteger(freshUntil) || freshUntil > MAX_TIME || remaining <= 0) throw new Error('Popularity page already stale.');
  return {freshUntil, staleAllowed: !controls.has('must-revalidate') && !controls.has('proxy-revalidate') && !controls.has('s-maxage')};
}

function cancelBody(response) {try {void response.body?.cancel().catch(() => {});} catch {}}

async function boundedText(response, limit, signal) {
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit) || !response.body)
    throw new Error('Invalid popularity body.');
  const encoding = response.headers.get('content-encoding');
  if (encoding && encoding.toLowerCase() !== 'identity') throw new Error('Unsupported popularity encoding.');
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', {fatal: true});
  let body = '', size = 0;
  try {
    for (;;) {
      const {done, value} = await popularityWait(reader.read(), signal);
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('Popularity body too large.');
      body += decoder.decode(value, {stream: true});
    }
    return body + decoder.decode();
  } finally {
    try {void reader.cancel().catch(() => {});} catch {}
    reader.releaseLock();
  }
}

function pageOptOut(html) {
  for (const element of htmlElements(html, 'meta')) {
    const attributes = new Map([...htmlAttributes(element.attributes)].map(([name, value]) =>
      [name, cleanText(value, 1000).toLowerCase()]));
    if (['robots', 'nulayaweeklydiscovery'].includes(attributes.get('name') ?? '') &&
        /(?:^|[\s,])(?:noindex|nofollow|noarchive|nosnippet|none)(?:$|[\s,])/.test(attributes.get('content') ?? '')) return true;
  }
  return false;
}

/** Fixed source, truthful identity, one robots read followed only by an allowed
 * page read. Hooks persist header restrictions before any body is consumed.
 * No retries, redirects, cached policy, arbitrary URL or provider operation. */
export async function readPopularityPage(source, {transport, signal, beforeRequest, onResponse, onRequestFailure = async () => {}, now = Date.now}) {
  if (!POPULARITY_SOURCES.some(item => item.id === source?.id && item.origin === source.origin && item.url === source.url))
    throw new Error('Unsupported popularity source.');
  let pageCachePolicy;
  const request = async (target, accept) => {
    const started = now();
    if (signal.aborted) throw signal.reason;
    const work = Promise.resolve().then(() => {
      if (signal.aborted) throw signal.reason;
      beforeRequest();
      return transport(new Request(target, {method: 'GET', redirect: 'manual', signal,
        headers: {accept, 'accept-encoding': 'identity', 'user-agent': POPULARITY_USER_AGENT}}));
    }).then(async response => {
      // A transport that followed redirects cannot attest to the fixed request.
      if (!(response instanceof Response) || response.redirected || response.url && response.url !== target) {
        if (response instanceof Response) cancelBody(response);
        await onRequestFailure();
        throw new Error('Popularity destination changed.');
      }
      try {await onResponse(response.status, response.headers.get('retry-after'));}
      catch (error) {cancelBody(response); throw error;}
      let bytes = 0;
      for (const [name, value] of response.headers) bytes += new TextEncoder().encode(name + ': ' + value + '\r\n').byteLength;
      if (bytes > MAX_HEADER_BYTES || response.status >= 300 && response.status < 400) {
        cancelBody(response); throw new Error('Popularity response refused.');
      }
      if (target === source.url && response.status === 200) {
        try {pageCachePolicy = popularityCachePolicy(response.headers, now(), started);}
        catch (error) {cancelBody(response); throw error;}
      }
      return response;
    }, async error => {
      // A rejected transport promise is terminal. An abort of the caller alone
      // is not: its unresolved request keeps the durable pre-I/O marker.
      await onRequestFailure();
      throw error;
    });
    try {
      const response = await popularityWait(work, signal);
      if (signal.aborted) {cancelBody(response); throw signal.reason;}
      return response;
    } catch (error) {
      // Late completion is consumed and can still retain a known wait through
      // onResponse. A durable pending marker protects an interrupted isolate.
      void work.then(cancelBody, () => {});
      throw error;
    }
  };
  let robots, page;
  try {
    robots = await request(source.origin + '/robots.txt', 'text/plain');
    if (robots.status !== 404 && robots.status !== 410) {
      const type = robots.headers.get('content-type');
      if (robots.status !== 200 || type && !/^text\/plain(?:\s*;|$)/i.test(type))
        throw new Error('Popularity robots unavailable.');
      const text = await boundedText(robots, MAX_ROBOTS_BYTES, signal);
      if (/<(?:!doctype|html)\b/i.test(text) ||
          !robotsAllows(text, new URL(source.url).pathname, POPULARITY_USER_AGENT))
        throw new Error('Popularity robots disallow.');
    }
    cancelBody(robots);
    page = await request(source.url, 'text/html');
    if (page.status !== 200 || !/^text\/html(?:\s*;|$)/i.test(page.headers.get('content-type') ?? '') ||
        headerOptsOut(page.headers.get('x-robots-tag') ?? undefined)) throw new Error('Popularity page unavailable.');
    const html = await boundedText(page, MAX_HTML_BYTES, signal);
    if (pageOptOut(html)) throw new Error('Popularity page opts out.');
    if (!pageCachePolicy || pageCachePolicy.freshUntil <= now()) throw new Error('Popularity page already stale.');
    return {html, cachePolicy: pageCachePolicy};
  } finally {
    if (robots) cancelBody(robots);
    if (page) cancelBody(page);
  }
}
