import test from 'node:test';
import assert from 'node:assert/strict';
import {SearchService} from '../src/search.ts';
import {createTavilyProvider, TavilyProviderError, TAVILY_ENDPOINT} from '../src/tavily.ts';

const BASE = 'https://provider.example.org';
const QUERY = 'black abaya';
const row = (language = 'en') => ({url: 'https://shop.example.org/black-abaya-' + language,
  title: 'Black abaya ' + language, content: 'A black abaya.', engine: 'offline-fixture'});
const explicitErrors = [
  {error: 'synthetic upstream unavailable'},
  {error: {code: 'synthetic_failure', message: 'Synthetic provider failure.'}},
  {errors: ['synthetic upstream unavailable']},
];
const benignErrors = [{error: null}, {error: ''}, {error: '  '}, {error: false}, {error: 0},
  {error: {}}, {errors: []}, {errors: null}];

test('explicit provider errors cannot become healthy empty indexed results', async () => {
  for (const failure of explicitErrors) {
    let calls = 0;
    const service = new SearchService({baseUrl: BASE, request: async () => {calls++; return {results: [], ...failure};}});
    const result = await service.search(QUERY, 'en', 1, 'web');
    assert.equal(calls, 2);
    assert.equal(result.status, 'unavailable', JSON.stringify(failure));
    assert.equal(result.results.length, 0);
    assert.ok(result.coverage.sources.every(source => source.status === 'unavailable'));
    assert.ok(result.warnings.includes('some-search-requests-unavailable'));
  }
});

test('a contradictory error envelope cannot contribute rows while a healthy sibling remains partial', async () => {
  const service = new SearchService({baseUrl: BASE, request: async (_url, context) =>
    context?.language === 'ar' ? {results: [row('ar')], error: 'synthetic upstream failure'}
      : {results: [row('en')]}});
  const result = await service.search(QUERY, 'en', 1, 'web');
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.results.map(item => item.url), [row('en').url]);
  assert.deepEqual(result.coverage.sources[0].queriedLanguages, ['en']);
});

test('benign empty error fields and genuine healthy empty observations remain valid', async () => {
  for (const fields of benignErrors) {
    const service = new SearchService({baseUrl: BASE, request: async () => ({results: [], ...fields})});
    const result = await service.search(QUERY, 'en', 1, 'web');
    assert.equal(result.status, 'ok', JSON.stringify(fields));
    assert.equal(result.results.length, 0);
  }
});

test('provider error envelopes never warm the empty query cache', async () => {
  let failed = true, calls = 0;
  const service = new SearchService({baseUrl: BASE, request: async (_url, context) => {
    calls++; return failed ? {results: [], error: 'synthetic failure'} : {results: [row(context?.language)]};
  }});
  const first = await service.search(QUERY, 'en', 1, 'web');
  failed = false;
  const recovered = await service.search(QUERY, 'en', 1, 'web');
  assert.equal(first.status, 'unavailable');
  assert.equal(calls, 4);
  assert.equal(recovered.status, 'ok');
  assert.equal(recovered.results.length, 2);
});

function logical() {
  const url = new URL(TAVILY_ENDPOINT);
  url.search = new URLSearchParams({q: QUERY, language: 'en', pageno: '1',
    format: 'json', categories: 'general', safesearch: '1'}).toString();
  return url;
}
function syntheticTavily(body: unknown) {
  let calls = 0, reservations = 0;
  const provider = createTavilyProvider({
    apiKey: 'tvly-OFFLINE-SYNTHETIC-INTEGRITY-KEY',
    budget: {kind: 'atomic-allowance', durability: 'durable', verificationReceipt: 'offline-synthetic-transport-only',
      reserve: async () => {reservations++; return {allowed: true};}},
    fetchImpl: async () => {calls++; return new Response(JSON.stringify(body), {headers: {'content-type': 'application/json'}});},
  });
  return {provider, counts: () => ({calls, reservations})};
}

test('Tavily rejects explicit HTTP200 failure envelopes without silently dropping their errors', async () => {
  for (const failure of explicitErrors) for (const results of [[], [row()]]) {
    const fixture = syntheticTavily({results, usage: {credits: 1}, ...failure});
    await assert.rejects(fixture.provider.request(logical(), {source: 'web', language: 'en', page: 1}),
      error => error instanceof TavilyProviderError && error.code === 'provider-invalid-data');
    assert.deepEqual(fixture.counts(), {calls: 1, reservations: 1});
  }
});

test('Tavily retains legitimate empty responses with benign error fields', async () => {
  for (const fields of benignErrors) {
    const fixture = syntheticTavily({results: [], usage: {credits: 1}, ...fields});
    assert.deepEqual(await fixture.provider.request(logical(), {source: 'web', language: 'en', page: 1}), {results: []});
    assert.deepEqual(fixture.counts(), {calls: 1, reservations: 1});
  }
});
