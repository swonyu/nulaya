const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ensureWorkManagerConstructorRule } = require('./with-workmanager-constructor.cjs');
const { verifyAndroidWorkManager } = require('../../../scripts/verify-android-workmanager.cjs');

async function generated(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nulaya-generated-rules-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'app'));
  await fs.writeFile(path.join(root, 'app/proguard-rules.pro'), ensureWorkManagerConstructorRule('# Custom rules\n'));
  await fs.writeFile(path.join(root, 'gradle.properties'), 'android.enableMinifyInReleaseBuilds=true\n');
  await fs.writeFile(path.join(root, 'app/build.gradle'), `def enableMinifyInReleaseBuilds = (findProperty('android.enableMinifyInReleaseBuilds') ?: false).toBoolean()
android { buildTypes { release {
  minifyEnabled enableMinifyInReleaseBuilds
  proguardFiles getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro"
} } }
`);
  return root;
}
test('post-prebuild gate verifies exact retained constructor, real rules use, and enabled minification without writes', async (t) => {
  const root = await generated(t);
  const name = path.join(root, 'app/proguard-rules.pro');
  const before = await fs.readFile(name);
  const result = await verifyAndroidWorkManager(root);
  assert.equal(result.passed, true);
  assert.equal(result.generatedFiles.length, 3);
  assert.equal(result.filesChanged, false);
  assert.deepEqual(await fs.readFile(name), before);
});
test('missing or altered constructor block fails before native compilation', async (t) => {
  const root = await generated(t);
  const name = path.join(root, 'app/proguard-rules.pro');
  for (const contents of ['# Not installed\n', ensureWorkManagerConstructorRule('').replace('public <init>();', 'private <init>();')]) {
    await fs.writeFile(name, contents);
    await assert.rejects(verifyAndroidWorkManager(root));
    assert.equal(await fs.readFile(name, 'utf8'), contents);
  }
});
test('disabled or ambiguous minification is refused', async (t) => {
  const root = await generated(t);
  for (const contents of ['android.enableMinifyInReleaseBuilds=false\n', 'android.enableMinifyInReleaseBuilds=true\nandroid.enableMinifyInReleaseBuilds=false\n']) {
    await fs.writeFile(path.join(root, 'gradle.properties'), contents);
    await assert.rejects(verifyAndroidWorkManager(root), /minification/);
  }
});
test('release that no longer consumes the verified rules file is refused', async (t) => {
  const root = await generated(t);
  const name = path.join(root, 'app/build.gradle');
  await fs.writeFile(name, (await fs.readFile(name, 'utf8')).replace('"proguard-rules.pro"', '"other.pro"'));
  await assert.rejects(verifyAndroidWorkManager(root), /configuration/);
});
test('generated native-file symlink is refused', async (t) => {
  const root = await generated(t);
  const name = path.join(root, 'app/proguard-rules.pro');
  const other = path.join(root, 'untouched.pro');
  await fs.rename(name, other);
  const original = await fs.readFile(other);
  await fs.symlink(other, name);
  await assert.rejects(verifyAndroidWorkManager(root));
  assert.deepEqual(await fs.readFile(other), original);
});
