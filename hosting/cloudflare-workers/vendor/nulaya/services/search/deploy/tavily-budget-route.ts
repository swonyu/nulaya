/** Private control route: authenticate the original request before normal API/header forwarding. */
import {PROVIDER_BUDGET_PATH, PROVIDER_BUDGET_SCHEMA, isAttemptId, isOutcome} from '../src/provider-budget.ts';
import {LedgerError, TavilyLedger} from './tavily-ledger.ts';
import type {LedgerInitialization, LedgerReconciliation, LedgerRenewal, LedgerAdditionalAllocation} from './tavily-ledger.ts';

export type BudgetRouteOptions = {runtimeToken?: string; adminToken?: string; bodyTimeoutMs?: number;
  catalogAdministration?: (body: Record<string, unknown>) => Promise<Response>};
export type BudgetAuthority = 'runtime' | 'admin';
const MAX_BODY_BYTES = 2048;
const tokenValid = (token: unknown): token is string => typeof token === 'string' && /^[0-9a-f]{64}$/i.test(token);
function equalToken(left: string, right: string): boolean {
  if (left.length !== 64 || right.length !== 64) return false;
  let difference = 0;
  for (let index = 0; index < 64; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

/** No token is synthesized from ordinary client headers or from the ingress secret. */
export function authorizeTavilyBudgetRequest(request: Request, options: BudgetRouteOptions): BudgetAuthority | undefined {
  const {runtimeToken, adminToken} = options;
  if (tokenValid(runtimeToken) && tokenValid(adminToken) && equalToken(runtimeToken, adminToken)) return undefined;
  const authorization = request.headers.get('authorization');
  if (!authorization || !/^Bearer [0-9a-f]{64}$/i.test(authorization)) return undefined;
  const supplied = authorization.slice(7);
  if (tokenValid(adminToken) && equalToken(supplied, adminToken)) return 'admin';
  if (tokenValid(runtimeToken) && equalToken(supplied, runtimeToken)) return 'runtime';
  return undefined;
}

class RouteError extends Error {
  readonly status: number;
  constructor(status: number) {super('Invalid private budget request.'); this.status = status;}
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status,
  headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'}});
const rejected = (status: number) => json({v: PROVIDER_BUDGET_SCHEMA, error: status === 503 ? 'budget-unavailable' : 'budget-request-rejected'}, status);
const exact = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).length === keys.length
  && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));

async function readBody(request: Request, timeoutMs: number): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') ?? '')
      || request.headers.has('content-encoding')) throw new RouteError(415);
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^(?:0|[1-9]\d*)$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) throw new RouteError(413);
  if (!request.body || request.signal.aborted) throw new RouteError(400);
  const reader = request.body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abortListener: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    const interrupt = (status: number) => {void reader.cancel().catch(() => {}); reject(new RouteError(status));};
    timer = setTimeout(() => interrupt(408), timeoutMs);
    abortListener = () => interrupt(400);
    request.signal.addEventListener('abort', abortListener, {once: true});
  });
  try {
    const bytes = await Promise.race([interrupted, (async () => {
      const chunks: Uint8Array[] = []; let length = 0;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        length += chunk.value.byteLength;
        if (length > MAX_BODY_BYTES) {void reader.cancel().catch(() => {}); throw new RouteError(413);}
        chunks.push(chunk.value);
      }
      const result = new Uint8Array(length); let offset = 0;
      for (const chunk of chunks) {result.set(chunk, offset); offset += chunk.byteLength;}
      return result;
    })()]);
    let parsed: unknown;
    try {parsed = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));}
    catch {throw new RouteError(400);}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new RouteError(400);
    return parsed as Record<string, unknown>;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (abortListener) request.signal.removeEventListener('abort', abortListener);
    reader.releaseLock();
  }
}

/** Handle only the exact internal path; callers must never forward it to the container API. */
export async function handleTavilyBudgetRequest(request: Request, ledger: TavilyLedger, options: BudgetRouteOptions): Promise<Response> {
  try {
    const url = new URL(request.url);
    if (url.pathname !== PROVIDER_BUDGET_PATH || url.search || url.hash) return rejected(404);
    if (request.method !== 'POST') return rejected(405);
    const authority = authorizeTavilyBudgetRequest(request, options);
    if (!authority) return rejected(403);
    const timeoutMs = options.bodyTimeoutMs ?? 2000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2000) return rejected(503);
    const body = await readBody(request, timeoutMs);
    if (body.v !== PROVIDER_BUDGET_SCHEMA || typeof body.op !== 'string') throw new RouteError(400);
    if (body.op === 'catalog-state' || body.op === 'catalog-recover') {
      if (authority !== 'admin') return rejected(403);
      if (!options.catalogAdministration) return rejected(400);
      return await options.catalogAdministration(body);
    }
    if (body.op === 'status' && exact(body, ['v', 'op'])) return json({v: PROVIDER_BUDGET_SCHEMA, status: await ledger.status()});
    if (body.op === 'reserve' && exact(body, ['v', 'op', 'attemptId', 'credits']) && isAttemptId(body.attemptId) && body.credits === 1) {
      if (authority !== 'runtime') return rejected(403);
      return json({v: PROVIDER_BUDGET_SCHEMA, ...await ledger.reserve(body.attemptId)});
    }
    if (body.op === 'settle' && exact(body, ['v', 'op', 'attemptId', 'outcome']) && isAttemptId(body.attemptId) && isOutcome(body.outcome)) {
      if (authority !== 'runtime') return rejected(403);
      await ledger.settle(body.attemptId, body.outcome);
      return json({v: PROVIDER_BUDGET_SCHEMA, settled: true});
    }
    if (['initialize', 'recovery-state', 'reconcile', 'renew', 'allocate-additional', 'allocation-receipt'].includes(body.op)
        && authority !== 'admin') return rejected(403);
    if (body.op === 'initialize' && exact(body, ['v', 'op', 'initialization'])) {
      await ledger.initialize(body.initialization as LedgerInitialization);
      return json({v: PROVIDER_BUDGET_SCHEMA, initialized: true});
    }
    if (body.op === 'recovery-state' && exact(body, ['v', 'op'])) {
      return json({v: PROVIDER_BUDGET_SCHEMA, recoveryState: await ledger.recoveryState()});
    }
    if (body.op === 'reconcile' && exact(body, ['v', 'op', 'reconciliation'])) {
      await ledger.reconcile(body.reconciliation as LedgerReconciliation);
      return json({v: PROVIDER_BUDGET_SCHEMA, reconciled: true});
    }
    if (body.op === 'renew' && exact(body, ['v', 'op', 'renewal'])) {
      await ledger.renew(body.renewal as LedgerRenewal);
      return json({v: PROVIDER_BUDGET_SCHEMA, renewed: true});
    }
    if (body.op === 'allocate-additional' && exact(body, ['v', 'op', 'allocation'])) {
      return json({v: PROVIDER_BUDGET_SCHEMA, allocated: true,
        allocationReceipt: await ledger.allocateAdditional(body.allocation as LedgerAdditionalAllocation)});
    }
    if (body.op === 'allocation-receipt' && exact(body, ['v', 'op', 'allocationId'])) {
      return json({v: PROVIDER_BUDGET_SCHEMA, allocationReceipt: await ledger.allocationReceipt(body.allocationId as string)});
    }
    return rejected(400);
  } catch (error) {
    if (error instanceof RouteError) return rejected(error.status);
    if (error instanceof LedgerError) {
      if (error.code === 'invalid-input') return rejected(400);
      if (error.code === 'unknown-allocation') return rejected(404);
      if (['already-initialized', 'unknown-attempt', 'revision-conflict', 'period-conflict', 'allocation-conflict'].includes(error.code)) return rejected(409);
    }
    return rejected(503);
  }
}
