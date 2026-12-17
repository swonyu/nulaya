import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {dirname, basename, join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';

const website = dirname(fileURLToPath(import.meta.url));
const routes = ['index.html', 'en/index.html', 'privacy/index.html', 'en/privacy/index.html'];
const hash = value => createHash('sha256').update(value).digest('hex');
const bilingual = (en, ar = 'وصف للتحقق المحلي فقط') => ({ar, en});

// These are deliberately synthetic local build inputs. No mailbox, operator,
// jurisdiction, retention practice or publication is asserted by this fixture.
// The renderer does not connect to any of these addresses.
const fixturePolicy = ['# Local renderer fixture', ...['English', 'العربية'].flatMap(language => [
  '## ' + language,
  ...Array.from({length: 5}, (_, i) => '### ' + (language === 'English' ? 'Fixture section ' : 'قسم التحقق ') + (i + 1) +
    '\n\n' + (language === 'English' ? 'Synthetic copy for isolated renderer validation only.' : 'نص محلي للتحقق من بناء الصفحات فقط.')),
])].join('\n\n') + '\n';
function provider(name, kind) {
  return {name, kind, purpose: bilingual(name + ' purpose'), privacyUrl: 'https://publisher.fixture/privacy/' + kind};
}
function fixtureConfig() {
  return {
    siteUrl: 'https://publisher.fixture', supportEmail: 'support@publisher.fixture', adsMode: 'disabled',
    controller: {name: 'Local Fixture Controller', country: bilingual('Fixture jurisdiction'),
      privacyEmail: 'privacy@publisher.fixture'},
    processors: [provider('Hosting fixture', 'hosting'), provider('Search fixture', 'search'),
      provider('Currency fixture', 'currency')],
    retention: Object.fromEntries(['searchQueries', 'inspectedUrls', 'serverLogs', 'supportRequests']
      .map(key => [key, bilingual('Synthetic retention description for ' + key)])),
    requestHandling: bilingual('Synthetic request process used only by this local build'),
    policy: {releaseSource: 'fixtures/privacy.fixture.md', reviewedSha256: hash(fixturePolicy), reviewedAt: '2026-11-19'},
  };
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'nulaya-site-publication-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const site = join(root, 'website');
  await cp(website, site, {recursive: true, filter: source =>
    !['dist', 'build', 'site.config.json'].includes(basename(source)) && !basename(source).startsWith('.build-')});
  await mkdir(join(root, 'docs'));
  await cp(join(website, '../docs/PRIVACY.md'), join(root, 'docs/PRIVACY.md'));
  await mkdir(join(site, 'fixtures'));
  await writeFile(join(site, 'fixtures/privacy.fixture.md'), fixturePolicy);
  await mkdir(join(site, 'public'), {recursive:true});
  await writeFile(join(site, 'public/app-ads.txt'), 'google.com, pub-0000000000000000, DIRECT, 0000000000000000\n');
  const configPath = join(site, 'fixture.config.json');
  const run = (mode, config = false) => spawnSync(process.execPath, [join(site, 'build.mjs'), mode,
    ...(config ? ['--config', configPath] : [])], {cwd: root, encoding: 'utf8', timeout: 15_000});
  return {site, configPath, run};
}
async function publishFixture(t, config) {
  const f = await fixture(t);
  await writeFile(f.configPath, JSON.stringify(config));
  return {...f, result: f.run('--publish', true)};
}
async function noPublication(f, pattern) {
  assert.equal(f.result.status, 1, f.result.stderr);
  assert.match(f.result.stderr, pattern);
  await assert.rejects(readFile(join(f.site, 'build/build-manifest.json')), {code: 'ENOENT'});
}
async function readPages(f, directory) {
  return Promise.all(routes.map(route => readFile(join(f.site, directory, route), 'utf8')));
}

test('bilingual preview renders current recipients without inventing release contacts', async t => {
  const f = await fixture(t), result = f.run('--preview');
  assert.equal(result.status, 0, result.stderr);
  const pages = await readPages(f, 'dist');
  for (const html of pages) {
    for (const name of ['Cloudflare', 'Tavily', 'Frankfurter']) assert.ok(html.includes(name), name);
    assert.ok(html.includes('noindex, nofollow, noarchive'));
    assert.ok(!html.includes('mailto:'));
  }
  for (const index of [0, 2]) {
    assert.match(pages[index], /lang="ar"/);
    assert.match(pages[index], /dir="rtl"/);
    assert.ok(pages[index].includes('آيا'));
    assert.match(pages[index], /«اكتشفي».*«الأكثر مبيعًا لدى المتاجر».*خدمة نولايا/);
    assert.match(pages[index], /الصور.*مباشرة.*عنوان الشبكة/);
  }
  for (const index of [1, 3]) {
    assert.match(pages[index], /lang="en"/);
    assert.match(pages[index], /dir="ltr"/);
    assert.ok(pages[index].includes('Aya'));
    assert.match(pages[index], /Discover or Shop bestsellers.*Nulaya’s service/);
    assert.match(pages[index], /photos.*directly.*IP address/);
  }
  assert.match(pages[0], /سعره السابق وتاريخ التحقق منه.*تحديث كامل/);
  assert.match(pages[1], /previous price and check date.*full update/);
  assert.ok(pages[1].includes('currency estimates'));
  assert.ok(pages[3].includes('temporary rate cache held only in app memory'));
  const manifest = JSON.parse(await readFile(join(f.site, 'dist/build-manifest.json')));
  assert.equal(manifest.publiclyDeployed, false);
  assert.equal(manifest.pages.length, 4);
  assert.equal(manifest.policySections.ar, manifest.policySections.en);
  const actualPolicy = await readFile(join(website, '../docs/PRIVACY.md'));
  assert.equal(manifest.policySha256, hash(actualPolicy));
  const refused = f.run('--publish');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /site.config.json is missing/);
  await assert.rejects(readFile(join(f.site, 'build/build-manifest.json')), {code: 'ENOENT'});
});

test('a distinct currency provider renders in a guarded local publication fixture', async t => {
  const config = fixtureConfig();
  config.processors[2].purpose = bilingual('Reference rates <without shopping records>', 'أسعار مرجعية <دون سجلات التسوق>');
  const f = await publishFixture(t, config);
  assert.equal(f.result.status, 0, f.result.stderr);
  const pages = await readPages(f, 'build');
  for (const index of [2, 3]) {
    assert.ok(pages[index].includes('Currency fixture'));
    assert.ok(pages[index].includes('https://publisher.fixture/privacy/currency'));
    assert.ok(!pages[index].includes('<without shopping records>'));
  }
  assert.ok(pages[3].includes('Reference rates &lt;without shopping records&gt;'));
  assert.ok(pages[2].includes('أسعار مرجعية &lt;دون سجلات التسوق&gt;'));
  const manifest = JSON.parse(await readFile(join(f.site, 'build/build-manifest.json')));
  assert.equal(manifest.publiclyDeployed, false);
  assert.equal(manifest.mode, 'publication-candidate');
  assert.equal(manifest.policySha256, hash(fixturePolicy));
  assert.equal(manifest.pages.length, 4);
});

test('published help in both languages reflects the configured advertising mode', async t => {
  for (const mode of ['disabled', 'live']) await t.test(mode, async child => {
    const config = fixtureConfig();
    config.adsMode = mode;
    if (mode === 'live') config.processors.push(provider('Ads fixture', 'advertising'));
    const f = await publishFixture(child, config);
    assert.equal(f.result.status, 0, f.result.stderr);
    const [ar, en] = await readPages(f, 'build');
    assert.equal(ar.includes('لا يبدأ التطبيق إجراءات موافقة الإعلانات'), mode === 'disabled');
    assert.equal(en.includes('The app does not start its advertising-consent flow'), mode === 'disabled');
    assert.equal(ar.includes('أو خيارات Google الإعلانية'), mode === 'live');
    assert.equal(en.includes('or Google’s advertising choices'), mode === 'live');
  });
});

test('currency does not substitute for required hosting, search or live advertising', async t => {
  for (const kind of ['hosting', 'search', 'advertising']) await t.test(kind, async child => {
    const config = fixtureConfig();
    config.processors = config.processors.filter(p => p.kind !== kind);
    if (kind === 'advertising') config.adsMode = 'live';
    const f = await publishFixture(child, config);
    await noPublication(f, new RegExp('processors: missing ' + kind + ' provider'));
  });
});

test('unknown categories and incomplete currency disclosures are rejected', async t => {
  for (const [name, mutate, message] of [
    ['unknown category', c => {c.processors[2].kind = 'unreviewed';}, /processors\[2\]\.kind/],
    ['missing translation', c => {delete c.processors[2].purpose.ar;}, /processors\[2\]\.purpose/],
    ['unsafe policy URL', c => {c.processors[2].privacyUrl = 'http://publisher.fixture/privacy';}, /processors\[2\]\.privacyUrl/],
  ]) await t.test(name, async child => {
    const config = fixtureConfig(); mutate(config);
    await noPublication(await publishFixture(child, config), message);
  });
});

test('adding currency preserves contact, retention and reviewed-policy requirements', async t => {
  for (const [name, mutate, message] of [
    ['missing support contact', c => {c.supportEmail = '';}, /supportEmail/],
    ['missing retention fact', c => {c.retention.serverLogs.en = '';}, /retention\.serverLogs/],
    ['changed policy hash', c => {c.policy.reviewedSha256 = '0'.repeat(64);}, /reviewed policy hash does not match/],
  ]) await t.test(name, async child => {
    const config = fixtureConfig(); mutate(config);
    await noPublication(await publishFixture(child, config), message);
  });
  await t.test('development notice cannot be a final policy', async child => {
    const f = await fixture(child);
    const draft = await readFile(join(website, '../docs/PRIVACY.md'));
    await writeFile(join(f.site, 'fixtures/privacy.fixture.md'), draft);
    const config = fixtureConfig(); config.policy.reviewedSha256 = hash(draft);
    await writeFile(f.configPath, JSON.stringify(config));
    await noPublication({...f, result: f.run('--publish', true)}, /development\/pending-release language/);
  });
});

test('customer-facing retention and request instructions can address the shopper directly', async t => {
  const config = fixtureConfig();
  config.retention.searchQueries = bilingual('You can clear recent searches on your device.');
  config.requestHandling = bilingual('Keep your request number while the request is pending.', 'احتفظي برقم طلبك للمتابعة لاحقًا.');
  const f = await publishFixture(t, config);
  assert.equal(f.result.status, 0, f.result.stderr);
  const html = await readFile(join(f.site, 'build/en/privacy/index.html'), 'utf8');
  assert.ok(html.includes(config.retention.searchQueries.en));
  assert.ok(html.includes(config.requestHandling.en));
  const arabic = await readFile(join(f.site, 'build/privacy/index.html'), 'utf8');
  assert.ok(arabic.includes(config.requestHandling.ar));
});

test('unfilled operator and retention templates still prevent publication', async t => {
  for (const value of ['YOUR_RETENTION_PERIOD', 'your-retention-period', 'Your retention period here', 'Pending confirmation', 'لاحقًا']) {
    await t.test(value, async child => {
      const config = fixtureConfig();
      config.retention.searchQueries.en = value;
      await noPublication(await publishFixture(child, config), /retention.searchQueries/);
    });
  }
  const config = fixtureConfig();
  config.controller.name = 'Your Company Name';
  await noPublication(await publishFixture(t, config), /controller.name/);
});

test('publication rejects local and reserved support origins and policy destinations', async t => {
  for (const [name, mutate, message] of [
    ['home namespace', c => {c.siteUrl = 'https://router.home.arpa/';}, /siteUrl/],
    ['local domain', c => {c.siteUrl = 'https://ads.localdomain/';}, /siteUrl/],
    ['internal namespace', c => {c.siteUrl = 'https://device.internal/';}, /siteUrl/],
    ['alternate namespace', c => {c.siteUrl = 'https://service.alt/';}, /siteUrl/],
    ['trailing dot localhost', c => {c.siteUrl = 'https://localhost./';}, /siteUrl/],
    ['trailing dot example', c => {c.siteUrl = 'https://example.com./';}, /siteUrl/],
    ['reserved provider', c => {c.processors[0].privacyUrl = 'https://policy.invalid./notice';}, /processors\[0\]\.privacyUrl/],
    ['local support email', c => {c.supportEmail = 'support@shop.localdomain';}, /supportEmail/],
    ['local privacy email', c => {c.controller.privacyEmail = 'privacy@shop.internal';}, /controller\.privacyEmail/],
  ]) await t.test(name, async child => {
    const config = fixtureConfig(); mutate(config);
    await noPublication(await publishFixture(child, config), message);
  });
});

test('publication retains valid DNS labels beginning with digits', async t => {
  const config = fixtureConfig();
  config.siteUrl = 'https://3shop.fixture/';
  config.processors[0].privacyUrl = 'https://3provider.fixture/privacy?language=en';
  const f = await publishFixture(t, config);
  assert.equal(f.result.status, 0, f.result.stderr);
  const html = await readFile(join(f.site, 'build/en/privacy/index.html'), 'utf8');
  assert.ok(html.includes(config.processors[0].privacyUrl));
  assert.equal(JSON.parse(await readFile(join(f.site, 'build/build-manifest.json'))).publiclyDeployed, false);
});


test('local preview works without a publisher record and live ads require one', async t => {
  const f = await fixture(t);
  const record = join(f.site, 'public/app-ads.txt');
  await rm(record);
  const preview = f.run('--preview');
  assert.equal(preview.status, 0, preview.stderr);
  const receipt = JSON.parse(await readFile(join(f.site, 'dist/build-manifest.json')));
  assert.equal(receipt.appAdsSha256, null);
  await assert.rejects(readFile(join(f.site, 'dist/app-ads.txt')), {code: 'ENOENT'});
  const config = fixtureConfig();
  config.adsMode = 'live';
  config.processors.push(provider('Ads fixture', 'advertising'));
  await writeFile(f.configPath, JSON.stringify(config));
  const missing = f.run('--publish', true);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /verified public\/app-ads\.txt/);
  await writeFile(record, 'malformed');
  const invalid = f.run('--publish', true);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /unexpected format/);
});
