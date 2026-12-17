import {DurableObject} from 'cloudflare:workers';
import {WeeklyPopularity} from './popularity.mjs';
import initialPopularity from '../data/popularity-initial.json' with {type: 'json'};
import {prepareApiRequest, configuredOrigins, SINGLETON_NAME} from './edge-policy.mjs';
import {API_METHODS, json, errorResponse, envelopeError, corsResponse, providerSelection, parseSearchRequest,
  parseInspection, unavailableInspection} from './http-api.mjs';
import {fixedEndpointFetch} from './fixed-fetch.mjs';
import {FixedMerchantInspector, ayaProductURL, seeraProductURL, AYA_ORIGIN, SEERA_ORIGIN,
  AYA_CAPABILITY, SEERA_CAPABILITY, limitedInspectionUnavailable} from './fixed-aya-inspector.mjs';
import {searchSourceForUrl} from '../vendor/nulaya/packages/core/index.ts';
import {canonicalIPAddress} from '../vendor/nulaya/services/search/src/client-address.ts';
import {ClientRateLimiter} from '../vendor/nulaya/services/search/src/rate-limit.ts';
import {createSearchRuntime} from '../vendor/nulaya/services/search/src/provider-runtime.ts';
import {createMerchantCatalogAdapter} from '../vendor/nulaya/services/search/src/merchant-catalog.ts';
import {ayaCatalogDetailTarget} from '../vendor/nulaya/services/search/src/aya-catalog-detail.ts';
import {MerchantCatalogState, CatalogStateError} from '../vendor/nulaya/services/search/src/merchant-catalog-state.ts';
import {TAVILY_ENDPOINT} from '../vendor/nulaya/services/search/src/tavily.ts';
import {TavilyLedger} from '../vendor/nulaya/services/search/deploy/tavily-ledger.ts';
import {authorizeTavilyBudgetRequest, handleTavilyBudgetRequest} from '../vendor/nulaya/services/search/deploy/tavily-budget-route.ts';
import {PROVIDER_BUDGET_PATH} from '../vendor/nulaya/services/search/src/provider-budget.ts';
import {MAX_PUBLIC_RETRY_AFTER_SECONDS} from '../vendor/nulaya/services/search/src/provider-cooldown.ts';

const MAX_ACTIVE_REQUESTS = 6;
const MAX_ACTIVE_SEARCHES = 1; // Preserve the existing hosted runtime's admission setting.
const MAX_ACTIVE_INSPECTIONS = 1;
const MAX_ACTIVE_PROVIDER_JOBS = 8;
const REQUEST_DEADLINE_MS = 16_000;

/** Factory dependency is for offline verification; production uses native fixed-endpoint fetch. */
export function createWorkerModule({providerTransport = request => globalThis.fetch(request),
  merchantTransport = request => globalThis.fetch(request),
  // Bounded operational failure codes only: no product URL, shopper input, body,
  // headers or raw exception. Uses the existing Worker console; no new storage.
  inspectionPolicyDiagnostic = diagnostic => console.warn('nulaya-inspection-policy-unavailable', diagnostic)} = {}) {
  class NulayaSearchContainer extends DurableObject {
    activeRequests = 0;
    activeSearches = 0;
    activeInspections = 0;
    activeProviderJobs = 0;
    limiter = new ClientRateLimiter(30, 2000);
    runtime;
    ledger;
    inspector;
    catalogState;
    catalog;
    popularity;
    ledgerRuntimeId = crypto.randomUUID();

    // Keep the deployed export/binding/object identity. No constructor storage
    // writes, container lifecycle calls, migrations, allowance seeds or resets.
    constructor(ctx, env) {super(ctx, env);}

    getLedger() {
      this.ledger ??= new TavilyLedger({transaction: work => this.ctx.storage.transaction(transaction =>
        work({get: key => transaction.get(key), put: (key, value) => transaction.put(key, value)}))}, this.env.TAVILY_ACCOUNT_KEY);
      return this.ledger;
    }
    getCatalogState() {
      this.catalogState ??= new MerchantCatalogState({transaction: work => this.ctx.storage.transaction(transaction =>
        work({get: key => transaction.get(key), put: (key, value) => transaction.put(key, value)}))});
      return this.catalogState;
    }
    async handleCatalogAdministration(body) {
      // Called only after the existing private route authenticated an admin
      // and bounded/parsed the body. No catalog operation reaches the ledger.
      const exact = keys => Object.keys(body).length === keys.length && keys.every(key => Object.hasOwn(body, key));
      try {
        if (body.op === 'catalog-state' && exact(['v', 'op']))
          return json(200, {v: 1, catalogState: await this.getCatalogState().status()});
        if (body.op === 'catalog-recover' && exact(['v', 'op', 'recovery']))
          return json(200, {v: 1, catalogRecovery: await this.getCatalogState().recover(body.recovery, Date.now())});
        return json(400, {v: 1, error: 'catalog-request-rejected'});
      } catch (error) {
        const status = error instanceof CatalogStateError ? error.code === 'invalid-input' ? 400 : error.code === 'state-conflict' ? 409 : 503 : 503;
        return json(status, {v: 1, error: status === 503 ? 'catalog-state-unavailable' : 'catalog-request-rejected'});
      }
    }
    async handleBudget(request) {
      try {
        const options = {runtimeToken: this.env.TAVILY_BUDGET_TOKEN, adminToken: this.env.TAVILY_BUDGET_ADMIN_TOKEN,
          catalogAdministration: body => this.handleCatalogAdministration(body)};
        const authority = authorizeTavilyBudgetRequest(request, options);
        const response = await handleTavilyBudgetRequest(request, this.getLedger(), options);
        if (authority !== 'admin' || response.status !== 200) return response;
        try {
          // Inspect only our own bounded status envelope, not the incoming body.
          // This property reads current SQLite size; it does not query stored rows.
          const body = await response.clone().json();
          if (body.v !== 1 || !Object.hasOwn(body, 'status')) return response;
          const bytes = this.ctx.storage.sql.databaseSize;
          if (!Number.isSafeInteger(bytes) || bytes < 0) return response;
          const headers = new Headers(response.headers);
          headers.set('X-Nulaya-Ledger-Database-Bytes', String(bytes));
          headers.set('X-Nulaya-Ledger-Runtime-Id', this.ledgerRuntimeId);
          return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
        } catch {return response;} // Missing metadata remains unknown; preserve the budget response.
      } catch {return json(503, {error: 'provider-budget-unavailable'});}
    }
    getPopularity() {
      this.popularity ??= new WeeklyPopularity(this.ctx.storage, request => merchantTransport(request, this.env), () => Date.now(), initialPopularity);
      return this.popularity;
    }
    async refreshPopularity() {
      if (this.env.NULAYA_WORKER_ENABLED !== 'true' || this.env.NULAYA_CONTAINER_ENABLED !== 'false' || this.env.NULAYA_POPULARITY_ENABLED !== 'true') return;
      return this.getPopularity().refresh();
    }
    inspectionSources() {
      return [
        ...(this.env.NULAYA_AYA_INSPECTION_ENABLED === 'true' ? [{name: 'Aya', origin: AYA_ORIGIN,
          productURL: ayaProductURL, capability: AYA_CAPABILITY}] : []),
        ...(this.env.NULAYA_SEERA_INSPECTION_ENABLED === 'true' ? [{name: 'Seera', origin: SEERA_ORIGIN,
          productURL: seeraProductURL, capability: SEERA_CAPABILITY}] : []),
      ];
    }
    getInspector() {
      this.inspector ??= new FixedMerchantInspector({transport: request => merchantTransport(request, this.env),
        onPolicyUnavailable: inspectionPolicyDiagnostic});
      return this.inspector;
    }
    catalogDetailEnabled() {
      return this.env.NULAYA_AYA_INSPECTION_ENABLED === 'true' && this.env.NULAYA_AYA_CATALOG_ENABLED === 'true' &&
        this.env.NULAYA_AYA_CATALOG_DETAIL_ENABLED === 'true';
    }
    getCatalog() {
      if (this.env.NULAYA_AYA_CATALOG_ENABLED !== 'true') return undefined;
      if (this.catalog) return this.catalog;
      const catalogEndpoint = AYA_ORIGIN + '/api/ucp/mcp';
      this.catalog = createMerchantCatalogAdapter({merchantId: 'aya',
        endpoint: catalogEndpoint, profileURL: this.env.NULAYA_PUBLIC_ORIGIN + '/source/nulaya-catalog-profile.json',
        productURL: input => ayaProductURL(input).href,
        gate: this.getCatalogState(),
        defer: work => this.ctx.waitUntil(work),
        fetchImpl: fixedEndpointFetch(catalogEndpoint, request => merchantTransport(request, this.env)),
      });
      return this.catalog;
    }
    getRuntime() {
      if (this.runtime) return this.runtime;
      const provider = providerSelection(this.env);
      const endpoint = this.env.NULAYA_PUBLIC_ORIGIN + PROVIDER_BUDGET_PATH;
      const catalog = this.getCatalog();
      this.runtime = createSearchRuntime({SEARCH_PROVIDER: provider,
        TAVILY_API_KEY: this.env.TAVILY_API_KEY, TAVILY_BUDGET_ORIGIN: this.env.NULAYA_PUBLIC_ORIGIN,
        TAVILY_BUDGET_TOKEN: this.env.TAVILY_BUDGET_TOKEN}, {
        providerFetch: fixedEndpointFetch(TAVILY_ENDPOINT, request => providerTransport(request, this.env)),
        // Same authenticated route and transaction code, without a network or
        // DO lookup round trip. No transaction spans provider I/O.
        budgetFetch: fixedEndpointFetch(endpoint, request => this.handleBudget(request)),
        catalog,
      });
      return this.runtime;
    }
    async fetch(request) {
      const invalidEnvelope = envelopeError(request, this.env);
      if (invalidEnvelope) return invalidEnvelope;
      const url = new URL(request.url);
      if (url.pathname === PROVIDER_BUDGET_PATH) return this.handleBudget(request);
      if (this.env.NULAYA_WORKER_ENABLED !== 'true') return json(503, {error: 'service-not-activated'});
      if (this.env.NULAYA_CONTAINER_ENABLED !== 'false') return json(503, {error: 'configuration-unavailable'});
      const method = API_METHODS.get(url.pathname);
      if (!method) return json(404, {error: 'not-found'});
      if (!(Array.isArray(method) ? method.includes(request.method) : request.method === method)) return json(405, {error: 'method-not-allowed'});
      if (request.headers.has('upgrade')) return json(400, {error: 'upgrade-not-supported'});
      const origin = request.headers.get('origin');
      try {if (origin && !configuredOrigins(this.env.NULAYA_CORS_ORIGINS).has(origin)) return json(403, {error: 'origin-not-allowed'});}
      catch {return json(503, {error: 'configuration-unavailable'});}
      // This header is accepted only on the private DO binding; the public edge
      // rebuilds it from CF-Connecting-IP and removes incoming forwarding/auth.
      const client = canonicalIPAddress(request.headers.get('x-dithar-client-ip'));
      if (!client) return json(400, {error: 'invalid-client-address'});
      const rate = this.limiter.take(client, Date.now());
      if (!rate.allowed) return json(429, {error: 'rate-limited', message: 'Please wait before making another request.'}, {'retry-after': String(rate.retryAfter)});
      if (url.pathname === '/v1/popular') {
        if (url.search) return json(400, {error: 'unsupported-popularity-options'});
        if (this.env.NULAYA_POPULARITY_ENABLED !== 'true') return json(503, {error: 'popularity-unavailable'});
        try {return json(200, await this.getPopularity().read());}
        catch {return json(503, {error: 'popularity-unavailable'});}
      }
      const inspectionSources = this.inspectionSources();
      const inspectionNames = inspectionSources.map(source => source.name).join(' and ');
      let selected, searchInput, inspectionInput, supportedProductURL, catalogDetailTarget;
      try {selected = providerSelection(this.env);} catch {return json(503, {error: 'configuration-unavailable'});}
      try {
        // Pure input and bounded/type-checked body validation precede all
        // operation admission, runtime.prepare and provider-budget work.
        if (url.pathname === '/v1/search') {
          searchInput = await parseSearchRequest(request, selected);
          if (searchInput.error) return searchInput.error;
        }
        if (url.pathname === '/v1/inspect') {
          inspectionInput = await parseInspection(request);
          if (inspectionInput.error) return inspectionInput.error;
          if (inspectionSources.length) {
            const source = searchSourceForUrl(inspectionInput.url.href);
            if (source === 'instagram' || source === 'x') return json(200, unavailableInspection(inspectionInput.url));
            const merchant = inspectionSources.find(source => source.origin === inspectionInput.url.origin);
            if (!merchant) return json(200, limitedInspectionUnavailable(inspectionInput.url, 'inspection-source-not-supported', inspectionNames));
            // An independently enabled official API path uses only its existing
            // catalog gate. Generic HTML/robots policy remains unchanged.
            if (merchant.origin === AYA_ORIGIN && this.catalogDetailEnabled())
              catalogDetailTarget = ayaCatalogDetailTarget(inspectionInput.originalUrl);
            try {supportedProductURL = catalogDetailTarget ? new URL(catalogDetailTarget.url) : merchant.productURL(inspectionInput.originalUrl);}
            catch (error) {return json(200, limitedInspectionUnavailable(inspectionInput.url, error.code, inspectionNames));}
          }
        }
      } catch (error) {return errorResponse(error);}
      if (request.signal.aborted) return json(499, {error: 'request-cancelled'});
      if (this.activeRequests >= MAX_ACTIVE_REQUESTS) return json(503, {error: 'busy'}, {'retry-after': '2'});
      this.activeRequests++;
      try {
        if (url.pathname === '/health') {
          const status = await this.getRuntime().health();
          return json(200, {status: 'ok', service: 'dithar-search', ...status,
            storage: 'durable-provider-budget;ephemeral-operational-state', version: '0.1.0',
            runtime: 'cloudflare-workers', merchantInspection: inspectionSources.length
              ? inspectionSources.length === 1 ? inspectionSources[0].capability : 'limited-aya-and-seera-product-pages-not-probed'
              : 'unavailable-secure-transport-not-configured',
            ...(inspectionSources.length ? {merchantInspectionOrigins: inspectionSources.map(source => source.origin)} : {}),
            ...(this.env.NULAYA_AYA_CATALOG_ENABLED === 'true' ? {merchantCatalog: {
              version: 'merchant-v1', merchantIds: ['aya'], status: 'configured-not-probed'}} : {}),
            ...(this.catalogDetailEnabled() ? {merchantCatalogInspection: {
              merchantIds: ['aya'], scope: 'model-code-product-urls', status: 'configured-not-probed'}} : {})});
        }
        if (inspectionInput) {
          if (!supportedProductURL) return json(200, unavailableInspection(inspectionInput.url));
          if (this.activeInspections >= MAX_ACTIVE_INSPECTIONS) return json(503, {error: 'busy'}, {'retry-after': '2'});
          this.activeInspections++;
          try {
            let result;
            if (catalogDetailTarget) {
              // No getRuntime(), prepare(), Tavily ledger, provider dispatch,
              // HTML fallback, automatic retry or shared response cache.
              const outcome = await this.getCatalog().inspect({url: catalogDetailTarget.url, signal: request.signal,
                deadlineAt: Date.now() + REQUEST_DEADLINE_MS});
              result = outcome.status === 'ok' ? {status: 'ok', sourceUrl: catalogDetailTarget.url,
                observedAt: outcome.observedAt, products: outcome.products, provenance: outcome.provenance,
                warnings: ['merchant-reported-snapshot', 'confirm-price-and-delivery-at-checkout',
                  'catalog-tax-unknown', 'catalog-shipping-unknown', 'catalog-stock-unknown', 'catalog-market-unspecified',
                  'catalog-variant-url-derived']} : {status: 'unavailable', sourceUrl: catalogDetailTarget.url,
                observedAt: new Date().toISOString(), products: [], warnings: ['catalog-detail-' + outcome.reason],
                message: 'The official merchant catalog did not provide verifiable details for this exact product selection.',
                ...(outcome.retryAfterSeconds !== undefined ? {retryAfterSeconds: outcome.retryAfterSeconds} : {})};
            } else result = await this.getInspector().inspect(supportedProductURL.href, {signal: request.signal});
            if (request.signal.aborted) return json(499, {error: 'request-cancelled'});
            return json(200, result);
          } finally {this.activeInspections--;}
        }
        if (this.activeSearches >= MAX_ACTIVE_SEARCHES || this.activeProviderJobs + searchInput.jobs > MAX_ACTIVE_PROVIDER_JOBS)
          return json(503, {error: 'busy'}, {'retry-after': '2'});
        this.activeSearches++; this.activeProviderJobs += searchInput.jobs;
        try {
          const runtime = this.getRuntime();
          await runtime.prepare();
          if (request.signal.aborted) return json(499, {error: 'request-cancelled'});
          const deadlineAt = Date.now() + REQUEST_DEADLINE_MS;
          const signal = AbortSignal.any([request.signal, AbortSignal.timeout(REQUEST_DEADLINE_MS)]);
          // One admitted search owns this existing request seam until every job
          // has settled. Health never changes it; no second search is admitted.
          const originalRequest = runtime.search.request;
          runtime.search.request = (target, context) => originalRequest(target, {...context, signal});
          try {
            const result = await runtime.search.search(searchInput.query, searchInput.language, searchInput.page, searchInput.source,
              {signal, deadlineAt, ...(searchInput.catalog ? {catalog: searchInput.catalog} : {})});
            if (request.signal.aborted) return json(499, {error: 'request-cancelled'});
            if (signal.aborted) return json(504, {error: 'search-timeout'});
            const limited = result.status === 'unavailable' && result.providerCooldown?.allRequestsLimited === true;
            const wait = result.providerCooldown?.retryAfterSeconds;
            const headers = limited && Number.isSafeInteger(wait) && wait >= 0 && wait <= MAX_PUBLIC_RETRY_AFTER_SECONDS
              ? {'retry-after': String(wait)} : {};
            return json(limited ? 429 : 200, result, headers);
          } finally {runtime.search.request = originalRequest;}
        } finally {this.activeSearches--; this.activeProviderJobs -= searchInput.jobs;}
      } catch (error) {return errorResponse(error);}
      finally {this.activeRequests--;}
    }
  }

  const worker = {
    async scheduled(controller, env) {
      controller.noRetry();
      if (controller.cron !== '0 5 * * SUN' || env.NULAYA_WORKER_ENABLED !== 'true' || env.NULAYA_POPULARITY_ENABLED !== 'true') return;
      await env.NULAYA_SEARCH.getByName(SINGLETON_NAME).refreshPopularity();
    },
    async fetch(request, env) {
      const url = new URL(request.url);
      const invalidEnvelope = envelopeError(request, env);
      if (invalidEnvelope) {
        // Preserve readable API limit errors for an approved browser origin.
        // The private budget route and wrong-origin/configuration failures never
        // inherit CORS permission from this public-error path.
        return [414, 431].includes(invalidEnvelope.status) && API_METHODS.has(url.pathname)
          ? corsResponse(invalidEnvelope, request.headers.get('origin'), env) : invalidEnvelope;
      }
      if (url.pathname === PROVIDER_BUDGET_PATH) {
        // Original request authentication comes before public header filtering,
        // state lookup or dispatch. Ordinary clients never receive a token.
        if (!authorizeTavilyBudgetRequest(request, {runtimeToken: env.TAVILY_BUDGET_TOKEN, adminToken: env.TAVILY_BUDGET_ADMIN_TOKEN}))
          return json(403, {error: 'provider-budget-denied'});
        return env.NULAYA_SEARCH.getByName(SINGLETON_NAME).fetch(request);
      }
      if (url.pathname === '/' && request.method === 'GET') return Response.redirect(url.origin + '/source/', 302);
      if ((url.pathname === '/source' || url.pathname.startsWith('/source/')) && ['GET', 'HEAD'].includes(request.method)) {
        const response = env.ASSETS ? await env.ASSETS.fetch(request) : json(503, {error: 'source-assets-unavailable'});
        if (url.pathname !== '/source/nulaya-catalog-profile.json' || ![200, 304].includes(response.status)) return response;
        const headers = new Headers(response.headers);
        headers.set('Content-Type', 'application/json; charset=utf-8');
        headers.set('Cache-Control', 'public, max-age=300');
        return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
      }
      const prepared = await prepareApiRequest(request, env);
      if (prepared.error) return prepared.error;
      const origin = prepared.request.headers.get('origin');
      if (env.NULAYA_WORKER_ENABLED !== 'true') return corsResponse(json(503, {error: 'service-not-activated'}), origin, env);
      try {
        const response = await env.NULAYA_SEARCH.getByName(SINGLETON_NAME).fetch(prepared.request);
        return corsResponse(response, origin, env);
      } catch {return corsResponse(json(503, {error: 'service-unavailable'}, {'retry-after': '2'}), origin, env);}
    },
  };
  return {NulayaSearchContainer, worker};
}

const implementation = createWorkerModule();
export const NulayaSearchContainer = implementation.NulayaSearchContainer;
export default implementation.worker;
