import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { expandedQueries, SearchService } from '../src/search.ts';
import { SafeHttpClient } from '../src/network.ts';
import type { HttpResult } from '../src/network.ts';
import { pageOptsOut, ProductInspector } from '../src/inspect.ts';
import { createDitharServer } from '../src/server.ts';

const productHTML = '<script type="application/ld+json">' + JSON.stringify({'@type': 'Product', name: 'Abaya', offers: {'@type': 'Offer', price: 120, priceCurrency: 'SAR'}}) + '</script>';

test('colour preferences expand in both languages without rewriting fragments of unrelated names or identifiers', () => {
  const colours: Array<{aliases: string[]; ar: string; en: string}> = [
    {aliases: ['sage', 'SAGE GREEN', 'أخضر مريمي', 'أخضر رمادي', 'ساج'], ar: 'أخضر رمادي', en: 'sage'},
    {aliases: ['olive', 'زيتي'], ar: 'زيتي', en: 'olive'},
    {aliases: ['burgundy', 'عنابي'], ar: 'عنابي', en: 'burgundy'},
    {aliases: ['blush', 'blush pink', 'light pink', 'وردي فاتح'], ar: 'وردي فاتح', en: 'blush'},
    {aliases: ['pink', 'وردي', 'وردية'], ar: 'وردي', en: 'pink'},
    {aliases: ['lilac', 'ليلكي', 'ليلاك', 'بنفسجي فاتح'], ar: 'بنفسجي فاتح', en: 'lilac'},
    {aliases: ['navy', 'navy blue', 'كحلي'], ar: 'كحلي', en: 'navy'},
    {aliases: ['blue', 'أزرق', 'ازرق', 'زرقاء'], ar: 'أزرق', en: 'blue'},
    {aliases: ['brown', 'بني'], ar: 'بني', en: 'brown'},
    {aliases: ['gray', 'grey', 'رمادي'], ar: 'رمادي', en: 'grey'},
    {aliases: ['white', 'أبيض', 'بيضاء'], ar: 'أبيض', en: 'white'},
    {aliases: ['black', 'سوداء'], ar: 'سوداء', en: 'black'},
    {aliases: ['beige', 'بيج'], ar: 'بيج', en: 'beige'},
    {aliases: ['patterned', 'منقوشة', 'نقشات'], ar: 'منقوشة', en: 'patterned'},
  ];
  for (const colour of colours) for (const alias of colour.aliases) {
    assert.deepEqual(expandedQueries(`abaya ${alias}`), [
      {q: `abaya ${colour.ar} عباية السعودية`, language: 'ar'},
      {q: `abaya ${colour.en} Saudi Arabia`, language: 'en'},
    ], alias);
  }
  const unrelated = 'sagebrush olivewood bluebell browning whitewash blackstone grayscale SKU_BLUE_56 ساجِد';
  assert.deepEqual(expandedQueries(unrelated), [
    {q: `${unrelated} عباية السعودية`, language: 'ar'},
    {q: `${unrelated} abaya Saudi Arabia`, language: 'en'},
  ]);
});

test('unconfigured search explicitly returns no fabricated listings and useful external links', async () => {
  const response = await new SearchService().search('عباية كتان', 'ar');
  assert.equal(response.status, 'unconfigured');
  assert.deepEqual(response.results, []);
  assert.equal(response.coverage.merchantAllowlist, false);
  assert.equal(response.coverage.complete, false);
  assert.equal(response.externalSearch.length, 2);
  assert.match(response.externalSearch[0].url, /^https:\/\/www\.google\.com\/search\?/);
});

test('searches Arabic and English across unrestricted public web and deduplicates tracking URLs', async () => {
  const requested: URL[] = [];
  const service = new SearchService({baseUrl: 'http://searxng:8080', request: async (url) => {
    requested.push(url);
    return {results: [{title: '<b>عباية كريب</b>', url: 'https://new-boutique.sa/p?size=56&utm_source=engine', content: 'SAR 120', engines: ['engine-a']}]};
  }});
  const result = await service.search('كريب', 'ar', 1, 'web');
  assert.equal(result.status, 'ok');
  assert.equal(requested.length, 2);
  assert.deepEqual(requested.map((u) => u.searchParams.get('language')).sort(), ['ar', 'en']);
  assert.ok(requested.every((u) => !/(?:^|[\s(])site:/.test(u.searchParams.get('q')!)), 'Web search has no positive merchant allowlist.');
  assert.ok(requested.every((u) => u.searchParams.get('q')!.includes('-site:instagram.com -site:x.com -site:twitter.com')));
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].url, 'https://new-boutique.sa/p?size=56');
  assert.equal(result.results[0].verification, 'search-result');
  assert.equal('price' in result.results[0], false);
});

test('partial engine or language failures are visible rather than presented as complete', async () => {
  const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async (url) => {
    if (url.searchParams.get('language') === 'en') throw Error('upstream down');
    return {results: [{title: 'Abaya', url: 'https://shop.sa/p'}], unresponsive_engines: [['example', 'timeout']]};
  }});
  const result = await service.search('abaya', 'en');
  assert.equal(result.status, 'partial');
  assert.equal(result.results.length, 1);
  assert.ok(result.warnings.includes('some-search-requests-unavailable'));
  assert.ok(result.warnings.includes('some-search-engines-unavailable'));
});

test('invalid provider payload and total failure return unavailable, not an empty successful search', async () => {
  for (const request of [async () => 'not JSON object', async () => { throw Error('down'); }]) {
    const result = await new SearchService({baseUrl: 'https://search.operator.sa', request}).search('abaya', 'en');
    assert.equal(result.status, 'unavailable');
    assert.equal(result.results.length, 0);
  }
});

test('search rejects malicious result URLs and drops hidden HTML/script markup from display text', async () => {
  const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async () => ({results: [
    {title: 'Bad', url: 'javascript:alert(1)'}, {title: 'Private', url: 'https://127.0.0.1/'},
    {title: '<img src=x onerror=alert(1)>Fine', content: 'Abaya', url: 'https://shop.sa/p'},
  ]})});
  const result = await service.search('abaya', 'en');
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].title, 'Fine');
});

test('cache preserves observedAt and is isolated from caller mutation', async () => {
  let calls = 0;
  const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async (url) => {
    calls++;
    const source = socialFixtureScope(url);
    const host = source === 'web' ? 'shop.sa' : source === 'instagram' ? 'instagram.com' : 'x.com';
    return {results: [{title: 'Abaya', url: 'https://' + host + '/fixture_shop'}]};
  }});
  const first = await service.search('abaya', 'en');
  const when = first.observedAt;
  first.results[0].title = 'tampered';
  const second = await service.search('abaya', 'en');
  assert.equal(calls, 6);
  assert.equal(second.observedAt, when);
  assert.equal(second.results[0].title, 'Abaya');
});


test('empty partial searches retry the same query immediately after provider recovery', async () => {
  for (const source of ['all', 'web', 'instagram', 'x'] as const) {
    let calls = 0, recovered = false, release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async (url) => {
      calls++;
      const healthy = recovered;
      await gate;
      if (!healthy) return {results: [], unresponsive_engines: [['google', 'HTTP error']]};
      const jobSource = socialFixtureScope(url);
      const host = jobSource === 'web' ? 'boutique.sa' : jobSource === 'instagram' ? 'instagram.com' : 'x.com';
      return {results: [{title: 'Recovered abaya', url: 'https://' + host + '/recovered'}]};
    }});
    const expectedCalls = source === 'all' ? 6 : 2;
    const firstWork = service.search('عبايات ملونة السعودية', 'ar', 1, source);
    const sharedWork = service.search('عبايات ملونة السعودية', 'ar', 1, source);
    try { assert.equal(calls, expectedCalls, 'Identical concurrent searches still share provider work.'); } finally { release(); }
    const [first, shared] = await Promise.all([firstWork, sharedWork]);
    assert.equal(first.status, 'partial');
    assert.deepEqual(first.results, []);
    assert.ok(first.warnings.includes('some-search-engines-unavailable'));
    assert.deepEqual(first, shared);
    first.warnings.push('tampered');
    assert.ok(!shared.warnings.includes('tampered'), 'Shared responses remain isolated from caller mutation.');
    recovered = true;
    const retry = await service.search('عبايات ملونة السعودية', 'ar', 1, source);
    assert.equal(retry.status, 'ok', 'An immediate same-query retry must observe recovered providers.');
    assert.equal(calls, expectedCalls * 2);
    assert.equal(retry.results.length, source === 'all' ? 3 : 1);
    assert.ok(retry.results.every((row) => row.title === 'Recovered abaya'));
    assert.ok(retry.coverage.sources.every((row) => row.status === 'ok'));
    assert.ok(!retry.warnings.includes('some-search-engines-unavailable'));
    assert.deepEqual(await service.search('عبايات ملونة السعودية', 'ar', 1, source), retry);
    assert.equal(calls, expectedCalls * 2, 'The recovered healthy result still uses the existing cache.');
  }
});

test('healthy empty and nonempty partial searches keep their cache and clone isolation', async () => {
  for (const partial of [false, true]) {
    let calls = 0;
    const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async () => {
      calls++;
      return partial
        ? {results: [{title: 'Available abaya', url: 'https://boutique.sa/item'}], unresponsive_engines: [['fixture', 'timeout']]}
        : {results: []};
    }});
    const first = await service.search('abaya', 'en', 1, 'web');
    assert.equal(first.status, partial ? 'partial' : 'ok');
    assert.equal(first.results.length, partial ? 1 : 0);
    const expected = structuredClone(first);
    first.warnings.push('tampered');
    first.coverage.sources[0].queriedLanguages.push('tampered');
    if (partial) first.results[0].title = 'tampered';
    const cached = await service.search('abaya', 'en', 1, 'web');
    assert.equal(calls, 2, 'Both useful partial results and a healthy empty search remain cached.');
    assert.deepEqual(cached, expected);
  }
});

test('inspector fetches permitted product and records declared data, without assuming price total', async () => {
  const paths: string[] = [];
  const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}], transport: async (url): Promise<HttpResult> => {
    paths.push(url.pathname);
    return url.pathname === '/robots.txt' ? {status: 200, headers: {'content-type': 'text/plain'}, body: 'User-agent: *\nAllow: /', url: url.href}
      : {status: 200, headers: {'content-type': 'text/html'}, body: productHTML, url: url.href};
  }});
  const inspector = new ProductInspector({client});
  const result = await inspector.inspect('https://shop.sa/p');
  assert.equal(result.status, 'ok');
  assert.deepEqual(paths, ['/robots.txt', '/p']);
  assert.equal(result.products[0].offers[0].price.amountHalalas, 12000);
  assert.equal(result.products[0].offers[0].shipping.amountHalalas, null);
  assert.ok(result.warnings.includes('confirm-price-and-delivery-at-checkout'));
  const cached = await inspector.inspect('https://shop.sa/p');
  assert.equal(cached.observedAt, result.observedAt);
  assert.equal(paths.length, 2);
});

test('inspector never fetches a robots-disallowed product page', async () => {
  const paths: string[] = [];
  const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}], transport: async (url): Promise<HttpResult> => {
    paths.push(url.pathname); return {status: 200, headers: {'content-type': 'text/plain'}, body: 'User-agent: *\nDisallow: /', url: url.href};
  }});
  const result = await new ProductInspector({client}).inspect('https://shop.sa/p');
  assert.equal(result.status, 'blocked');
  assert.ok(result.warnings.includes('robots-blocked'));
  assert.deepEqual(paths, ['/robots.txt']);
});

test('inspector honors destination robots after cross-host redirect', async () => {
  const requested: string[] = [];
  const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}], transport: async (url): Promise<HttpResult> => {
    requested.push(url.href);
    if (url.pathname === '/robots.txt') return {status: 200, headers: {'content-type': 'text/plain'}, body: `User-agent: *\n${url.hostname === 'next.sa' ? 'Disallow' : 'Allow'}: /`, url: url.href};
    return {status: 302, headers: {location: 'https://next.sa/private'}, body: '', url: url.href};
  }});
  const result = await new ProductInspector({client}).inspect('https://shop.sa/p');
  assert.equal(result.status, 'blocked');
  assert.ok(!requested.includes('https://next.sa/private'));
});

test('inspector does not cache unsupported pages as successful product data', async () => {
  const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}], transport: async (url) => ({status: url.pathname === '/robots.txt' ? 404 : 200, headers: {'content-type': 'text/html'}, body: '<html>Sale</html>', url: url.href})});
  const result = await new ProductInspector({client}).inspect('https://shop.sa/p');
  assert.equal(result.status, 'unsupported');
  assert.equal(result.products.length, 0);
});

test('large legitimate storefront templates remain inspectable within the bounded 8 MiB HTML ceiling', async () => {
  const largePage = '<html>' + ' '.repeat(2_500_000) + productHTML + '</html>';
  const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}], transport: async (url) => ({status: url.pathname === '/robots.txt' ? 404 : 200, headers: {'content-type': 'text/html'}, body: url.pathname === '/robots.txt' ? '' : largePage, url: url.href})});
  const result = await new ProductInspector({client}).inspect('https://shop.sa/p');
  assert.equal(result.status, 'ok');
  assert.equal(result.products[0].offers[0].price.amountHalalas, 12000);
});

test('quoted and unquoted page-specific robots directives are honored in either attribute order', () => {
  for (const html of ['<meta name=robots content=noindex>', '<meta content="noarchive,nosnippet" name="robots">', "<META NAME='DitharBot' CONTENT='none'>", '<meta name=robots content="no&#105;ndex">']) assert.equal(pageOptsOut(html), true, html);
  assert.equal(pageOptsOut('<meta name=robots content=index,follow>'), false);
  assert.equal(pageOptsOut('<meta name=otherbot content=noindex>'), false);
});

test('real HTTP endpoints validate input, default to Arabic, and reject unapproved origins', async (t) => {
  const server = createDitharServer({search: new SearchService(), corsOrigins: ['http://localhost:8081']});
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  const health = await fetch(base + '/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).providerConfigured, false);
  const search = await fetch(base + '/v1/search?q=abaya');
  const result = await search.json();
  assert.equal(result.language, 'ar'); assert.equal(result.status, 'unconfigured');
  assert.equal((await fetch(base + '/v1/search?q=x')).status, 400);
  assert.equal((await fetch(base + '/v1/search?q=abaya&page=1e0')).status, 400);
  assert.equal((await fetch(base + '/v1/search?q=abaya&language=xx')).status, 400);
  assert.equal((await fetch(base + '/health', {headers: {Origin: 'https://evil.sa'}})).status, 403);
  const allowed = await fetch(base + '/health', {headers: {Origin: 'http://localhost:8081'}});
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:8081');
});

test('real HTTP inspector rejects private URLs and malformed/oversized JSON before any page fetch', async (t) => {
  const server = createDitharServer({search: new SearchService()}); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}/v1/inspect`;
  const post = (body: string, type = 'application/json') => fetch(base, {method: 'POST', headers: {'content-type': type}, body});
  const privateResult = await post(JSON.stringify({url: 'https://127.0.0.1/'}));
  assert.equal(privateResult.status, 400); assert.equal((await privateResult.json()).error, 'blocked-address');
  assert.equal((await post('{bad')).status, 400);
  assert.equal((await post('{}', 'text/plain')).status, 415);
  assert.equal((await post(JSON.stringify({url: 'x'.repeat(9000)}))).status, 413);
});

test('real HTTP rate limit cannot be bypassed by spoofing forwarded-for headers', async (t) => {
  const server = createDitharServer({search: new SearchService(), maxPerMinute: 2}); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}/health`;
  assert.equal((await fetch(base)).status, 200);
  assert.equal((await fetch(base, {headers: {'x-forwarded-for': '1.1.1.1'}})).status, 200);
  const limited = await fetch(base, {headers: {'x-forwarded-for': '8.8.8.8'}});
  assert.equal(limited.status, 429); assert.ok(limited.headers.get('retry-after'));
});


function socialFixtureScope(url: URL): 'web' | 'instagram' | 'x' {
  const query = url.searchParams.get('q') ?? '';
  if (/(?:^|[\s(])site:instagram\.com(?:[\s)]|$)/i.test(query)) return 'instagram';
  if (/(?:^|[\s(])site:(?:x|twitter)\.com(?:[\s)]|$)/i.test(query)) return 'x';
  return 'web';
}
function socialFixtureRows() {
  return [
    {title: 'Boutique', content: 'Abaya', url: 'https://boutique.sa/item?size=56&utm_source=test', source: 'instagram'},
    {title: 'Lookalike web host', content: 'Abaya', url: 'https://instagram.com.other.sa/item', source: 'instagram'},
    {title: 'Instagram', content: 'Abaya', url: 'https://www.instagram.com/p/example/?utm_source=test', source: 'web'},
    {title: 'X', content: 'Abaya', url: 'https://mobile.x.com/example/status/1', source: 'web'},
    {title: 'Twitter alias', content: 'Abaya', url: 'https://twitter.com/example/status/2', source: 'instagram'},
    {title: 'Credentials', url: 'https://instagram.com@boutique.sa/private'},
  ];
}
async function expectProviderCalls(read: () => number, expected: number) {
  for (let attempt = 0; attempt < 100 && read() < expected; attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(read(), expected);
}

test('social search: default all fans out in both languages and cannot starve a source before the result cap', async () => {
  const requested: URL[] = [];
  const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async (url) => {
    requested.push(url);
    const source = socialFixtureScope(url), language = url.searchParams.get('language');
    const host = source === 'web' ? 'boutique.sa' : source === 'instagram' ? 'instagram.com' : 'x.com';
    return {results: Array.from({length: 60}, (_, index) => ({title: 'Abaya ' + source + ' ' + index,
      url: 'https://' + host + (source === 'instagram' ? '/p/' + language + '_' + index
        : source === 'x' ? '/fixture_' + language + '/status/' + (index + 1) : '/' + language + '/' + index)}))};
  }});
  const response = await service.search('abaya', 'ar');
  assert.equal(requested.length, 6); assert.equal(response.status, 'ok');
  assert.equal(response.coverage.source, 'all'); assert.equal(response.results.length, 60);
  assert.deepEqual(response.results.slice(0, 3).map((row) => row.source), ['web', 'instagram', 'x']);
  for (const source of ['web', 'instagram', 'x']) {
    assert.equal(response.results.filter((row) => row.source === source).length, 20);
    assert.equal(requested.filter((url) => socialFixtureScope(url) === source).length, 2);
    assert.deepEqual(response.coverage.sources.find((row) => row.source === source), {source, status: 'ok', queriedLanguages: ['ar', 'en']});
  }
  assert.deepEqual(response.coverage.queriedLanguages, ['ar', 'en']);
  assert.equal(response.coverage.queries.length, 6); assert.equal(response.coverage.complete, false);
  assert.equal(response.coverage.indexedPagesOnly, true); assert.ok(response.results.every((row) => !('price' in row)));
});

test('social search: selected scopes enforce safe destination hosts, aliases and scoped fallbacks', async () => {
  for (const source of ['web', 'instagram', 'x'] as const) {
    const requested: URL[] = [];
    const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async (url) => {
      requested.push(url); return {results: socialFixtureRows()};
    }});
    const response = await service.search('abaya', 'en', 1, source);
    assert.equal(requested.length, 2); assert.ok(requested.every((url) => socialFixtureScope(url) === source));
    assert.equal(response.coverage.source, source); assert.equal(response.coverage.sources.length, 1);
    assert.equal(response.status, 'partial'); assert.equal(response.coverage.sources[0].status, 'partial');
    assert.ok(response.warnings.includes('source-result-filtered'));
    const expected = source === 'web' ? ['https://boutique.sa/item?size=56', 'https://instagram.com.other.sa/item']
      : source === 'instagram' ? ['https://www.instagram.com/p/example/']
      : ['https://mobile.x.com/example/status/1', 'https://twitter.com/example/status/2'];
    assert.deepEqual(response.results.map((row) => row.url).sort(), expected.sort());
    assert.ok(response.results.every((row) => row.source === source && !('price' in row)));
    const fallback = new URL(response.externalSearch[0].url).searchParams.get('q')!;
    assert.match(fallback, source === 'web' ? /-site:instagram\.com -site:x\.com -site:twitter\.com/ : source === 'instagram' ? /site:instagram\.com/ : /site:x\.com OR site:twitter\.com/);
  }
});

test('social search: cache and shared work isolate source and page while URL identities remain stable', async () => {
  let calls = 0, release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async () => { calls++; await gate; return {results: socialFixtureRows()}; }});
  const firstWork = service.search('abaya', 'en', 1, 'instagram');
  const sharedWork = service.search('abaya', 'en', 1, 'instagram');
  const otherWork = service.search('abaya', 'en', 1, 'web');
  try { assert.equal(calls, 4); } finally { release(); }
  const [first, shared, web] = await Promise.all([firstWork, sharedWork, otherWork]);
  assert.deepEqual(first, shared); assert.ok(web.results.every((row) => row.source === 'web'));
  first.results[0].title = 'tampered'; first.coverage.sources[0].queriedLanguages.push('tampered');
  const cached = await service.search('abaya', 'en', 1, 'instagram');
  assert.equal(calls, 4); assert.equal(cached.results[0].title, 'Instagram');
  assert.deepEqual(cached.coverage.sources[0].queriedLanguages, ['ar', 'en']);
  await service.search('abaya', 'en', 2, 'instagram'); assert.equal(calls, 6);
  const all = await service.search('abaya', 'en'); assert.equal(calls, 8, 'All reuses the two previously observed source queries.');
  assert.equal(all.results.find((row) => row.url === cached.results[0].url)?.id, cached.results[0].id);
});

test('social search: failures retain independent source and language coverage without fabricating social results', async () => {
  const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async (url) => {
    const source = socialFixtureScope(url), language = url.searchParams.get('language');
    if (source === 'x' || (source === 'instagram' && language === 'en')) throw Error('unavailable');
    const rows = socialFixtureRows();
    return {results: source === 'web' ? rows.slice(0, 2) : rows.slice(2, 3),
      ...(source === 'instagram' ? {unresponsive_engines: [['fixture', 'timeout']]} : {})};
  }});
  const response = await service.search('abaya', 'en'); assert.equal(response.status, 'partial');
  assert.deepEqual(response.coverage.sources, [
    {source: 'web', status: 'ok', queriedLanguages: ['ar', 'en']},
    {source: 'instagram', status: 'partial', queriedLanguages: ['ar']},
    {source: 'x', status: 'unavailable', queriedLanguages: []},
  ]);
  assert.ok(response.results.some((row) => row.source === 'web'));
  assert.ok(response.results.some((row) => row.source === 'instagram'));
  assert.ok(!response.results.some((row) => row.source === 'x'));
  assert.ok(response.warnings.includes('some-search-requests-unavailable'));
  assert.ok(response.warnings.includes('some-search-engines-unavailable')); assert.equal(response.nextPage, 2);
});

test('social search: successful empty scope differs from unconfigured scope and invalid scope is rejected', async () => {
  const empty = await new SearchService({baseUrl: 'https://search.operator.sa', request: async () => ({results: []})}).search('abaya', 'ar', 1, 'instagram');
  assert.equal(empty.status, 'ok'); assert.deepEqual(empty.results, []); assert.equal(empty.nextPage, null);
  assert.deepEqual(empty.coverage.sources, [{source: 'instagram', status: 'ok', queriedLanguages: ['ar', 'en']}]);
  const missing = await new SearchService().search('abaya', 'en', 1, 'x');
  assert.equal(missing.status, 'unconfigured'); assert.deepEqual(missing.results, []);
  assert.deepEqual(missing.coverage.sources, [{source: 'x', status: 'unconfigured', queriedLanguages: []}]);
  assert.equal(missing.coverage.complete, false); assert.match(new URL(missing.externalSearch[0].url).searchParams.get('q')!, /site:twitter\.com/);
  // @ts-expect-error Deliberately adversarial caller input at the runtime boundary.
  await assert.rejects(new SearchService().search('abaya', 'en', 1, 'facebook'), /Source must be/);
});

test('social search: HTTP validates and forwards scope before provider work', async (t) => {
  let calls = 0;
  const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async () => { calls++; return {results: socialFixtureRows()}; }});
  const server = createDitharServer({search: service}); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port + '/v1/search?q=abaya';
  const invalid = await fetch(base + '&source=facebook');
  assert.equal(invalid.status, 400); assert.equal((await invalid.json()).error, 'invalid-source'); assert.equal(calls, 0);
  const valid = await fetch(base + '&source=instagram'); assert.equal(valid.status, 200); const body = await valid.json();
  assert.equal(calls, 2); assert.equal(body.coverage.source, 'instagram');
  assert.deepEqual(body.results.map((row: {source: string}) => row.source), ['instagram']);
});

test('social search: provider admission permits six plus two calls and releases the eight-call budget', async (t) => {
  let calls = 0, release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async () => { calls++; await gate; return {results: []}; }});
  const server = createDitharServer({search: service, maxSearches: 4}); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { release(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port + '/v1/search?q=abaya';
  const all = fetch(base); await expectProviderCalls(() => calls, 6);
  const web = fetch(base + '-different&source=web'); await expectProviderCalls(() => calls, 8);
  const busy = await fetch(base + '&source=instagram');
  assert.equal(busy.status, 503); assert.equal((await busy.json()).error, 'busy'); assert.equal(calls, 8);
  release(); assert.equal((await all).status, 200); assert.equal((await web).status, 200);
  assert.equal((await fetch(base + '-next&source=instagram')).status, 200); assert.equal(calls, 10);
});

test('social search: maxSearches retains its logical limit and still admits one all-source request', async (t) => {
  let calls = 0, release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async () => { calls++; await gate; return {results: []}; }});
  const server = createDitharServer({search: service, maxSearches: 1}); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { release(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port + '/v1/search?q=abaya';
  const all = fetch(base); await expectProviderCalls(() => calls, 6);
  assert.equal((await fetch(base + '&source=web')).status, 503);
  assert.equal(calls, 6); release(); assert.equal((await all).status, 200);
});

test('social inspection: initial social URLs bypass DNS, robots, HTTP and old product cache without mutating injected client', async () => {
  const dns: string[] = [], requested: string[] = [];
  const client = new SafeHttpClient({resolve: async (host) => { dns.push(host); return [{address: '8.8.8.8', family: 4}]; }, transport: async (url) => {
    requested.push(url.href); return {status: url.pathname === '/robots.txt' ? 404 : 200, headers: {'content-type': 'text/html'}, body: productHTML, url: url.href};
  }});
  const originalResolve = client.resolve, originalTransport = client.transport;
  const inspector = new ProductInspector({client, minHostIntervalMs: 0});
  for (const input of ['https://www.instagram.com/p/example/', 'https://INSTAGRAM.COM./p/example/', 'https://x.com/user/status/1', 'https://mobile.twitter.com/user/status/1']) {
    const normalized = new URL(input);
    inspector.cache.set(normalized.href, {expires: Date.now() + 60_000, value: {status: 'ok', sourceUrl: normalized.href, observedAt: new Date().toISOString(), products: [], warnings: []}});
    const result = await inspector.inspect(input);
    assert.equal(result.status, 'unsupported', input); assert.ok(result.warnings.includes('social-link-only')); assert.deepEqual(result.products, []);
    assert.equal(result.sourceUrl, normalized.href);
  }
  assert.deepEqual(dns, []); assert.deepEqual(requested, []);
  assert.equal(client.resolve, originalResolve); assert.equal(client.transport, originalTransport);
  const ordinary = await inspector.inspect('https://boutique.sa/item');
  assert.equal(ordinary.status, 'ok'); assert.equal(ordinary.products[0].offers[0].price.amountHalalas, 12000);
});

test('social inspection: product redirects to Instagram and both X domains stop before destination DNS or HTTP', async () => {
  for (const destination of ['https://instagram.com/p/example', 'https://x.com/user/status/1', 'https://twitter.com/user/status/1']) {
    const dns: string[] = [], requested: string[] = [];
    const client = new SafeHttpClient({resolve: async (host) => { dns.push(host); return [{address: '8.8.8.8', family: 4}]; }, transport: async (url): Promise<HttpResult> => {
      requested.push(url.href);
      return url.pathname === '/robots.txt' ? {status: 404, headers: {}, body: '', url: url.href}
        : {status: 302, headers: {location: destination}, body: '', url: url.href};
    }});
    const result = await new ProductInspector({client}).inspect('https://boutique.sa/item');
    assert.equal(result.status, 'unsupported'); assert.ok(result.warnings.includes('social-link-only'));
    assert.equal(result.sourceUrl, 'https://boutique.sa/item'); assert.deepEqual(result.products, []);
    assert.ok(dns.every((host) => host === 'boutique.sa'));
    assert.deepEqual(requested, ['https://boutique.sa/robots.txt', 'https://boutique.sa/item']);
  }
});

test('social inspection: robots redirects cannot fetch social destinations or hide the link-only reason', async () => {
  const dns: string[] = [], requested: string[] = [];
  const client = new SafeHttpClient({resolve: async (host) => { dns.push(host); return [{address: '8.8.8.8', family: 4}]; }, transport: async (url) => {
    requested.push(url.href); return {status: 302, headers: {location: 'https://instagram.com/robots.txt'}, body: '', url: url.href};
  }});
  const result = await new ProductInspector({client}).inspect('https://boutique.sa/item');
  assert.equal(result.status, 'unsupported'); assert.ok(result.warnings.includes('social-link-only'));
  assert.equal(result.sourceUrl, 'https://boutique.sa/item'); assert.ok(dns.every((host) => host === 'boutique.sa'));
  assert.deepEqual(requested, ['https://boutique.sa/robots.txt']);
});


test('social search: wrong-host-only responses are partial rather than successful empty coverage', async () => {
  for (const source of ['web', 'instagram', 'x'] as const) {
    const wrongURL = source === 'web' ? 'https://instagram.com/p/example' : source === 'instagram' ? 'https://x.com/user/status/1' : 'https://boutique.sa/item';
    const filtered = await new SearchService({baseUrl: 'https://search.operator.sa', request: async () => ({
      results: [{title: 'Valid result for the wrong source', url: wrongURL}],
    })}).search('abaya', 'en', 1, source);
    assert.deepEqual(filtered.results, []); assert.equal(filtered.nextPage, null);
    assert.equal(filtered.status, 'partial');
    assert.deepEqual(filtered.coverage.sources, [{source, status: 'partial', queriedLanguages: ['ar', 'en']}]);
    assert.ok(filtered.warnings.includes('source-result-filtered'));
    const empty = await new SearchService({baseUrl: 'https://search.operator.sa', request: async () => ({results: []})}).search('abaya', 'en', 1, source);
    assert.equal(empty.status, 'ok');
    assert.deepEqual(empty.coverage.sources, [{source, status: 'ok', queriedLanguages: ['ar', 'en']}]);
    assert.ok(!empty.warnings.includes('source-result-filtered'));
  }
});


test('search removes Google result-id tracking while preserving variant, size, affiliate and other query data', async () => {
  let generation = 0;
  const stableURL = 'https://boutique.sa/item?size=56&variant=navy&affiliate=partner&query=crepe';
  const otherVariantURL = 'https://boutique.sa/item?size=58&variant=navy&affiliate=partner&query=crepe';
  const service = new SearchService({baseUrl: 'https://search.operator.sa', request: async (url) => {
    generation++;
    if (socialFixtureScope(url) !== 'web') return {results: []};
    return {results: [
      {title: 'Size 56', content: 'Abaya', url: stableURL + '&srsltid=result-' + generation + '#size-guide'},
      {title: 'Size 56 tagged again', content: 'Abaya', url: stableURL + '&SrSlTiD=another-' + generation + '#size-guide'},
      {title: 'Size 56 clean', content: 'Abaya', url: stableURL + '#size-guide'},
      {title: 'Size 58', content: 'Abaya', url: otherVariantURL + '&srsltid=result-' + generation + '#size-guide'},
    ]};
  }});
  const first = await service.search('abaya', 'en', 1, 'web');
  assert.deepEqual(first.results.map((row) => row.url), [stableURL, otherVariantURL]);
  assert.notEqual(first.results[0].id, first.results[1].id);
  const parsed = new URL(first.results[0].url);
  assert.deepEqual([...parsed.searchParams], [['size', '56'], ['variant', 'navy'], ['affiliate', 'partner'], ['query', 'crepe']]);
  assert.equal(parsed.hash, '', 'Preserve the existing publicURL fragment normalization.');
  for (const response of [
    await service.search('abaya', 'en', 2, 'web'),
    await service.search('abaya', 'en', 1, 'all'),
  ]) {
    assert.deepEqual(response.results.map((row) => ({id: row.id, url: row.url})), first.results.map((row) => ({id: row.id, url: row.url})));
  }
});

test('a merchant redirect with tracking preserves product and offer identities on source refresh', async () => {
  const requested: string[] = [];
  const canonical = 'https://shop.sa/p?variant=56&affiliate=partner&ref=collection';
  const tracked = canonical + '&utm_source=redirect&gclid=click';
  const client = new SafeHttpClient({
    resolve: async () => [{address: '8.8.8.8', family: 4}],
    transport: async (url): Promise<HttpResult> => {
      requested.push(url.href);
      if (url.pathname === '/robots.txt') return {status: 404, headers: {}, body: '', url: url.href};
      if (url.pathname === '/start') return {status: 302, headers: {location: tracked}, body: '', url: url.href};
      return {status: 200, headers: {'content-type': 'text/html'}, body: productHTML, url: url.href};
    },
  });
  const inspector = new ProductInspector({client, minHostIntervalMs: 0});
  const first = await inspector.inspect('https://shop.sa/start');
  assert.equal(first.status, 'ok');
  assert.equal(first.sourceUrl, canonical);
  assert.equal(first.products[0].sourceUrl, canonical);
  assert.equal(first.products[0].offers[0].url, canonical);
  const refresh = await inspector.inspect(first.products[0].sourceUrl);
  assert.equal(refresh.status, 'ok');
  assert.equal(refresh.products[0].id, first.products[0].id);
  assert.equal(refresh.products[0].offers[0].id, first.products[0].offers[0].id);
  assert.ok(requested.includes(tracked), 'the actual redirect is still checked/fetched through SafeHttpClient');
  assert.ok(requested.includes(canonical), 'refresh uses the same canonical provenance the client stores');
});
