import { isIP } from 'node:net';

// This header belongs to our immediate, operator-controlled ingress. We never
// interpret Forwarded, X-Forwarded-For, X-Real-IP, or CDN-specific headers.
export const CLIENT_ADDRESS_HEADER = 'x-dithar-client-ip';

export class ClientAddressError extends Error {
  constructor() { super('The trusted proxy must provide exactly one valid client IP address.'); }
}

/** One bare IP literal, with equivalent IPv6 and IPv4-mapped forms unified. */
export function canonicalIPAddress(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 45 || value.includes('%') || value.trim() !== value) return null;
  const family = isIP(value);
  if (family === 4) return value;
  if (family !== 6) return null;
  // WHATWG URL canonicalizes IPv6 without DNS lookup. isIP above excludes URL
  // syntax, brackets, ports, comma-separated chains, and numeric IPv4 shortcuts.
  const normalized = new URL(`http://[${value}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (!mapped) return normalized;
  const high = Number.parseInt(mapped[1], 16), low = Number.parseInt(mapped[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

export function parseTrustedProxyIPs(value: string | undefined): string[] {
  if (value === undefined || value.trim() === '') return [];
  if (value.length > 1024) throw new Error('TRUSTED_PROXY_IPS is too long.');
  return value.split(',').map((part) => part.trim());
}

/** Trust exact peers only; no hostnames, CIDRs, wildcards, or automatic LAN trust. */
export class ClientAddressPolicy {
  private readonly trusted: ReadonlySet<string>;

  constructor(addresses: readonly string[] = []) {
    if (addresses.length > 16) throw new Error('TRUSTED_PROXY_IPS accepts at most 16 exact IP addresses.');
    this.trusted = new Set(addresses.map((address) => {
      const canonical = canonicalIPAddress(address);
      if (!canonical || canonical === '0.0.0.0' || canonical === '::' || canonical === '255.255.255.255' ||
          /^(?:22[4-9]|23\d)\./.test(canonical) || /^ff[0-9a-f]{2}:/.test(canonical)) {
        throw new Error('TRUSTED_PROXY_IPS must contain exact unicast IP literals, not ranges, hostnames, or wildcards.');
      }
      return canonical;
    }));
  }

  resolve(remoteAddress: string | undefined, rawHeaders: readonly string[]): string {
    const peer = canonicalIPAddress(remoteAddress);
    if (!peer) throw new ClientAddressError();
    if (!this.trusted.has(peer)) return peer;

    // rawHeaders preserves repeated fields. Checking only req.headers would
    // allow a framework/parser to silently join or select duplicate identities.
    const values: string[] = [];
    for (let index = 0; index < rawHeaders.length; index += 2) {
      if (rawHeaders[index].toLowerCase() === CLIENT_ADDRESS_HEADER) values.push(rawHeaders[index + 1]);
    }
    if (values.length !== 1) throw new ClientAddressError();
    const client = canonicalIPAddress(values[0]);
    if (!client) throw new ClientAddressError();
    return client;
  }
}
