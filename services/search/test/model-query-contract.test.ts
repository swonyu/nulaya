import test from 'node:test';
import assert from 'node:assert/strict';
import {SearchService} from '../src/search.ts';
import {createTavilyProvider, TAVILY_BASE_URL} from '../src/tavily.ts';
import type {ProviderJobContext} from '../src/search.ts';

// Offline request/accounting evidence only. The provider method below is an
// injected in-memory response; no network transport or credentials are used.
// exact_match is documented at:
// https://docs.tavily.com/documentation/api-reference/endpoint/search
function make(rows: Array<{url: string; title: string}> = []) {
  const bodies: Record<string, unknown>[] = [], attempts = new Set<string>(), settled = new Set<string>();
  const provider = createTavilyProvider({apiKey: 'tvly-OFFLINE-MODEL-CONTRACT', budget: {kind: 'durable-account-gate',
    reserve: async ({credits}) => {
      assert.equal(credits, 1);
      const attemptId = crypto.randomUUID(); attempts.add(attemptId);
      return {allowed: true, attemptId, leaseExpiresAt: Date.now() + 30_000};
    },
    settle: async ({attemptId, outcome}) => {
      assert.ok(attempts.has(attemptId)); assert.ok(!settled.has(attemptId));
      assert.deepEqual(outcome, {kind: 'complete'}); settled.add(attemptId);
    },
  }, fetchImpl: async (url, options) => {
    assert.equal(String(url), 'https://api.tavily.com/search');
    const body = JSON.parse(String(options?.body)) as Record<string, unknown>; bodies.push(body);
    return new Response(JSON.stringify({results: rows, usage: {credits: 1}}), {headers: {'content-type': 'application/json'}});
  }});
  return {provider, service: new SearchService(provider), bodies, attempts, settled};
}

test('explicit model quoting preserves entered code and sends the same six basic jobs with exact_match', async t => {
  for (const [query, code] of [
    ['آية MWT5284', 'MWT5284'], ['AYA mWt_5284 abaya', 'mWt_5284'],
    ['AYA BLACK-5284 abaya', 'BLACK-5284'], ['موديل A05', 'A05'],
    ['آية MWT٥٢٨٤', 'MWT٥٢٨٤'], ['AYA "MWT5284" abaya', 'MWT5284'],
  ]) {
    const {service, bodies, attempts, settled} = make();
    const response = await service.search(query, 'ar');
    assert.equal(bodies.length, 6); assert.equal(attempts.size, 6); assert.equal(settled.size, 6);
    assert.equal(response.query, query); assert.equal(response.status, 'ok');
    assert.deepEqual(response.coverage.queries, bodies.map(body => body.query));
    assert.deepEqual(bodies.map(body => body.language), ['ar', 'en', 'ar', 'en', 'ar', 'en']);
    for (const body of bodies) {
      assert.equal(body.exact_match, true); assert.equal(body.search_depth, 'basic'); assert.equal(body.auto_parameters, false);
      assert.equal(body.max_results, 20); assert.equal(body.chunks_per_source, 1); assert.equal(body.include_usage, true);
      assert.equal(body.filter_by_language, false); assert.equal(body.country, 'saudi arabia');
      assert.equal(body.include_answer, false); assert.equal(body.include_raw_content, false);
      assert.ok(String(body.query).includes(`"${code}"`), 'Case, digits, separators and model text must not be translated.');
      assert.ok(!String(body.query).includes(`""${code}""`), 'An already quoted model must not gain duplicate quotes.');
    }
    assert.deepEqual(bodies.map(body => body.include_domains ?? []), [[], [], ['instagram.com'], ['instagram.com'], ['x.com', 'twitter.com'], ['x.com', 'twitter.com']]);
    assert.ok(bodies.slice(2).every(body => body.include_domains_mode === 'restrict'));
    t.diagnostic(JSON.stringify({query, firstActualBody: bodies[0], queries: bodies.map(body => body.query), reserved: attempts.size, settled: settled.size, externalCalls: 0}));
  }
});

test('season/year descriptions keep topical collection results and do not opt into model matching', async () => {
  for (const query of ['Ramadan2026 abaya', 'Eid2026 abaya', 'SS26 abaya', 'AW2026 abaya', 'FW26 abaya',
    'Spring2026 abaya', 'Summer26 abaya', 'رمضان2026 عباية', 'عيد2026 عباية', 'عباية SS٢٦']) {
    const {service, bodies, attempts, settled} = make([{url: 'https://merchant.example.org/collections/new', title: 'Abaya collection'}]);
    const response = await service.search(query, 'en', 1, 'web');
    assert.equal(response.results.length, 1, query); assert.equal(response.status, 'ok', query);
    assert.equal(bodies.length, 2); assert.equal(attempts.size, 2); assert.equal(settled.size, 2);
    assert.ok(bodies.every(body => !('exact_match' in body)), query);
  }
});

test('real model codes stay strict, including year-shaped models and explicitly labeled seasonal/size codes', async () => {
  for (const [query, code] of [['MWT5284 abaya', 'MWT5284'], ['MWT2026 abaya', 'MWT2026'],
    ['model SS26 abaya', 'SS26'], ['SKU: Eid2026 abaya', 'Eid2026'], ['كود S54 عباية', 'S54']]) {
    const wrong = make([{url: 'https://merchant.example.org/collections/new', title: 'Abaya collection'}]);
    const rejected = await wrong.service.search(query, 'en', 1, 'web');
    assert.equal(rejected.results.length, 0, query); assert.equal(rejected.status, 'partial', query);
    assert.ok(wrong.bodies.every(body => body.exact_match === true && String(body.query).includes(`"${code}"`)), query);
    assert.equal(wrong.attempts.size, 2); assert.equal(wrong.settled.size, 2);
    const right = make([{url: 'https://merchant.example.org/item', title: `${code} abaya`}]);
    assert.equal((await right.service.search(query, 'en', 1, 'web')).results.length, 1, query);
  }
});

test('generic quotes, unmatched quotes and size/currency descriptions keep previous request semantics', async () => {
  for (const query of ['"black crepe" abaya', '"black crepe" MWT5284 abaya', 'AYA "MWT5284 abaya', 'abaya S54 SAR300', 'abaya "Ramadan2026"']) {
    const {service, bodies, attempts, settled} = make();
    await service.search(query, 'en', 1, 'web');
    assert.equal(bodies.length, 2); assert.equal(attempts.size, 2); assert.equal(settled.size, 2);
    assert.ok(bodies.every(body => !('exact_match' in body)), query);
  }
});

test('a malformed exact-model context fails before any reserve or provider dispatch', async () => {
  const {provider, bodies, attempts} = make();
  const url = new URL(TAVILY_BASE_URL + '/search');
  for (const [key, value] of Object.entries({q: '"MWT5284" abaya', language: 'en', pageno: '1', format: 'json', categories: 'general', safesearch: '1'})) url.searchParams.set(key, value);
  await assert.rejects(provider.request(url, {source: 'web', language: 'en', page: 1, exactModelMatch: 'true'} as unknown as ProviderJobContext),
    {code: 'provider-invalid-request'});
  assert.equal(attempts.size, 0); assert.equal(bodies.length, 0);
});
