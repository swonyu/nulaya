/** One durable, explicitly allocated account budget. Container-local storage is not suitable. */
import {isAttemptId, isOutcome} from '../src/provider-budget.ts';
import type {BudgetStatus, DurableBudgetDecision, ProviderOutcome} from '../src/provider-budget.ts';

export interface LedgerTransaction {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}
export interface LedgerStorage {
  transaction<T>(work: (transaction: LedgerTransaction) => Promise<T>): Promise<T>;
}
export type LedgerInitialization = {
  allowanceId: string; creditLimit: number; expiresAt: number;
  freePlan: true; paygoDisabled: true; verificationReceipt: string;
};
export type Blocked = 'auth-blocked' | 'quota-blocked' | 'usage-blocked' | 'uncertainty';
export type LedgerReconciliation = {
  expectedRevision: number; verificationReceipt: string; closeAttemptIds: string[];
  expectedBlocked: Blocked[]; clearBlocked: Blocked[];
  expectedCooldownUntil: number; clearCooldown: boolean;
};
export type LedgerRenewal = {expectedRevision: number; initialization: LedgerInitialization};
export type LedgerAdditionalAllocation = {
  expectedAccount: string; expectedAllowanceId: string; expectedRevision: number; expectedCreditLimit: number;
  allocationId: string; additionalCredits: number; freePlan: true; paygoDisabled: true; verificationReceipt: string;
};
type AllocationOrigin = {
  version: 1; account: string; allowanceId: string; creditLimit: number;
  initializedAt: number; expiresAt: number; verificationReceipt: string;
};
type Addition = {
  version: 1; account: string; allowanceId: string; allocationId: string; previousAllocationId: string | null;
  previousCreditLimit: number; additionalCredits: number; creditLimit: number;
  previousRevision: number; revision: number; used: number; lifetimeUsed: number;
  expiresAt: number; allocatedAt: number; verificationReceipt: string;
};
type AdditionIndex = {version: 1; account: string; allowanceId: string; allocationId: string};
export type AllocationReceipt = {origin: AllocationOrigin; addition: Addition};

// Compact tuples retain every observed outcome class and operator closure without
// storing query/result data or exceeding one durable value's bounded size.
type Settled = [observedKinds: number, longestCooldownSeconds: number];
type State = {
  version: 1; account: string; allowanceId: string; creditLimit: number; expiresAt: number;
  initializedAt: number; accountInitializedAt: number; lastObservedAt: number; verificationReceipt: string;
  used: number; lifetimeUsed: number; revision: number; previousAllowanceId?: string;
  pending: Record<string, number>; settled: Record<string, Settled>; cooldownUntil: number;
  blocked: Blocked[]; windowExpired: boolean; recentReservations: number[]; lastReconciliationReceipt?: string;
};
const KEY = 'nulaya:tavily-account-ledger:v1';
const archiveKey = (allowanceId: string) => `${KEY}:allocation:${allowanceId}`;
const attemptKey = (attemptId: string) => `${KEY}:attempt:${attemptId}`;
const lateKey = (allowanceId: string, attemptId: string) => `${KEY}:late:${allowanceId}:${attemptId}`;
const originKey = (allowanceId: string) => `${KEY}:origin:${allowanceId}`;
const additionKey = (allocationId: string) => `${KEY}:addition:${allocationId}`;
const additionHeadKey = (allowanceId: string) => `${KEY}:addition-head:${allowanceId}`;
const additionProofKey = (verificationReceipt: string) => `${KEY}:addition-proof:${verificationReceipt}`;
type AttemptIndex = {version: 1; account: string; allowanceId: string};
const LEASE_MS = 30_000;
const MAX_PENDING = 8;
export const TAVILY_RESERVATIONS_PER_MINUTE = 60;
const RATE_WINDOW_MS = 60_000;
const MAX_CREDITS = 1000;
const MAX_COOLDOWN_SECONDS = 31_536_000;
const MAX_WINDOW_MS = 32 * 86_400_000;
const MAX_STATE_BYTES = 120_000;
const BLOCKS: readonly Blocked[] = ['auth-blocked', 'quota-blocked', 'usage-blocked', 'uncertainty'];
const BITS = {complete: 1, 'auth-blocked': 2, 'quota-blocked': 4, 'usage-blocked': 8, uncertainty: 16, reconciled: 32, cooldown: 64};
const STATE_KEYS = ['version', 'account', 'allowanceId', 'creditLimit', 'expiresAt', 'initializedAt', 'accountInitializedAt', 'lastObservedAt',
  'verificationReceipt', 'used', 'lifetimeUsed', 'revision', 'pending', 'settled', 'cooldownUntil', 'blocked', 'windowExpired', 'recentReservations'];
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value);
const receipt = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(value);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object'
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const exact = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).length === keys.length && keys.every(key => own(value, key));
const validBlocks = (value: unknown): value is Blocked[] => Array.isArray(value) && value.length <= BLOCKS.length
  && value.every(item => typeof item === 'string' && BLOCKS.includes(item as Blocked)) && new Set(value).size === value.length;

export class LedgerError extends Error {
  readonly code: 'invalid-input' | 'uninitialized' | 'unavailable' | 'already-initialized' | 'unknown-attempt' | 'revision-conflict' | 'period-conflict'
    | 'allocation-conflict' | 'unknown-allocation';
  constructor(code: LedgerError['code']) {
    super('The provider budget operation could not be completed.'); this.name = 'LedgerError'; this.code = code;
  }
}

function validSettled(record: unknown): record is Settled {
  return Array.isArray(record) && record.length === 2 && Object.keys(record).length === 2
    && integer(record[0]) && record[0] >= 1 && record[0] <= 127 && integer(record[1]) && record[1] <= MAX_COOLDOWN_SECONDS
    && Boolean(record[0] & BITS.cooldown) === (record[1] >= 1);
}
function validIndex(value: unknown, account: string): value is AttemptIndex {
  return object(value) && exact(value, ['version', 'account', 'allowanceId'])
    && value.version === 1 && value.account === account && identifier(value.allowanceId);
}
function additionalSnapshot(input: unknown): LedgerAdditionalAllocation {
  const keys = ['expectedAccount', 'expectedAllowanceId', 'expectedRevision', 'expectedCreditLimit', 'allocationId',
    'additionalCredits', 'freePlan', 'paygoDisabled', 'verificationReceipt'];
  if (!object(input) || !exact(input, keys) || Reflect.ownKeys(input).length !== keys.length
      || keys.some(key => !('value' in Object.getOwnPropertyDescriptor(input, key)!))) throw new LedgerError('invalid-input');
  const value = structuredClone(input);
  if (!identifier(value.expectedAccount) || !identifier(value.expectedAllowanceId) || !identifier(value.allocationId)
      || value.allocationId === value.expectedAllowanceId || !integer(value.expectedRevision) || value.expectedRevision < 1
      || !integer(value.expectedCreditLimit) || value.expectedCreditLimit < 1 || value.expectedCreditLimit > MAX_CREDITS
      || !integer(value.additionalCredits) || value.additionalCredits < 1
      || value.additionalCredits > MAX_CREDITS - value.expectedCreditLimit
      || value.freePlan !== true || value.paygoDisabled !== true || !receipt(value.verificationReceipt)) throw new LedgerError('invalid-input');
  return value as LedgerAdditionalAllocation;
}
function validOrigin(value: unknown, account: string, allowanceId: string): value is AllocationOrigin {
  return object(value) && exact(value, ['version', 'account', 'allowanceId', 'creditLimit', 'initializedAt', 'expiresAt', 'verificationReceipt'])
    && value.version === 1 && value.account === account && value.allowanceId === allowanceId && identifier(value.allowanceId)
    && integer(value.creditLimit) && value.creditLimit >= 1 && value.creditLimit <= MAX_CREDITS
    && integer(value.initializedAt) && integer(value.expiresAt) && value.expiresAt > value.initializedAt
    && value.expiresAt <= value.initializedAt + MAX_WINDOW_MS && receipt(value.verificationReceipt);
}
function validAdditionIndex(value: unknown, account: string): value is AdditionIndex {
  return object(value) && exact(value, ['version', 'account', 'allowanceId', 'allocationId'])
    && value.version === 1 && value.account === account && identifier(value.allowanceId) && identifier(value.allocationId);
}
function validAddition(value: unknown, account: string): value is Addition {
  return object(value) && exact(value, ['version', 'account', 'allowanceId', 'allocationId', 'previousAllocationId', 'previousCreditLimit',
    'additionalCredits', 'creditLimit', 'previousRevision', 'revision', 'used', 'lifetimeUsed', 'expiresAt', 'allocatedAt', 'verificationReceipt'])
    && value.version === 1 && value.account === account && identifier(value.allowanceId) && identifier(value.allocationId)
    && value.allocationId !== value.allowanceId
    && (value.previousAllocationId === null || identifier(value.previousAllocationId) && value.previousAllocationId !== value.allocationId)
    && integer(value.previousCreditLimit) && value.previousCreditLimit >= 1 && integer(value.additionalCredits) && value.additionalCredits >= 1
    && integer(value.creditLimit) && value.creditLimit <= MAX_CREDITS && value.creditLimit === value.previousCreditLimit + value.additionalCredits
    && integer(value.used) && value.used <= value.previousCreditLimit && integer(value.lifetimeUsed) && value.lifetimeUsed >= value.used
    && integer(value.previousRevision) && value.previousRevision >= value.lifetimeUsed + 1
    && integer(value.revision) && value.revision === value.previousRevision + 1
    && integer(value.allocatedAt) && integer(value.expiresAt) && value.expiresAt > value.allocatedAt && receipt(value.verificationReceipt);
}
function initializationSnapshot(input: unknown, now: number): LedgerInitialization {
  if (!object(input) || !exact(input, ['allowanceId', 'creditLimit', 'expiresAt', 'freePlan', 'paygoDisabled', 'verificationReceipt'])
      || !identifier(input.allowanceId) || !integer(input.creditLimit) || input.creditLimit < 1 || input.creditLimit > MAX_CREDITS
      || !integer(input.expiresAt) || input.expiresAt <= now || input.expiresAt > now + MAX_WINDOW_MS
      || input.freePlan !== true || input.paygoDisabled !== true || !receipt(input.verificationReceipt)) throw new LedgerError('invalid-input');
  return structuredClone(input) as LedgerInitialization;
}

function validState(value: unknown, account: string): value is State {
  if (!object(value) || !exact(value, [...STATE_KEYS, ...['lastReconciliationReceipt', 'previousAllowanceId'].filter(key => own(value, key))])
      || value.version !== 1 || value.account !== account || !identifier(value.allowanceId)
      || !integer(value.creditLimit) || value.creditLimit < 1 || value.creditLimit > MAX_CREDITS
      || !integer(value.initializedAt) || !integer(value.lastObservedAt) || value.lastObservedAt < value.initializedAt
      || !integer(value.accountInitializedAt) || value.accountInitializedAt > value.initializedAt
      || !integer(value.expiresAt) || value.expiresAt <= value.initializedAt || value.expiresAt > value.initializedAt + MAX_WINDOW_MS
      || !receipt(value.verificationReceipt) || (own(value, 'lastReconciliationReceipt') && !receipt(value.lastReconciliationReceipt))
      || !integer(value.used) || value.used > value.creditLimit || !integer(value.lifetimeUsed) || value.lifetimeUsed < value.used
      || (own(value, 'previousAllowanceId') ? !identifier(value.previousAllowanceId) || value.previousAllowanceId === value.allowanceId
        : value.lifetimeUsed !== value.used || value.accountInitializedAt !== value.initializedAt)
      || !integer(value.revision) || value.revision < value.lifetimeUsed + 1
      || !object(value.pending) || !object(value.settled) || !integer(value.cooldownUntil)
      || !validBlocks(value.blocked) || typeof value.windowExpired !== 'boolean' || !Array.isArray(value.recentReservations)
      || value.recentReservations.length > Math.min(value.lifetimeUsed, TAVILY_RESERVATIONS_PER_MINUTE)
      || !value.recentReservations.every((time, index, times) => integer(time) && time >= (value.accountInitializedAt as number)
        && time <= (value.lastObservedAt as number) && (index === 0 || time >= times[index - 1]))) return false;
  const pending = Object.entries(value.pending), settled = Object.entries(value.settled);
  if (pending.length > MAX_PENDING || pending.length + settled.length !== value.used) return false;
  if (!pending.every(([id, expiry]) => isAttemptId(id) && integer(expiry)
      && expiry >= (value.initializedAt as number) + LEASE_MS && expiry <= (value.lastObservedAt as number) + LEASE_MS)) return false;
  if (!settled.every(([id, record]) => isAttemptId(id) && !own(value.pending as object, id) && validSettled(record))) return false;
  return new TextEncoder().encode(JSON.stringify(value)).byteLength <= MAX_STATE_BYTES;
}

/** Credentials, app names and process restarts never refill this explicit allocation. */
export class TavilyLedger {
  private readonly storage: LedgerStorage;
  private readonly account: string;
  private readonly clock: () => number;
  constructor(storage: LedgerStorage, account: string, options: {now?: () => number} = {}) {
    if (!identifier(account)) throw new LedgerError('invalid-input');
    this.storage = storage; this.account = account; this.clock = options.now ?? Date.now;
  }
  private time(state?: State): number {
    const now = this.clock();
    if (!integer(now) || now > Number.MAX_SAFE_INTEGER - MAX_COOLDOWN_SECONDS * 1000) throw new LedgerError('unavailable');
    return Math.max(now, state?.lastObservedAt ?? 0);
  }
  private async read(transaction: LedgerTransaction): Promise<State> {
    const value = await transaction.get(KEY);
    if (value === undefined) throw new LedgerError('uninitialized');
    if (!validState(value, this.account)) throw new LedgerError('unavailable');
    if (value.previousAllowanceId) {
      const previous = await this.readArchive(transaction, value.previousAllowanceId);
      if (previous.expiresAt > value.initializedAt || previous.accountInitializedAt !== value.accountInitializedAt
          || previous.lifetimeUsed !== value.lifetimeUsed - value.used) throw new LedgerError('unavailable');
    }
    return structuredClone(value);
  }
  private async readArchive(transaction: LedgerTransaction, allowanceId: string): Promise<State> {
    const value = await transaction.get(archiveKey(allowanceId));
    if (!validState(value, this.account) || value.allowanceId !== allowanceId || !value.windowExpired
        || Object.keys(value.pending).length !== 0) throw new LedgerError('unavailable');
    return structuredClone(value);
  }
  private async readAddition(transaction: LedgerTransaction, allocationId: string,
    missing: 'unknown-allocation' | 'unavailable' = 'unknown-allocation'): Promise<AllocationReceipt> {
    const addition = await transaction.get(additionKey(allocationId));
    if (addition === undefined) throw new LedgerError(missing);
    if (!validAddition(addition, this.account) || addition.allocationId !== allocationId) throw new LedgerError('unavailable');
    const origin = await transaction.get(originKey(addition.allowanceId));
    const proof = await transaction.get(additionProofKey(addition.verificationReceipt));
    if (!validOrigin(origin, this.account, addition.allowanceId) || addition.expiresAt !== origin.expiresAt
        || addition.allocatedAt < origin.initializedAt || addition.previousCreditLimit < origin.creditLimit
        || addition.verificationReceipt === origin.verificationReceipt || !validAdditionIndex(proof, this.account)
        || proof.allowanceId !== addition.allowanceId || proof.allocationId !== allocationId) throw new LedgerError('unavailable');
    if (addition.previousAllocationId === null) {
      if (addition.previousCreditLimit !== origin.creditLimit) throw new LedgerError('unavailable');
    } else {
      const previous = await transaction.get(additionKey(addition.previousAllocationId));
      if (!validAddition(previous, this.account) || previous.allocationId !== addition.previousAllocationId
          || previous.allowanceId !== addition.allowanceId || previous.creditLimit !== addition.previousCreditLimit
          || previous.revision > addition.previousRevision || previous.allocatedAt > addition.allocatedAt
          || previous.used > addition.used || previous.lifetimeUsed > addition.lifetimeUsed
          || previous.expiresAt !== addition.expiresAt) throw new LedgerError('unavailable');
    }
    return structuredClone({origin, addition});
  }
  private observeExpiry(state: State, now: number): boolean {
    let changed = false;
    if (Object.values(state.pending).some(expiry => expiry <= now) && !state.blocked.includes('uncertainty')) {
      state.blocked.push('uncertainty'); changed = true;
    }
    if (now >= state.expiresAt && !state.windowExpired) {state.windowExpired = true; changed = true;}
    return changed;
  }
  private async save(transaction: LedgerTransaction, state: State, now: number): Promise<void> {
    state.lastObservedAt = now; state.revision++;
    if (!validState(state, this.account)) throw new LedgerError('unavailable');
    await transaction.put(KEY, state);
  }
  private summarize(state: State, now: number): BudgetStatus {
    const fields = {remaining: state.creditLimit - state.used, revision: state.revision, pending: Object.keys(state.pending).length};
    const blocked = BLOCKS.find(block => state.blocked.includes(block));
    if (blocked) return {state: blocked, ...fields};
    if (state.windowExpired || state.expiresAt <= now) return {state: 'expired', ...fields};
    const recent = state.recentReservations.filter(time => time > now - RATE_WINDOW_MS);
    const waitUntil = Math.max(state.cooldownUntil, recent.length >= TAVILY_RESERVATIONS_PER_MINUTE ? recent[0] + RATE_WINDOW_MS : 0);
    if (waitUntil > now) return {state: 'cooldown', ...fields, retryAfterSeconds: Math.ceil((waitUntil - now) / 1000)};
    if (fields.remaining <= 0) return {state: 'exhausted', ...fields};
    if (fields.pending >= MAX_PENDING) return {state: 'busy', ...fields, retryAfterSeconds: 2};
    return {state: 'ready', ...fields};
  }
  async initialize(input: LedgerInitialization): Promise<void> {
    const now = this.time();
    const snapshot = initializationSnapshot(input, now);
    await this.storage.transaction(async transaction => {
      if (await transaction.get(KEY) !== undefined) throw new LedgerError('already-initialized');
      const state: State = {version: 1, account: this.account, allowanceId: snapshot.allowanceId, creditLimit: snapshot.creditLimit,
        expiresAt: snapshot.expiresAt, initializedAt: now, accountInitializedAt: now, lastObservedAt: now, verificationReceipt: snapshot.verificationReceipt,
        used: 0, lifetimeUsed: 0, revision: 1, pending: {}, settled: {}, cooldownUntil: 0, blocked: [], windowExpired: false, recentReservations: []};
      if (!validState(state, this.account)) throw new LedgerError('unavailable');
      await transaction.put(KEY, state);
    });
  }
  /** Explicit same-period free allocation. Never resets attempts, expiry, restrictions or consumed credit. */
  async allocateAdditional(input: LedgerAdditionalAllocation): Promise<AllocationReceipt> {
    const snapshot = additionalSnapshot(input);
    const result = await this.storage.transaction(async transaction => {
      const state = await this.read(transaction), now = this.time(state);
      if (snapshot.expectedAccount !== this.account || snapshot.expectedAllowanceId !== state.allowanceId
          || snapshot.expectedRevision !== state.revision || snapshot.expectedCreditLimit !== state.creditLimit) throw new LedgerError('revision-conflict');
      if (state.windowExpired || now >= state.expiresAt) {
        // Commit only safety tightening before reporting the denial. Throwing
        // inside this transaction would forget observed expiry on clock rollback.
        if (this.observeExpiry(state, now)) await this.save(transaction, state, now);
        return undefined;
      }
      if (snapshot.verificationReceipt === state.verificationReceipt
          || await transaction.get(additionKey(snapshot.allocationId)) !== undefined
          || await transaction.get(additionProofKey(snapshot.verificationReceipt)) !== undefined) throw new LedgerError('allocation-conflict');
      const head = await transaction.get(additionHeadKey(state.allowanceId));
      let origin = await transaction.get<AllocationOrigin>(originKey(state.allowanceId));
      let previousAllocationId: string | null = null;
      if (head === undefined) {
        if (origin !== undefined) throw new LedgerError('unavailable');
        origin = {version: 1, account: this.account, allowanceId: state.allowanceId, creditLimit: state.creditLimit,
          initializedAt: state.initializedAt, expiresAt: state.expiresAt, verificationReceipt: state.verificationReceipt};
      } else {
        if (!validAdditionIndex(head, this.account) || head.allowanceId !== state.allowanceId) throw new LedgerError('unavailable');
        const current = await this.readAddition(transaction, head.allocationId, 'unavailable');
        if (!validOrigin(origin, this.account, state.allowanceId) || current.addition.creditLimit !== state.creditLimit
            || current.addition.revision > state.revision || current.addition.used > state.used
            || current.addition.lifetimeUsed > state.lifetimeUsed || current.addition.allocatedAt > now
            || origin.initializedAt !== state.initializedAt || origin.expiresAt !== state.expiresAt
            || origin.verificationReceipt !== state.verificationReceipt) throw new LedgerError('unavailable');
        previousAllocationId = head.allocationId;
      }
      const addition: Addition = {version: 1, account: this.account, allowanceId: state.allowanceId,
        allocationId: snapshot.allocationId, previousAllocationId, previousCreditLimit: state.creditLimit,
        additionalCredits: snapshot.additionalCredits, creditLimit: state.creditLimit + snapshot.additionalCredits,
        previousRevision: state.revision, revision: state.revision + 1, used: state.used, lifetimeUsed: state.lifetimeUsed,
        expiresAt: state.expiresAt, allocatedAt: now, verificationReceipt: snapshot.verificationReceipt};
      if (!validOrigin(origin, this.account, state.allowanceId) || !validAddition(addition, this.account)) throw new LedgerError('unavailable');
      const index: AdditionIndex = {version: 1, account: this.account, allowanceId: state.allowanceId, allocationId: addition.allocationId};
      if (head === undefined) await transaction.put(originKey(state.allowanceId), origin);
      await transaction.put(additionKey(addition.allocationId), addition);
      await transaction.put(additionProofKey(addition.verificationReceipt), index);
      await transaction.put(additionHeadKey(state.allowanceId), index);
      state.creditLimit = addition.creditLimit;
      await this.save(transaction, state, now);
      return structuredClone({origin, addition});
    });
    if (result === undefined) throw new LedgerError('period-conflict');
    return result;
  }
  /** Bounded admin lookup: one receipt, its origin and at most one predecessor; no history scan or state mutation. */
  async allocationReceipt(allocationId: string): Promise<AllocationReceipt> {
    if (!identifier(allocationId)) throw new LedgerError('invalid-input');
    return this.storage.transaction(transaction => this.readAddition(transaction, allocationId));
  }
  async reserve(attemptId: string): Promise<DurableBudgetDecision> {
    if (!isAttemptId(attemptId)) throw new LedgerError('invalid-input');
    return this.storage.transaction(async transaction => {
      const state = await this.read(transaction), now = this.time(state);
      const changed = this.observeExpiry(state, now), status = this.summarize(state, now);
      // Replayed IDs are non-dispatch denials, including after a lost grant reply.
      if (own(state.pending, attemptId) || own(state.settled, attemptId) || status.state !== 'ready') {
        if (changed) await this.save(transaction, state, now);
        return {allowed: false, reason: status.state === 'ready' ? 'already-reserved' : status.state,
          ...(status.retryAfterSeconds ? {retryAfterSeconds: status.retryAfterSeconds} : {})};
      }
      const existingIndex = await transaction.get(attemptKey(attemptId));
      if (existingIndex !== undefined) {
        if (!validIndex(existingIndex, this.account) || existingIndex.allowanceId === state.allowanceId) throw new LedgerError('unavailable');
        const old = await this.readArchive(transaction, existingIndex.allowanceId);
        if (!own(old.settled, attemptId)) throw new LedgerError('unavailable');
        return {allowed: false, reason: 'already-reserved'};
      }
      if (state.previousAllowanceId && own((await this.readArchive(transaction, state.previousAllowanceId)).settled, attemptId)) {
        throw new LedgerError('unavailable');
      }
      state.used++; state.lifetimeUsed++; state.pending[attemptId] = now + LEASE_MS;
      state.recentReservations = state.recentReservations.filter(time => time > now - RATE_WINDOW_MS);
      state.recentReservations.push(now);
      await this.save(transaction, state, now);
      await transaction.put(attemptKey(attemptId), {version: 1, account: this.account, allowanceId: state.allowanceId});
      return {allowed: true, attemptId, leaseExpiresAt: state.pending[attemptId]};
    });
  }
  async settle(attemptId: string, outcome: ProviderOutcome): Promise<void> {
    if (!isAttemptId(attemptId) || !isOutcome(outcome)) throw new LedgerError('invalid-input');
    const snapshot = structuredClone(outcome);
    await this.storage.transaction(async transaction => {
      const state = await this.read(transaction), now = this.time(state);
      let changed = this.observeExpiry(state, now);
      if (!own(state.pending, attemptId) && !own(state.settled, attemptId)) {
        const index = await transaction.get(attemptKey(attemptId));
        if (index === undefined && !state.previousAllowanceId) throw new LedgerError('unknown-attempt');
        if (!validIndex(index, this.account) || index.allowanceId === state.allowanceId) throw new LedgerError('unavailable');
        const archived = await this.readArchive(transaction, index.allowanceId);
        if (!own(archived.settled, attemptId)) throw new LedgerError('unavailable');
        const late = await transaction.get(lateKey(index.allowanceId, attemptId));
        if (late !== undefined && !validSettled(late)) throw new LedgerError('unavailable');
        const record: Settled = structuredClone(late ?? archived.settled[attemptId]);
        const outcomeChanged = this.applyOutcome(state, record, snapshot, now);
        if (outcomeChanged) await transaction.put(lateKey(index.allowanceId, attemptId), record);
        if (changed || outcomeChanged) await this.save(transaction, state, now);
        return;
      }
      const record: Settled = state.settled[attemptId] ?? [0, 0];
      if (own(state.pending, attemptId)) {delete state.pending[attemptId]; changed = true;}
      changed = this.applyOutcome(state, record, snapshot, now) || changed;
      state.settled[attemptId] = record;
      // New late faults tighten state. Complete never clears a fault; replayed
      // outcomes never undo operator review or extend an existing cooldown.
      if (changed) await this.save(transaction, state, now);
    });
  }
  private applyOutcome(state: State, record: Settled, outcome: ProviderOutcome, now: number): boolean {
    const bit = BITS[outcome.kind], newKind = !(record[0] & bit);
    let changed = newKind;
    record[0] |= bit;
    if (outcome.kind === 'cooldown') {
      if (outcome.retryAfterSeconds > record[1]) {
        record[1] = outcome.retryAfterSeconds;
        state.cooldownUntil = Math.max(state.cooldownUntil, now + outcome.retryAfterSeconds * 1000); changed = true;
      }
    } else if (outcome.kind !== 'complete' && newKind && !state.blocked.includes(outcome.kind)) state.blocked.push(outcome.kind);
    return changed;
  }
  /** Verified next free billing period only. Archives are immutable; account restrictions and rate history remain. */
  async renew(input: LedgerRenewal): Promise<void> {
    if (!object(input) || !exact(input, ['expectedRevision', 'initialization']) || !integer(input.expectedRevision)
        || input.expectedRevision < 1) throw new LedgerError('invalid-input');
    const snapshot = structuredClone(input);
    await this.storage.transaction(async transaction => {
      const state = await this.read(transaction), now = this.time(state);
      const next = initializationSnapshot(snapshot.initialization, now);
      if (state.revision !== snapshot.expectedRevision) throw new LedgerError('revision-conflict');
      if (now < state.expiresAt || Object.keys(state.pending).length || state.blocked.includes('uncertainty')
          || next.allowanceId === state.allowanceId || next.verificationReceipt === state.verificationReceipt) throw new LedgerError('period-conflict');
      if (await transaction.get(archiveKey(state.allowanceId)) !== undefined) throw new LedgerError('unavailable');
      if (await transaction.get(archiveKey(next.allowanceId)) !== undefined) throw new LedgerError('period-conflict');
      const ids = Object.keys(state.settled);
      const indexes = await Promise.all(ids.map(id => transaction.get(attemptKey(id))));
      if (indexes.some(index => !validIndex(index, this.account) || index.allowanceId !== state.allowanceId)) throw new LedgerError('unavailable');
      const archived = structuredClone(state);
      archived.windowExpired = true; archived.lastObservedAt = now; archived.revision++;
      if (!validState(archived, this.account)) throw new LedgerError('unavailable');
      const renewed: State = {...state, allowanceId: next.allowanceId, previousAllowanceId: state.allowanceId,
        initializedAt: now, lastObservedAt: now, expiresAt: next.expiresAt, creditLimit: next.creditLimit,
        verificationReceipt: next.verificationReceipt, used: 0, pending: {}, settled: {}, windowExpired: false,
        recentReservations: state.recentReservations.filter(time => time > now - RATE_WINDOW_MS), revision: archived.revision + 1};
      if (!validState(renewed, this.account)) throw new LedgerError('unavailable');
      await transaction.put(archiveKey(state.allowanceId), archived);
      await transaction.put(KEY, renewed);
    });
  }
  async reconcile(input: LedgerReconciliation): Promise<void> {
    if (!object(input) || !exact(input, ['expectedRevision', 'verificationReceipt', 'closeAttemptIds', 'expectedBlocked',
      'clearBlocked', 'expectedCooldownUntil', 'clearCooldown']) || !integer(input.expectedRevision) || input.expectedRevision < 1
        || !receipt(input.verificationReceipt) || !Array.isArray(input.closeAttemptIds) || input.closeAttemptIds.length > MAX_PENDING
        || !input.closeAttemptIds.every(isAttemptId) || new Set(input.closeAttemptIds).size !== input.closeAttemptIds.length
        || !validBlocks(input.expectedBlocked) || !validBlocks(input.clearBlocked)
        || !input.clearBlocked.every(item => input.expectedBlocked.includes(item))
        || typeof input.clearCooldown !== 'boolean' || !integer(input.expectedCooldownUntil)) throw new LedgerError('invalid-input');
    const snapshot = structuredClone(input);
    await this.storage.transaction(async transaction => {
      const state = await this.read(transaction), now = this.time(state);
      if (state.revision !== snapshot.expectedRevision || JSON.stringify([...state.blocked].sort()) !== JSON.stringify([...snapshot.expectedBlocked].sort())
          || state.cooldownUntil !== snapshot.expectedCooldownUntil) throw new LedgerError('revision-conflict');
      if (snapshot.closeAttemptIds.some(id => !own(state.pending, id))) throw new LedgerError('unknown-attempt');
      if (snapshot.closeAttemptIds.some(id => state.pending[id] > now)) throw new LedgerError('invalid-input');
      for (const id of snapshot.closeAttemptIds) {delete state.pending[id]; state.settled[id] = [BITS.reconciled, 0];}
      state.blocked = state.blocked.filter(block => !snapshot.clearBlocked.includes(block));
      if (snapshot.clearCooldown) state.cooldownUntil = 0;
      // Closing unknown work is not provider completion, a refund, or a new window.
      // Any unreviewed expired pending attempt immediately restores uncertainty.
      this.observeExpiry(state, now);
      state.lastReconciliationReceipt = snapshot.verificationReceipt;
      await this.save(transaction, state, now);
    });
  }
  async status(): Promise<BudgetStatus> {
    try {
      return await this.storage.transaction(async transaction => {
        const state = await this.read(transaction), now = this.time(state);
        if (this.observeExpiry(state, now)) await this.save(transaction, state, now);
        return this.summarize(state, now);
      });
    } catch (error) {
      return {state: error instanceof LedgerError && error.code === 'uninitialized' ? 'uninitialized' : 'unavailable'};
    }
  }
  /** Admin-only details; no API credential, query, snippet, or provider error body. */
  async recoveryState() {
    return this.storage.transaction(async transaction => {
      const state = await this.read(transaction), now = this.time(state);
      if (this.observeExpiry(state, now)) await this.save(transaction, state, now);
      return {revision: state.revision, blocked: [...state.blocked], cooldownUntil: state.cooldownUntil,
        pendingAttemptIds: Object.keys(state.pending), pendingLeaseExpiresAt: {...state.pending},
        used: state.used, lifetimeUsed: state.lifetimeUsed, allowanceId: state.allowanceId,
        creditLimit: state.creditLimit, expiresAt: state.expiresAt,
        recentReservationCount: state.recentReservations.filter(time => time > now - RATE_WINDOW_MS).length,
        reservationsPerMinute: TAVILY_RESERVATIONS_PER_MINUTE};
    });
  }
}
