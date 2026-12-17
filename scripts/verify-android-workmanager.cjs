#!/usr/bin/env node
// Read-only post-prebuild gate. No generated native file is amended here.
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { ensureWorkManagerConstructorRule } = require('../apps/mobile/config/with-workmanager-constructor.cjs');

async function readGeneratedFile(filename) {
  const handle = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Expected a bounded regular generated native file.');
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function verifyAndroidWorkManager(androidRoot) {
  for (const directory of [androidRoot, path.join(androidRoot, 'app')]) {
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Expected a regular generated Android directory.');
  }
  const names = ['app/proguard-rules.pro', 'app/build.gradle', 'gradle.properties'];
  const files = await Promise.all(names.map(async (name) => {
    const bytes = await readGeneratedFile(path.join(androidRoot, name));
    return { path: name, text: bytes.toString('utf8'), sha256: createHash('sha256').update(bytes).digest('hex') };
  }));
  const [rules, gradle, properties] = files.map(file => file.text);
  if (ensureWorkManagerConstructorRule(rules) !== rules) throw new Error('Generated WorkManager constructor keep rule is missing.');
  const values = [...properties.matchAll(/^android\.enableMinifyInReleaseBuilds\s*=\s*(\S+)\s*$/gm)];
  if (values.length !== 1 || values[0][1] !== 'true') throw new Error('Release minification must remain explicitly enabled.');
  const releases = [...gradle.matchAll(/\brelease\s*\{([^{}]*)\}/g)];
  const release = releases.length === 1 ? releases[0][1] : '';
  if (!/^\s*minifyEnabled\s+enableMinifyInReleaseBuilds\s*$/m.test(release)
      || !/^\s*proguardFiles\s+getDefaultProguardFile\(["']proguard-android-optimize\.txt["']\),\s*["']proguard-rules\.pro["']\s*$/m.test(release)
      || !/\bdef\s+enableMinifyInReleaseBuilds\s*=\s*\(findProperty\(['"]android\.enableMinifyInReleaseBuilds['"]\)\s*\?:\s*false\)\.toBoolean\(\)/.test(gradle)) {
    throw new Error('Generated release build no longer uses the reviewed minification/rules configuration.');
  }
  return { schemaVersion: 1, passed: true, exactConstructorRulePresent: true,
    releaseMinificationEnabled: true, releaseUsesVerifiedRulesFile: true,
    generatedFiles: files.map(({ path: name, sha256 }) => ({ path: name, sha256 })),
    filesChanged: false, nativeCompilationStarted: false };
}

module.exports = { verifyAndroidWorkManager };
if (require.main === module) {
  if (process.argv.length !== 4 || process.argv[2] !== '--android-root') {
    process.stderr.write('Usage: node scripts/verify-android-workmanager.cjs --android-root <generated-android-directory>\n');
    process.exitCode = 2;
  } else {
    verifyAndroidWorkManager(path.resolve(process.argv[3])).then(result => {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    }).catch(() => {
      process.stderr.write('Generated WorkManager constructor/rules verification failed. Inspect the preserved generated source.\n');
      process.exitCode = 1;
    });
  }
}
