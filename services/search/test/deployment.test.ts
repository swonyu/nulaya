import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createSocketServer, createConnection } from 'node:net';
import { request } from 'node:http';
import { prepareProduction, validatePreparedEnvironment, validateHostname, validateContact, validateOrigins, deploymentDirectory } from '../deploy/prepare-production.ts';
import { createDitharServer } from '../src/server.ts';
import { SearchService } from '../src/search.ts';

test('local and deployment search keep only the same two reviewed engines', async () => {
  const expected = ['google', 'duckduckgo'];
  const local = await readFile(new URL('../run-local.py', import.meta.url), 'utf8');
  const deployed = await readFile(join(deploymentDirectory, 'settings.yml'), 'utf8');
  // These deliberately small configuration literals must agree. A deployment
  // that only enables named engines still inherits every default SearXNG engine.
  const localKeep = local.match(/'keep_only': (\[[^\]\r\n]*\])/);
  const localEnabled = local.match(/'engines': \[\{'name': name, 'disabled': False\} for name in (\[[^\]\r\n]*\])\]/);
  const deployedKeep = deployed.match(/^use_default_settings:\n  engines:\n    keep_only: (\[[^\]\r\n]*\])$/m);
  assert.ok(localKeep, 'local search must restrict the inherited engine list');
  assert.ok(localEnabled, 'local search must explicitly enable its reviewed engines');
  assert.ok(deployedKeep, 'deployment must restrict the inherited engine list');
  assert.deepEqual(JSON.parse(localKeep[1].replaceAll("'", '"')), expected);
  assert.deepEqual(JSON.parse(localEnabled[1].replaceAll("'", '"')), expected);
  assert.deepEqual(JSON.parse(deployedKeep[1]), expected);
  assert.deepEqual([...deployed.matchAll(/^  - name: (\S+)\n    disabled: false$/gm)].map((match) => match[1]), expected);
  assert.equal([...deployed.matchAll(/^\s*- name:/gm)].length, expected.length, 'no unreviewed engine override');
});

test('production setup rejects Caddyfile/environment injection, private names and non-HTTPS browser origins', () => {
  for (const value of ['localhost', '127.0.0.1', '[::1]', 'api.local', 'api.test', '*.shop.sa', 'https://shop.sa', 'shop.sa:443',
    'shop.sa\nrespond hacked', 'shop.sa {', 'shop.sa/path', 'shop.sa,other.sa']) assert.throws(() => validateHostname(value), value);
  for (const value of ['a@example.org\nadmin :2019', 'a@localhost', 'a {x}@example.org']) assert.throws(() => validateContact(value));
  for (const value of ['*', 'http://shop.sa', 'https://user@shop.sa', 'https://shop.sa/path', 'https://shop.sa/', 'https://shop.sa,']) assert.throws(() => validateOrigins(value));
  assert.equal(validateHostname('API.Shop.SA'), 'api.shop.sa');
  assert.equal(validateOrigins('https://shop.sa,https://shop.sa'), 'https://shop.sa');
});

test('prepared deployment keeps secret/contact data out of the public notice, pins images and refuses to replace an existing setup', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'dithar-deploy-test-'));
  t.after(() => rm(temp, {recursive: true, force: true}));
  const options = {hostname: 'qa.dithar-fixture.org', acmeEmail: 'owner@dithar-fixture.org', outputDirectory: join(temp, 'prepared')};
  const prepared = await prepareProduction(options);
  const environment = await validatePreparedEnvironment(prepared.envFile);
  assert.equal((await stat(prepared.envFile)).mode & 0o777, 0o600);
  assert.match(environment.SEARXNG_SECRET, /^[0-9a-f]{64}$/);
  for (const key of ['NODE_IMAGE', 'CADDY_IMAGE', 'SEARXNG_IMAGE']) assert.match(environment[key], /@sha256:[0-9a-f]{64}$/);
  const source = join(environment.DITHAR_PUBLIC_DIR, 'source');
  for (const file of await readdir(source)) {
    const content = await readFile(join(source, file), 'utf8');
    assert.ok(!content.includes(environment.SEARXNG_SECRET), file);
    assert.ok(!content.includes(options.acmeEmail), file);
    assert.ok(!content.includes('github.com/swonyu/'), file);
  }
  const notice = await readFile(join(source, 'index.html'), 'utf8');
  assert.match(notice, /lang="ar" dir="rtl"/);
  assert.match(notice, /lang="en" dir="ltr"/);
  assert.match(notice, new RegExp(`github.com/searxng/searxng/archive/${prepared.sourceCommit}\\.tar\\.gz`));
  const secretBefore = await readFile(prepared.envFile, 'utf8');
  await assert.rejects(prepareProduction(options), /EEXIST/);
  assert.equal(await readFile(prepared.envFile, 'utf8'), secretBefore);
  await writeFile(join(source, 'accidental.env'), 'private');
  await assert.rejects(validatePreparedEnvironment(prepared.envFile), /Unexpected files/);
});

test('preflight detects changed image pins, duplicate configuration, and stale public source settings', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'dithar-deploy-tamper-'));
  t.after(() => rm(temp, {recursive: true, force: true}));
  const prepared = await prepareProduction({hostname: 'qa.dithar-fixture.org', acmeEmail: 'owner@dithar-fixture.org', outputDirectory: join(temp, 'prepared')});
  const original = await readFile(prepared.envFile, 'utf8');
  await writeFile(prepared.envFile, original + 'NODE_IMAGE="node:latest"\n');
  await assert.rejects(validatePreparedEnvironment(prepared.envFile), /duplicate/);
  await writeFile(prepared.envFile, original.replace(/^NODE_IMAGE=.*$/m, 'NODE_IMAGE="node:latest"'));
  await assert.rejects(validatePreparedEnvironment(prepared.envFile), /reviewed digest lock/);
  await writeFile(prepared.envFile, original);
  await writeFile(join(prepared.directory, 'public/source/searxng-settings.yml'), 'changed: true');
  await assert.rejects(validatePreparedEnvironment(prepared.envFile), /differ from the deployed/);
});

test('preflight rejects accidental secrets or changed attribution inside otherwise allowed public files', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'dithar-deploy-public-content-'));
  t.after(() => rm(temp, {recursive: true, force: true}));
  const prepared = await prepareProduction({hostname: 'qa.dithar-fixture.org', acmeEmail: 'owner@dithar-fixture.org', outputDirectory: join(temp, 'prepared')});
  const environment = await validatePreparedEnvironment(prepared.envFile);
  const source = join(prepared.directory, 'public/source');
  const stylesheet = await readFile(join(source, 'style.css'), 'utf8');
  await writeFile(join(source, 'style.css'), `${stylesheet}\n/* ${environment.SEARXNG_SECRET} */`);
  await assert.rejects(validatePreparedEnvironment(prepared.envFile), /Public stylesheet differs/);
  await writeFile(join(source, 'style.css'), stylesheet);
  const original = await readFile(join(source, 'manifest.json'), 'utf8');
  for (const changes of [{accidentalSecret: environment.SEARXNG_SECRET}, {license: 'MIT'}, {sourceRepository: 'https://wrong.example.org/source'}]) {
    await writeFile(join(source, 'manifest.json'), JSON.stringify({...JSON.parse(original), ...changes}, null, 2) + '\n');
    await assert.rejects(validatePreparedEnvironment(prepared.envFile), /Source manifest must match/);
  }
  await writeFile(join(source, 'manifest.json'), original);
  await validatePreparedEnvironment(prepared.envFile);
});

test('actual Caddy ingress replaces spoofed client identity and preserves independent source-socket quotas', {skip: !process.env.DITHAR_CADDY_BINARY, timeout: 20_000}, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'dithar-caddy-test-'));
  t.after(() => rm(temp, {recursive: true, force: true}));
  const prepared = await prepareProduction({hostname: 'qa.dithar-fixture.org', acmeEmail: 'owner@dithar-fixture.org', outputDirectory: join(temp, 'prepared')});
  const environment = await validatePreparedEnvironment(prepared.envFile);
  const adapted = spawnSync(process.env.DITHAR_CADDY_BINARY!, ['adapt', '--config', join(deploymentDirectory, 'Caddyfile'), '--adapter', 'caddyfile'],
    {env: {...process.env, ...environment}, encoding: 'utf8', timeout: 10_000, maxBuffer: 1_000_000});
  assert.equal(adapted.status, 0, adapted.stderr);
  const config = JSON.parse(adapted.stdout);
  const upstream = createDitharServer({search: new SearchService(), trustedProxyIPs: ['127.0.0.1'], maxPerMinute: 2});
  const received: Array<{identity: string | string[] | undefined; repeated: number; forwarded: string | string[] | undefined; otherForwarding: Array<string | string[] | undefined>}> = [];
  upstream.prependListener('request', (req) => received.push({identity: req.headers['x-dithar-client-ip'],
    repeated: req.rawHeaders.filter((_, index) => index % 2 === 0 && req.rawHeaders[index].toLowerCase() === 'x-dithar-client-ip').length,
    forwarded: req.headers.forwarded,
    otherForwarding: ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip'].map(name => req.headers[name])}));
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  t.after(() => new Promise<void>((done) => upstream.close(() => done())));
  const upstreamAddress = upstream.address(); assert.ok(upstreamAddress && typeof upstreamAddress === 'object');
  const upstreamPort = upstreamAddress.port;
  // IPv4 aliases such as 127.0.0.2 require privileged configuration on macOS.
  // Standard IPv4 and IPv6 loopback provide two real, independent socket peers.
  const reservation = createSocketServer(), ipv6Reservation = createSocketServer();
  reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const address = reservation.address(); assert.ok(address && typeof address === 'object');
  try {
    ipv6Reservation.listen({host: '::1', port: address.port, ipv6Only: true});
    await once(ipv6Reservation, 'listening');
  } finally {
    await Promise.all([reservation, ipv6Reservation].map(server => server.listening
      ? new Promise<void>((done) => server.close(() => done())) : Promise.resolve()));
  }
  // Exercise the real adapted routing/header handlers. Only TLS/listener and
  // upstream transport addresses change for this isolated loopback HTTP test.
  // No public DNS, ACME enrollment or production TLS issuance occurs here.
  for (const server of Object.values(config.apps.http.servers) as Array<Record<string, unknown>>) {
    server.listen = [`127.0.0.1:${address.port}`, `[::1]:${address.port}`]; server.automatic_https = {disable: true}; delete server.tls_connection_policies;
  }
  delete config.apps.tls;
  function localize(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const item = value as Record<string, unknown>;
    if (item.dial === '172.30.240.3:8787') item.dial = `127.0.0.1:${upstreamPort}`;
    if (item.root === '/srv/public') item.root = environment.DITHAR_PUBLIC_DIR;
    for (const child of Object.values(item)) localize(child);
  }
  localize(config);
  const path = join(temp, 'caddy.json'); await writeFile(path, JSON.stringify(config));
  const child = spawn(process.env.DITHAR_CADDY_BINARY!, ['run', '--config', path], {env: {...process.env, XDG_DATA_HOME: join(temp, 'data'), XDG_CONFIG_HOME: join(temp, 'config')}, stdio: ['ignore', 'pipe', 'pipe']});
  let log = ''; child.stderr.on('data', (chunk: Buffer) => { if (log.length < 64_000) log += chunk.toString(); });
  t.after(async () => { if (child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); } });
  const send = (localAddress: '127.0.0.1' | '::1', path = '/health') => new Promise<{status: number; body: string; source: string | undefined}>((done, reject) => {
    const req = request({hostname: localAddress, port: address.port, localAddress, path, agent: false, headers: [
      'Host', environment.DITHAR_HOSTNAME, 'X-Dithar-Client-IP', '192.0.2.1', 'x-dithar-client-ip', '192.0.2.2',
      'Forwarded', 'for=192.0.2.9', 'X-Forwarded-For', '192.0.2.8', 'X-Real-IP', '192.0.2.7',
      'CF-Connecting-IP', '192.0.2.6', 'True-Client-IP', '192.0.2.5',
    ]}, (res) => {
      const source = req.socket?.localAddress;
      let body = ''; res.setEncoding('utf8'); res.on('data', (chunk: string) => { body += chunk; });
      res.once('error', reject);
      res.once('end', () => done({status: res.statusCode!, body, source}));
    });
    req.setTimeout(2_000, () => req.destroy(new Error('Loopback Caddy request timed out.')));
    req.once('error', reject); req.end();
  });
  const listening = (host: string) => new Promise<boolean>((done) => {
    const socket = createConnection({host, port: address.port});
    let settled = false;
    const finish = (ready: boolean) => { if (!settled) { settled = true; socket.destroy(); done(ready); } };
    socket.once('connect', () => finish(true)); socket.once('error', () => finish(false));
    socket.setTimeout(200, () => finish(false));
  });
  let ready = false;
  const startupDeadline = Date.now() + 5_000;
  while (!ready && Date.now() < startupDeadline && child.exitCode === null) {
    ready = (await Promise.all([listening('127.0.0.1'), listening('::1')])).every(Boolean);
    if (!ready) await new Promise((done) => setTimeout(done, 40));
  }
  assert.ok(ready, log);
  assert.equal(received.length, 0, 'TCP readiness must not spend any HTTP client quota');
  for (const status of [200, 200, 429]) {
    const response = await send('127.0.0.1');
    assert.equal(response.source, '127.0.0.1', 'observe the actual IPv4 source socket');
    assert.equal(response.status, status);
  }
  const independent = await send('::1');
  assert.equal(independent.source, '::1', 'observe the actual IPv6 source socket');
  assert.equal(independent.status, 200, 'another real peer retains its own quota after IPv4 is exhausted');
  assert.deepEqual(received.map(observation => observation.identity), ['127.0.0.1', '127.0.0.1', '127.0.0.1', '::1']);
  const notice = await send('::1', '/source');
  assert.equal(notice.status, 200); assert.match(notice.body, /SearXNG/); assert.ok(!notice.body.includes(environment.SEARXNG_SECRET));
  assert.equal(received.length, 4, 'the public source notice is served directly, without spending API quota');
  assert.equal((await send('::1', '/source/../../.env')).status, 404);
  for (const observation of received) {
    assert.equal(observation.repeated, 1, 'Caddy replaces both spoofed duplicates with one authoritative identity');
    assert.ok(['127.0.0.1', '::1'].includes(observation.identity as string));
    assert.equal(observation.forwarded, undefined);
    assert.ok(observation.otherForwarding.every(value => value === undefined), 'spoofed standard and CDN identity headers are removed');
  }
});
