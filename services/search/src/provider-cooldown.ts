/** Safe public diagnostics; no upstream message or response body is retained. */
export const MAX_PUBLIC_RETRY_AFTER_SECONDS = 31_536_000;
export type ProviderCooldown = {allRequestsLimited: boolean; retryAfterSeconds?: number};

export class ProviderCooldownError extends Error {
  readonly code = 'provider-cooldown';
  readonly retryAt?: number;
  constructor(seconds?: number, now = Date.now()) {
    super('The search provider has temporarily limited requests.');
    this.name = 'ProviderCooldownError';
    if (seconds === Infinity || (Number.isSafeInteger(seconds) && seconds! > MAX_PUBLIC_RETRY_AFTER_SECONDS)) this.retryAt = Infinity;
    else if (Number.isSafeInteger(seconds) && seconds! >= 0) this.retryAt = now + seconds! * 1000;
  }
  remaining(now = Date.now()): number | undefined {
    if (this.retryAt === undefined || !Number.isFinite(this.retryAt)) return undefined;
    const seconds = Math.max(0, Math.ceil((this.retryAt - now) / 1000));
    return Number.isSafeInteger(seconds) && seconds <= MAX_PUBLIC_RETRY_AFTER_SECONDS ? seconds : undefined;
  }
  waiting(now = Date.now()): boolean { return this.retryAt !== undefined && this.retryAt > now; }
}

/** RFC 9110: a non-negative decimal integer or one of the HTTP-date forms. */
function parsedRetryAfterSeconds(value: string | undefined, now: number): number | undefined {
  if (!value) return undefined;
  const raw = value.trim();
  let seconds: number;
  if (/^\d+$/.test(raw)) seconds = Number(raw);
  else {
    // HTTP-date has three specified forms. Reject normalized invalid calendar
    // dates instead of turning a malformed header into a promised wait.
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    let fields: string[] | null = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat), (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(raw);
    let year: number;
    if (fields) year = Number(fields[4]);
    else {
      fields = /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (\d{2})-([A-Z][a-z]{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(raw);
      if (fields) {
        const currentYear = new Date(now).getUTCFullYear();
        year = Math.floor(currentYear / 100) * 100 + Number(fields[4]);
        if (year > currentYear + 50) year -= 100;
      } else {
        const legacy = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) ([A-Z][a-z]{2}) ([ \d]\d) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/.exec(raw);
        if (!legacy) return undefined;
        fields = [legacy[0], legacy[1], legacy[3].trim(), legacy[2], legacy[7], legacy[4], legacy[5], legacy[6]];
        year = Number(fields[4]);
      }
    }
    const month = months.indexOf(fields[3]);
    const day = Number(fields[2]), hours = Number(fields[5]), minutes = Number(fields[6]), secs = Number(fields[7]);
    const date = new Date(0);
    date.setUTCFullYear(year, month, day);
    date.setUTCHours(hours, minutes, secs, 0);
    if (month < 0 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day ||
      date.getUTCHours() !== hours || date.getUTCMinutes() !== minutes || date.getUTCSeconds() !== secs ||
      days[date.getUTCDay()] !== fields[1].slice(0, 3)) return undefined;
    seconds = Math.max(0, Math.ceil((date.getTime() - now) / 1000));
  }
  return Number.isSafeInteger(seconds) ? seconds : Infinity;
}

/** The public diagnostic bound must not shorten a source's actual wait. */
export function retryAfterSeconds(value: string | undefined, now = Date.now()): number | undefined {
  const seconds = parsedRetryAfterSeconds(value, now);
  return seconds !== undefined && seconds > MAX_PUBLIC_RETRY_AFTER_SECONDS ? Infinity : seconds;
}

/** Absolute internal deadline; an unrepresentable valid wait stays closed. */
export function retryAfterDeadline(value: string | undefined, now = Date.now()): number | undefined {
  const seconds = parsedRetryAfterSeconds(value, now);
  if (seconds === undefined) return undefined;
  const until = now + seconds * 1000;
  return Number.isSafeInteger(until) && until <= 8_640_000_000_000_000 ? until : Infinity;
}

/** Ephemeral, bounded per-origin backoff. Restart persistence is not provided. */
export class OriginRequestCooldown {
  #deadlines = new Map<string, number>();
  #overflowUntil = 0;
  readonly maxOrigins: number;
  constructor(maxOrigins = 200) {
    if (!Number.isInteger(maxOrigins) || maxOrigins < 1 || maxOrigins > 500) throw new Error('Invalid origin cooldown bound.');
    this.maxOrigins = maxOrigins;
  }
  #prune(now: number) {
    for (const [origin, until] of this.#deadlines) if (until <= now) this.#deadlines.delete(origin);
    if (this.#overflowUntil <= now) this.#overflowUntil = 0;
  }
  observe(origin: string, status: number, retryAfter: string | undefined, now = Date.now()): void {
    if (status !== 429 && status !== 503) return;
    this.#prune(now);
    const until = Math.max(now + 60_000, retryAfterDeadline(retryAfter, now) ?? 0);
    const previous = this.#deadlines.get(origin);
    if (previous !== undefined || this.#deadlines.size < this.maxOrigins)
      this.#deadlines.set(origin, Math.max(previous ?? 0, until));
    // Never evict an active merchant wait to admit another origin. The rare
    // overflow conservatively pauses requests until its untracked wait expires.
    else this.#overflowUntil = Math.max(this.#overflowUntil, until);
  }
  waiting(origin: string, now = Date.now()): boolean {
    this.#prune(now);
    return Math.max(this.#deadlines.get(origin) ?? 0, this.#overflowUntil) > now;
  }
}

/** Recognize only a known typed code, never message text or arbitrary status. */
export function observedProviderCooldown(error: unknown): ProviderCooldownError | undefined {
  if (error instanceof ProviderCooldownError) return error;
  if (error === null || typeof error !== 'object' || !('code' in error) || error.code !== 'provider-cooldown') return undefined;
  const seconds = 'retryAfterSeconds' in error ? error.retryAfterSeconds : undefined;
  return new ProviderCooldownError(typeof seconds === 'number' ? seconds : undefined);
}

export function summarizeProviderCooldowns(reasons: unknown[], jobCount: number): ProviderCooldown | undefined {
  const limited = reasons.map(observedProviderCooldown).filter((item): item is ProviderCooldownError => !!item);
  if (!limited.length) return undefined;
  const waits = limited.map(item => item.remaining());
  // An unknown/unrepresentable restriction must not become a shorter promise.
  const retryAfterSeconds = waits.every((wait): wait is number => wait !== undefined) ? Math.max(...waits) : undefined;
  return {allRequestsLimited: limited.length === jobCount,
    ...(retryAfterSeconds === undefined ? {} : {retryAfterSeconds})};
}
