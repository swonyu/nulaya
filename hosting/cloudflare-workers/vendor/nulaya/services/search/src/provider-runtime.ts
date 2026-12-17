import {SearchService} from './search.ts';
import {createTavilyProvider, TAVILY_BASE_URL} from './tavily.ts';
import {TavilyBudgetClient} from './tavily-budget-client.ts';
import type {MerchantCatalogAdapter} from './merchant-catalog.ts';

type Environment = Readonly<Record<string, string | undefined>>;
export function createSearchRuntime(environment: Environment, dependencies: {providerFetch?: typeof fetch; budgetFetch?: typeof fetch; catalog?: MerchantCatalogAdapter} = {}) {
  const selected = environment.SEARCH_PROVIDER ?? 'searxng';
  if (selected !== 'searxng' && selected !== 'tavily' && selected !== 'disabled') throw new Error('Invalid SEARCH_PROVIDER configuration.');
  if (selected !== 'tavily') {
    const search = new SearchService({baseUrl: selected === 'searxng' ? environment.SEARXNG_BASE_URL : undefined, catalog: dependencies.catalog});
    return {search, prepare: async () => {}, health: () => ({provider: selected, providerMode: selected === 'disabled' ? 'disabled' : 'public-index', providerConfigured: !!search.base,
      publicWebSearch: search.base ? 'configured-not-probed' : 'unconfigured', providerRuntime: search.base ? 'configured-not-probed' : 'unconfigured',
      providerBudget: 'not-applicable'})};
  }
  const gate = new TavilyBudgetClient({origin: environment.TAVILY_BUDGET_ORIGIN, token: environment.TAVILY_BUDGET_TOKEN,
    fetchImpl: dependencies.budgetFetch});
  const provider = createTavilyProvider({apiKey: environment.TAVILY_API_KEY, budget: gate.budget(), fetchImpl: dependencies.providerFetch});
  // This service is always Tavily with a fixed policy. It becomes app-configured
  // only after the existing account ledger is verified; there is no Searx fallback.
  const search = new SearchService({request: provider.request, policy: provider.policy, catalog: dependencies.catalog});
  const prepare = async () => {
    if (!provider.configured || !gate.configured) return;
    if (!gate.state().ledgerVerified) {
      try {await gate.status();} catch {return;}
    }
    if (gate.state().ledgerVerified && !search.base) search.base = new URL(TAVILY_BASE_URL);
  };
  return {search, prepare, health: async () => {
    // Control-plane status, not a Tavily query or a provider credit. The ledger
    // can conservatively persist an elapsed-time expiry/uncertainty latch here.
    // This also observes other replicas/restarts and a recovered cooldown.
    if (provider.configured && gate.configured) {
      try {
        await gate.status();
        search.base = gate.state().ledgerVerified ? new URL(TAVILY_BASE_URL) : undefined;
      } catch { /* A known configuration is distinct from an unavailable gate. */ }
    }
    return {provider: 'tavily', providerMode: 'production-key-required', providerConfigured: !!search.base,
      publicWebSearch: search.base ? 'configured-not-probed' : 'unconfigured',
      providerRuntime: provider.configured ? provider.state().status : 'unconfigured', providerBudget: gate.state().status};
  }};
}
