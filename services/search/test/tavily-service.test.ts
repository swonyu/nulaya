import test from 'node:test';
import assert from 'node:assert/strict';
import {SearchService} from '../src/search.ts';
import type {ProviderPolicy} from '../src/search.ts';
import {createTavilyProvider, TAVILY_POLICY} from '../src/tavily.ts';

const KEY = 'tvly-OFFLINE-INTEGRATION-KEY';
const FREE = {kind: 'provider-free-hard-cap', freePlan: true, paygoDisabled: true,
  verificationReceipt: 'offline-fixture:free-plan-and-no-paygo'} as const;
const QUERY = 'عبايات ملونة';
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
type Call = {url: string; body: Record<string, unknown>};
function make(reply?: (call: Call) => unknown | Promise<unknown>) {
  const calls: Call[] = [];
  const provider = createTavilyProvider({apiKey: KEY, budget: FREE, fetchImpl: async (url, init) => {
    const call = {url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown>}; calls.push(call);
    const source = Array.isArray(call.body.include_domains) ? call.body.include_domains[0] === 'instagram.com' ? 'instagram' : 'x' : 'web';
    const host = source === 'instagram' ? 'www.instagram.com' : source === 'x' ? 'twitter.com' : 'shop.example.org';
    const path = source === 'x' ? `/fixture_${call.body.language}/status/1` : `/p/${source}-${call.body.language}`;
    const data = reply ? await reply(call) : {results: [{url: `https://${host}${path}?utm_source=test`,
      title: `Synthetic abaya ${source}`, content: 'Synthetic search snippet'}], usage: {credits: 1}};
    return data instanceof Response ? data : new Response(JSON.stringify(data), {headers: {'content-type': 'application/json'}});
  }});
  const service = new SearchService(provider);
  return {calls, provider, service};
}

test('real service-to-adapter interface sends six jobs with actual provider languages and strict scopes', async () => {
  const {calls, service} = make();
  const response = await service.search(QUERY, 'en');
  assert.equal(calls.length, 6); assert.equal(response.status, 'ok'); assert.equal(response.results.length, 6);
  assert.deepEqual(calls.map(call => call.body.language), ['ar', 'en', 'ar', 'en', 'ar', 'en']);
  assert.deepEqual(calls.map(call => call.body.include_domains ?? []), [[], [], ['instagram.com'], ['instagram.com'], ['x.com', 'twitter.com'], ['x.com', 'twitter.com']]);
  assert.deepEqual(response.results.map(row => row.source), ['web', 'instagram', 'x', 'web', 'instagram', 'x']);
  assert.equal(response.language, 'en'); assert.equal(response.nextPage, null); assert.equal(response.coverage.complete, false);
  assert.ok(response.results.every(row => row.verification === 'search-result' && !row.url.includes('utm_source')));
  assert.deepEqual(response.coverage.queriedLanguages, ['ar', 'en']);
  assert.ok(calls.every(call => call.url === 'https://api.tavily.com/search'));
});

test('identical concurrent users and cross-scope/display-language requests do not share pending or cached results', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => {release = resolve;});
  const {calls, service} = make(async call => {
    await gate; const host = (call.body.include_domains as string[] | undefined)?.[0] ?? 'shop.example.org';
    const path = host === 'instagram.com' ? `/p/${call.body.language}` : host === 'x.com' ? `/fixture_${call.body.language}/status/1` : `/product/${call.body.language}`;
    return {results: [{url: `https://${host}${path}`, title: 'Independent abaya result', content: 'Search snippet'}]};
  });
  const pending = [service.search(QUERY, 'ar'), service.search(QUERY, 'ar'), service.search(QUERY, 'en'),
    service.search(QUERY, 'en', 1, 'web')];
  assert.equal(calls.length, 20); assert.equal(service.inFlight.size, 0);
  release(); const values = await Promise.all(pending);
  assert.ok(values.every(value => value.results.length > 0 && value.nextPage === null));
  values[0].results[0].engines.push('caller mutation');
  assert.ok(!values[1].results[0].engines.includes('caller mutation'));
  await service.search(QUERY, 'ar', 1, 'web'); assert.equal(calls.length, 22); assert.equal(service.inFlight.size, 0);
});

test('observations come from each independent request and are never renewed cached observations', async t => {
  const start = Date.parse('2026-11-17T16:24:00Z'); t.mock.timers.enable({apis: ['Date'], now: start});
  const {calls, service} = make(); const first = await service.search(QUERY, 'ar', 1, 'web');
  t.mock.timers.setTime(start + 50_000); const second = await service.search(QUERY, 'ar', 1, 'web');
  assert.equal(calls.length, 4); assert.notEqual(first.observedAt, second.observedAt);
  assert.ok(first.results.every(row => row.observedAt === new Date(start).toISOString()));
  assert.ok(second.results.every(row => row.observedAt === new Date(start + 50_000).toISOString()));
});

test('page two is rejected before provider cost, and a populated first page never fabricates another page', async () => {
  const {calls, service} = make(); const first = await service.search(QUERY, 'ar', 1, 'web');
  assert.ok(first.results.length > 0); assert.equal(first.nextPage, null); assert.equal(calls.length, 2);
  for (const page of [0, 2, 5, 1.5, NaN]) await assert.rejects(service.search(QUERY, 'ar', page, 'web'), /Page must be from 1 to 1/);
  assert.equal(calls.length, 2);
});

test('actual destination filtering remains authoritative over include-domains, provider labels and snippets', async () => {
  const {service} = make(() => ({results: [
    {url: 'https://shop.example.org/abaya', title: 'instagram.com', content: 'An Instagram claim'},
    {url: 'https://www.instagram.com/p/abaya', title: 'Synthetic social', content: 'A price claim'},
    {url: 'https://x.com/abaya/status/123', title: 'Synthetic X', content: 'A price claim'},
    {url: 'https://instagram.com.evil.example.org/abaya', title: 'Impersonated Instagram', content: 'Untrusted claim'},
    {url: 'http://127.0.0.1/private', title: 'Unsafe', content: 'Private'},
    {url: 'javascript:alert(1)', title: 'Unsafe scheme', content: 'Private'},
  ]}));
  const web = await service.search(QUERY, 'ar', 1, 'web');
  assert.equal(web.status, 'partial'); assert.ok(web.warnings.includes('source-result-filtered'));
  assert.deepEqual(web.results.map(row => row.url).sort(), ['https://instagram.com.evil.example.org/abaya', 'https://shop.example.org/abaya'].sort());
  const instagram = await service.search(QUERY, 'en', 1, 'instagram');
  assert.deepEqual(instagram.results.map(row => row.url), ['https://www.instagram.com/p/abaya']);
  const x = await service.search(QUERY, 'en', 1, 'x'); assert.deepEqual(x.results.map(row => row.url), ['https://x.com/abaya/status/123']);
  for (const response of [web, instagram, x]) {
    assert.equal(response.nextPage, null); assert.equal(response.coverage.complete, false);
    assert.ok(response.warnings.includes('search-snippets-are-not-verified-prices'));
    assert.ok(response.results.every(row => !row.url.includes('127.0.0.1') && row.verification === 'search-result'));
  }
});

test('empty Instagram/X responses stay empty with honest indexed-page coverage and working external links', async () => {
  const {calls, service} = make(() => ({results: []}));
  for (const source of ['instagram', 'x'] as const) {
    const response = await service.search(QUERY, 'ar', 1, source);
    assert.equal(response.status, 'ok'); assert.deepEqual(response.results, []); assert.equal(response.nextPage, null);
    assert.equal(response.coverage.complete, false); assert.equal(response.coverage.indexedPagesOnly, true);
    assert.equal(response.externalSearch.length, 2); assert.ok(response.externalSearch.every(link => new URL(link.url).protocol === 'https:'));
  }
  assert.equal(calls.length, 4);
});

test('missing production key/budget and explicit keyless exploration remain unconfigured to the app', async () => {
  for (const keyless of [false, true]) {
    let calls = 0;
    const provider = createTavilyProvider({...(keyless ? {mode: 'keyless-test' as const, allowKeylessTest: true,
      budget: {kind: 'keyless-test-only' as const, maximumRequests: 3}} : {}),
      fetchImpl: async () => {calls++; throw new Error('Offline test must not dispatch');}});
    const service = new SearchService(provider); const response = await service.search(QUERY, 'ar');
    assert.equal(provider.configured, false); assert.equal(Boolean(service.base), false); assert.equal(calls, 0);
    assert.equal(response.status, 'unconfigured'); assert.equal(response.nextPage, null); assert.deepEqual(response.results, []);
    assert.ok(response.warnings.includes('web-search-not-configured')); assert.equal(response.externalSearch.length, 2);
  }
});

test('provider auth/quota failures give unavailable source coverage; later app searches cannot trigger fallback or retries', async () => {
  for (const status of [401, 432, 429]) {
    const {calls, service} = make(() => new Response(JSON.stringify({error: KEY + ': DO NOT DISPLAY'}), {
      status, headers: {'content-type': 'application/json', 'retry-after': '120'},
    }));
    const first = await service.search(QUERY, 'ar', 1, 'web');
    assert.equal(first.status, 'unavailable'); assert.equal(calls.length, 2);
    assert.equal(first.coverage.sources[0].status, 'unavailable'); assert.equal(first.nextPage, null);
    const later = await service.search(QUERY, 'en', 1, 'web'); assert.equal(calls.length, 2); assert.equal(later.status, 'unavailable');
    assert.ok(!JSON.stringify(later).includes(KEY)); assert.ok(later.warnings.includes('some-search-requests-unavailable'));
  }
});

test('service snapshots policy and rejects malformed policy instead of silently enabling reuse', async () => {
  const policy = {...TAVILY_POLICY}; let calls = 0;
  const service = new SearchService({baseUrl: 'https://provider.example.org', policy,
    request: async (_, context) => {calls++; assert.ok(context); return {results: []};}});
  Object.assign(policy, {reuseQueries: true, shareSearches: true, maxPage: 5});
  await Promise.all([service.search(QUERY, 'ar'), service.search(QUERY, 'ar')]); assert.equal(calls, 12);
  await assert.rejects(service.search(QUERY, 'ar', 2), /Page must be from 1 to 1/);
  for (const bad of [{...TAVILY_POLICY, maxPage: 0}, {...TAVILY_POLICY, maxPage: 6},
    {...TAVILY_POLICY, reuseQueries: 'false'}, {...TAVILY_POLICY, shareSearches: undefined},
    {...TAVILY_POLICY, requestTimeoutMs: 9499}, {...TAVILY_POLICY, requestTimeoutMs: 10501},
    {...TAVILY_POLICY, requestTimeoutMs: NaN}])
    assert.throws(() => new SearchService({policy: bad as ProviderPolicy}), /Invalid search-provider policy/);
});

test('Tavily service awaits its two cleanup attempts through 10000 ms instead of reporting completion at 9500', async t => {
  const start = Date.now(); t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: start});
  let reserves = 0, fetches = 0, settlements = 0, done = false;
  const provider = createTavilyProvider({apiKey: KEY, budget: {kind: 'durable-account-gate',
    reserve: async () => {reserves++; return {allowed: true, attemptId: crypto.randomUUID(), leaseExpiresAt: Date.now() + 30_000};},
    settle: async () => {settlements++; return new Promise<void>(() => {});}},
    fetchImpl: async () => {fetches++; return new Promise<Response>(() => {});}});
  const service = new SearchService(provider);
  const pending = service.search(QUERY, 'ar', 1, 'web').then(result => {done = true; return result;});
  await flush(); assert.equal(reserves, 2); assert.equal(fetches, 2);
  t.mock.timers.tick(9000); await flush(); assert.equal(settlements, 2); assert.equal(done, false);
  t.mock.timers.tick(500); await flush(); assert.equal(settlements, 4); assert.equal(done, false);
  t.mock.timers.tick(499); await flush(); assert.equal(done, false);
  t.mock.timers.tick(1); assert.equal((await pending).status, 'unavailable');
  assert.equal(Date.now() - start, 10_000); assert.equal(fetches, 2); assert.equal(reserves, 2);
  assert.equal(provider.policy.requestTimeoutMs, 10_500);
});

test('the unchanged default Searx envelope still ends hanging requests at 9500 ms', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.now()});
  let done = false;
  const service = new SearchService({baseUrl: 'https://searx.example.org', request: async () => new Promise<unknown>(() => {})});
  const pending = service.search(QUERY, 'ar', 1, 'web').then(result => {done = true; return result;});
  await flush(); t.mock.timers.tick(9499); await flush(); assert.equal(done, false);
  t.mock.timers.tick(1); assert.equal((await pending).status, 'unavailable'); assert.equal(done, true);
});
