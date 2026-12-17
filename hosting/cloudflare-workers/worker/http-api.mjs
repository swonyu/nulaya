import {isSearchScope, searchSourceForUrl} from '../vendor/nulaya/packages/core/index.ts';
import {AccessError, publicURL} from '../vendor/nulaya/services/search/src/network.ts';
import {validateQuery} from '../vendor/nulaya/services/search/src/search.ts';
import {searchPostParams} from '../vendor/nulaya/services/search/src/search-input.ts';
import {TAVILY_POLICY} from '../vendor/nulaya/services/search/src/tavily.ts';
import {boundedBody, configuredOrigins, MAX_REQUEST_URL_BYTES} from './edge-policy.mjs';

export const MAX_HEADER_BYTES = 8192;
export const API_METHODS = new Map([['/health', 'GET'], ['/v1/search', ['GET', 'POST']], ['/v1/inspect', 'POST'], ['/v1/popular', 'GET']]);
export function json(status, value, headers = {}) {
  return new Response(JSON.stringify(value), {status, headers: {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...headers,
  }});
}
export function errorResponse(error) {
  if (error instanceof AccessError) {
    const status = error.code === 'body-too-large' ? 413 : error.code === 'content-type' ? 415 : error.code === 'source-throttled' ? 429 : 400;
    return json(status, {error: error.code, message: error.message});
  }
  return json(500, {error: 'internal-error', message: 'The request could not be completed.'});
}
export function envelopeError(request, env) {
  const url = new URL(request.url);
  let configured;
  try {configured = new URL(env.NULAYA_PUBLIC_ORIGIN);} catch {return json(503, {error: 'configuration-unavailable'});}
  if (configured.protocol !== 'https:' || configured.origin !== env.NULAYA_PUBLIC_ORIGIN || configured.username || configured.password)
    return json(503, {error: 'configuration-unavailable'});
  if (url.origin !== configured.origin || url.protocol !== 'https:') return json(421, {error: 'wrong-origin'});
  if (new TextEncoder().encode(request.url).byteLength > MAX_REQUEST_URL_BYTES) return json(414, {error: 'request-target-too-long'});
  let bytes = 0;
  for (const [name, value] of request.headers) bytes += new TextEncoder().encode(name + ': ' + value + '\r\n').byteLength;
  if (bytes > MAX_HEADER_BYTES) return json(431, {error: 'request-headers-too-large'});
  return undefined;
}
export function corsResponse(response, origin, env) {
  if (!origin) return response;
  let origins;
  try {origins = configuredOrigins(env.NULAYA_CORS_ORIGINS);} catch {return json(503, {error: 'configuration-unavailable'});}
  if (!origins.has(origin)) return json(403, {error: 'origin-not-allowed'});
  const headers = new Headers(response.headers);
  headers.set('access-control-allow-origin', origin); headers.set('vary', 'Origin');
  headers.set('access-control-expose-headers', 'Retry-After');
  return new Response(response.body, {status: response.status, headers});
}
export function providerSelection(env) {
  const provider = env.SEARCH_PROVIDER ?? 'disabled';
  if (provider !== 'tavily' && provider !== 'disabled') throw new Error('Unsupported Worker provider configuration.');
  return provider;
}
export function parseSearch(url, provider) {
  return parseSearchParams(url.searchParams, provider);
}
function parseSearchParams(params, provider) {
  const source = params.get('source') ?? 'all';
  if (!isSearchScope(source)) throw new AccessError('invalid-source', 'Source must be all, web, instagram or x.');
  const language = params.get('language') ?? 'ar';
  if (language !== 'ar' && language !== 'en') throw new AccessError('invalid-language', 'Language must be ar or en.');
  const maximum = provider === 'tavily' ? TAVILY_POLICY.maxPage : 5;
  const pageText = params.get('page') ?? '1', page = Number(pageText);
  if (!/^[1-5]$/.test(pageText) || page > maximum) throw new AccessError('invalid-page', `Page must be from 1 to ${maximum}.`);
  const catalogs = params.getAll('catalog');
  if (catalogs.length > 1 || catalogs.length === 1 && catalogs[0] !== 'merchant-v1')
    throw new AccessError('invalid-catalog', 'Unsupported catalog option.');
  return {query: validateQuery(params.get('q') ?? ''), language, page, source, jobs: source === 'all' ? 6 : 2,
    ...(catalogs.length ? {catalog: 'merchant-v1'} : {})};
}
export async function parseSearchRequest(request, provider) {
  const url = new URL(request.url);
  if (request.method !== 'POST') return parseSearch(url, provider);
  if (url.search) throw new AccessError('invalid-search-body', 'POST search parameters belong in the JSON body.');
  const result = await parseJSONBody(request);
  if (result.error) return result;
  return parseSearchParams(searchPostParams(result.value), provider);
}
async function parseJSONBody(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? ''))
    throw new AccessError('content-type', 'Send an application/json body.');
  const result = await boundedBody(request);
  if (result.error) return {error: result.error};
  let body;
  try {
    body = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(result.body));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
  } catch {throw new AccessError('invalid-json', 'Send a valid JSON object.');}
  return {value: body};
}
export async function parseInspection(request) {
  const result = await parseJSONBody(request);
  if (result.error) return result;
  const body = result.value;
  if (typeof body.url !== 'string') throw new AccessError('invalid-url', 'Provide a product URL.');
  return {url: publicURL(body.url), originalUrl: body.url};
}
export function unavailableInspection(url) {
  const source = searchSourceForUrl(url.href);
  if (source === 'instagram' || source === 'x') return {status: 'unsupported', sourceUrl: url.href,
    observedAt: new Date().toISOString(), products: [], warnings: ['social-link-only'],
    message: 'Instagram and X links can be opened or saved. Product details are not inspected from social platforms.'};
  return {status: 'unavailable', sourceUrl: url.href, observedAt: new Date().toISOString(), products: [],
    warnings: ['inspection-runtime-unavailable'],
    message: 'Product inspection is not available on this service. You can still open the original page.'};
}
