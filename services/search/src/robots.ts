import { AccessError, type HttpResult, type SafeHttpClient } from './network.ts';
import {OriginRequestCooldown, retryAfterDeadline} from './provider-cooldown.ts';

type Rule = { allow: boolean; path: string };
type Group = {agents: string[]; rules: Rule[]};

function normalizePath(value: string): string {
  // RFC 9309: decode percent-encoded unreserved ASCII only; preserve encoded separators.
  const encoded = Array.from(value).map((c) => c.codePointAt(0)! > 127 ? encodeURIComponent(c) : c).join('');
  return encoded.replace(/%[0-9a-f]{2}/gi, (m) => {
    const c = String.fromCharCode(Number.parseInt(m.slice(1), 16));
    return /[A-Za-z0-9_.~-]/.test(c) ? c : m.toUpperCase();
  });
}

export function robotsAllows(text: string, path: string, agent = 'DitharBot'): boolean {
  if (Buffer.byteLength(text) > 512_000 || path.length > 4096) return false;
  const groups: Group[] = [];
  let group: Group | undefined;
  let rulesStarted = false;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.split('#')[0].trim();
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (value.length > 4096) return false;
    if (name === 'user-agent') {
      if (!group || rulesStarted) { group = {agents: [], rules: []}; groups.push(group); rulesStarted = false; }
      group.agents.push(value.toLowerCase());
    } else if ((name === 'allow' || name === 'disallow') && group) {
      rulesStarted = true;
      if (value) group.rules.push({allow: name === 'allow', path: normalizePath(value)});
    }
  }
  const lowerAgent = agent.toLowerCase();
  const score = (g: Group) => Math.max(-1, ...g.agents.map((a) => a === '*' ? 0 : a && lowerAgent.includes(a) ? a.length : -1));
  const max = Math.max(-1, ...groups.map(score));
  if (max < 0) return true;
  const rules = groups.filter((g) => score(g) === max).flatMap((g) => g.rules);
  const normalized = normalizePath(path);
  let best = -1;
  let allowed = true;
  for (const rule of rules) {
    const end = rule.path.endsWith('$');
    const raw = end ? rule.path.slice(0, -1) : rule.path;
    // Literal substring matching avoids catastrophic backtracking on hostile robots rules.
    const pieces = raw.split('*');
    if (!normalized.startsWith(pieces[0])) continue;
    let position = pieces[0].length;
    let matched = true;
    for (let i = 1; i < pieces.length; i++) {
      if (end && i === pieces.length - 1) {
        const start = normalized.length - pieces[i].length;
        if (start < position || !normalized.endsWith(pieces[i])) matched = false;
        else position = normalized.length;
      } else {
        const next = normalized.indexOf(pieces[i], position);
        if (next < 0) { matched = false; break; }
        position = next + pieces[i].length;
      }
    }
    if (!matched || (end && pieces.length === 1 && position !== normalized.length)) continue;
    const specificity = Buffer.byteLength(raw.replaceAll('*', ''));
    if (specificity > best || (specificity === best && rule.allow)) { best = specificity; allowed = rule.allow; }
  }
  return allowed;
}

const diagnosticAccessReasons = [
  'timeout', 'request-cancelled', 'source-redirect-not-supported', 'source-headers-too-large',
  'response-too-large', 'source-invalid-response', 'unsupported-content-encoding',
  'blocked-address', 'blocked-url', 'invalid-url', 'bad-redirect', 'too-many-redirects',
] as const;

export type RobotsUnavailableReason = typeof diagnosticAccessReasons[number] |
  'http-status' | 'html-content-type' | 'html-body' | 'fetch-failed';
export type RobotsUnavailableDiagnostic = Readonly<{reason: RobotsUnavailableReason; httpStatus?: number}>;
type UnavailableObserver = (diagnostic: RobotsUnavailableDiagnostic) => void | PromiseLike<void>;

/** The existing acceptance checks, in their original order; no response content is returned. */
function responseUnavailableReason(response: HttpResult): RobotsUnavailableReason | undefined {
  if (response.status !== 200) return 'http-status';
  if (/text\/html/i.test(response.headers['content-type'] ?? '')) return 'html-content-type';
  if (/<(?:!doctype|html)\b/i.test(response.body)) return 'html-body';
  if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')
    return 'unsupported-content-encoding';
  return undefined;
}

function errorUnavailableReason(error: unknown): RobotsUnavailableReason {
  try {
    const code = error instanceof AccessError ? error.code : undefined;
    const reason = diagnosticAccessReasons.find(candidate => candidate === code);
    if (reason) return reason;
  } catch { /* diagnostic accessors cannot replace the existing policy failure */ }
  return 'fetch-failed';
}

export class RobotsPolicy {
  client: Pick<SafeHttpClient, 'get'>;
  #onUnavailable?: UnavailableObserver;
  cooldowns = new OriginRequestCooldown();
  cache = new Map<string, {expires: number; text: string | null; allow: boolean; reason?: 'robots-blocked' | 'robots-unavailable'}>();
  constructor(client: Pick<SafeHttpClient, 'get'>, {onUnavailable}: {onUnavailable?: UnavailableObserver} = {}) {
    this.client = client; this.#onUnavailable = onUnavailable;
  }
  /** Recheck learned waits at dispatch; this does not replace policy evaluation. */
  requireRetryAllowed(url: URL): void {
    if (this.cooldowns.waiting(url.origin))
      throw new AccessError('robots-unavailable', 'The store access policy could not be checked. Open the original page to check the details.');
  }
  async requireAllowed(url: URL, {signal}: {signal?: AbortSignal} = {}): Promise<void> {
    const requireActive = () => {
      if (signal?.aborted) throw new AccessError('request-cancelled', 'The inspection was cancelled.');
    };
    requireActive();
    this.requireRetryAllowed(url);
    let policy = this.cache.get(url.origin);
    if (!policy || policy.expires <= Date.now()) {
      let diagnostic: RobotsUnavailableDiagnostic | undefined;
      try {
        const response = await this.client.get(`${url.origin}/robots.txt`, {maxBytes: 512_000, timeoutMs: 5000,
          beforeDispatch: target => {requireActive(); this.requireRetryAllowed(target);}});
        const status = response.status;
        const responseReason = responseUnavailableReason(response);
        const text = responseReason === undefined ? response.body : null;
        // A missing robots file allows access. Auth walls, rate limits and temporary failures fail closed.
        const allow = status === 404 || status === 410 || text !== null;
        const now = Date.now();
        this.cooldowns.observe(url.origin, status, response.headers['retry-after'], now);
        // A redirected policy still governs the original merchant, but the
        // responding origin's wait also protects its other requesting merchants.
        if (status === 429 || status === 503)
          this.cooldowns.observe(new URL(response.url).origin, status, response.headers['retry-after'], now);
        // Keep received merchant wait floors, but cancelled work must not
        // install policy data that could affect a different healthy caller.
        requireActive();
        const retryAt = !allow && (status === 429 || status === 503)
          ? retryAfterDeadline(response.headers['retry-after'], now) : undefined;
        policy = {expires: allow ? now + 900_000 : Math.max(now + 60_000, retryAt ?? 0), text, allow,
          // A failed policy fetch cannot establish a page-level Disallow rule.
          ...(!allow ? {reason: 'robots-unavailable' as const} : {})};
        if (!allow && responseReason !== undefined && this.#onUnavailable) {
          diagnostic = {reason: responseReason,
            ...(Number.isInteger(status) && status >= 100 && status <= 599 ? {httpStatus: status} : {})};
        }
      } catch (error) {
        requireActive();
        if (error instanceof AccessError && error.code === 'social-link-only') throw error;
        policy = {expires: Date.now() + 60_000, text: null, allow: false, reason: 'robots-unavailable'};
        if (this.#onUnavailable) diagnostic = {reason: errorUnavailableReason(error)};
      }
      if (this.cache.size >= 200) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(url.origin, policy);
      // Private, fresh-fetch observation only. Logging must not change policy or delay inspection.
      if (diagnostic && this.#onUnavailable) {
        try {void Promise.resolve(this.#onUnavailable(Object.freeze(diagnostic))).catch(() => {});}
        catch { /* optional observer failures never affect access decisions or cached policy */ }
      }
    }
    // Another in-flight policy may have established a wait while this one read.
    requireActive();
    this.requireRetryAllowed(url);
    if (!policy.allow && policy.reason === 'robots-unavailable')
      throw new AccessError('robots-unavailable', 'The store access policy could not be checked. Open the original page to check the details.');
    if (!policy.allow || (policy.text !== null && !robotsAllows(policy.text, url.pathname + url.search)))
      throw new AccessError('robots-blocked', 'This store does not allow automated inspection of this page. Open the original page to check it.');
  }
}
