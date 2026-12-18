import { randomBytes, createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { resolve, dirname, join, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isIP } from 'node:net';

export const deploymentDirectory = dirname(fileURLToPath(import.meta.url));
type ImageLock = {schemaVersion: number; images: {
  node: {reference: string}; caddy: {reference: string};
  searxng: {reference: string; sourceCommit: string; sourceRepository: string; license: string; vendorSourceModified: boolean};
}};
export const readImageLock = async (): Promise<ImageLock> => JSON.parse(await readFile(join(deploymentDirectory, 'images.lock.json'), 'utf8'));
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const hostnamePattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export function validateHostname(value: string): string {
  // Normalize one DNS root dot before classifying reserved names. This is a
  // structural production-config check, not a DNS resolution or ownership proof.
  const hostname = value.toLowerCase().replace(/\.$/, '');
  if (/[^\x21-\x7e\x80-\uffff]|[\\\u202a-\u202e\u2066-\u2069]/.test(value) || !hostnamePattern.test(hostname) || isIP(hostname) ||
      /(?:^|\.)(?:localhost|example|local|localdomain|internal|invalid|test|lan|home|onion|alt|arpa)$/.test(hostname) ||
      /(?:^|\.)example\.(?:com|net|org)$/.test(hostname)) {
    throw new Error('Provide one public DNS hostname, without a scheme, port, path, or wildcard.');
  }
  return hostname;
}

export function validateContact(value: string): string {
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,63}$/i.test(value) || value.length > 254) throw new Error('Provide a valid monitored certificate-contact email.');
  validateHostname(value.slice(value.lastIndexOf('@') + 1));
  return value;
}

export function validateOrigins(value = ''): string {
  if (!value) return '';
  const origins = value.split(',');
  if (origins.length > 16) throw new Error('Use at most 16 exact browser origins.');
  for (const origin of origins) {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password) throw new Error('Production browser origins must be exact HTTPS origins.');
    validateHostname(url.hostname);
  }
  return [...new Set(origins)].join(',');
}

const stylesheet = 'html{color-scheme:light dark;font-family:system-ui,sans-serif;line-height:1.7}body{max-width:52rem;margin:3rem auto;padding:0 1.25rem}h1,h2{line-height:1.3}a{color:light-dark(#6b2440,#f5adc8)}code{overflow-wrap:anywhere;font-size:.9em}section{margin-block:2.5rem}li{margin-block:.5rem}';
function sourceManifest(lock: ImageLock, settings: Buffer): string {
  return JSON.stringify({component: 'SearXNG', license: lock.images.searxng.license,
    sourceRepository: lock.images.searxng.sourceRepository, sourceCommit: lock.images.searxng.sourceCommit,
    image: lock.images.searxng.reference, vendorSourceModified: false, settingsSha256: hash(settings)}, null, 2) + '\n';
}
function sourceNotice(lock: ImageLock): string {
  const component = lock.images.searxng;
  if (!/^[0-9a-f]{40}$/.test(component.sourceCommit) || component.sourceRepository !== 'https://github.com/searxng/searxng' || component.vendorSourceModified !== false) {
    throw new Error('This source notice only covers the reviewed, unmodified official SearXNG image. Publish corresponding modified source before changing that policy.');
  }
  const source = `${component.sourceRepository}/tree/${component.sourceCommit}`;
  const archive = `${component.sourceRepository}/archive/${component.sourceCommit}.tar.gz`;
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>دثار | المصدر والتراخيص</title><link rel="stylesheet" href="/source/style.css"></head><body>
<h1>دثار · المصدر والتراخيص</h1><section aria-label="العربية"><p>تستخدم خدمة بحث دثار محرك البحث المفتوح SearXNG، بترخيص GNU Affero General Public License الإصدار الثالث أو أي إصدار أحدث.</p>
<p>تستخدم هذه الحزمة كود SearXNG الرسمي دون تعديل، مع إعدادات تشغيل منفصلة. يمكن تنزيل المصدر الكامل للإصدار المحدد، ونص الترخيص، وإعدادات التشغيل الخالية من الأسرار عبر الروابط التالية.</p>
<ul><li><a href="${source}">عرض كود SearXNG للإصدار المستخدم</a></li><li><a href="${archive}">تنزيل المصدر الكامل</a></li><li><a href="/source/AGPL-3.0.txt">نص الترخيص</a></li><li><a href="/source/searxng-settings.yml">إعدادات SearXNG دون أسرار</a></li><li><a href="/source/manifest.json">معرّف الإصدار والصورة</a></li></ul></section>
<section lang="en" dir="ltr" aria-label="English"><h2>Source and licences</h2><p>Dithar search uses SearXNG, licensed under GNU AGPL version 3 or later. This bundle uses the unmodified official SearXNG code with separate deployment settings.</p><p>The exact upstream source, downloadable source archive, licence text and non-secret settings are available here.</p><ul><li><a href="${source}">Browse the corresponding SearXNG source</a></li><li><a href="${archive}">Download the source archive</a></li><li><a href="/source/AGPL-3.0.txt">Read the licence</a></li><li><a href="/source/searxng-settings.yml">Read the non-secret settings</a></li><li><a href="/source/manifest.json">Read the version manifest</a></li></ul><p>Source revision: <code>${component.sourceCommit}</code></p></section></body></html>\n`;
}

type PrepareOptions = {hostname: string; acmeEmail: string; outputDirectory: string; corsOrigins?: string};
export async function prepareProduction(options: PrepareOptions): Promise<{directory: string; envFile: string; sourceCommit: string}> {
  const hostname = validateHostname(options.hostname);
  const contact = validateContact(options.acmeEmail);
  const corsOrigins = validateOrigins(options.corsOrigins);
  const directory = resolve(options.outputDirectory);
  if (/[\r\n\0\\:$]/.test(directory)) throw new Error('The output path must not contain line breaks, dollar signs, colons, or backslashes.');
  const lock = await readImageLock();
  const notice = sourceNotice(lock);
  const settings = await readFile(join(deploymentDirectory, 'settings.yml'));
  const licence = await readFile(join(deploymentDirectory, 'AGPL-3.0.txt'));
  const environment: Record<string, string> = {
    DITHAR_HOSTNAME: hostname, ACME_EMAIL: contact, CORS_ORIGINS: corsOrigins,
    NODE_IMAGE: lock.images.node.reference, CADDY_IMAGE: lock.images.caddy.reference, SEARXNG_IMAGE: lock.images.searxng.reference,
    SEARXNG_SECRET: randomBytes(32).toString('hex'), DITHAR_PUBLIC_DIR: join(directory, 'public'),
  };
  await mkdir(dirname(directory), {recursive: true});
  // Exclusive creation preserves an existing deployment's secret and settings.
  await mkdir(directory, {mode: 0o700});
  const publicDirectory = join(directory, 'public', 'source');
  await mkdir(publicDirectory, {recursive: true, mode: 0o755});
  await writeFile(join(directory, '.env'), Object.entries(environment).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n', {mode: 0o600, flag: 'wx'});
  for (const [name, value] of Object.entries({
    'index.html': notice, 'style.css': stylesheet, 'searxng-settings.yml': settings, 'AGPL-3.0.txt': licence,
    'manifest.json': sourceManifest(lock, settings),
  })) await writeFile(join(publicDirectory, name), value, {mode: 0o644, flag: 'wx'});
  return {directory, envFile: join(directory, '.env'), sourceCommit: lock.images.searxng.sourceCommit};
}

/** Read our restricted generated .env format without executing shell code. */
export async function validatePreparedEnvironment(envFile: string): Promise<Record<string, string>> {
  const environment: Record<string, string> = Object.create(null);
  for (const line of (await readFile(envFile, 'utf8')).split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const match = /^([A-Z_]+)=("(?:[^"\\]|\\.)*")$/.exec(line);
    if (!match || match[1] in environment) throw new Error('Deployment environment has a duplicate or unsupported setting syntax.');
    environment[match[1]] = JSON.parse(match[2]);
  }
  const keys = ['DITHAR_HOSTNAME', 'ACME_EMAIL', 'CORS_ORIGINS', 'NODE_IMAGE', 'CADDY_IMAGE', 'SEARXNG_IMAGE', 'SEARXNG_SECRET', 'DITHAR_PUBLIC_DIR'];
  if (Object.keys(environment).sort().join(',') !== keys.sort().join(',')) throw new Error('Deployment environment must contain exactly the generated settings.');
  validateHostname(environment.DITHAR_HOSTNAME); validateContact(environment.ACME_EMAIL); validateOrigins(environment.CORS_ORIGINS);
  if (!/^[0-9a-f]{64}$/.test(environment.SEARXNG_SECRET)) throw new Error('SearXNG needs a 32-byte generated secret.');
  const lock = await readImageLock();
  for (const name of ['node', 'caddy', 'searxng'] as const) if (environment[`${name.toUpperCase()}_IMAGE`] !== lock.images[name].reference) throw new Error('Image references differ from the reviewed digest lock.');
  const publicDirectory = environment.DITHAR_PUBLIC_DIR;
  if (!isAbsolute(publicDirectory) || publicDirectory !== join(dirname(resolve(envFile)), 'public')) throw new Error('The public source directory must belong to this prepared deployment.');
  const sourceDirectory = join(publicDirectory, 'source');
  const expected = ['AGPL-3.0.txt', 'index.html', 'manifest.json', 'searxng-settings.yml', 'style.css'];
  if ((await readdir(sourceDirectory)).sort().join(',') !== expected.sort().join(',')) throw new Error('Unexpected files in the public source directory.');
  if (!(await stat(envFile)).isFile() || ((await stat(envFile)).mode & 0o077) !== 0) throw new Error('The secret environment file must have owner-only permissions.');
  if (!(await readFile(join(sourceDirectory, 'searxng-settings.yml'))).equals(await readFile(join(deploymentDirectory, 'settings.yml')))) throw new Error('Published SearXNG settings differ from the deployed configuration.');
  if (!(await readFile(join(sourceDirectory, 'AGPL-3.0.txt'))).equals(await readFile(join(deploymentDirectory, 'AGPL-3.0.txt')))) throw new Error('The published upstream licence text has changed.');
  if ((await readFile(join(sourceDirectory, 'index.html'), 'utf8')) !== sourceNotice(lock)) throw new Error('Source notice differs from the reviewed source revision.');
  if ((await readFile(join(sourceDirectory, 'style.css'), 'utf8')) !== stylesheet) throw new Error('Public stylesheet differs from the generated notice.');
  if ((await readFile(join(sourceDirectory, 'manifest.json'), 'utf8')) !== sourceManifest(lock, await readFile(join(deploymentDirectory, 'settings.yml')))) {
    throw new Error('Source manifest must match the exact generated component, licence, source and configuration content.');
  }
  return environment;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2), options = new Map<string, string>();
    for (let index = 0; index < args.length; index += 2) {
      if (!['--hostname', '--acme-email', '--out-dir', '--cors-origins'].includes(args[index]) || !args[index + 1] || options.has(args[index])) throw new Error('Usage: node prepare-production.ts --hostname DOMAIN --acme-email EMAIL --out-dir NEW_DIRECTORY [--cors-origins ORIGINS]');
      options.set(args[index], args[index + 1]);
    }
    if (!options.has('--hostname') || !options.has('--acme-email') || !options.has('--out-dir')) throw new Error('Hostname, certificate contact and a new output directory are required.');
    console.log(JSON.stringify(await prepareProduction({hostname: options.get('--hostname')!, acmeEmail: options.get('--acme-email')!, outputDirectory: options.get('--out-dir')!, corsOrigins: options.get('--cors-origins')}), null, 2));
  } catch (error) { console.error(error instanceof Error ? error.message : 'Preparation failed.'); process.exitCode = 1; }
}
