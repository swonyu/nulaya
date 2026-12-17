import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { isSearchScope } from '../../../packages/core/index.ts';
import { AccessError } from './network.ts';
import { SearchService, validateQuery } from './search.ts';
import { ProductInspector } from './inspect.ts';
import { ClientAddressPolicy, parseTrustedProxyIPs } from './client-address.ts';
import { ClientRateLimiter } from './rate-limit.ts';
import { createSearchRuntime } from './provider-runtime.ts';
import { searchPostParams } from './search-input.ts';

export type ServerOptions = {
  search?: SearchService; inspector?: ProductInspector; corsOrigins?: string[];
  maxPerMinute?: number; maxSearches?: number; maxInspections?: number;
  trustedProxyIPs?: readonly string[];
  environment?: Readonly<Record<string, string | undefined>>;
  providerDependencies?: {providerFetch?: typeof fetch; budgetFetch?: typeof fetch};
};

async function readJSON(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) throw new AccessError('content-type', 'Send an application/json body.');
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > 8192) throw new AccessError('body-too-large', 'The request is too large.');
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 8192) throw new AccessError('body-too-large', 'The request is too large.');
    chunks.push(chunk);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { throw new AccessError('invalid-json', 'Send a valid JSON object.'); }
}

export function createDitharServer(options: ServerOptions = {}) {
  const runtime = options.search ? undefined : createSearchRuntime(options.environment ?? process.env, options.providerDependencies);
  const search = options.search ?? runtime!.search;
  // Startup checks only the private ledger. It never probes Tavily or consumes credit.
  const startup = runtime?.prepare() ?? Promise.resolve();
  void startup.catch(() => {});
  const inspector = options.inspector ?? new ProductInspector();
  const origins = new Set(options.corsOrigins ?? (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  for (const origin of origins) {
    if (origin === '*' || new URL(origin).origin !== origin) throw new Error('CORS_ORIGINS must contain exact origins, not wildcard URLs.');
  }
  const addresses = new ClientAddressPolicy(options.trustedProxyIPs ?? parseTrustedProxyIPs(process.env.TRUSTED_PROXY_IPS));
  const limiter = new ClientRateLimiter(options.maxPerMinute ?? 30);
  let activeSearches = 0, activeProviderCalls = 0, activeInspections = 0;
  const send = (res: ServerResponse, status: number, value: unknown) => {
    const body = JSON.stringify(value);
    res.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer'});
    res.end(body);
  };
  const server = createServer({maxHeaderSize: 8192, requestTimeout: 20_000, headersTimeout: 10_000}, async (req, res) => {
    const origin = req.headers.origin;
    if (origin && !origins.has(origin)) { send(res, 403, {error: 'origin-not-allowed', message: 'This browser origin is not configured.'}); return; }
    if (origin) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-expose-headers', 'Retry-After');
      res.setHeader('vary', 'Origin');
    }
    let ip: string;
    try { ip = addresses.resolve(req.socket.remoteAddress, req.rawHeaders); }
    catch { send(res, 400, {error: 'invalid-proxy-client-ip', message: 'The proxy must provide one valid client IP address.'}); return; }
    const rate = limiter.take(ip, Date.now());
    if (!rate.allowed) {
      res.setHeader('retry-after', rate.retryAfter);
      send(res, 429, {error: 'rate-limited', message: 'Please wait before making another request.'}); return;
    }
    if (req.method === 'OPTIONS') {
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS'); res.setHeader('access-control-allow-headers', 'Content-Type');
      res.writeHead(204); res.end(); return;
    }
    try {
      const url = new URL(req.url ?? '/', 'http://dithar.local');
      if (url.pathname === '/health' && req.method === 'GET') {
        send(res, 200, {status: 'ok', service: 'dithar-search', ...(runtime ? await runtime.health() : {provider: 'injected', providerConfigured: Boolean(search.base),
          publicWebSearch: search.base ? 'configured-not-probed' : 'unconfigured'}), storage: 'ephemeral-memory', version: '0.1.0'}); return;
      }
      if (url.pathname === '/v1/search' && (req.method === 'GET' || req.method === 'POST')) {
        if (req.method === 'POST' && url.search) throw new AccessError('invalid-search-body', 'POST search parameters belong in the JSON body.');
        const params = req.method === 'POST' ? searchPostParams(await readJSON(req)) : url.searchParams;
        // Body reads finish before admission. A disconnected caller cannot dispatch work.
        if (req.aborted || res.destroyed) return;
        const source = params.get('source') ?? 'all';
        if (!isSearchScope(source)) throw new AccessError('invalid-source', 'Source must be all, web, instagram or x.');
        const lang = params.get('language') ?? 'ar';
        if (lang !== 'ar' && lang !== 'en') throw new AccessError('invalid-language', 'Language must be ar or en.');
        const pageText = params.get('page') ?? '1';
        const pageNumber = Number(pageText);
        // Unsupported pages must not consume admission or control-plane work.
        if (!/^[1-5]$/.test(pageText) || pageNumber > search.maxPage)
          throw new AccessError('invalid-page', `Page must be from 1 to ${search.maxPage}.`);
        const catalogs = params.getAll('catalog');
        if (catalogs.length > 1 || catalogs.length === 1 && catalogs[0] !== 'merchant-v1')
          throw new AccessError('invalid-catalog', 'Unsupported catalog option.');
        const query = validateQuery(params.get('q') ?? '');
        const providerCalls = source === 'all' ? 6 : 2;
        if (activeSearches >= (options.maxSearches ?? 4) || activeProviderCalls + providerCalls > 8) {
          res.setHeader('retry-after', '2'); send(res, 503, {error: 'busy'}); return;
        }
        activeSearches++; activeProviderCalls += providerCalls;
        const controller = new AbortController(), deadlineAt = Date.now() + 20_000;
        const disconnected = () => { if (!res.writableEnded) controller.abort(); };
        req.once('aborted', disconnected); res.once('close', disconnected);
        try {
          await runtime?.prepare();
          if (controller.signal.aborted || res.destroyed) return;
          const result = await search.search(query, lang, pageNumber, source, {signal: controller.signal, deadlineAt,
            ...(catalogs.length ? {catalog: 'merchant-v1'} : {})});
          if (controller.signal.aborted || res.destroyed) return;
          const limited = result.status === 'unavailable' && result.providerCooldown?.allRequestsLimited;
          if (limited && result.providerCooldown?.retryAfterSeconds !== undefined)
            res.setHeader('retry-after', String(result.providerCooldown.retryAfterSeconds));
          send(res, limited ? 429 : 200, result);
        }
        finally {
          req.removeListener('aborted', disconnected); res.removeListener('close', disconnected);
          activeSearches--; activeProviderCalls -= providerCalls;
        }
        return;
      }
      if (url.pathname === '/v1/inspect' && req.method === 'POST') {
        // Slow or invalid request bodies must not hold scarce outbound
        // inspection capacity before there is an inspection to perform.
        const body = await readJSON(req);
        if (req.aborted || res.destroyed) return;
        if (typeof body.url !== 'string') throw new AccessError('invalid-url', 'Provide a product URL.');
        if (activeInspections >= (options.maxInspections ?? 2)) { res.setHeader('retry-after', '2'); send(res, 503, {error: 'busy'}); return; }
        activeInspections++;
        const controller = new AbortController();
        const disconnected = () => {if (!res.writableEnded) controller.abort();};
        req.once('aborted', disconnected); res.once('close', disconnected);
        try {
          const result = await inspector.inspect(body.url, {signal: controller.signal});
          if (!controller.signal.aborted && !res.destroyed) send(res, 200, result);
        } catch (error) {
          if (!controller.signal.aborted && !res.destroyed) throw error;
        }
        finally {
          req.removeListener('aborted', disconnected); res.removeListener('close', disconnected);
          activeInspections--;
        }
        return;
      }
      if (['/health', '/v1/search', '/v1/inspect'].includes(url.pathname)) { send(res, 405, {error: 'method-not-allowed'}); return; }
      send(res, 404, {error: 'not-found'});
    } catch (error) {
      if (error instanceof AccessError) {
        const status = error.code === 'body-too-large' ? 413 : error.code === 'content-type' ? 415 : error.code === 'source-throttled' ? 429 : error.code === 'inspection-busy' ? 503 : 400;
        if (status === 413 || status === 415) res.setHeader('connection', 'close');
        // Merchant throttling has no typed remaining deadline here; do not invent a short retry.
        send(res, status, {error: error.code, message: error.message});
      } else send(res, 500, {error: 'internal-error', message: 'The request could not be completed.'});
    }
  });
  server.keepAliveTimeout = 5000;
  server.maxRequestsPerSocket = 100;
  server.maxConnections = 128;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? '127.0.0.1';
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be from 1 to 65535.');
  const server = createDitharServer();
  server.listen(port, host, () => console.log(`Dithar search listening on ${host}:${port}; provider status is reported by /health.`));
  const shutdown = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(1), 5000).unref(); };
  process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
}
