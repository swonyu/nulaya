import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Run the actual candidate Worker logic against source dependencies. This Node
// harness stubs only cloudflare:workers' base class; exact-workerd proof remains
// a separate release gate. Every outbound transport below is injected.
const originalFetch = globalThis.fetch;
const forbidden = [];
globalThis.fetch = async input => {forbidden.push(String(input)); throw new Error('Real outbound is forbidden.');};
after(() => {globalThis.fetch = originalFetch; assert.deepEqual(forbidden, []);});

const inspectorURL = new URL('../worker/fixed-aya-inspector.mjs', import.meta.url);
let inspectorSource = readFileSync(inspectorURL, 'utf8');
for (const name of ['network.ts', 'robots.ts', 'provider-cooldown.ts', 'inspect.ts', 'extract.ts']) {
  const literal = "'../vendor/nulaya/services/search/src/" + name + "'";
  assert.equal(inspectorSource.split(literal).length, 2);
  inspectorSource = inspectorSource.replace(literal, JSON.stringify(new URL('../../../services/search/src/' + name, import.meta.url).href));
}
const inspectorModule = 'data:text/javascript;base64,' + Buffer.from(inspectorSource).toString('base64');
const api = await import(inspectorModule);
const entryURL = new URL('../worker/index.mjs', import.meta.url);
let entry = readFileSync(entryURL, 'utf8');
const cloudflareImport = "import {DurableObject} from 'cloudflare:workers';";
assert.equal(entry.split(cloudflareImport).length, 2);
entry = entry.replace(cloudflareImport, 'class DurableObject {constructor(ctx, env) {this.ctx = ctx; this.env = env;}}');
entry = entry.replace(/from (['"])(\.\.?\/[^'"]+)\1/g, (_match, _quote, path) =>
  'from ' + JSON.stringify(path === './fixed-aya-inspector.mjs' ? inspectorModule : new URL(path, entryURL).href));
const {createWorkerModule} = await import('data:text/javascript;base64,' + Buffer.from(entry).toString('base64'));

const SEERA = 'https://seerashop.com';
const AYA = 'https://www.aya.app';
const PAGE = SEERA + '/products/fixture-s798';
const ROBOTS = SEERA + '/robots.txt';
const allow = () => new Response('User-agent: DitharBot\nAllow: /products/\nDisallow: /checkout\n',
  {headers: {'content-type': 'text/plain'}});
function product(origin = SEERA) {
  const url = origin + '/products/fixture-s798';
  const data = {'@context': 'https://schema.org', '@type': 'ProductGroup', name: 'Fixture abaya',
    hasVariant: [50, 52].map(size => ({'@type': 'Product', name: 'Fixture abaya / ' + size,
      sku: 'FIXTURE-' + size, offers: {'@type': 'Offer', price: '157.00', priceCurrency: 'SAR',
        availability: 'https://schema.org/InStock', url: url + '?variant=' + size}}))};
  return new Response('<script type="application/ld+json">' + JSON.stringify(data) + '</script>',
    {headers: {'content-type': 'text/html'}});
}
function inspector(transport, options = {}) {
  return new api.FixedSeeraInspector({minHostIntervalMs: 0, transport, ...options});
}
function requestContract(request, allowed) {
  assert.ok(allowed.includes(request.url), 'Unexpected URL: ' + request.url);
  assert.equal(request.method, 'GET');
  assert.equal(request.redirect, 'manual');
  assert.equal(request.cache, 'no-store');
  assert.equal(request.headers.get('user-agent'), 'DitharBot/0.1 (product comparison; respects robots.txt)');
  assert.equal(request.headers.get('accept-encoding'), 'identity');
  assert.equal(request.headers.has('cookie'), false);
  assert.equal(request.headers.has('authorization'), false);
}
function worker(transport, flags = {}) {
  const counts = {provider: 0, storage: 0};
  const implementation = createWorkerModule({
    merchantTransport: transport,
    providerTransport: () => {counts.provider++; throw new Error('Provider forbidden.');},
  });
  const storage = new Proxy({}, {get() {counts.storage++; throw new Error('Storage is forbidden for product inspection.');}});
  const env = {NULAYA_PUBLIC_ORIGIN: 'https://nulaya-fixture.example',
    NULAYA_WORKER_ENABLED: 'true', NULAYA_CONTAINER_ENABLED: 'false', SEARCH_PROVIDER: 'disabled',
    NULAYA_CORS_ORIGINS: '', ...flags};
  const instance = new implementation.NulayaSearchContainer({storage}, env);
  const post = url => instance.fetch(new Request(env.NULAYA_PUBLIC_ORIGIN + '/v1/inspect', {
    method: 'POST', headers: {'content-type': 'application/json', 'x-dithar-client-ip': '192.0.2.17'},
    body: JSON.stringify({url}),
  }));
  return {instance, post, counts, env};
}

test('Seera enablement regression: the actual Worker route admits only the explicitly enabled second origin', async () => {
  const calls = [];
  const w = worker(async request => {
    requestContract(request, [ROBOTS, PAGE]); calls.push(request.url);
    return request.url === ROBOTS ? allow() : product();
  }, {NULAYA_SEERA_INSPECTION_ENABLED: 'true'});
  const response = await w.post(PAGE), result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.products.map(p => p.offers[0].identity.merchantSku), ['FIXTURE-50', 'FIXTURE-52']);
  assert.deepEqual(calls, [ROBOTS, PAGE]);
  assert.deepEqual(w.counts, {provider: 0, storage: 0});
});

test('Seera activation remains false in the checked-in configuration', () => {
  const config = JSON.parse(readFileSync(new URL('../wrangler.workers-only.json', import.meta.url), 'utf8'));
  assert.equal(config.vars.NULAYA_SEERA_INSPECTION_ENABLED, 'false');
  assert.equal(config.vars.NULAYA_AYA_INSPECTION_ENABLED, 'false');
  assert.equal(config.vars.NULAYA_CONTAINER_ENABLED, 'false');
});

test('fixed origins and canonical path guards retain Aya policy and refuse Seera aliases or query expansion', () => {
  assert.equal(api.AYA_ORIGIN, AYA);
  assert.equal(api.SEERA_ORIGIN, SEERA);
  assert.equal(api.ayaProductURL(AYA + '/en/products/mwt5284').href, AYA + '/en/products/mwt5284');
  assert.equal(api.seeraProductURL(PAGE).href, PAGE);
  assert.equal(api.seeraProductURL(PAGE + '?utm_source=fixture#detail').href, PAGE);
  for (const invalid of [
    AYA + '/products/fixture-s798', 'https://www.seerashop.com/products/fixture',
    'https://seerashop.com.evil.invalid/products/fixture', 'https://127.0.0.1/products/fixture',
    'http://seerashop.com/products/fixture', 'https://user:pass@seerashop.com/products/fixture',
    'https://seerashop.com:444/products/fixture', SEERA + '/collections/x',
    SEERA + '/en/products/fixture', SEERA + '/products/a/b', SEERA + '/products/..',
    SEERA + '/products/%2e%2e', SEERA + '/products/a%2fb', SEERA + '/products/a%5cb',
    SEERA + '/products/%252e', SEERA + '/products/' + 'x'.repeat(201),
    PAGE + '?variant=50', PAGE + '?redirect=https://other.example',
  ]) assert.throws(() => api.seeraProductURL(invalid), undefined, invalid);
  assert.throws(() => api.ayaProductURL(PAGE));
});

test('permitted Seera fixture preserves declared variant-product identities, unknown dimensions and exact cached result', async () => {
  const calls = [];
  const i = inspector(async request => {
    requestContract(request, [ROBOTS, PAGE]); calls.push(request.url);
    return request.url === ROBOTS ? allow() : product();
  });
  const first = await i.inspect(PAGE), second = await i.inspect(PAGE);
  assert.equal(first.status, 'ok');
  assert.equal(first.products.length, 2);
  for (const [n, p] of first.products.entries()) {
    assert.equal(p.offers.length, 1);
    const offer = p.offers[0], size = [50, 52][n];
    assert.deepEqual(offer.identity, {merchantSku: 'FIXTURE-' + size});
    assert.deepEqual(offer.variant, {}, 'Do not derive dimensions from a title.');
    assert.equal(offer.url, PAGE + '?variant=' + size);
    assert.equal(offer.merchant.id, 'seerashop.com');
    assert.deepEqual(offer.price, {amountHalalas: 15700, currency: 'SAR', vat: 'unknown'});
    assert.equal(offer.shipping.amountHalalas, null);
  }
  assert.deepEqual(first, second);
  assert.deepEqual(calls, [ROBOTS, PAGE]);
  second.products[0].title.en = 'caller mutation';
  assert.deepEqual(await i.inspect(PAGE), first);
});

test('existing Aya inspector exports still use only Aya and preserve success behavior', async () => {
  const calls = [], page = AYA + '/products/fixture-s798';
  const i = new api.FixedAyaInspector({minHostIntervalMs: 0, transport: async request => {
    requestContract(request, [AYA + '/robots.txt', page]); calls.push(request.url);
    return request.url.endsWith('/robots.txt') ? allow() : product(AYA);
  }});
  assert.equal((await i.inspect(page)).status, 'ok');
  await assert.rejects(i.inspect(PAGE), error => error.code === 'inspection-source-not-supported');
  assert.deepEqual(calls, [AYA + '/robots.txt', page]);
  assert.equal(typeof api.fetchAya, 'function');
  assert.equal(api.AYA_CAPABILITY, 'limited-aya-product-pages-not-probed');
});

for (const status of [401, 403, 429]) {
  test('Seera robots ' + status + ' fails closed and negatively caches across distinct products', async () => {
    const calls = [];
    const i = inspector(async request => {
      requestContract(request, [ROBOTS]); calls.push(request.url); return new Response('', {status});
    });
    for (const url of [PAGE, SEERA + '/products/second']) {
      const result = await i.inspect(url);
      assert.equal(result.status, 'unavailable');
      assert.deepEqual(result.warnings, ['robots-unavailable']);
      assert.deepEqual(result.products, []);
    }
    assert.deepEqual(calls, [ROBOTS]);
  });
}
test('Seera parsed Disallow remains blocked with one robots call and zero product calls', async () => {
  const calls = [];
  const i = inspector(async request => {
    requestContract(request, [ROBOTS]); calls.push(request.url);
    return new Response('User-agent: *\nDisallow: /products/\n', {headers: {'content-type': 'text/plain'}});
  });
  for (const url of [PAGE, SEERA + '/products/second']) {
    const result = await i.inspect(url);
    assert.equal(result.status, 'blocked'); assert.deepEqual(result.warnings, ['robots-blocked']);
  }
  assert.deepEqual(calls, [ROBOTS]);
});

test('existing robots HTML/encoding rejection and redirect refusal remain before product dispatch', async () => {
  for (const fixture of [
    () => new Response('<html>challenge</html>', {headers: {'content-type': 'text/html'}}),
    () => new Response('<!doctype html>challenge', {headers: {'content-type': 'text/plain'}}),
    () => new Response('User-agent: *\nAllow: /\n', {headers: {'content-type': 'text/plain', 'content-encoding': 'gzip'}}),
    () => new Response('', {status: 302, headers: {location: 'https://other.invalid/robots.txt'}}),
  ]) {
    const calls = [];
    const result = await inspector(async request => {
      requestContract(request, [ROBOTS]); calls.push(request.url); return fixture();
    }).inspect(PAGE);
    assert.equal(result.status, 'unavailable'); assert.deepEqual(result.warnings, ['robots-unavailable']);
    assert.deepEqual(calls, [ROBOTS]);
  }
});

test('missing robots404 is handled by the existing policy before the sole product GET', async () => {
  const calls = [];
  const result = await inspector(async request => {
    requestContract(request, [ROBOTS, PAGE]); calls.push(request.url);
    return request.url === ROBOTS ? new Response('', {status: 404}) : product();
  }).inspect(PAGE);
  assert.equal(result.status, 'ok'); assert.deepEqual(calls, [ROBOTS, PAGE]);
});

test('product redirects never dispatch a follow-up even to the same fixed origin', async () => {
  for (const target of [SEERA + '/products/other', AYA + '/products/other', 'https://127.0.0.1/private']) {
    const calls = [];
    const result = await inspector(async request => {
      requestContract(request, [ROBOTS, PAGE]); calls.push(request.url);
      return request.url === ROBOTS ? allow() : new Response('', {status: 302, headers: {location: target}});
    }).inspect(PAGE);
    assert.equal(result.status, 'unavailable');
    assert.deepEqual(result.warnings, ['source-redirect-not-supported']);
    assert.deepEqual(calls, [ROBOTS, PAGE]);
  }
});

test('page and header opt-outs reject otherwise valid product data', async () => {
  for (const kind of ['header', 'page']) {
    const calls = [];
    const result = await inspector(async request => {
      requestContract(request, [ROBOTS, PAGE]); calls.push(request.url);
      if (request.url === ROBOTS) return allow();
      const p = product(), text = await p.text();
      return new Response((kind === 'page' ? '<meta name="robots" content="none">' : '') + text,
        {headers: {'content-type': 'text/html', ...(kind === 'header' ? {'x-robots-tag': 'noarchive'} : {})}});
    }).inspect(PAGE);
    assert.equal(result.status, 'blocked'); assert.deepEqual(result.warnings, ['source-robots-directive']);
    assert.deepEqual(result.products, []); assert.deepEqual(calls, [ROBOTS, PAGE]);
  }
});

test('product401/403/429 access refusal never becomes a product or retries', async () => {
  for (const status of [401, 403, 429]) {
    const calls = [];
    const result = await inspector(async request => {
      requestContract(request, [ROBOTS, PAGE]); calls.push(request.url);
      return request.url === ROBOTS ? allow() : new Response('', {status});
    }).inspect(PAGE);
    assert.equal(result.status, 'blocked'); assert.deepEqual(result.warnings, ['source-access-limited']);
    assert.deepEqual(result.products, []); assert.deepEqual(calls, [ROBOTS, PAGE]);
  }
});

test('content encoding/type, header and advertised body bounds are retained', async () => {
  for (const [response, warning] of [
    [() => new Response('{}', {headers: {'content-type': 'application/json'}}), 'unsupported-content-type'],
    [() => new Response('x', {headers: {'content-type': 'text/html', 'content-encoding': 'gzip'}}), 'unsupported-content-encoding'],
    [() => new Response('x', {headers: {'content-type': 'text/html', 'x-large': 'x'.repeat(17000)}}), 'source-headers-too-large'],
    [() => new Response('x', {headers: {'content-type': 'text/html', 'content-length': String(8 * 1024 * 1024 + 1)}}), 'response-too-large'],
  ]) {
    const calls = [];
    const result = await inspector(async request => {
      requestContract(request, [ROBOTS, PAGE]); calls.push(request.url);
      return request.url === ROBOTS ? allow() : response();
    }).inspect(PAGE);
    assert.deepEqual(result.products, []); assert.deepEqual(result.warnings, [warning]);
    assert.deepEqual(calls, [ROBOTS, PAGE]);
  }
});

test('cancelled callers dispatch nothing, and timed-out policy work cannot trigger product requests', async () => {
  const cancelled = new AbortController(); cancelled.abort();
  let calls = 0;
  const i = inspector(async () => {calls++; return allow();});
  await assert.rejects(i.inspect(PAGE, {signal: cancelled.signal}), error => error.code === 'request-cancelled');
  assert.equal(calls, 0);
  let cancelledBody = false;
  const slow = inspector(async request => {
    requestContract(request, [ROBOTS]); calls++;
    await new Promise(resolve => setTimeout(resolve, 25));
    return new Response(new ReadableStream({cancel() {cancelledBody = true;}}),
      {headers: {'content-type': 'text/plain'}});
  }, {timeoutMs: 5});
  const result = await slow.inspect(PAGE);
  assert.equal(result.status, 'unavailable'); assert.deepEqual(result.warnings, ['timeout']);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(calls, 1); assert.equal(cancelledBody, true);
});

test('disabled or unknown merchant routes perform no merchant/provider/storage work', async () => {
  for (const flags of [{}, {NULAYA_AYA_INSPECTION_ENABLED: 'true'}, {NULAYA_SEERA_INSPECTION_ENABLED: 'false'}]) {
    let calls = 0;
    const w = worker(async () => {calls++; throw new Error('Disabled route dispatched.');}, flags);
    const result = await (await w.post(PAGE)).json();
    assert.equal(result.status, 'unavailable'); assert.deepEqual(result.products, []);
    assert.equal(calls, 0); assert.deepEqual(w.counts, {provider: 0, storage: 0});
  }
  let calls = 0;
  const w = worker(async () => {calls++; throw new Error('Unknown merchant dispatched.');},
    {NULAYA_SEERA_INSPECTION_ENABLED: 'true', NULAYA_AYA_INSPECTION_ENABLED: 'true'});
  const result = await (await w.post('https://other-merchant.example.org/products/item')).json();
  assert.equal(result.status, 'unavailable'); assert.deepEqual(result.warnings, ['inspection-source-not-supported']);
  assert.equal(calls, 0); assert.deepEqual(w.counts, {provider: 0, storage: 0});
});

test('health lists only configured fixed origins without merchant probes', async () => {
  for (const [flags, origins, capability] of [
    [{}, undefined, 'unavailable-secure-transport-not-configured'],
    [{NULAYA_AYA_INSPECTION_ENABLED: 'true'}, [AYA], 'limited-aya-product-pages-not-probed'],
    [{NULAYA_SEERA_INSPECTION_ENABLED: 'true'}, [SEERA], 'limited-seera-product-pages-not-probed'],
    [{NULAYA_AYA_INSPECTION_ENABLED: 'true', NULAYA_SEERA_INSPECTION_ENABLED: 'true'},
      [AYA, SEERA], 'limited-aya-and-seera-product-pages-not-probed'],
  ]) {
    let calls = 0;
    const w = worker(async () => {calls++; throw new Error('Health probed merchant.');}, flags);
    w.instance.getRuntime = () => ({health: async () => ({provider: 'disabled'})});
    const result = await (await w.instance.fetch(new Request(w.env.NULAYA_PUBLIC_ORIGIN + '/health',
      {headers: {'x-dithar-client-ip': '192.0.2.17'}}))).json();
    assert.deepEqual(result.merchantInspectionOrigins, origins);
    assert.equal(result.merchantInspection, capability);
    assert.equal(calls, 0); assert.deepEqual(w.counts, {provider: 0, storage: 0});
  }
});


test('one shared Worker admission slot covers simultaneous Aya and Seera requests', {timeout: 2000}, async () => {
  const calls = [], ayaPage = AYA + '/products/fixture-s798';
  let release, started;
  const waiting = new Promise(resolve => {started = resolve;});
  const w = worker(async request => {
    requestContract(request, [AYA + '/robots.txt', ayaPage]); calls.push(request.url);
    if (request.url === AYA + '/robots.txt') return allow();
    return new Promise(resolve => {release = () => resolve(product(AYA)); started();});
  }, {NULAYA_AYA_INSPECTION_ENABLED: 'true', NULAYA_SEERA_INSPECTION_ENABLED: 'true'});
  const first = w.post(ayaPage);
  await waiting;
  const second = await w.post(PAGE);
  assert.equal(second.status, 503); assert.equal(second.headers.get('retry-after'), '2');
  assert.equal((await second.json()).error, 'busy');
  release();
  assert.equal((await (await first).json()).status, 'ok');
  assert.deepEqual(calls, [AYA + '/robots.txt', ayaPage]);
  assert.deepEqual(w.counts, {provider: 0, storage: 0});
});

test('shared production inspector keeps robots policies origin-scoped and one bounded cache', async () => {
  const calls = [], ayaPage = AYA + '/products/fixture-s798';
  const i = new api.FixedMerchantInspector({minHostIntervalMs: 0, transport: async request => {
    requestContract(request, [AYA + '/robots.txt', ayaPage, ROBOTS]); calls.push(request.url);
    if (request.url === ROBOTS)
      return new Response('User-agent: *\nDisallow: /\n', {headers: {'content-type': 'text/plain'}});
    return request.url.endsWith('/robots.txt') ? allow() : product(AYA);
  }});
  const aya = await i.inspect(ayaPage);
  assert.equal(aya.status, 'ok');
  const seera = await i.inspect(PAGE);
  assert.equal(seera.status, 'blocked'); assert.deepEqual(seera.warnings, ['robots-blocked']);
  assert.deepEqual(await i.inspect(ayaPage), aya);
  assert.equal(i.cache.size, 1);
  assert.equal(i.robotsCache.size, 2);
  assert.deepEqual(calls, [AYA + '/robots.txt', ayaPage, ROBOTS]);
});
