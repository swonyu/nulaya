import {createHash} from 'node:crypto';

export const CATALOG_STATE_KEY = 'nulaya-merchant-catalog-aya-v1';
export type CatalogRestriction = Readonly<{until: number | 'indefinite'; reason: 'rate-limited' | 'request-failed'; advertised: boolean}>;
export type CatalogRestrictionObservation = {kind: 'authentication-refused'}
  | {kind: 'retry-after' | 'local-backoff'; restriction: CatalogRestriction};
type Pending = {id: string; startedAt: number};
export type CatalogState = {v: 1; merchantId: 'aya'; revision: number; lastObservedAt: number;
  pending: Pending | null; restriction: CatalogRestriction | null; backoff: CatalogRestriction | null;
  authenticationRefused: boolean; lastRecovery: CatalogRecoveryReceipt | null};
export type CatalogRecovery = {recoveryId: string; expectedRevision: number; expectedPendingId: string | null; expectedStateSha256: string;
  evidenceSha256: string; acknowledgement: 'unknown-outcome-reviewed' | 'authentication-refusal-reviewed' | 'retry-boundary-reviewed'; retryNotBefore: number | 'indefinite'};
export type CatalogRecoveryReceipt = {recoveryId: string; requestSha256: string; evidenceSha256: string;
  fromRevision: number; toRevision: number; pendingId: string | null; retryNotBefore: number | 'indefinite'; observedAt: number;
  disposition: 'pending-recovered' | 'authentication-refusal-reviewed' | 'retry-boundary-reviewed'};
type Transaction = {get: (key: string) => Promise<unknown>; put: (key: string, value: unknown) => Promise<unknown>};
export type CatalogStorage = {transaction: <T>(work: (transaction: Transaction) => Promise<T>) => Promise<T>};
export type CatalogBegin = {allowed: true; state: CatalogState} | {allowed: false; state: CatalogState};
export type CatalogGate = {
  begin: (id: string, now: number) => Promise<CatalogBegin>;
  finish: (id: string, now: number, restriction: CatalogRestriction | null) => Promise<CatalogState>;
  restrict: (id: string, now: number, observation: CatalogRestrictionObservation) => Promise<CatalogState>;
};
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const safeTime = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const requestId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const sha256 = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const recoveryId = (value: unknown, revision: number) => typeof value === 'string' && value.startsWith(`cr_${revision}_`)
  && requestId(value.slice(`cr_${revision}_`.length));
export class CatalogStateError extends Error {
  readonly code: 'invalid-input' | 'state-unavailable' | 'state-conflict';
  constructor(code: 'invalid-input' | 'state-unavailable' | 'state-conflict') {super('Merchant catalog control state is unavailable.'); this.code = code;}
}
export function validCatalogRestriction(value: unknown): value is CatalogRestriction {
  return isRecord(value) && exact(value, ['until', 'reason', 'advertised']) && (value.until === 'indefinite' || safeTime(value.until))
    && (value.reason === 'rate-limited' || value.reason === 'request-failed') && typeof value.advertised === 'boolean';
}
function readState(value: unknown): CatalogState {
  if (value === undefined) return {v: 1, merchantId: 'aya', revision: 0, lastObservedAt: 0,
    pending: null, restriction: null, backoff: null, authenticationRefused: false, lastRecovery: null};
  if (!isRecord(value) || !exact(value, ['v', 'merchantId', 'revision', 'lastObservedAt', 'pending', 'restriction', 'backoff', 'authenticationRefused', 'lastRecovery'])
    || value.v !== 1 || value.merchantId !== 'aya' || !Number.isSafeInteger(value.revision) || (value.revision as number) < 1
    || !safeTime(value.lastObservedAt) || typeof value.authenticationRefused !== 'boolean'
    || value.restriction !== null && (!validCatalogRestriction(value.restriction) || !value.restriction.advertised)
    || value.backoff !== null && (!validCatalogRestriction(value.backoff) || value.backoff.advertised)
    || value.pending !== null && (!isRecord(value.pending) || !exact(value.pending, ['id', 'startedAt'])
      || !requestId(value.pending.id) || !safeTime(value.pending.startedAt) || value.pending.startedAt > value.lastObservedAt)
    || value.lastRecovery !== null && (!validRecoveryReceipt(value.lastRecovery)
      || value.lastRecovery.toRevision > (value.revision as number) || value.lastRecovery.observedAt > value.lastObservedAt))
    throw new CatalogStateError('state-unavailable');
  return structuredClone(value) as CatalogState;
}
function validRecoveryReceipt(value: unknown): value is CatalogRecoveryReceipt {
  return isRecord(value) && exact(value, ['recoveryId', 'requestSha256', 'evidenceSha256', 'fromRevision', 'toRevision', 'pendingId', 'retryNotBefore', 'observedAt', 'disposition'])
    && Number.isSafeInteger(value.fromRevision) && (value.fromRevision as number) > 0
    && value.toRevision === (value.fromRevision as number) + 1 && recoveryId(value.recoveryId, value.fromRevision as number)
    && sha256(value.requestSha256) && sha256(value.evidenceSha256) && (value.pendingId === null || requestId(value.pendingId))
    && ['pending-recovered', 'authentication-refusal-reviewed', 'retry-boundary-reviewed'].includes(value.disposition as string)
    && (value.retryNotBefore === 'indefinite' || safeTime(value.retryNotBefore)) && safeTime(value.observedAt);
}
function nextRevision(state: CatalogState) {
  if (!Number.isSafeInteger(state.revision + 1)) throw new CatalogStateError('state-unavailable');
  return state.revision + 1;
}
export function laterCatalogRestriction(left: CatalogRestriction | null, right: CatalogRestriction | null): CatalogRestriction | null {
  if (!left) return right;
  if (!right) return left;
  if (left.until === 'indefinite') return left;
  if (right.until === 'indefinite' || right.until > left.until) return right;
  return left;
}
/** Preserve a newly received wait if wall time moved behind durable time.
 * Existing stored floors are never rebased by an unrelated write. */
function observedRestriction(restriction: CatalogRestriction | null, now: number, observed: number): CatalogRestriction | null {
  if (!restriction || restriction.until === 'indefinite' || restriction.until <= now || observed === now) return restriction;
  const until = observed + (restriction.until - now);
  return {...restriction, until: safeTime(until) ? until : 'indefinite'};
}
export function catalogBlockedRestriction(state: CatalogState): CatalogRestriction | null {
  return laterCatalogRestriction(state.restriction, state.backoff);
}
export function catalogStateHash(state: CatalogState): string {return createHash('sha256').update(JSON.stringify(state)).digest('hex');}

/** One bounded record in the existing DO. No provider ledger key is touched.
 * A durable pending marker precedes I/O. An unknown outcome never silently
 * erases a possible merchant restriction, even after process replacement.
 */
export class MerchantCatalogState implements CatalogGate {
  private readonly storage: CatalogStorage;
  constructor(storage: CatalogStorage) {this.storage = storage;}
  async status(): Promise<{state: CatalogState; stateSha256: string}> {
    return this.storage.transaction(async tx => {
      const state = readState(await tx.get(CATALOG_STATE_KEY));
      return {state, stateSha256: catalogStateHash(state)};
    });
  }
  async begin(id: string, now: number): Promise<CatalogBegin> {
    if (!requestId(id) || !safeTime(now)) throw new CatalogStateError('invalid-input');
    return this.storage.transaction(async tx => {
      const state = readState(await tx.get(CATALOG_STATE_KEY));
      const observed = Math.max(state.lastObservedAt, now);
      const restriction = catalogBlockedRestriction(state);
      if (state.pending || state.authenticationRefused || restriction && (restriction.until === 'indefinite' || restriction.until > observed))
        return {allowed: false, state};
      const next: CatalogState = {...state, revision: nextRevision(state), lastObservedAt: observed, pending: {id, startedAt: observed}};
      await tx.put(CATALOG_STATE_KEY, next);
      return {allowed: true, state: next};
    });
  }
  async finish(id: string, now: number, restriction: CatalogRestriction | null): Promise<CatalogState> {
    if (!requestId(id) || !safeTime(now) || restriction !== null && !validCatalogRestriction(restriction))
      throw new CatalogStateError('invalid-input');
    return this.storage.transaction(async tx => {
      const state = readState(await tx.get(CATALOG_STATE_KEY));
      if (state.pending?.id !== id) throw new CatalogStateError('state-conflict');
      const observed = Math.max(state.lastObservedAt, now), received = observedRestriction(restriction, now, observed);
      const next: CatalogState = {...state, revision: nextRevision(state), lastObservedAt: observed,
        pending: null,
        restriction: laterCatalogRestriction(state.restriction, received?.advertised ? received : null),
        backoff: laterCatalogRestriction(state.backoff, received && !received.advertised ? received : null)};
      await tx.put(CATALOG_STATE_KEY, next);
      return next;
    });
  }
  async restrict(id: string, now: number, observation: CatalogRestrictionObservation): Promise<CatalogState> {
    if (!requestId(id) || !safeTime(now) || !isRecord(observation)
      || !(observation.kind === 'authentication-refused' && exact(observation, ['kind'])
        || (observation.kind === 'retry-after' || observation.kind === 'local-backoff') && exact(observation, ['kind', 'restriction'])
          && validCatalogRestriction(observation.restriction) && observation.restriction.advertised === (observation.kind === 'retry-after')))
      throw new CatalogStateError('invalid-input');
    return this.storage.transaction(async tx => {
      const state = readState(await tx.get(CATALOG_STATE_KEY));
      const observed = Math.max(state.lastObservedAt, now);
      const received = observation.kind === 'authentication-refused' ? null : observedRestriction(observation.restriction, now, observed);
      const next: CatalogState = {...state, revision: nextRevision(state), lastObservedAt: observed,
        // A late result from an older request cannot erase a newer pending request.
        pending: state.pending?.id === id ? null : state.pending,
        authenticationRefused: state.authenticationRefused || observation.kind === 'authentication-refused',
        restriction: laterCatalogRestriction(state.restriction, observation.kind === 'retry-after' ? received : null),
        backoff: laterCatalogRestriction(state.backoff, observation.kind === 'local-backoff' ? received : null)};
      await tx.put(CATALOG_STATE_KEY, next);
      return next;
    });
  }
  async recover(input: CatalogRecovery, now: number): Promise<CatalogRecoveryReceipt> {
    if (!isRecord(input) || !exact(input, ['recoveryId', 'expectedRevision', 'expectedPendingId', 'expectedStateSha256', 'evidenceSha256', 'acknowledgement', 'retryNotBefore'])
      || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1 || !recoveryId(input.recoveryId, input.expectedRevision)
      || input.expectedPendingId !== null && !requestId(input.expectedPendingId) || !sha256(input.expectedStateSha256) || !sha256(input.evidenceSha256)
      || !['unknown-outcome-reviewed', 'authentication-refusal-reviewed', 'retry-boundary-reviewed'].includes(input.acknowledgement)
      || input.retryNotBefore !== 'indefinite' && !safeTime(input.retryNotBefore) || !safeTime(now))
      throw new CatalogStateError('invalid-input');
    const requestSha256 = createHash('sha256').update(JSON.stringify({recoveryId: input.recoveryId, expectedRevision: input.expectedRevision,
      expectedPendingId: input.expectedPendingId, expectedStateSha256: input.expectedStateSha256, evidenceSha256: input.evidenceSha256,
      acknowledgement: input.acknowledgement, retryNotBefore: input.retryNotBefore})).digest('hex');
    return this.storage.transaction(async tx => {
      const state = readState(await tx.get(CATALOG_STATE_KEY));
      if (state.lastRecovery?.recoveryId === input.recoveryId) {
        if (state.lastRecovery.requestSha256 !== requestSha256) throw new CatalogStateError('state-conflict');
        return state.lastRecovery;
      }
      if (state.revision !== input.expectedRevision || (state.pending?.id ?? null) !== input.expectedPendingId || catalogStateHash(state) !== input.expectedStateSha256)
        throw new CatalogStateError('state-conflict');
      const disposition = state.pending ? 'pending-recovered' : state.authenticationRefused ? 'authentication-refusal-reviewed' : 'retry-boundary-reviewed';
      const acknowledgement = state.pending ? 'unknown-outcome-reviewed' : disposition;
      if (input.acknowledgement !== acknowledgement || !state.pending && !state.authenticationRefused && !state.restriction && !state.backoff)
        throw new CatalogStateError('invalid-input');
      if (input.retryNotBefore !== 'indefinite' && input.retryNotBefore < (state.pending?.startedAt ?? state.lastObservedAt))
        throw new CatalogStateError('invalid-input');
      const observedAt = Math.max(state.lastObservedAt, now), toRevision = nextRevision(state);
      const receipt: CatalogRecoveryReceipt = {recoveryId: input.recoveryId, requestSha256, evidenceSha256: input.evidenceSha256,
        fromRevision: state.revision, toRevision, pendingId: input.expectedPendingId, retryNotBefore: input.retryNotBefore, observedAt, disposition};
      const next: CatalogState = {...state, revision: toRevision, lastObservedAt: observedAt, pending: null,
        // The merchant's actual Retry-After is a separate monotonic floor. An
        // auth review or an operator-selected pause can never replace it.
        authenticationRefused: disposition === 'authentication-refusal-reviewed' ? false : state.authenticationRefused,
        backoff: {until: input.retryNotBefore, reason: 'request-failed', advertised: false}, lastRecovery: receipt};
      await tx.put(CATALOG_STATE_KEY, next);
      return receipt;
    });
  }
}
