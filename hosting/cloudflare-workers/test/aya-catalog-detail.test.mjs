import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {catalogFixtureStorage} from '../../../services/search/test/catalog-fixture-storage.ts';
import {CATALOG_STATE_KEY} from '../../../services/search/src/merchant-catalog-state.ts';
import {parseInspectResponse} from '../../../apps/mobile/src/lib/api.ts';
import {inspectionNotice} from '../../../apps/mobile/src/lib/inspection-notice.ts';
import {inspectionStore} from '../../../apps/mobile/src/lib/inspection-store-test-harness.ts';
import {initialState, resolveProductOffer} from '../../../apps/mobile/src/lib/persistence.ts';

// Actual candidate Worker source + candidate vendor modules. Only the platform
// DurableObject base is stubbed; this is not an exact-workerd or deployment proof.
const entryURL = new URL('../worker/index.mjs', import.meta.url);
let entry = readFileSync(entryURL, 'utf8');
const platform = "import {DurableObject} from 'cloudflare:workers';";
assert.equal(entry.split(platform).length, 2);
entry = entry.replace(platform, 'class DurableObject {constructor(ctx, env) {this.ctx = ctx; this.env = env;}}');
entry = entry.replace(/from (['"])(\.\.?\/[^'"]+)\1/g, (_match, _quote, path) =>
  'from ' + JSON.stringify(new URL(path, entryURL).href));
const {createWorkerModule} = await import('data:text/javascript;base64,' + Buffer.from(entry).toString('base64'));

const originalFetch = globalThis.fetch;
const forbidden = [];
globalThis.fetch = async input => {forbidden.push(String(input)); throw new Error('Real outbound forbidden.');};
after(() => {globalThis.fetch = originalFetch; assert.deepEqual(forbidden, []);});

const PAGE = 'https://www.aya.app/products/mwt5284';
const API = 'https://www.aya.app/api/ucp/mcp';
const SELECTED = PAGE + '?variant=67896256594140';
const envelope = JSON.parse(readFileSync(new URL('../../../services/search/test/fixtures/aya-catalog-synthetic.json', import.meta.url), 'utf8'));
function worker(action, flags = {}) {
  const store = catalogFixtureStorage(), tails = [], calls = [], counts = {provider: 0};
  const env = {NULAYA_PUBLIC_ORIGIN: 'https://nulaya-fixture.example', NULAYA_CORS_ORIGINS: '',
    NULAYA_WORKER_ENABLED: 'true', NULAYA_CONTAINER_ENABLED: 'false', SEARCH_PROVIDER: 'tavily',
    NULAYA_AYA_INSPECTION_ENABLED: 'true', NULAYA_AYA_CATALOG_ENABLED: 'true', NULAYA_AYA_CATALOG_DETAIL_ENABLED: 'true', ...flags};
  const implementation = createWorkerModule({
    providerTransport: () => {counts.provider++; throw new Error('Provider transport forbidden.');},
    inspectionPolicyDiagnostic: () => {},
    merchantTransport: async request => {
      calls.push(request);
      if (action) return action(request);
      const body = await request.json(), replay = structuredClone(envelope); replay.id = body.id;
      return new Response(JSON.stringify(replay), {headers: {'content-type': 'application/json', 'cache-control': 'no-cache, no-store'}});
    },
  });
  const instance = new implementation.NulayaSearchContainer({storage: store.storage, waitUntil: work => tails.push(work)}, env);
  const post = (url = SELECTED, signal) => instance.fetch(new Request(env.NULAYA_PUBLIC_ORIGIN + '/v1/inspect', {
    method: 'POST', signal, headers: {'content-type': 'application/json', 'x-dithar-client-ip': '192.0.2.37'},
    body: JSON.stringify({url}),
  }));
  return {instance, post, calls, counts, store, env, tails};
}
function onlyCatalogState(h) {
  assert.equal(h.counts.provider, 0);
  assert.equal(h.instance.runtime, undefined, 'search runtime must not be constructed');
  assert.equal(h.instance.ledger, undefined, 'provider ledger must not be constructed');
  assert.equal(h.instance.inspector, undefined, 'page/robots inspector must not be constructed');
  assert.ok([...h.store.keysRead, ...h.store.keysWritten].every(key => key === CATALOG_STATE_KEY));
}

test('actual inspection route performs one fixed official API POST, no Tavily/page work, and no-store response', async () => {
  const h = worker();
  const response = await h.post(), result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(result.status, 'ok');
  assert.equal(result.sourceUrl, SELECTED);
  assert.equal(result.products[0].sourceUrl, PAGE);
  assert.equal(result.products[0].offers.length, 1);
  const offer = result.products[0].offers[0];
  assert.deepEqual(result.provenance.offerObservation, {version: 1, scope: 'selected-variant', offerIds: [offer.id]});
  assert.equal(offer.variant.size, '60');
  assert.equal(offer.url, SELECTED);
  assert.equal(offer.availability, 'unknown');
  assert.equal(offer.price.vat, 'unknown');
  assert.equal(offer.shipping.amountHalalas, null);
  assert.ok(result.warnings.includes('catalog-stock-unknown'));
  assert.equal(h.calls.length, 1);
  const request = h.calls[0];
  assert.equal(request.url, API); assert.equal(request.method, 'POST');
  assert.equal(request.redirect, 'manual'); assert.equal(request.cache, 'no-store');
  assert.equal(request.headers.has('authorization'), false); assert.equal(request.headers.has('cookie'), false);
  assert.equal(request.headers.has('x-dithar-client-ip'), false); assert.equal(request.headers.has('user-agent'), false);
  onlyCatalogState(h);
  assert.equal((await h.instance.getCatalogState().status()).state.pending, null);
});

test('every required capability flag is independently opt-in and checked-in activation stays false', async () => {
  const config = JSON.parse(readFileSync(new URL('../wrangler.workers-only.json', import.meta.url), 'utf8'));
  assert.equal(config.vars.NULAYA_AYA_CATALOG_DETAIL_ENABLED, 'false');
  for (const flag of ['NULAYA_AYA_INSPECTION_ENABLED', 'NULAYA_AYA_CATALOG_ENABLED', 'NULAYA_AYA_CATALOG_DETAIL_ENABLED']) {
    const h = worker(() => {throw new Error('Disabled API path dispatched.');}, {[flag]: 'false'});
    const result = await (await h.post()).json();
    assert.notEqual(result.status, 'ok', flag);
    assert.equal(h.calls.length, 0, flag);
    assert.deepEqual(h.store.keysRead, []); assert.deepEqual(h.store.keysWritten, []);
    assert.equal(h.counts.provider, 0);
  }
});

test('disabled detail keeps the existing generic robots path and does not use official API as a page-policy bypass', async () => {
  const h = worker(request => {
    assert.equal(request.method, 'GET');
    assert.equal(request.url, 'https://www.aya.app/robots.txt');
    return new Response('User-agent: *\nDisallow: /\n', {headers: {'content-type': 'text/plain'}});
  }, {NULAYA_AYA_CATALOG_DETAIL_ENABLED: 'false'});
  const result = await (await h.post(PAGE)).json();
  assert.notEqual(result.status, 'ok');
  assert.deepEqual(h.calls.map(request => request.url), ['https://www.aya.app/robots.txt']);
  assert.deepEqual(h.store.keysRead, []); assert.equal(h.counts.provider, 0);
});

test('malformed or unsupported variant selectors are refused before merchant/storage/provider work', async () => {
  for (const url of [PAGE + '?variant=1&variant=2', PAGE + '?variant=1&redirect=x',
    PAGE + '?variant=01', PAGE + '?variant=NaN', 'https://example.org/products/mwt5284']) {
    const h = worker(() => {throw new Error('Invalid target dispatched.');});
    const result = await (await h.post(url)).json();
    assert.notEqual(result.status, 'ok');
    assert.equal(h.calls.length, 0);
    assert.deepEqual(h.store.keysRead, []);
    onlyCatalogState(h);
  }
});

test('missing exact variant and malformed API data never fall back to HTML or the first variant', async () => {
  for (const mode of ['missing', 'malformed']) {
    const h = worker(async request => {
      assert.equal(request.url, API);
      const body = await request.json(), replay = structuredClone(envelope); replay.id = body.id;
      if (mode === 'malformed') replay.result.structuredContent.products[0].variants[0].price.amount = '30435';
      return new Response(JSON.stringify(replay), {headers: {'content-type': 'application/json'}});
    });
    const result = await (await h.post(mode === 'missing' ? PAGE + '?variant=99999999' : SELECTED)).json();
    assert.equal(result.status, 'unavailable'); assert.deepEqual(result.products, []);
    assert.equal(h.calls.length, 1);
    onlyCatalogState(h);
  }
});

test('pending and unreadable catalog state fail closed without touching provider budget', async () => {
  for (const mode of ['pending', 'unreadable']) {
    const h = worker(() => {throw new Error('Blocked state dispatched.');});
    if (mode === 'pending') await h.instance.getCatalogState().begin(crypto.randomUUID(), Date.now());
    else h.store.failReads(true);
    const result = await (await h.post()).json();
    assert.equal(result.status, 'unavailable'); assert.equal(h.calls.length, 0);
    onlyCatalogState(h);
  }
});

test('merchant refusal/backoff is durable and subsequent explicit inspection does not retry', async () => {
  for (const status of [403, 429, 503]) {
    const h = worker(() => new Response('', {status, headers: {'retry-after': '120'}}));
    const first = await (await h.post()).json(), second = await (await h.post()).json();
    assert.equal(first.status, 'unavailable'); assert.equal(second.status, 'unavailable');
    assert.equal(h.calls.length, 1);
    onlyCatalogState(h);
    if (status === 403) assert.equal((await h.instance.getCatalogState().status()).state.authenticationRefused, true);
  }
});

test('the existing single inspection admission applies before a second catalog request', async () => {
  let enter, resolve;
  const entered = new Promise(done => {enter = done;});
  const h = worker(request => new Promise(done => {resolve = async () => {
    const body = await request.json(), replay = structuredClone(envelope); replay.id = body.id;
    done(new Response(JSON.stringify(replay), {headers: {'content-type': 'application/json'}}));
  }; enter();}));
  const first = h.post(); await entered;
  const second = await h.post();
  assert.equal(second.status, 503); assert.equal(second.headers.get('retry-after'), '2');
  assert.equal(h.calls.length, 1);
  await resolve();
  assert.equal((await (await first).json()).status, 'ok');
  assert.equal(h.instance.activeRequests, 0); assert.equal(h.instance.activeInspections, 0);
  onlyCatalogState(h);
});

test('client cancellation keeps unknown pending and later auth refusal without another dispatch', async () => {
  let enter, finish;
  const entered = new Promise(done => {enter = done;});
  const h = worker(() => new Promise(done => {finish = () => done(new Response('', {status: 403})); enter();}));
  const controller = new AbortController();
  const first = h.post(SELECTED, controller.signal); await entered; controller.abort();
  assert.equal((await first).status, 499);
  assert.ok((await h.instance.getCatalogState().status()).state.pending);
  finish();
  await Promise.all(h.tails);
  const result = await (await h.post()).json();
  assert.equal(result.status, 'unavailable'); assert.equal(h.calls.length, 1);
  assert.equal((await h.instance.getCatalogState().status()).state.authenticationRefused, true);
  assert.equal(h.instance.activeInspections, 0);
  onlyCatalogState(h);
});

test('actual Worker fixture response preserves selected history through parser, real store and cold restore', async () => {
  const requested52 = PAGE + '?variant=67896256463068';
  const selected60 = 'aya-ucp-variant-67896256594140';
  const originalNow = Date.now;
  let fullWire, partialWire, removedWire;
  try {
    // Simulated receipt times remain explicitly historical, not a live observation.
    Date.now = () => Date.parse('2026-11-18T03:44:31.669Z');
    const source = worker();
    fullWire = await (await source.post(PAGE)).json();
    Date.now = () => Date.parse('2026-11-18T03:45:31.669Z');
    partialWire = await (await source.post(requested52)).json();
    onlyCatalogState(source);
    const removal = worker(async request => {
      const body = await request.json(), replay = structuredClone(envelope); replay.id = body.id;
      replay.result.structuredContent.products[0].variants = replay.result.structuredContent.products[0].variants
        .filter(variant => variant.id !== 'gid://shopify/ProductVariant/67896256594140');
      return new Response(JSON.stringify(replay), {headers: {'content-type': 'application/json'}});
    });
    Date.now = () => Date.parse('2026-11-18T03:46:31.669Z');
    removedWire = await (await removal.post(PAGE)).json();
    onlyCatalogState(removal);
  } finally { Date.now = originalNow; }
  assert.equal(partialWire.products[0].offers.length, 1);
  assert.equal(partialWire.sourceUrl, requested52);
  for (const legacy of [false, true]) {
    const initial = initialState();
    const full = parseInspectResponse(fullWire, PAGE).products[0];
    initial.products[full.id] = full;
    initial.favoriteIds = [full.id]; initial.compareIds = [full.id];
    initial.selectedOfferIds[full.id] = selected60;
    const selected = full.offers.find(offer => offer.id === selected60);
    initial.targets[full.id] = {id: 'worker-fixture-target', productId: full.id, offerId: selected60,
      merchantId: selected.merchant.id, sourceUrl: selected.url, identity: {...selected.identity},
      variant: {...selected.variant}, destination: 'SA', targetTotalHalalas: 25000,
      createdAt: full.observedAt};
    const mobile = inspectionStore(initial);
    const fresh = inspectionStore();
    try {
      await mobile.settle(); await fresh.settle();
      const previous = mobile.current.state.products[full.id];
      const historical60 = previous.offers.find(offer => offer.id === selected60);
      const wire = structuredClone(partialWire);
      if (legacy) delete wire.provenance.offerObservation;
      const parsed = parseInspectResponse(wire, requested52);
      assert.equal(parsed.offerObservations[0].basis, legacy ? 'validated-legacy-aya-selector' : 'producer-declared');
      assert.strictEqual(parsed.offerObservations[0].product, parsed.products[0]);
      const accepted = await mobile.request().finish(parsed.products, parsed.offerObservations);
      assert.equal(accepted.length, 1);
      const merged = mobile.current.state.products[full.id];
      assert.equal(merged.offers.length, 6);
      assert.strictEqual(merged.offers.find(offer => offer.id === selected60), historical60);
      assert.equal(merged.offers[0].variant.size, '52');
      assert.equal(resolveProductOffer(merged, mobile.current.state.selectedOfferIds[full.id]).offer.variant.size, '60');
      assert.equal(mobile.persisted.selectedOfferIds[full.id], selected60);
      assert.deepEqual(mobile.persisted.favoriteIds, [full.id]);
      assert.deepEqual(mobile.persisted.compareIds, [full.id]);
      assert.deepEqual(mobile.persisted.targets[full.id], initial.targets[full.id]);
      assert.deepEqual(mobile.persisted.products[full.id], merged);
      assert.equal(JSON.stringify(mobile.persisted).includes('offerObservation'), false);
      assert.equal((await fresh.request().finish(parsed.products, parsed.offerObservations))[0].offers.length, 1);
      assert.equal(resolveProductOffer(fresh.persisted.products[full.id]).offer.variant.size, '52');
      const removed = parseInspectResponse(removedWire, PAGE);
      assert.ok(await mobile.request().finish(removed.products, removed.offerObservations));
      assert.equal(mobile.persisted.products[full.id].offers.length, 5);
      assert.equal(resolveProductOffer(mobile.persisted.products[full.id], selected60).selectionMissing, true);
      assert.deepEqual(mobile.persisted.targets[full.id], initial.targets[full.id]);
    } finally {mobile.dispose(); fresh.dispose();}
  }
});

test('candidate vendor copies are byte-identical to tested catalog sources', () => {
  for (const name of ['merchant-catalog.ts', 'aya-catalog-detail.ts'])
    assert.deepEqual(readFileSync(new URL('../vendor/nulaya/services/search/src/' + name, import.meta.url)),
      readFileSync(new URL('../../../services/search/src/' + name, import.meta.url)));
});

for (const [url, english, arabic] of [
  ['https://example.org/products/abaya', /shop.*not supported/i, /لا يدعم.*المتجر/],
  ['https://www.aya.app/collections/abayas', /product page/i, /صفحة المنتج/],
  [PAGE + '?variant=01', /product page/i, /صفحة المنتج/],
]) {
  test('uninspectable link gets a relevant shopping action: ' + url, async () => {
    const h = worker();
    const wire = await (await h.post(url)).json();
    const notice = inspectionNotice(parseInspectResponse(wire, url));
    assert.match(notice.en, english);
    assert.match(notice.ar, arabic);
    assert.doesNotMatch(notice.en, /try again later/i);
    assert.equal(h.calls.length, 0);
    onlyCatalogState(h);
  });
}

test('inspection carries the merchant wait from the route into both shopper notices', async () => {
  const h = worker(() => new Response(null, {status: 429, headers: {'retry-after': '121'}}));
  const wire = await (await h.post()).json();
  const parsed = parseInspectResponse(wire, SELECTED);
  assert.equal(parsed.retryAfterSeconds, 121);
  const notice = inspectionNotice(parsed);
  assert.match(notice.en, /121 seconds/);
  assert.match(notice.ar, /١٢١ ثانية/);
  assert.equal(h.calls.length, 1);
  onlyCatalogState(h);
});

for (const source of ['caller', 'deadline']) {
  test('search terminates with the correct status for ' + source, async context => {
    const h = worker();
    const deadline = new AbortController(), caller = new AbortController();
    context.mock.method(AbortSignal, 'timeout', ms => {
      assert.equal(ms, 16000);
      return deadline.signal;
    });
    const runtime = {prepare: async () => {}, search: {
      async search(query, locale, page, scope, {signal}) {
        (source === 'caller' ? caller : deadline).abort();
        assert.ok(signal.aborted);
        return {status: 'unavailable'};
      },
    }};
    h.instance.runtime = runtime;
    const url = h.env.NULAYA_PUBLIC_ORIGIN + '/v1/search?q=abaya&source=web';
    const response = await h.instance.fetch(new Request(url, {
      headers: {'x-dithar-client-ip': '192.0.2.37'}, signal: caller.signal,
    }));
    assert.equal(response.status, source === 'caller' ? 499 : 504);
    assert.equal((await response.json()).error, source === 'caller' ? 'request-cancelled' : 'search-timeout');
    assert.equal(h.instance.activeSearches, 0);
    assert.equal(h.instance.activeRequests, 0);
  });
}
