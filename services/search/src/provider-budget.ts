/** Private server-to-host protocol; no query, API key, snippet, or raw upstream error belongs here. */
export const PROVIDER_BUDGET_PATH = '/__nulaya/provider-budget/v1';
export const PROVIDER_BUDGET_SCHEMA = 1;
export type ProviderOutcome =
  | {kind: 'complete'}
  | {kind: 'cooldown'; retryAfterSeconds: number}
  | {kind: 'auth-blocked' | 'quota-blocked' | 'usage-blocked' | 'uncertainty'};
export type BudgetDecision =
  | {allowed: true; attemptId?: string}
  | {allowed: false; retryAfterSeconds?: number};
export type DurableBudgetDecision =
  | {allowed: true; attemptId: string; leaseExpiresAt: number}
  | {allowed: false; reason?: BudgetDenialReason; retryAfterSeconds?: number};
export type BudgetStatus = {
  state: 'uninitialized' | 'unavailable' | 'ready' | 'expired' | 'exhausted' | 'busy' | 'cooldown'
    | 'auth-blocked' | 'quota-blocked' | 'usage-blocked' | 'uncertainty';
  remaining?: number; retryAfterSeconds?: number; revision?: number; pending?: number;
};
/** Additive private denial metadata. Missing reasons remain a conservative legacy denial. */
export type BudgetDenialReason = Exclude<BudgetStatus['state'], 'ready'> | 'already-reserved';
export function isBudgetDenialReason(value: unknown): value is BudgetDenialReason {
  return typeof value === 'string' && ['uninitialized', 'unavailable', 'expired', 'exhausted', 'busy', 'cooldown',
    'auth-blocked', 'quota-blocked', 'usage-blocked', 'uncertainty', 'already-reserved'].includes(value);
}
export function isAttemptId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}
export function isOutcome(value: unknown): value is ProviderOutcome {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.kind === 'cooldown') return Object.keys(record).length === 2
    && typeof record.retryAfterSeconds === 'number' && Number.isSafeInteger(record.retryAfterSeconds)
    && record.retryAfterSeconds >= 1 && record.retryAfterSeconds <= 31_536_000;
  return Object.keys(record).length === 1 && ['complete', 'auth-blocked', 'quota-blocked', 'usage-blocked', 'uncertainty'].includes(String(record.kind));
}
