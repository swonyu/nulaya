import {MAX_PUBLIC_RETRY_AFTER_SECONDS, retryAfterSeconds} from './provider-cooldown.ts';
import {ayaCatalogDetailTarget, projectAyaCatalogDetail} from './aya-catalog-detail.ts';
import type {AyaCatalogDetailProjection} from './aya-catalog-detail.ts';

import type {CatalogCoverage, CatalogMode} from '../../../packages/core/index.ts';
import {catalogBlockedRestriction} from './merchant-catalog-state.ts';
import type {CatalogGate, CatalogRestriction, CatalogRestrictionObservation, CatalogState} from './merchant-catalog-state.ts';
export type {CatalogCoverage, CatalogMode};
export type CatalogMerchantId = 'aya';
export type CatalogProduct = {title: string; url: string};
export type CatalogFailure =
  | {status: 'unavailable'; reason: 'rate-limited'; retryAfterSeconds?: number}
  | {status: 'unavailable'; reason: 'timeout' | 'invalid-response' | 'request-failed'; retryAfterSeconds?: never}
  | {status: 'not-attempted'; reason: 'deadline'};
export type CatalogOutcome = {status: 'ok'; products: CatalogProduct[]; observedAt: string} | CatalogFailure;
type CatalogDocumentOutcome = {status: 'ok'; products: unknown[]; observedAt: string} | CatalogFailure;
export type CatalogDetailOutcome = AyaCatalogDetailProjection | CatalogFailure;
export type CatalogLookup = Readonly<{model: string; signal?: AbortSignal; deadlineAt?: number}>;
export type CatalogInspection = Readonly<{url: string; signal?: AbortSignal; deadlineAt?: number}>;
export type MerchantCatalogAdapter = Readonly<{
  merchantId: CatalogMerchantId;
  lookup: (input: CatalogLookup) => Promise<CatalogOutcome>;
}>;
export type MerchantCatalogDetailAdapter = MerchantCatalogAdapter & Readonly<{
  inspect: (input: CatalogInspection) => Promise<CatalogDetailOutcome>;
}>;

const VERSION = '2026-08-25';
const MAX_BYTES = 262_144;
const TIMEOUT_MS = 6000;
const SETTLEMENT_TIMEOUT_MS = 2000;
const UNKNOWN_COOLDOWN_MS = 60_000;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function cancelBody(response: Response) {try {void response.body?.cancel().catch(() => {});} catch { /* no blocking cleanup */ }}

/** The public one-year display bound is not a limit on a merchant's real wait. */
function retryBoundary(raw: string | undefined, now: number): number | 'indefinite' | undefined {
  const publicWait = retryAfterSeconds(raw, now);
  if (publicWait === undefined) return undefined;
  if (Number.isFinite(publicWait)) return now + publicWait * 1000;
  const value = raw!.trim();
  let until: number;
  if (/^\d+$/.test(value)) until = now + Number(value) * 1000;
  else {
    const legacy = /^[A-Za-z]+, (\d{2})-([A-Za-z]{3})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(value);
    if (legacy) {
      const yearNow = new Date(now).getUTCFullYear();
      let year = Math.floor(yearNow / 100) * 100 + Number(legacy[3]);
      if (year > yearNow + 50) year -= 100;
      until = Date.parse(`${legacy[1]} ${legacy[2]} ${year} ${legacy[4]}:${legacy[5]}:${legacy[6]} GMT`);
    } else until = Date.parse(value);
  }
  return Number.isSafeInteger(until) && until >= now && until <= 8_640_000_000_000_000 ? until : 'indefinite';
}

function receivedRestriction(response: Response, now: number): CatalogRestrictionObservation | undefined {
  if (response.status === 401 || response.status === 403) return {kind: 'authentication-refused'};
  if (response.status !== 429 && response.status !== 503) return;
  const boundary = retryBoundary(response.headers.get('retry-after') ?? undefined, now);
  const advertised = boundary !== undefined;
  return {kind: advertised ? 'retry-after' : 'local-backoff', restriction: {
    until: boundary ?? now + UNKNOWN_COOLDOWN_MS, reason: response.status === 429 ? 'rate-limited' : 'request-failed', advertised}};
}

/** Consume late work as well as cancellation; no automatic retry or new dispatch. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error('Catalogue request cancelled.'));
    signal.addEventListener('abort', abort, {once: true});
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

async function readJSON(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) throw new Error('invalid-response');
  const length = response.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) throw new Error('invalid-response');
  if (!response.body) throw new Error('invalid-response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await abortable(reader.read(), signal);
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_BYTES) throw new Error('invalid-response');
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {bytes.set(chunk, offset); offset += chunk.byteLength;}
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
  } finally {
    try {void reader.cancel().catch(() => {});} catch { /* bounded cleanup */ }
  }
}

/** A catalog-only UCP client for a server-selected, already negotiated merchant.
 * No discovery, credentials, cookies, buyer signals, cart, checkout or retries.
 * URL acceptance is supplied by the merchant's fixed public-product policy.
 */
export function createMerchantCatalogAdapter(options: {
  merchantId: CatalogMerchantId; endpoint: string; profileURL: string;
  productURL: (input: string) => string | undefined; gate: CatalogGate;
  fetchImpl: typeof fetch; now?: () => number; defer?: (work: Promise<unknown>) => void;
}): MerchantCatalogDetailAdapter {
  const endpoint = new URL(options.endpoint), profile = new URL(options.profileURL);
  for (const url of [endpoint, profile]) {
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw new Error('Invalid merchant catalog configuration.');
  }
  if (options.merchantId !== 'aya') throw new Error('Unsupported merchant catalog configuration.');
  const now = options.now ?? Date.now;
  const {fetchImpl, productURL, gate, defer} = options;
  if (typeof fetchImpl !== 'function' || typeof productURL !== 'function' || !gate
    || typeof gate.begin !== 'function' || typeof gate.finish !== 'function' || typeof gate.restrict !== 'function')
    throw new Error('Invalid merchant catalog dependencies.');
  const retain = (work: Promise<unknown>) => {
    const bounded = abortable(work, AbortSignal.timeout(SETTLEMENT_TIMEOUT_MS)).catch(() => {});
    // Production supplies DurableObjectState.waitUntil. Only bounded completion
    // and settlement work is retained; this never starts another merchant request.
    try {defer?.(bounded);} catch { /* durable pending remains the fail-closed guard */ }
  };
  const failure = (reason: 'timeout' | 'invalid-response' | 'request-failed'): CatalogFailure => ({status: 'unavailable', reason});
  const restrictionOutcome = (restriction: CatalogRestriction): CatalogFailure => {
    if (restriction.reason !== 'rate-limited') return failure('request-failed');
    const remaining = restriction.until === 'indefinite' ? Infinity : Math.max(0, Math.ceil((restriction.until - now()) / 1000));
    return {status: 'unavailable', reason: 'rate-limited',
      ...(restriction.advertised && Number.isSafeInteger(remaining)
        && remaining >= 0 && remaining <= MAX_PUBLIC_RETRY_AFTER_SECONDS ? {retryAfterSeconds: remaining} : {})};
  };
  // Both operations share this exact admission/dispatch/settlement path. Detail
  // inspection never invokes the search runtime or provider ledger.
  const request = async (input: CatalogLookup): Promise<CatalogDocumentOutcome> => {
      // The service selects one genuine model token; this boundary also rejects
      // attempts to turn the adapter into a general query or arbitrary URL tool.
      if (typeof input.model !== 'string' || !/^[A-Z]{1,12}[0-9]{2,12}[A-Z]{0,4}$/.test(input.model)) return failure('request-failed');
      const remaining = input.deadlineAt === undefined ? TIMEOUT_MS : input.deadlineAt - now();
      if (!Number.isFinite(remaining) || remaining <= 0 || input.signal?.aborted) return {status: 'not-attempted', reason: 'deadline'};
      const signal = AbortSignal.any([...(input.signal ? [input.signal] : []), AbortSignal.timeout(Math.max(1, Math.min(TIMEOUT_MS, Math.floor(remaining))))]);
      const id = crypto.randomUUID();
      let fetchInvoked = false;
      const begunWork = gate.begin(id, now());
      const settleUndispatched = () => {
        const cleanup = begunWork.then(async begun => {
          // A rejected/unknown begin is not proof. Only confirmed success and
          // this request's still-zero dispatch count may clear its own marker.
          if (begun.allowed && !fetchInvoked) {
            const finish = gate.finish(id, now(), null);
            retain(finish); await abortable(finish, AbortSignal.timeout(SETTLEMENT_TIMEOUT_MS));
          }
        });
        retain(cleanup);
      };
      try {
        const begun = await abortable(begunWork, signal), blocked = catalogBlockedRestriction(begun.state);
        if (!begun.allowed) return begun.state.pending || begun.state.authenticationRefused || !blocked ? failure('request-failed') : restrictionOutcome(blocked);
        if (signal.aborted) {settleUndispatched(); return failure('timeout');}
      } catch {if (signal.aborted) settleUndispatched(); return failure(signal.aborted ? 'timeout' : 'request-failed');}
      let response: Response | undefined, pendingResponse: Promise<Response> | undefined;
      let knownObservation: CatalogRestrictionObservation | undefined, knownSettlement: Promise<CatalogState> | undefined;
      const settleKnown = (observation: CatalogRestrictionObservation) => {
        // Even if an operator already recovered an older pending request, a
        // newly observed header can only strengthen its merchant restriction.
        knownSettlement ??= abortable(gate.restrict(id, now(), observation), AbortSignal.timeout(SETTLEMENT_TIMEOUT_MS));
        retain(knownSettlement);
      };
      const outcome = await (async (): Promise<CatalogDocumentOutcome> => {try {
        fetchInvoked = true;
        const pending = fetchImpl(endpoint.href, {method: 'POST', redirect: 'error', cache: 'no-store', signal,
          headers: {'accept': 'application/json', 'content-type': 'application/json'},
          body: JSON.stringify({jsonrpc: '2.0', id, method: 'tools/call', params: {name: 'search_catalog', arguments: {
            meta: {'ucp-agent': {profile: profile.href}}, catalog: {query: input.model, pagination: {limit: 10}},
          }}})});
        // This is the original promise, never another request. Known late
        // restrictions are stored even when the caller already disconnected.
        const observed = pending.then(value => {
          if (!value.redirected && !(value.status >= 300 && value.status < 400) && (!value.url || value.url === endpoint.href)) {
            knownObservation = receivedRestriction(value, now());
            if (knownObservation) settleKnown(knownObservation);
          }
          if (signal.aborted) cancelBody(value);
          return value;
        });
        // Keep the original promise so a fresh bounded tail can be retained
        // when cancellation/unknown return occurs, even near the six-second limit.
        pendingResponse = observed;
        response = await abortable(observed, signal);
        if (response.redirected || response.status >= 300 && response.status < 400 || response.url && response.url !== endpoint.href)
          return failure('request-failed');
        if (response.status === 429 || response.status === 503) {
          return knownObservation && knownObservation.kind !== 'authentication-refused'
            ? restrictionOutcome(knownObservation.restriction) : failure('request-failed');
        }
        if (response.status === 401 || response.status === 403) {
          return failure('request-failed');
        }
        if (response.status !== 200) return failure('request-failed');
        let raw: unknown;
        try {raw = await readJSON(response, signal);} catch (error) {if (signal.aborted) throw error; return failure('invalid-response');}
        if (!object(raw) || raw.jsonrpc !== '2.0' || raw.id !== id || 'error' in raw || !object(raw.result)) return failure('invalid-response');
        if (raw.result.isError === true) return failure('request-failed');
        if (raw.result.isError !== undefined && raw.result.isError !== false) return failure('invalid-response');
        const data = raw.result.structuredContent;
        if (!object(data) || !object(data.ucp) || data.ucp.version !== VERSION || data.ucp.status !== 'success'
          || !object(data.ucp.capabilities) || !Array.isArray(data.ucp.capabilities['dev.ucp.shopping.catalog.search'])
          || !(data.ucp.capabilities['dev.ucp.shopping.catalog.search'] as unknown[]).some(item => object(item) && item.version === VERSION)
          || !Array.isArray(data.products) || data.products.length > 10) return failure('invalid-response');
        if (data.messages !== undefined && (!Array.isArray(data.messages) || data.messages.length > 0)) return failure('request-failed');
        return {status: 'ok', products: data.products, observedAt: new Date(now()).toISOString()};
      } catch {
        return failure(signal.aborted ? 'timeout' : 'request-failed');
      } finally {if (response) cancelBody(response);}})();
      if (knownSettlement) {
        let settled: CatalogState;
        try {settled = await knownSettlement;} catch {return failure('request-failed');}
        if (outcome.status === 'unavailable' && outcome.reason === 'rate-limited') {
          const effective = catalogBlockedRestriction(settled);
          // An initial retry hint must not understate a stronger durable floor.
          // Unknown pending/auth or an unadvertised operator pause has no
          // confirmed numeric merchant retry hint.
          if (settled.pending || settled.authenticationRefused || !effective || effective.reason !== 'rate-limited')
            return {status: 'unavailable', reason: 'rate-limited'};
          return restrictionOutcome(effective);
        }
        return outcome;
      }
      // No response means the remote outcome is unknown. Preserve the pending
      // marker for explicit operator recovery, including across a restart.
      if (!response || signal.aborted) {
        if (pendingResponse) retain(pendingResponse.then(() => undefined));
        return outcome;
      }
      try {await abortable(gate.finish(id, now(), null), signal);} catch {return failure('request-failed');}
      return outcome;
  };
  return Object.freeze({merchantId: options.merchantId,
    lookup: async (input: CatalogLookup): Promise<CatalogOutcome> => {
      const result = await request(input);
      if (result.status !== 'ok') return result;
      const products: CatalogProduct[] = [];
      for (const product of result.products) {
        if (!object(product) || typeof product.id !== 'string' || !product.id || product.id.length > 256
          || typeof product.title !== 'string' || !product.title || product.title.length > 2000)
          return failure('invalid-response');
        // Discovery remains title/link only. Detail is a separate projection of
        // the same admitted API contract, never a promotion of these rows.
        if (product.url === undefined) continue;
        if (typeof product.url !== 'string' || product.url.length > 2048) return failure('invalid-response');
        let url: string | undefined;
        try {url = productURL(product.url);} catch {continue;}
        if (url) products.push({title: product.title, url});
      }
      return {status: 'ok', products, observedAt: result.observedAt};
    },
    inspect: async (input: CatalogInspection): Promise<CatalogDetailOutcome> => {
      const target = ayaCatalogDetailTarget(input.url);
      if (!target) return {status: 'unavailable', reason: 'unsupported-target'};
      const result = await request({model: target.model, signal: input.signal, deadlineAt: input.deadlineAt});
      if (result.status !== 'ok') return result;
      return projectAyaCatalogDetail(result.products, target, result.observedAt);
    },
  });
}
