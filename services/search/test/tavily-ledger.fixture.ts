import {TavilyLedger} from '../deploy/tavily-ledger.ts';
import type {LedgerStorage, LedgerTransaction} from '../deploy/tavily-ledger.ts';
export const START = 1_800_000_000_000;
export const ACCOUNT = 'verified_account_a';
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export class MemoryStorage implements LedgerStorage {
  records = new Map<string, unknown>();
  get value(): unknown {return this.records.get('nulaya:tavily-account-ledger:v1');}
  set value(value: unknown) {this.records.set('nulaya:tavily-account-ledger:v1', value);}
  private chain: Promise<unknown> = Promise.resolve();
  failWrite = false;
  failAfterPut = 0;
  transactions = 0;
  transaction<T>(work: (transaction: LedgerTransaction) => Promise<T>): Promise<T> {
    this.transactions++;
    const promise = this.chain.then(async () => {
      const next = structuredClone(this.records);
      let puts = 0;
      const result = await work({get: async <V>(key: string) => structuredClone(next.get(key)) as V | undefined,
        put: async (key, value) => {
          if (this.failWrite) throw new Error('fixture storage failure');
          next.set(key, structuredClone(value)); puts++;
          if (this.failAfterPut && puts === this.failAfterPut) throw new Error('fixture failure after a transactional write');
        }});
      this.records = next; return result;
    });
    this.chain = promise.catch(() => {}); return promise;
  }
}
export async function setup(limit = 8, windowMs = 86_400_000) {
  const storage = new MemoryStorage(); let now = START;
  const ledger = new TavilyLedger(storage, ACCOUNT, {now: () => now});
  await ledger.initialize({allowanceId: 'allocation_20261117', creditLimit: limit, expiresAt: START + windowMs,
    freePlan: true, paygoDisabled: true, verificationReceipt: 'fixture:verified-account-allowance'});
  return {storage, ledger, advance: (ms: number) => {now += ms;}, setNow: (value: number) => {now = value;}};
}
