/** Structural HTTPS destination validation; this does not perform DNS or prove ownership. */
export function publicHttps(value) {
  if (typeof value !== 'string' || value.length > 4096 ||
      /[^\x21-\x7e\x80-\uffff]|[\\\u202a-\u202e\u2066-\u2069]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    if (hostname.length > 253 || !hostname.includes('.') || hostname.includes(':') || /^\d+(?:\.\d+){3}$/.test(hostname) ||
        /(?:^|\.)(?:example\.(?:com|net|org)|localhost|example|local|localdomain|internal|invalid|test|lan|home|onion|alt|arpa)$/.test(hostname)) return null;
    if (!hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
    url.hostname = hostname;
    return url;
  } catch { return null; }
}
