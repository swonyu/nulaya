import { canonicalIPAddress } from '../vendor/nulaya/services/search/src/client-address.ts';

const ALLOWED_ROUTES = new Map([
  ['/health', new Set(['GET'])],
  ['/v1/search', new Set(['GET', 'POST'])],
  ['/v1/inspect', new Set(['POST'])],
  ['/v1/popular', new Set(['GET'])],
]);
export const MAX_BODY_BYTES = 8192;
// Keep the forwarded request target below the Node ingress header envelope.
export const MAX_REQUEST_URL_BYTES = 4096;
export const SINGLETON_NAME = 'nulaya-search-v1';
export function jsonError(status, code, extraHeaders = {}) {
  return Response.json({ error: code }, { status, headers: {
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer', ...extraHeaders,
  } });
}
export function configuredOrigins(value = '') {
  if (!value) return new Set();
  const values = value.split(',');
  if (values.length > 16) throw new Error('Too many CORS origins');
  for (const origin of values) {
    const u = new URL(origin);
    if (u.protocol !== 'https:' || u.origin !== origin || u.username || u.password) {
      throw new Error('CORS origins must be exact HTTPS origins');
    }
  }
  return new Set(values);
}
export async function boundedBody(request, { timeoutMs = 5000 } = {}) {
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) {
    return { error: jsonError(413, 'body-too-large') };
  }
  if (!request.body) return { body: new Uint8Array() };
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  let stopped = null;
  const stop = (reason) => {
    if (stopped) return;
    stopped = reason;
    void reader.cancel().catch(() => {});
  };
  const onAbort = () => stop('cancelled');
  const timer = setTimeout(() => stop('timeout'), timeoutMs);
  request.signal.addEventListener('abort', onAbort, { once: true });
  if (request.signal.aborted) onAbort();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (stopped) return { error: jsonError(stopped === 'timeout' ? 408 : 499,
        stopped === 'timeout' ? 'body-timeout' : 'request-cancelled') };
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        return { error: jsonError(413, 'body-too-large') };
      }
      chunks.push(value);
    }
  } catch { return { error: jsonError(400, 'invalid-body') }; }
  finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
  const body = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) { body.set(chunk, at); at += chunk.byteLength; }
  return { body };
}
export async function prepareApiRequest(request, env) {
  const url = new URL(request.url);
  if (url.origin !== env.NULAYA_PUBLIC_ORIGIN || url.protocol !== 'https:') {
    return { error: jsonError(421, 'wrong-origin') };
  }
  const methods = ALLOWED_ROUTES.get(url.pathname);
  if (!methods) return { error: jsonError(404, 'not-found') };
  const origin = request.headers.get('origin');
  let origins;
  try { origins = configuredOrigins(env.NULAYA_CORS_ORIGINS); }
  catch { return { error: jsonError(503, 'configuration-unavailable') }; }
  const cors = origin && origins.has(origin)
    ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {};
  if (origin && !origins.has(origin)) return { error: jsonError(403, 'origin-not-allowed') };
  if (new TextEncoder().encode(request.url).byteLength > MAX_REQUEST_URL_BYTES) {
    return { error: jsonError(414, 'request-target-too-long', cors) };
  }
  if (request.method === 'OPTIONS') {
    if (!origin) return { error: jsonError(400, 'origin-required') };
    return { error: new Response(null, { status: 204, headers: {
      ...cors, 'access-control-allow-methods': [...methods].join(', ') + ', OPTIONS',
      'access-control-allow-headers': 'Content-Type', 'cache-control': 'no-store',
    } }) };
  }
  if (!methods.has(request.method)) return { error: jsonError(405, 'method-not-allowed', cors) };
  if (request.headers.has('upgrade')) return { error: jsonError(400, 'upgrade-not-supported', cors) };
  if (url.pathname === '/v1/search' && request.method === 'POST' && url.search)
    return { error: jsonError(400, 'invalid-search-body', cors) };
  // Cloudflare supplies this at the edge. Never trust client X-Forwarded-For or
  // an incoming X-Dithar-Client-IP. The forwarding request below is rebuilt.
  const clientIP = canonicalIPAddress(request.headers.get('cf-connecting-ip'));
  if (!clientIP) return { error: jsonError(400, 'client-address-unavailable', cors) };
  const headers = new Headers({ accept: 'application/json', 'x-dithar-client-ip': clientIP });
  if (origin) headers.set('origin', origin);
  let body;
  if (request.method === 'POST') {
    const type = request.headers.get('content-type') ?? '';
    if (!/^application\/json(?:\s*;|$)/i.test(type)) {
      return { error: jsonError(415, 'content-type', cors) };
    }
    const result = await boundedBody(request);
    if (result.error) {
      for (const [name, value] of Object.entries(cors)) result.error.headers.set(name, value);
      return { error: result.error };
    }
    body = result.body;
    headers.set('content-type', 'application/json');
  }
  return { request: new Request(request.url, {
    method: request.method, headers, body, redirect: 'manual', signal: request.signal,
  }) };
}
