import {TavilyLedger} from '../deploy/tavily-ledger.ts';
import type {LedgerStorage, LedgerTransaction} from '../deploy/tavily-ledger.ts';
import type {ProviderOutcome} from '../src/provider-budget.ts';
export const RUNTIME_TOKEN = 'a'.repeat(64);
export const SYNTHETIC_KEY = 'tvly-SYNTHETIC-OFFLINE-RUNTIME-KEY';
export const ENV = {SEARCH_PROVIDER: 'tavily', TAVILY_API_KEY: SYNTHETIC_KEY,
  TAVILY_BUDGET_ORIGIN: 'https://budget.example.org', TAVILY_BUDGET_TOKEN: RUNTIME_TOKEN,
  SEARXNG_BASE_URL: 'https://unused-searx.example.org'};

/** Test-only transaction fixture. Production uses the actual DO storage implementation. */
export class RuntimeTestStorage implements LedgerStorage {
  values = new Map<string, unknown>(); tail: Promise<unknown> = Promise.resolve();
  transaction<T>(work: (transaction: LedgerTransaction) => Promise<T>): Promise<T> {
    const pending = this.tail.then(async () => {
      const working = structuredClone(this.values);
      const result = await work({get: async <V>(key: string) => structuredClone(working.get(key)) as V | undefined,
        put: async (key, value) => {working.set(key, structuredClone(value));}});
      this.values = working; return result;
    });
    this.tail = pending.catch(() => {}); return pending;
  }
}
export async function fixture(options: {initialized?: boolean; credits?: number; now?: () => number;
  failSettle?: boolean; lostSettlementRepliesPerAttempt?: number;
  providerReply?: (body: Record<string, unknown>) => Response | Promise<Response>} = {}) {
  const storage = new RuntimeTestStorage(); const now = options.now ?? Date.now;
  const ledger = new TavilyLedger(storage, 'shared_account_fixture', {now});
  if (options.initialized !== false) await ledger.initialize({allowanceId: 'verified_period_fixture', creditLimit: options.credits ?? 1000,
    expiresAt: now() + 86_400_000, freePlan: true, paygoDisabled: true, verificationReceipt: 'synthetic-owner-receipt'});
  const controlCalls: Array<{url: string; body: Record<string, unknown>; headers: Headers}> = [];
  const providerCalls: Array<{url: string; body: Record<string, unknown>; headers: Headers}> = [];
  const settlementReplies = new Map<string, number>();
  const budgetFetch: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body)); const headers = new Headers(init?.headers);
    controlCalls.push({url: String(url), body, headers});
    let result: unknown;
    try {
      if (body.op === 'status') result = {v: 1, status: await ledger.status()};
      else if (body.op === 'reserve') result = {v: 1, ...await ledger.reserve(body.attemptId)};
      else if (body.op === 'settle') {
        if (options.failSettle) return new Response('{}', {status: 503});
        await ledger.settle(body.attemptId, body.outcome as ProviderOutcome);
        const count = (settlementReplies.get(body.attemptId) ?? 0) + 1;
        settlementReplies.set(body.attemptId, count);
        // The ledger committed, but the transport lost this acknowledgement.
        if (count <= (options.lostSettlementRepliesPerAttempt ?? 0)) return new Response('{}', {status: 503});
        result = {v: 1, settled: true};
      } else return new Response('{}', {status: 400});
    } catch {return new Response('{}', {status: 503});}
    return new Response(JSON.stringify(result), {headers: {'content-type': 'application/json'}});
  };
  const providerFetch: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body)); providerCalls.push({url: String(url), body, headers: new Headers(init?.headers)});
    if (options.providerReply) return options.providerReply(body);
    const domains = body.include_domains as string[] | undefined;
    const host = domains?.[0] ?? 'shop.example.org';
    const path = host === 'instagram.com' ? `/p/${body.language}/` : host === 'x.com' ? `/fixture_${body.language}/status/1` : `/abaya/${body.language}`;
    return new Response(JSON.stringify({results: [{url: `https://${host}${path}`,
      title: 'Synthetic abaya', content: 'Synthetic snippet'}], usage: {credits: 1}}), {headers: {'content-type': 'application/json'}});
  };
  return {ledger, storage, controlCalls, providerCalls, dependencies: {providerFetch, budgetFetch}};
}
