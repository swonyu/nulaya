/** Optional adapter. No environment reads, signup, provider/reservation retries, logging or fallback. */
import type {ProviderJobContext, ProviderPolicy} from './search.ts';
import {hasExplicitProviderError} from './provider-envelope.ts';
import {isAttemptId, isBudgetDenialReason} from './provider-budget.ts';
import type {DurableBudgetDecision, ProviderOutcome} from './provider-budget.ts';
export type {ProviderJobContext} from './search.ts';
export const TAVILY_BASE_URL = 'https://api.tavily.com';
export const TAVILY_ENDPOINT = TAVILY_BASE_URL + '/search';
export const TAVILY_TIMEOUT_MS = 9_000;
export const TAVILY_SETTLEMENT_TIMEOUT_MS = 500;
export const TAVILY_JOB_TIMEOUT_MS = 10_500;
export const TAVILY_MAX_RESPONSE_BYTES = 2_000_000;
export const TAVILY_POLICY: ProviderPolicy = Object.freeze({reuseQueries: false, shareSearches: false, maxPage: 1, requestTimeoutMs: TAVILY_JOB_TIMEOUT_MS});
export type BudgetDecision = {allowed: true} | {allowed: false; retryAfterSeconds?: number};
export type TavilyBudget =
  | {kind: 'provider-free-hard-cap'; freePlan: true; paygoDisabled: true; verificationReceipt: string}
  | {kind: 'atomic-allowance'; durability: 'durable'; verificationReceipt: string;
      reserve: (input: {credits: 1; now: number; signal: AbortSignal}) => Promise<BudgetDecision>}
  | {kind: 'durable-account-gate';
      reserve: (input: {credits: 1; now: number; signal: AbortSignal}) => Promise<DurableBudgetDecision>;
      settle: (input: {attemptId: string; outcome: ProviderOutcome; signal: AbortSignal}) => Promise<void>}
  | {kind: 'keyless-test-only'; maximumRequests: number};

type Clock = {now: () => number; setTimer: (callback: () => void, milliseconds: number) => unknown; clearTimer: (handle: unknown) => void};
type Options = {
  apiKey?: string; budget?: TavilyBudget; mode?: 'production' | 'keyless-test'; allowKeylessTest?: boolean;
  fetchImpl?: typeof fetch; clock?: Clock;
};
type Code = 'provider-unconfigured' | 'provider-invalid-request' | 'provider-auth-blocked' | 'provider-quota-blocked'
  | 'provider-budget-unavailable' | 'provider-budget-exhausted' | 'provider-budget-busy' | 'provider-budget-denied' | 'provider-cooldown' | 'provider-http-error'
  | 'provider-invalid-data' | 'provider-response-too-large' | 'provider-timeout' | 'provider-aborted'
  | 'provider-unexpected-credit-usage';

export class TavilyProviderError extends Error {
  readonly code: Code;
  readonly retryAfterSeconds?: number;
  constructor(code: Code, retryAfterSeconds?: number) {
    super('The search provider could not complete this request.');
    this.name = 'TavilyProviderError'; this.code = code;
    if (Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds! > 0) this.retryAfterSeconds = retryAfterSeconds;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function validReceipt(value: unknown): value is string { return typeof value === 'string' && value.trim().length > 0 && value.length <= 2048; }
function productionBudget(value: TavilyBudget | undefined) {
  if (record(value) && value.kind === 'durable-account-gate') return typeof value.reserve === 'function' && typeof value.settle === 'function';
  if (!record(value) || !('verificationReceipt' in value) || !validReceipt(value.verificationReceipt)) return false;
  return value.kind === 'provider-free-hard-cap' ? value.freePlan === true && value.paygoDisabled === true
    : value.kind === 'atomic-allowance' && value.durability === 'durable' && typeof value.reserve === 'function';
}
function snapshotBudget(value: TavilyBudget | undefined): Readonly<TavilyBudget> | undefined {
  if (!record(value)) return undefined;
  if (value.kind === 'provider-free-hard-cap') return Object.freeze({kind: value.kind, freePlan: value.freePlan,
    paygoDisabled: value.paygoDisabled, verificationReceipt: value.verificationReceipt});
  if (value.kind === 'atomic-allowance') return Object.freeze({kind: value.kind, durability: value.durability,
    verificationReceipt: value.verificationReceipt, reserve: typeof value.reserve === 'function' ? value.reserve.bind(value) : value.reserve});
  if (value.kind === 'durable-account-gate') return Object.freeze({kind: value.kind,
    reserve: typeof value.reserve === 'function' ? value.reserve.bind(value) : value.reserve,
    settle: typeof value.settle === 'function' ? value.settle.bind(value) : value.settle});
  if (value.kind === 'keyless-test-only') return Object.freeze({kind: value.kind, maximumRequests: value.maximumRequests});
  return undefined;
}

function requestBody(url: URL, context: ProviderJobContext | undefined) {
  if (!context || !['web', 'instagram', 'x'].includes(context.source) || !['ar', 'en'].includes(context.language) || context.page !== 1
      || context.exactModelMatch !== undefined && typeof context.exactModelMatch !== 'boolean')
    throw new TavilyProviderError('provider-invalid-request');
  if (!(url instanceof URL) || url.origin !== TAVILY_BASE_URL || url.pathname !== '/search' || url.username || url.password || url.hash)
    throw new TavilyProviderError('provider-invalid-request');
  const allowed = new Set(['q', 'language', 'pageno', 'format', 'categories', 'safesearch']);
  for (const key of url.searchParams.keys()) if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1)
    throw new TavilyProviderError('provider-invalid-request');
  const query = url.searchParams.get('q');
  if (!query || query.length < 2 || query.length > 1024 || /[^\x20-\x7e\x80-\u{10ffff}]/u.test(query)
      || url.searchParams.get('language') !== context.language || url.searchParams.get('pageno') !== '1'
      || url.searchParams.get('format') !== 'json' || url.searchParams.get('categories') !== 'general'
      || url.searchParams.get('safesearch') !== '1') throw new TavilyProviderError('provider-invalid-request');
  const body: Record<string, unknown> = {
    query, search_depth: 'basic', auto_parameters: false, max_results: 20, chunks_per_source: 1,
    country: 'saudi arabia', language: context.language, filter_by_language: false, topic: 'general',
    include_answer: false, include_raw_content: false, include_images: false, include_image_descriptions: false,
    include_favicon: false, include_usage: true, safe_search: true,
    // The service opts in only for explicit model tokens. Ordinary quoted
    // descriptions retain their previous semantics and the same basic cost.
    ...(context.exactModelMatch === true ? {exact_match: true} : {}),
  };
  if (context.source === 'web') body.exclude_domains = ['instagram.com', 'x.com', 'twitter.com'];
  else {
    body.include_domains = context.source === 'instagram' ? ['instagram.com'] : ['x.com', 'twitter.com'];
    body.include_domains_mode = 'restrict';
  }
  return body;
}

function aborted(signal: AbortSignal) {
  return signal.reason instanceof TavilyProviderError ? signal.reason : new TavilyProviderError('provider-aborted');
}
function withAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    // The producer may synchronously abort before returning a rejected promise.
    // Observe that rejection even though the caller now receives only the abort.
    void work.catch(() => {});
    return Promise.reject(aborted(signal));
  }
  return new Promise((resolve, reject) => {
    const stop = () => { signal.removeEventListener('abort', stop); reject(aborted(signal)); };
    signal.addEventListener('abort', stop, {once: true});
    work.then(value => { signal.removeEventListener('abort', stop); resolve(value); }, error => {
      signal.removeEventListener('abort', stop); reject(error);
    });
  });
}
function cancelBody(response: Response) {
  try { void response.body?.cancel().catch(() => {}); } catch { /* No upstream content is exposed. */ }
}
async function readJSON(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = response.headers.get('content-length');
  if (length && /^\d+$/.test(length) && Number(length) > TAVILY_MAX_RESPONSE_BYTES) {
    cancelBody(response); throw new TavilyProviderError('provider-response-too-large');
  }
  if (!/^application\/(?:[a-z0-9.+-]*\+)?json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') || !response.body) {
    cancelBody(response); throw new TavilyProviderError('provider-invalid-data');
  }
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0; let complete = false;
  try {
    while (true) {
      const part = await withAbort(reader.read(), signal);
      if (part.done) { complete = true; break; }
      if (!(part.value instanceof Uint8Array)) throw new TavilyProviderError('provider-invalid-data');
      bytes += part.value.byteLength;
      if (bytes > TAVILY_MAX_RESPONSE_BYTES) throw new TavilyProviderError('provider-response-too-large');
      chunks.push(part.value);
    }
    const body = new Uint8Array(bytes); let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    try { return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(body)); }
    catch { throw new TavilyProviderError('provider-invalid-data'); }
  } finally {
    if (!complete) { try { void reader.cancel().catch(() => {}); } catch { /* Bounded cancellation. */ } }
    try { reader.releaseLock(); } catch { /* A failed/aborted read remains cancelled. */ }
  }
}

// Excessively long valid waits close the circuit until explicit reconfiguration;
// they are never shortened to a smaller automatic retry window.
function seconds(value: unknown): number | undefined {
  if (value === Infinity) return Infinity;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || !Number.isInteger(value)) return undefined;
  return value > 31_536_000 ? Infinity : Math.max(1, value);
}
function retryAfter(value: string | null, now: number) {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return trimmed.length > 128 || BigInt(trimmed) > 31_536_000n ? Infinity : seconds(Number(trimmed));
  if (value.length > 128) return undefined;
  if (!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value.trim())) return undefined;
  const date = Date.parse(value); return Number.isFinite(date) ? seconds(Math.max(0, Math.ceil((date - now) / 1000))) : undefined;
}

export function createTavilyProvider(options: Options = {}) {
  const mode = options.mode ?? 'production';
  if (mode !== 'production' && mode !== 'keyless-test') throw new TavilyProviderError('provider-unconfigured');
  const key = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  const keyValid = key.length >= 8 && key.length <= 1024 && /^[\x21-\x7e]+$/.test(key);
  const budget = snapshotBudget(options.budget);
  const configured = mode === 'production' && keyValid && productionBudget(budget);
  const keyless = mode === 'keyless-test' && options.allowKeylessTest === true && !key
    && budget?.kind === 'keyless-test-only' && Number.isInteger(budget.maximumRequests) && budget.maximumRequests > 0 && budget.maximumRequests <= 10;
  const usable = configured || keyless;
  const fetcher = options.fetchImpl ?? globalThis.fetch;
  const clock: Clock = options.clock ?? {now: Date.now, setTimer: (callback, ms) => setTimeout(callback, ms), clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)};
  let blocked: Code | undefined; let retryUntil = 0; let dispatched = 0;
  const remainingWait = () => Number.isFinite(retryUntil) ? Math.max(0, Math.ceil((retryUntil - clock.now()) / 1000)) : undefined;
  const ready = () => {
    if (!usable) throw new TavilyProviderError('provider-unconfigured');
    if (blocked) throw new TavilyProviderError(blocked);
    if (retryUntil > clock.now()) throw new TavilyProviderError('provider-cooldown', remainingWait());
  };
  const cooldown = (delay: number) => { retryUntil = Math.max(retryUntil, Number.isFinite(delay) ? clock.now() + delay * 1000 : Infinity); };

  const request = async (url: URL, context?: ProviderJobContext): Promise<unknown> => {
    const body = requestBody(url, context); ready();
    const controller = new AbortController();
    const external = context?.signal;
    const externalAbort = () => controller.abort(new TavilyProviderError('provider-aborted'));
    if (external?.aborted) externalAbort(); else external?.addEventListener('abort', externalAbort, {once: true});
    const timer = clock.setTimer(() => controller.abort(new TavilyProviderError('provider-timeout')), TAVILY_TIMEOUT_MS);
    let durableAttempt: string | undefined;
    let durableOutcome: ProviderOutcome = {kind: 'complete'};
    let didDispatch = false;
    let reply: unknown;
    let failure: TavilyProviderError | undefined;
    try {
      if (controller.signal.aborted) throw aborted(controller.signal);
      if (budget?.kind === 'atomic-allowance' || budget?.kind === 'durable-account-gate') {
        let grant: BudgetDecision | DurableBudgetDecision;
        try { grant = await withAbort(Promise.resolve(budget.reserve({credits: 1, now: clock.now(), signal: controller.signal})), controller.signal); }
        catch {
          if (controller.signal.aborted) throw aborted(controller.signal);
          throw new TavilyProviderError('provider-budget-unavailable');
        }
        if (!record(grant) || typeof grant.allowed !== 'boolean') throw new TavilyProviderError('provider-budget-unavailable');
        if (!grant.allowed) {
          const wait = seconds(grant.retryAfterSeconds);
          if (budget.kind === 'durable-account-gate' && 'reason' in grant && grant.reason !== undefined) {
            if (!isBudgetDenialReason(grant.reason)) throw new TavilyProviderError('provider-budget-unavailable');
            // Preserve the durable classification across restarts. A refusal is
            // never a grant, provider retry, settlement, refund or new allowance.
            if (blocked) throw new TavilyProviderError(blocked);
            const reason = grant.reason;
            const fault = reason === 'auth-blocked' ? 'provider-auth-blocked'
              : reason === 'quota-blocked' ? 'provider-quota-blocked'
              : reason === 'usage-blocked' ? 'provider-unexpected-credit-usage'
              : ['uncertainty', 'uninitialized', 'unavailable'].includes(reason) ? 'provider-budget-unavailable' : undefined;
            if (fault) {blocked ??= fault; throw new TavilyProviderError(blocked);}
            if (reason === 'cooldown') {
              // An absent/unrepresentable wait stays unknown, never a shorter promise.
              cooldown(wait ?? Infinity); throw new TavilyProviderError('provider-cooldown', remainingWait());
            }
            if (reason === 'busy') throw new TavilyProviderError('provider-budget-busy', wait);
            if (reason === 'already-reserved') throw new TavilyProviderError('provider-budget-denied');
            throw new TavilyProviderError('provider-budget-exhausted');
          }
          // Old private servers and generic atomic budgets have no trusted reason.
          if (wait !== undefined) cooldown(wait);
          throw new TavilyProviderError('provider-budget-exhausted', remainingWait());
        }
        if (budget.kind === 'durable-account-gate') {
          if (!('attemptId' in grant) || !isAttemptId(grant.attemptId) || !('leaseExpiresAt' in grant)
              || typeof grant.leaseExpiresAt !== 'number' || !Number.isSafeInteger(grant.leaseExpiresAt))
            throw new TavilyProviderError('provider-budget-unavailable');
          durableAttempt = grant.attemptId;
        }
      }
      if (keyless && budget?.kind === 'keyless-test-only' && dispatched >= budget.maximumRequests)
        throw new TavilyProviderError('provider-budget-exhausted');
      ready(); if (controller.signal.aborted) throw aborted(controller.signal);
      const headers: Record<string, string> = {'content-type': 'application/json', accept: 'application/json'};
      if (configured) headers.authorization = 'Bearer ' + key;
      else headers['x-tavily-access-mode'] = 'keyless';
      dispatched++;
      didDispatch = true;
      // Ordinary transport failure retains its consumed credit and a bounded
      // cooldown. Only a lost/unsettled durable outcome creates uncertainty.
      durableOutcome = {kind: 'cooldown', retryAfterSeconds: 60};
      // Fixed destination and redirect:error prevent a server-side key reaching another host.
      const fetching = Promise.resolve(fetcher(TAVILY_ENDPOINT, {
        method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', credentials: 'omit', cache: 'no-store', signal: controller.signal,
      }));
      // A transport that resolves after abort must not leave its response stream open.
      void fetching.then(response => { if (controller.signal.aborted) cancelBody(response); }, () => {});
      const response = await withAbort(fetching, controller.signal);
      if (response.redirected || (response.url && response.url !== TAVILY_ENDPOINT)) {
        cancelBody(response); throw new TavilyProviderError('provider-http-error');
      }
      durableOutcome = {kind: 'complete'};
      if (response.status !== 200) {
        const headerWait = retryAfter(response.headers.get('retry-after'), clock.now());
        if (response.status === 401 || response.status === 403) {blocked = 'provider-auth-blocked'; durableOutcome = {kind: 'auth-blocked'};}
        if (response.status === 432 || response.status === 433) {blocked = 'provider-quota-blocked'; durableOutcome = {kind: 'quota-blocked'};}
        if (response.status === 429) {
          cooldown(headerWait ?? 60);
          durableOutcome = Number.isFinite(headerWait ?? 60) ? {kind: 'cooldown', retryAfterSeconds: headerWait ?? 60} : {kind: 'uncertainty'};
          if (keyless) {
            // Only explicit exploration mode reads the documented/observed numeric
            // cooldown field. No message, instructions or raw error body is retained.
            try {
              const error = await readJSON(response, controller.signal);
              if (record(error)) {
                const detail = record(error.error) ? error.error : record(error.detail) ? error.detail : error;
                const bodyWait = seconds(detail.retry_after_seconds);
                if (bodyWait !== undefined) cooldown(Math.max(headerWait ?? 0, bodyWait));
                else if (detail.error === 'daily_cap_reached' || detail.code === 'daily_cap_reached') cooldown(86_400);
              }
            } catch {
              if (controller.signal.aborted) throw aborted(controller.signal);
              // The already established cooldown remains; unreadable errors are not logged.
            }
          } else cancelBody(response);
          throw new TavilyProviderError('provider-cooldown', remainingWait());
        }
        cancelBody(response);
        if (headerWait !== undefined) {
          cooldown(headerWait);
          if (durableOutcome.kind === 'complete') durableOutcome = Number.isFinite(headerWait)
            ? {kind: 'cooldown', retryAfterSeconds: headerWait} : {kind: 'uncertainty'};
        }
        throw new TavilyProviderError(blocked ?? 'provider-http-error', remainingWait());
      }
      const raw = await readJSON(response, controller.signal);
      if (!record(raw) || !Array.isArray(raw.results) || raw.results.length > 20) throw new TavilyProviderError('provider-invalid-data');
      // A provider can report the same credit count as a number, an integer digit string, or a short decimal string.
      if (record(raw.usage) && Object.hasOwn(raw.usage, 'credits')) {
        const credits = raw.usage.credits;
        const parsed = typeof credits === 'number' ? credits
          : typeof credits === 'string' && /^[0-9]{1,15}(?:\.[0-9]{1,6})?$/.test(credits) ? Number(credits) : undefined;
        if (typeof parsed === 'number' && parsed > 1) {
          blocked = 'provider-unexpected-credit-usage'; durableOutcome = {kind: 'usage-blocked'}; throw new TavilyProviderError(blocked);
        }
      }
      if (hasExplicitProviderError(raw)) throw new TavilyProviderError('provider-invalid-data');
      const results = raw.results.map((item: unknown) => {
        if (!record(item) || typeof item.url !== 'string' || !item.url || typeof item.title !== 'string' || !item.title
            || (item.content != null && typeof item.content !== 'string')) throw new TavilyProviderError('provider-invalid-data');
        // SearchService still owns public-URL validation and actual destination-source filtering.
        return {url: item.url, title: item.title, content: item.content ?? '', engine: 'tavily'};
      });
      reply = {results};
    } catch (error) {
      const safe = controller.signal.aborted ? aborted(controller.signal)
        : error instanceof TavilyProviderError ? error : new TavilyProviderError('provider-http-error');
      if (!controller.signal.aborted) controller.abort(safe);
      // The reserve already consumed the credit. A sibling can block this attempt
      // before fetch, and that unused grant must not be recorded as a completed search.
      if (!didDispatch && durableAttempt && durableOutcome.kind === 'complete') {
        const wait = safe.retryAfterSeconds;
        const bounded = typeof wait === 'number' && Number.isSafeInteger(wait) && wait >= 1 && wait <= 31_536_000 ? wait : 60;
        durableOutcome = safe.code === 'provider-auth-blocked' ? {kind: 'auth-blocked'}
          : safe.code === 'provider-quota-blocked' ? {kind: 'quota-blocked'}
          : safe.code === 'provider-unexpected-credit-usage' ? {kind: 'usage-blocked'}
          : safe.code === 'provider-budget-unavailable' ? {kind: 'uncertainty'}
          : {kind: 'cooldown', retryAfterSeconds: bounded};
      } else if (didDispatch && durableOutcome.kind === 'complete' && ['provider-http-error', 'provider-invalid-data',
        'provider-response-too-large', 'provider-timeout', 'provider-aborted'].includes(safe.code)) durableOutcome = {kind: 'cooldown', retryAfterSeconds: 60};
      failure = safe;
    } finally {
      clock.clearTimer(timer); external?.removeEventListener('abort', externalAbort);
    }
    // Settlement failure takes precedence over either provider outcome.
    if (durableAttempt && budget?.kind === 'durable-account-gate') {
      // A committed settlement can lose its acknowledgement. One idempotent
      // replay of this exact ID/outcome avoids a needless permanent outage.
      // Provider/reservation work is never replayed and no credit is refunded.
      const outcome = structuredClone(durableOutcome); let acknowledged = false;
      for (let attempt = 0; attempt < 2 && !acknowledged; attempt++) {
        const settlement = new AbortController();
        const cleanupTimer = clock.setTimer(() => settlement.abort(new TavilyProviderError('provider-budget-unavailable')), TAVILY_SETTLEMENT_TIMEOUT_MS);
        try {
          await withAbort(Promise.resolve(budget.settle({attemptId: durableAttempt, outcome: structuredClone(outcome), signal: settlement.signal})), settlement.signal);
          acknowledged = true;
        } catch { /* The next iteration is only the single same-settlement replay. */ }
        finally { clock.clearTimer(cleanupTimer); }
      }
      if (!acknowledged) {
        // Never replace or clear another concurrent attempt's stronger latch.
        blocked ??= 'provider-budget-unavailable';
        throw new TavilyProviderError('provider-budget-unavailable');
      }
    }
    if (failure) throw failure;
    return reply;
  };
  return Object.freeze({
    configured, baseUrl: configured ? TAVILY_BASE_URL : undefined, policy: TAVILY_POLICY, request,
    state: () => ({provider: 'tavily' as const, configured, mode, usableForExplicitTest: keyless, dispatched,
      status: !usable ? 'unconfigured' : blocked ?? (retryUntil > clock.now() ? 'provider-cooldown' : 'configured-not-probed'),
      retryAfterSeconds: remainingWait(), requiresManualReset: retryUntil === Infinity || blocked !== undefined}),
  });
}
