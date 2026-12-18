import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import { isIP } from 'node:net';

export class AccessError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.name = 'AccessError'; this.code = code; }
}

export type Address = { address: string; family: number };
export type Resolve = (hostname: string) => Promise<Address[]>;
export type HttpResult = { status: number; headers: Record<string, string>; body: string; url: string };
export type RequestOptions = { address?: Address; maxBytes: number; timeoutMs: number; headers?: Record<string, string> };
export type Transport = (url: URL, options: RequestOptions) => Promise<HttpResult>;

const ipv4Blocks: Array<[number, number]> = [
  [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8],
  [0xa9fe0000, 16], [0xac100000, 12], [0xc0000000, 24], [0xc0000200, 24],
  [0xc0586300, 24], [0xc0a80000, 16], [0xc6120000, 15], [0xc6336400, 24],
  [0xcb007100, 24], [0xe0000000, 4], [0xf0000000, 4],
];

/** Conservative global-unicast gate. Transition, mapped, test and special-use ranges are not fetched. */
export function isPublicAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) {
    const n = address.split('.').reduce((v, p) => ((v << 8) | Number(p)) >>> 0, 0);
    return !ipv4Blocks.some(([base, prefix]) => (n >>> (32 - prefix)) === (base >>> (32 - prefix)));
  }
  if (kind !== 6 || address.includes('%')) return false;
  const s = address.toLowerCase();
  // Only 2000::/3 is eligible, excluding documentation and common IPv4 transition mechanisms.
  const first = Number.parseInt(s.split(':')[0] ?? '', 16);
  if (!Number.isInteger(first) || first < 0x2000 || first > 0x3fff) return false;
  const second = Number.parseInt(s.split(':')[1] || '0', 16);
  if (first === 0x2002 || (first === 0x2001 && (second <= 0x01ff || second === 0x0db8)) || (first === 0x3fff && second < 0x1000)) return false;
  return true;
}

export function publicURL(input: string, base?: string): URL {
  if (typeof input !== 'string' || input.length > 4096 || /[^\x21-\x7e\x80-\u{10ffff}]|\\/u.test(input))
    throw new AccessError('invalid-url', 'Use a complete HTTPS product link.');
  let url: URL;
  try { url = new URL(input, base); } catch { throw new AccessError('invalid-url', 'The product link is invalid.'); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443'))
    throw new AccessError('blocked-url', 'Only public HTTPS product links are supported.');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw new AccessError('blocked-address', 'Private and special network addresses are not allowed.');
  } else if (!host.includes('.') || /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|test|invalid|example|onion)$/.test(host)) {
    throw new AccessError('blocked-address', 'Only public internet hosts are allowed.');
  }
  url.hash = '';
  return url;
}

export async function timeLimit<T>(task: Promise<T>, ms: number, code = 'timeout'): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([task, new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new AccessError(code, 'The source took too long to respond.')), ms);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

/** DNS is resolved once by SafeHttpClient and pinned to this request, preventing rebinding. */
export const nodeTransport: Transport = (url, options) => new Promise((resolve, reject) => {
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (error?: Error, value?: HttpResult) => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    if (error) reject(error); else resolve(value!);
  };
  const makeRequest = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const req = makeRequest(url, {
    method: 'GET', maxHeaderSize: 16_384,
    headers: {
      'user-agent': 'DitharBot/0.1 (product comparison; respects robots.txt)',
      accept: 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8',
      'accept-encoding': 'identity', ...options.headers,
    },
    ...(options.address ? { lookup: (_host: string, opts: unknown, cb: (...args: unknown[]) => void) => {
      const all = typeof opts === 'object' && opts !== null && 'all' in opts && (opts as {all?: boolean}).all;
      if (all) cb(null, [options.address]); else cb(null, options.address!.address, options.address!.family);
    }} : {}),
  } as Parameters<typeof httpsRequest>[1], (res) => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(res.headers)) if (value !== undefined) headers[key] = Array.isArray(value) ? value.join(', ') : value;
    // A transient refusal is established by bounded headers; do not let an
    // oversized or stalled error body hide the merchant's Retry-After floor.
    if (res.statusCode === 429 || res.statusCode === 503) {
      finish(undefined, {status: res.statusCode, headers, body: '', url: url.href});
      res.destroy(); req.destroy(); return;
    }
    const claimed = Number(headers['content-length']);
    if (Number.isFinite(claimed) && claimed > options.maxBytes) {
      finish(new AccessError('response-too-large', 'The source is too large to inspect.')); res.destroy(); req.destroy(); return;
    }
    let size = 0;
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > options.maxBytes) {
        finish(new AccessError('response-too-large', 'The source is too large to inspect.')); res.destroy(); req.destroy();
      } else chunks.push(chunk);
    });
    res.on('end', () => finish(undefined, { status: res.statusCode ?? 502, headers, body: Buffer.concat(chunks).toString('utf8'), url: url.href }));
    res.on('error', (error) => finish(error));
  });
  timer = setTimeout(() => { finish(new AccessError('timeout', 'The source took too long to respond.')); req.destroy(); }, options.timeoutMs);
  req.on('error', (error) => finish(error));
  req.end();
});

export class SafeHttpClient {
  resolve: Resolve;
  transport: Transport;
  constructor(options: {resolve?: Resolve; transport?: Transport} = {}) {
    this.resolve = options.resolve ?? ((host) => lookup(host, {all: true, verbatim: true}));
    this.transport = options.transport ?? nodeTransport;
  }

  async get(input: string, options: {
    maxBytes?: number; timeoutMs?: number; maxRedirects?: number;
    beforeRequest?: (url: URL) => Promise<void>;
    /** Synchronous final admission, repeated for every redirect destination. */
    beforeDispatch?: (url: URL) => void;
  } = {}): Promise<HttpResult> {
    let url = publicURL(input);
    const started = Date.now();
    const budget = options.timeoutMs ?? 12_000;
    const deadline = () => {
      const remaining = budget - (Date.now() - started);
      if (remaining <= 0) throw new AccessError('timeout', 'The source took too long to respond.');
      return remaining;
    };
    for (let hop = 0; hop <= (options.maxRedirects ?? 4); hop++) {
      const host = url.hostname.replace(/^\[|\]$/g, '');
      const addresses = isIP(host) ? [{address: host, family: isIP(host)}] : await timeLimit(this.resolve(host), Math.min(deadline(), 4000));
      if (!addresses.length || addresses.length > 32 || addresses.some((a) => isIP(a.address) !== a.family || !isPublicAddress(a.address)))
        throw new AccessError('blocked-address', 'The source resolves to a private or special network address.');
      if (options.beforeRequest) await timeLimit(options.beforeRequest(url), deadline());
      options.beforeDispatch?.(url);
      const response = await timeLimit(this.transport(url, {
        address: addresses[0], maxBytes: options.maxBytes ?? 2_000_000, timeoutMs: deadline(),
      }), deadline());
      // No error body is needed to respect a known transient refusal.
      if (response.status === 429 || response.status === 503)
        return {status: response.status, headers: response.headers, body: '', url: url.href};
      // Defense in depth for injected transports and future adapters.
      if (Buffer.byteLength(response.body) > (options.maxBytes ?? 2_000_000))
        throw new AccessError('response-too-large', 'The source is too large to inspect.');
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (!response.headers.location) throw new AccessError('bad-redirect', 'The source returned an invalid redirect.');
        url = publicURL(response.headers.location, url.href);
        continue;
      }
      return {...response, url: url.href};
    }
    throw new AccessError('too-many-redirects', 'The source redirected too many times.');
  }
}
