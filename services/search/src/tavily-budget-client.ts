import {publicURL} from './network.ts';
import {PROVIDER_BUDGET_PATH, isAttemptId, isOutcome, isBudgetDenialReason} from './provider-budget.ts';
import type {BudgetStatus, BudgetDenialReason, DurableBudgetDecision, ProviderOutcome} from './provider-budget.ts';
import type {TavilyBudget} from './tavily.ts';

const MAX_BYTES = 2048;
const STATES = new Set(['uninitialized', 'unavailable', 'ready', 'expired', 'exhausted', 'busy', 'cooldown',
  'auth-blocked', 'quota-blocked', 'usage-blocked', 'uncertainty']);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
class BudgetTransportError extends Error {
  constructor() {super('The durable provider budget is unavailable.'); this.name = 'BudgetTransportError';}
}
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {void work.catch(() => {}); return Promise.reject(new BudgetTransportError());}
  return new Promise((resolve, reject) => {
    const stop = () => {signal.removeEventListener('abort', stop); reject(new BudgetTransportError());};
    signal.addEventListener('abort', stop, {once: true});
    work.then(value => {signal.removeEventListener('abort', stop); resolve(value);}, () => {
      signal.removeEventListener('abort', stop); reject(new BudgetTransportError());
    });
  });
}
function cancel(response: Response) {try {void response.body?.cancel().catch(() => {});} catch { /* No raw error is retained. */ }}
async function bodyJSON(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = response.headers.get('content-length');
  if ((length && /^\d+$/.test(length) && Number(length) > MAX_BYTES)
      || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') || !response.body) {
    cancel(response); throw new BudgetTransportError();
  }
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0, done = false;
  try {
    while (true) {
      const part = await abortable(reader.read(), signal);
      if (part.done) {done = true; break;}
      bytes += part.value.byteLength; if (bytes > MAX_BYTES) throw new BudgetTransportError(); chunks.push(part.value);
    }
    const data = new Uint8Array(bytes); let offset = 0;
    for (const chunk of chunks) {data.set(chunk, offset); offset += chunk.byteLength;}
    try {return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(data));} catch {throw new BudgetTransportError();}
  } finally {
    if (!done) {try {void reader.cancel().catch(() => {});} catch { /* Bounded cleanup. */ }}
    try {reader.releaseLock();} catch { /* A pending read remains cancelled. */ }
  }
}

/** Actual private Worker/DO protocol. No provider results or caller-supplied URL are sent. */
export class TavilyBudgetClient {
  readonly configured: boolean;
  private readonly endpoint?: string;
  private readonly token: string;
  private readonly fetcher: typeof fetch;
  private readonly rpcTimeoutMs: number;
  private lastStatus: BudgetStatus | undefined;
  private statusPending?: Promise<BudgetStatus>;
  private verifiedLedger = false;
  private lastDecision: 'none' | 'granted' | 'denied' | 'unavailable' = 'none';
  private lastDenial?: BudgetDenialReason;
  constructor(options: {origin?: string; token?: string; fetchImpl?: typeof fetch; rpcTimeoutMs?: number} = {}) {
    this.token = options.token ?? ''; this.fetcher = options.fetchImpl ?? globalThis.fetch;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 1500;
    if (!Number.isInteger(this.rpcTimeoutMs) || this.rpcTimeoutMs < 1 || this.rpcTimeoutMs > 1500) throw new BudgetTransportError();
    if (options.origin) {
      try {
        // Validate the declared form before publicURL strips fragments.
        const declared = new URL(options.origin);
        if (declared.protocol === 'https:' && declared.pathname === '/' && !declared.search && !declared.hash && !declared.username && !declared.password) {
          const url = publicURL(declared.href);
          this.endpoint = new URL(PROVIDER_BUDGET_PATH, url.origin).href;
        }
      } catch { /* Invalid configured origin stays disabled, with no fallback. */ }
    }
    this.configured = !!this.endpoint && /^[0-9a-f]{64}$/.test(this.token);
  }
  private async post(payload: Record<string, unknown>, external?: AbortSignal): Promise<Record<string, unknown>> {
    if (!this.configured) throw new BudgetTransportError();
    const controller = new AbortController();
    const stop = () => controller.abort();
    if (external?.aborted) stop(); else external?.addEventListener('abort', stop, {once: true});
    const timer = setTimeout(stop, this.rpcTimeoutMs);
    try {
      if (controller.signal.aborted) throw new BudgetTransportError();
      const fetching = Promise.resolve(this.fetcher(this.endpoint!, {method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
        headers: {'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + this.token},
        body: JSON.stringify({v: 1, ...payload}), signal: controller.signal}));
      void fetching.then(response => {if (controller.signal.aborted) cancel(response);}, () => {});
      const response = await abortable(fetching, controller.signal);
      if (response.status !== 200 || response.redirected || (response.url && response.url !== this.endpoint)) {
        cancel(response); throw new BudgetTransportError();
      }
      const value = await bodyJSON(response, controller.signal);
      if (!object(value) || value.v !== 1) throw new BudgetTransportError();
      return value;
    } catch {
      controller.abort(); this.lastDecision = 'unavailable'; throw new BudgetTransportError();
    } finally {clearTimeout(timer); external?.removeEventListener('abort', stop);}
  }
  async status(): Promise<BudgetStatus> {
    // This coalesces only control-plane initialization checks, never search results.
    if (this.statusPending) return structuredClone(await this.statusPending);
    const pending = (async () => {
      const value = await this.post({op: 'status'});
      const status = value.status;
      if (!object(status) || !STATES.has(String(status.state))) throw new BudgetTransportError();
      const projected: BudgetStatus = {state: status.state as BudgetStatus['state']};
      for (const field of ['remaining', 'revision', 'pending', 'retryAfterSeconds'] as const) {
        if (status[field] === undefined) continue;
        if (typeof status[field] !== 'number' || !Number.isSafeInteger(status[field]) || status[field] < 0) throw new BudgetTransportError();
        projected[field] = status[field];
      }
      if ((projected.remaining ?? 0) > 1000 || (projected.pending ?? 0) > 8) throw new BudgetTransportError();
      const initialized = projected.state !== 'uninitialized' && projected.state !== 'unavailable';
      if (initialized && (projected.remaining === undefined || projected.pending === undefined
          || projected.revision === undefined || projected.revision < 1)) throw new BudgetTransportError();
      this.lastStatus = projected;
      this.verifiedLedger = initialized;
      this.lastDecision = 'none'; this.lastDenial = undefined; return projected;
    })();
    this.statusPending = pending;
    try {return structuredClone(await pending);} catch {this.lastDecision = 'unavailable'; throw new BudgetTransportError();}
    finally {if (this.statusPending === pending) this.statusPending = undefined;}
  }
  async reserve(input: {credits: 1; now: number; signal: AbortSignal}): Promise<DurableBudgetDecision> {
    if (input.credits !== 1 || input.signal.aborted) throw new BudgetTransportError();
    if (!this.verifiedLedger) await this.status();
    if (!this.verifiedLedger) throw new BudgetTransportError();
    const attemptId = crypto.randomUUID();
    const value = await this.post({op: 'reserve', attemptId, credits: 1}, input.signal);
    if (value.allowed === false) {
      if ((value.reason !== undefined && !isBudgetDenialReason(value.reason)) ||
          (value.retryAfterSeconds !== undefined && (typeof value.retryAfterSeconds !== 'number'
          || !Number.isSafeInteger(value.retryAfterSeconds) || value.retryAfterSeconds < 1))) {
        this.lastDecision = 'unavailable'; throw new BudgetTransportError();
      }
      this.lastDecision = 'denied'; this.lastDenial = value.reason as BudgetDenialReason | undefined;
      return {allowed: false, ...(this.lastDenial ? {reason: this.lastDenial} : {}),
        ...(typeof value.retryAfterSeconds === 'number' ? {retryAfterSeconds: value.retryAfterSeconds} : {})};
    }
    if (value.allowed !== true || value.attemptId !== attemptId || !isAttemptId(value.attemptId)
        || typeof value.leaseExpiresAt !== 'number' || !Number.isSafeInteger(value.leaseExpiresAt)
        || value.leaseExpiresAt <= Date.now() || value.leaseExpiresAt > Date.now() + 60_000) throw new BudgetTransportError();
    this.lastDecision = 'granted'; this.lastDenial = undefined; return {allowed: true, attemptId, leaseExpiresAt: value.leaseExpiresAt};
  }
  async settle(input: {attemptId: string; outcome: ProviderOutcome; signal: AbortSignal}): Promise<void> {
    if (!isAttemptId(input.attemptId) || !isOutcome(input.outcome)) throw new BudgetTransportError();
    const value = await this.post({op: 'settle', attemptId: input.attemptId, outcome: input.outcome}, input.signal);
    if (value.settled !== true) throw new BudgetTransportError();
  }
  budget(): TavilyBudget | undefined {
    if (!this.configured) return undefined;
    return {kind: 'durable-account-gate', reserve: input => this.reserve(input), settle: input => this.settle(input)};
  }
  state() {
    return {configured: this.configured, ledgerVerified: this.verifiedLedger,
      status: !this.configured ? 'unconfigured' : this.lastDecision === 'unavailable' ? 'unavailable'
        : this.lastDecision === 'denied' ? this.lastDenial && this.lastDenial !== 'already-reserved' ? this.lastDenial : 'denied'
        : this.lastStatus?.state ?? 'not-checked'};
  }
}
