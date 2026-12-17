import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SearchService, defaultProviderRequest } from '../src/search.ts';
import { createDitharServer } from '../src/server.ts';
import { createTavilyProvider } from '../src/tavily.ts';

type Body = {
  status: string; results: {url: string; observedAt: string; title: string}[]; observedAt: string;
  warnings: string[]; externalSearch: unknown[];
  providerCooldown?: {allRequestsLimited: boolean; retryAfterSeconds?: number};
  coverage: {complete: boolean; sources: {source: string; status: string}[]};
};
type Reply = {status: number; headers?: Record<string, string>; body?: unknown};
const FREE = {kind: 'provider-free-hard-cap', freePlan: true, paygoDisabled: true,
  verificationReceipt: 'offline-fixture:no-real-account-or-key'} as const;
const row = {url: 'https://shop.example.org/abaya', title: 'Fixture black abaya', content: 'Synthetic search observation'};
async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
async function app(service: SearchService) {
  const server = createDitharServer({search: service, corsOrigins: [], trustedProxyIPs: [], maxPerMinute: 1000});
  const base = await listen(server);
  return {server, async get(query = 'black abaya', source = 'web', language = 'en') {
    const response = await fetch(base + '/v1/search?q=' + encodeURIComponent(query) + '&source=' + source + '&language=' + language);
    const body = await response.json() as Body;
    return {status: response.status, wait: response.headers.get('retry-after'), cache: response.headers.get('cache-control'), body};
  }};
}
async function searx(reply: (url: URL) => Reply | Promise<Reply>, explicitDefault = false) {
  const calls: URL[] = [];
  const upstream = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://fixture.invalid');
    calls.push(url);
    const result = await reply(url);
    response.writeHead(result.status, {'Content-Type': 'application/json', ...result.headers});
    response.end(JSON.stringify(result.body ?? {error: 'private-fixture-detail'}));
  });
  const baseUrl = await listen(upstream);
  const service = new SearchService({baseUrl, ...(explicitDefault ? {request: defaultProviderRequest} : {})});
  const application = await app(service);
  return {calls, service, ...application, async stop() {await close(application.server); await close(upstream);}};
}

test('actual Tavily adapter and HTTP route retain120s across scopes, suppress repeat dispatch and recover after expiry', async context => {
  let now = Date.now();
  context.mock.method(Date, 'now', () => now);
  for (const source of ['all', 'web', 'instagram', 'x']) {
    let calls = 0, healthy = false;
    const provider = createTavilyProvider({apiKey: 'OFFLINE-SYNTHETIC-KEY', budget: FREE,
      clock: {now: () => now, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: h => clearTimeout(h as ReturnType<typeof setTimeout>)},
      fetchImpl: async () => {calls++; return healthy
        ? Response.json({results: []})
        : new Response('private-upstream-message', {status: 429, headers: {'Retry-After': '120'}});}});
    const application = await app(new SearchService(provider));
    try {
      const first = await application.get('black abaya', source);
      assert.equal(first.status, 429);
      assert.equal(first.wait, '120');
      assert.equal(first.cache, 'no-store');
      assert.equal(first.body.status, 'unavailable');
      assert.deepEqual(first.body.providerCooldown, {allRequestsLimited: true, retryAfterSeconds: 120});
      assert.equal(first.body.coverage.complete, false);
      assert.equal(first.body.externalSearch.length, 2);
      const dispatched = source === 'all' ? 6 : 2;
      assert.equal(calls, dispatched);
      now += 10_000;
      assert.equal((await application.get('another abaya', source)).wait, '110');
      assert.equal(calls, dispatched, 'The actual adapter retains its own cooldown');
      now += 111_000; healthy = true;
      const recovered = await application.get('another abaya', source);
      assert.equal(recovered.status, 200);
      assert.equal(recovered.body.status, 'ok');
      assert.equal(recovered.wait, null);
      assert.equal(calls, dispatched * 2);
      assert.equal(JSON.stringify(first.body).includes('private-upstream-message'), false);
    } finally {await close(application.server);}
  }
});

test('mixed Tavily success keeps rows200partial; a cooldown plus auth failure stays200unavailable', async () => {
  for (const other of ['healthy', 'auth'] as const) {
    const provider = createTavilyProvider({apiKey: 'OFFLINE-SYNTHETIC-KEY', budget: FREE,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        return body.language === 'ar' ? new Response('private-rate-message', {status: 429, headers: {'Retry-After': '120'}})
          : other === 'healthy' ? Response.json({results: [row]}) : new Response('private-auth-message', {status: 401});
      }});
    const application = await app(new SearchService(provider));
    try {
      const value = await application.get();
      assert.equal(value.status, 200);
      assert.equal(value.wait, null);
      assert.equal(value.body.status, other === 'healthy' ? 'partial' : 'unavailable');
      assert.equal(value.body.results.length, other === 'healthy' ? 1 : 0);
      assert.equal(value.body.providerCooldown?.allRequestsLimited, false);
      assert.equal(value.body.providerCooldown?.retryAfterSeconds, 120);
      assert.ok(value.body.warnings.includes('provider-rate-limited'));
      assert.ok(value.body.warnings.includes('some-search-requests-unavailable'));
      assert.equal(value.body.coverage.sources[0].status, other === 'healthy' ? 'partial' : 'unavailable');
      assert.equal(JSON.stringify(value.body).includes('private-'), false);
    } finally {await close(application.server);}
  }
});

test('real default-provider HTTP429 honors delta-seconds and HTTP-date, bounds explicit retry and permits expiry recovery', async context => {
  let now = Date.now();
  context.mock.method(Date, 'now', () => now);
  for (const dateForm of [false, true]) {
    now = Math.floor(now / 1000) * 1000;
    const header = dateForm ? new Date(now + 120_000).toUTCString() : '120';
    let healthy = false;
    const fixture = await searx(() => healthy ? {status: 200, body: {results: [row]}}
      : {status: 429, headers: {'Retry-After': header}}, dateForm);
    try {
      const first = await fixture.get();
      assert.equal(first.status, 429);
      assert.equal(first.wait, '120');
      assert.equal(fixture.calls.length, 2);
      now += 30_000;
      const second = await fixture.get('another abaya');
      assert.equal(second.status, 429);
      assert.equal(second.wait, '90');
      assert.equal(fixture.calls.length, 2, 'No default-provider redispatch during a known cooldown');
      now += 91_000; healthy = true;
      const recovered = await fixture.get('another abaya');
      assert.equal(recovered.status, 200);
      assert.equal(recovered.body.status, 'ok');
      assert.equal(recovered.body.results.length, 1);
      assert.equal(fixture.calls.length, 4);
      assert.equal(fixture.service.inFlight.size, 0);
    } finally {await fixture.stop();}
  }
});

test('healthy cached observations remain usable during another query cooldown and another backend is isolated', async () => {
  const first = await searx(url => url.searchParams.get('q')!.includes('cached')
    ? {status: 200, body: {results: [row]}} : {status: 429, headers: {'Retry-After': '120'}});
  const second = await searx(() => ({status: 200, body: {results: [row]}}));
  try {
    const original = await first.get('cached abaya');
    assert.equal(original.body.status, 'ok');
    const stamp = original.body.results[0].observedAt;
    original.body.results[0].title = 'caller mutation';
    assert.equal((await first.get('limited abaya')).status, 429);
    const cached = await first.get('cached abaya', 'web', 'ar');
    assert.equal(cached.status, 200);
    assert.equal(cached.body.status, 'ok');
    assert.equal(cached.body.results[0].observedAt, stamp);
    assert.equal(cached.body.results[0].title, row.title);
    assert.equal(first.calls.length, 4);
    assert.equal((await second.get('limited abaya')).body.status, 'ok');
    assert.equal(second.calls.length, 2);
    assert.equal((await first.get('limited abaya')).status, 429);
    assert.equal(first.calls.length, 4);
  } finally {await first.stop(); await second.stop();}
});

test('missing or malformed waits remain unknown, while oversized and future obsolete-date waits never become short retries', async context => {
  context.mock.method(Date, 'now', () => Date.UTC(2026, 10, 17, 19, 20, 0));
  const cases: {header?: string; blocked: boolean}[] = [
    {blocked: false}, {header: 'private-invalid-header', blocked: false},
    {header: 'Wed, 31 Feb 2027 19:22:00 GMT', blocked: false},
    {header: '9'.repeat(80), blocked: true},
    {header: 'Saturday, 01-Jan-50 00:00:00 GMT', blocked: true},
  ];
  for (const entry of cases) {
    const fixture = await searx(() => ({status: 429, headers: entry.header === undefined ? undefined : {'Retry-After': entry.header}}));
    try {
      const first = await fixture.get();
      assert.equal(first.status, 429);
      assert.equal(first.wait, null, 'No unknown/unrepresentable restriction becomes an invented duration');
      assert.deepEqual(first.body.providerCooldown, {allRequestsLimited: true});
      assert.equal(JSON.stringify(first.body).includes('private-'), false);
      const later = await fixture.get('another abaya');
      assert.equal(later.wait, null);
      assert.equal(fixture.calls.length, entry.blocked ? 2 : 4);
      assert.equal(fixture.service.inFlight.size, 0);
    } finally {await fixture.stop();}
  }
});

test('a later shorter in-flight HTTP429 never advertises less than the already established shared backend restriction', async context => {
  context.mock.method(Date, 'now', () => Date.UTC(2026, 10, 17, 19, 20, 0));
  for (const longHeader of ['180', '9'.repeat(80)]) {
    const pending: {query: string; release: (reply: Reply) => void}[] = [];
    let allStarted!: () => void;
    const ready = new Promise<void>(resolve => {allStarted = resolve;});
    const fixture = await searx(url => new Promise<Reply>(resolve => {
      pending.push({query: url.searchParams.get('q')!, release: resolve});
      if (pending.length === 4) allStarted();
    }));
    try {
      const long = fixture.get('long abaya');
      const short = fixture.get('short abaya');
      await ready;
      for (const job of pending.filter(job => job.query.includes('long'))) job.release({status: 429, headers: {'Retry-After': longHeader}});
      const longResult = await long;
      for (const job of pending.filter(job => job.query.includes('short'))) job.release({status: 429, headers: {'Retry-After': '5'}});
      const shortResult = await short;
      const expected = longHeader === '180' ? '180' : null;
      assert.equal(longResult.wait, expected);
      assert.equal(shortResult.wait, expected, 'The returned duration must agree with the service gate');
      const next = await fixture.get('next abaya');
      assert.equal(next.wait, expected);
      assert.equal(fixture.calls.length, 4);
      assert.equal(fixture.service.inFlight.size, 0);
    } finally {
      for (const job of pending) job.release({status: 500});
      await fixture.stop();
    }
  }
});

test('healthy empty results and ordinary failures preserve their prior HTTP contracts and do not become rate limits', async () => {
  for (const status of [200, 401, 500]) {
    const fixture = await searx(() => ({status, body: status === 200 ? {results: []} : {error: 'private-message'}}));
    try {
      const first = await fixture.get();
      assert.equal(first.status, 200);
      assert.equal(first.body.status, status === 200 ? 'ok' : 'unavailable');
      assert.equal(first.wait, null);
      assert.equal(first.body.providerCooldown, undefined);
      await fixture.get('black abaya', 'web', 'ar');
      assert.equal(fixture.calls.length, status === 200 ? 2 : 4, 'Only healthy empty observations are reusable');
      assert.equal(fixture.service.inFlight.size, 0);
    } finally {await fixture.stop();}
  }
});
