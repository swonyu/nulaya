# Optional Tavily search provider

The Node service defaults to SearXNG and starts without a configured provider. Set `SEARCH_PROVIDER=disabled` to keep search off explicitly.

The Tavily adapter needs a server-side API credential, a separate HTTPS service for the usage ledger and a runtime access token. These values belong in server configuration only.

| Variable | Purpose |
| --- | --- |
| `SEARCH_PROVIDER` | Select `tavily` only after setting up the usage ledger. |
| `TAVILY_API_KEY` | Authorize the upstream request. |
| `TAVILY_BUDGET_ORIGIN` | Set the HTTPS origin of the ledger service. |
| `TAVILY_BUDGET_TOKEN` | Authorize runtime decisions without administrative access. |

The [runtime](../src/provider-runtime.ts) checks the ledger before allowing search. The [budget route](tavily-budget-route.ts) separates runtime operations from administrative actions. The [ledger](tavily-ledger.ts) records allocations, dispatch decisions and outcomes. The runtime does not assume a free allowance.

Use the [offline tests](../test) to check request handling and budget behavior without provider access. A passing test does not establish that an account, deployment or live allocation is available.
