# Nulaya public-web search service

This is a dependency-free Node 24 TypeScript service for the iPhone/Android app. It searches the public web through an explicitly selected server provider and inspects public product pages on explicit request. The default uses an operator-owned SearXNG instance; the optional authenticated [Tavily runtime and durable budget](deploy/tavily.md) has a separate activation and acceptance contract. There is no fixed merchant allowlist and no fabricated result or price fallback.

## Run locally

From the repository root:

```bash
node services/search/src/server.ts
```

The API defaults to `127.0.0.1:8787`. In the default SearXNG mode, with no `SEARXNG_BASE_URL`, it deliberately returns `status: "unconfigured"`, no web listings, and external Google/Bing search links. This is not an indication that live search has been tested or deployed.

Environment variables:

| Variable | Meaning |
| --- | --- |
| `SEARCH_PROVIDER` | `searxng` (default), `tavily`, or `disabled`. Tavily requires the explicit server credential and durable allowance configuration documented above. |
| `SEARXNG_BASE_URL` | Fixed URL of an operator-controlled SearXNG instance with JSON format enabled; never supplied by a shopper. |
| `HOST` | Default `127.0.0.1`; use `0.0.0.0` only behind the deployment boundary. |
| `PORT` | Default `8787`. |
| `CORS_ORIGINS` | Comma-separated exact origins permitted to call from browsers. Native clients do not need CORS. Wildcards are rejected. |
| `TRUSTED_PROXY_IPS` | Optional comma-separated exact proxy IP literals. Empty by default. Only a listed socket peer can supply the single `X-Dithar-Client-IP` header; CIDRs, hostnames and wildcards are rejected. |

## API

### GET `/health`

Returns process health and whether a provider is configured. `configured-not-probed` explicitly does not claim that upstream engines are working.

### POST `/v1/search`

Send the search to the fixed path with `Content-Type: application/json`. The JSON body contains the same search options as the legacy GET endpoint. The mobile client uses POST so that the search terms stay out of the first-party request URL.

```json
{"q":"عباية كريب","language":"ar","page":1,"source":"all"}
```

Deploy the POST-capable server before distributing a client that uses it. Older clients can continue to use `GET /v1/search?q=…`. A failed POST returns to the shopper for an explicit retry. Both methods use the same search allowance.

`language` defaults to `ar`; `en` is supported. Query length is 2–200 characters. SearXNG pages are 1–5; Tavily supports page one only and returns `nextPage:null`. `source` is `all` (default), `web`, `instagram` or `x`; unknown values are rejected. Each selected source uses Arabic and English variants. All sources perform six bounded lookups: general websites, indexed Instagram pages, and indexed X/legacy Twitter pages in both languages. Websites exclude the two named social categories. There is no merchant allowlist.

Source restrictions are checked against normalized destination hosts even when an engine ignores its query operator. Results are interleaved across source buckets before the 60-result cap so one source cannot exhaust the first page. Scope is part of cache and in-flight identity. An explicit eight-provider-call admission budget bounds concurrent fan-out alongside the existing logical search limit; the app never silently turns a selected-source search into a broader search.

The JSON includes `status` (`ok`, `partial`, `unconfigured`, or `unavailable`), `query`, `language`, `results`, `nextPage`, `externalSearch`, `warnings`, `observedAt`, and `coverage`. Each result has `id`, `title`, `url`, `domain`, host-derived `source`, `snippet`, `engines`, `observedAt`, and `verification: "search-result"`. Coverage retains `complete: false` and `indexedPagesOnly: true`, records the requested `source`, executed queries, and per-source status/languages. A snippet is not a checked price, rating, or shipping promise.

Results preserve size/variant URL parameters while removing common tracking parameters. Duplicate URLs are merged. Unsafe links are discarded. Partial upstream failures remain visible even when some results arrive. No engine guarantees all internet pages; indexed, publicly accessible pages are the scope.

### POST `/v1/inspect`

```json
{"url":"https://merchant.example.sa/product/abaya"}
```

Returns `status` (`ok`, `blocked`, `unsupported`, or `unavailable`), `sourceUrl`, `observedAt`, `products`, `warnings`, and sometimes a safe `message`. Products use `packages/core/index.ts` types. Expected failures are normal states, not successful extraction.

Only declared `Product` JSON-LD is parsed; scripts are not executed. Product graphs and graph references are supported. Exact offer prices are integer halalas, currency remains explicit, and source time is retained. Aggregate ranges, expired offers, invalid currency, conflicting unnamed variants and missing data never become exact prices. VAT is unknown unless explicitly declared. Shipping must be an unambiguous, final tax-inclusive Saudi-wide quote (or explicit zero); otherwise it stays unknown. The checkout can still disclose duties or other conditions not represented by the page, so the app must retain the checkout-confirmation wording.

Product ratings are taken only from the product's aggregate-rating evidence with a valid count and scale. Organization ratings are not substituted. Manufacturer GTINs use the shared validated normalizer. Merchant SKUs are not treated as global identifiers. Cross-store advertised offers are not stamped with the source site's merchant verification.

## Source access and privacy

Instagram, X and legacy Twitter results remain open/save links. Inspection returns `unsupported` with `social-link-only` before fetching those destinations, including when a merchant page or robots file redirects there. No platform API account, social credential, direct social scraper, paid API or login bypass is introduced.

Inspection allows public HTTPS only. It blocks local/private/reserved addresses, alternate IP encodings, credentials and nonstandard ports; resolves all DNS addresses; pins the validated address to the TLS request; and repeats the checks at every redirect. `robots.txt` is checked for the requested page and every redirect destination. Authentication walls, robots failures and rate limits fail closed. Page-specific noindex/noarchive/nosnippet directives are honored. No cookie, browser session, login or access-bypass mechanism is present.

Requests have size, time, redirect, rate and concurrency limits. SearXNG search caches are memory-only for five minutes; extracted snapshots for ten minutes, retaining their original timestamps. Tavily bypasses both query caching and shared in-flight responses pending explicit cross-customer reuse permission. The optional Tavily ledger persists only account allocation and dispatch outcome metadata in the hosting Durable Object, never queries, results or credentials. No shopper accounts, persistent search logs, analytics or payment SDK are included. Hosting/access logs and external search engines have their own privacy behavior; deployment must configure those explicitly. Client IP is used transiently for rate limiting, and untrusted forwarded-IP headers cannot override it.

Product HTML has an 8 MiB input ceiling because some legitimate storefront templates exceed 2 MiB. Robots files remain capped at 512 kB and search-provider responses at 2 MB; structured output remains separately limited by product/offer/text counts. HTML over the ceiling is not downloaded or parsed beyond that bound.

By default, rate limits use the socket peer and ignore every forwarding header. With explicit `TRUSTED_PROXY_IPS`, a listed peer must supply exactly one bare IP in `X-Dithar-Client-IP`; missing, duplicated, chained, scoped or invalid values fail closed. `Forwarded`, `X-Forwarded-For`, `X-Real-IP` and CDN headers never determine identity. IPv6 spellings and IPv4-mapped addresses are canonicalized so an address cannot acquire several quotas. When the bounded table is full, new identities wait for an expired slot; active penalties are not evicted.

Use the [production deployment bundle](deploy/README.md) for the matching Caddy boundary. It overwrites that header from the incoming socket and connects to the API through a private network with one exact trusted proxy address. It assumes Caddy is the public first hop. Putting a CDN, another proxy, a tunnel or a source-NAT gateway in front requires a separate reviewed identity design; adding broad proxy trust would break this boundary. Shared public NAT addresses share a quota, and an IP limit alone does not identify people or stop distributed abuse.

## Owned SearXNG deployment

The `deploy` directory supplies a private compose topology. Copy `.env.example` to `.env`, generate a fresh `SEARXNG_SECRET` locally, and run:

```bash
docker compose -f services/search/deploy/compose.yaml --env-file services/search/deploy/.env up -d --build
```

This local-development compose file publishes the API only to host loopback and does not publish SearXNG. It leaves proxy trust disabled. The separate [production compose bundle](deploy/README.md) adds a maintained HTTPS ingress, private proxy isolation, reviewed multi-platform image digests, and upstream source/licence disclosure. Container build/startup and live public HTTPS remain gates until a deployment receipt proves them. No public community instance is assumed.

The reviewed local and deployment defaults explicitly enable Google and DuckDuckGo only. Bing was removed from automatic provider queries after live probes returned unrelated sign-in and dictionary pages; manually chosen external search links are separate from this provider configuration.

SearXNG is free, open-source software; this does not imply free bandwidth, hosting or unlimited engine access. No paid provider or charge is enabled. Do not bypass CAPTCHAs, forbidden responses or provider restrictions. Where an engine refuses requests, surface partial/unavailable state and let the shopper use original search/store pages.

### Local source runner

For a source checkout already installed into an isolated virtual environment, `run-local.py` launches SearXNG and the API together, using a temporary private configuration and fresh secret. It honors the workspace's existing HTTPS proxy when present and terminates both owned child processes on interruption. It does not install dependencies or change global settings.

```bash
python3 services/search/run-local.py \
  --searx-source /absolute/path/to/searxng \
  --python /absolute/path/to/venv/bin/python
```

Add `--check-query 'عباية كتان الرياض'` for one real query and automatic cleanup. A zero-result response exits with status 2, even if the endpoint itself returned HTTP 200. Local source validation is separate from container validation and production availability.

## Verify

```bash
node --test services/search/test/*.test.ts
```

Tests use controlled provider/merchant transports and real loopback API sockets. They are not evidence of live retailer coverage, production deployment, or native device validation.

## Primary technical references

- [SearXNG search API](https://docs.searxng.org/dev/search_api.html): JSON format must be enabled; public instances often disable it.
- [SearXNG container installation](https://docs.searxng.org/admin/installation-docker.html) and [server settings](https://docs.searxng.org/admin/settings/settings_server.html).
- [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309.html): robots exclusion behavior. This implementation is deliberately more conservative on access errors and is not a claim of full RFC certification.
- [Schema.org Product](https://schema.org/Product) and [AggregateOffer](https://schema.org/AggregateOffer): declared product facts and price ranges have different meanings.
