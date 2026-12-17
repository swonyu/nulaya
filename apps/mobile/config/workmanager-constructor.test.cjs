const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const plugin = require('./with-workmanager-constructor.cjs');

const original = '# Project rules\n-keep class com.example.Existing { *; }\n';
test('constructor rule preserves custom rules and keeps only the reflected implementation constructor', () => {
  const result = plugin.ensureWorkManagerConstructorRule(original);
  assert.ok(result.startsWith(original));
  assert.match(result, /-keep class androidx\.work\.impl\.WorkDatabase_Impl \{\n    public <init>\(\);\n\}/);
  assert.doesNotMatch(result, /-dontoptimize|-dontshrink|androidx\.work\.\*\*/);
});
test('rule insertion is byte-idempotent, including CRLF and missing trailing newline', () => {
  for (const input of [original, original.replaceAll('\n', '\r\n'), original.trimEnd(), '']) {
    const once = plugin.ensureWorkManagerConstructorRule(input);
    assert.equal(plugin.ensureWorkManagerConstructorRule(once), once);
    assert.equal(once.split('-keep class androidx.work.impl.WorkDatabase_Impl').length - 1, 1);
  }
});
test('malformed or duplicated owned marker blocks fail without rewriting them', () => {
  const once = plugin.ensureWorkManagerConstructorRule(original);
  for (const input of [once.replace('public <init>();', 'private <init>();'), once + once,
    once.replace('# END Nulaya:', '# CORRUPT Nulaya:')]) {
    assert.throws(() => plugin.ensureWorkManagerConstructorRule(input), /unexpected marker block/);
  }
});
test('existing generated file is amended once without changing file permissions', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nulaya-proguard-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'app'));
  const target = path.join(root, 'app/proguard-rules.pro');
  await fs.writeFile(target, original, { mode: 0o640 });
  // Set the fixture mode explicitly; file creation is filtered by the caller's umask.
  await fs.chmod(target, 0o640);
  await plugin.patchWorkManagerProguard(root);
  const once = await fs.readFile(target, 'utf8');
  await plugin.patchWorkManagerProguard(root);
  assert.equal(await fs.readFile(target, 'utf8'), once);
  assert.equal((await fs.stat(target)).mode & 0o777, 0o640);
  assert.ok(once.startsWith(original));
});
test('missing generated file and symlink replacement are refused', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nulaya-proguard-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'app'));
  const target = path.join(root, 'app/proguard-rules.pro');
  await assert.rejects(plugin.patchWorkManagerProguard(root), { code: 'ENOENT' });
  const other = path.join(root, 'other.pro');
  await fs.writeFile(other, original);
  await fs.symlink(other, target);
  await assert.rejects(plugin.patchWorkManagerProguard(root));
  assert.equal(await fs.readFile(other, 'utf8'), original);
});
test('symlinked generated app directory is refused', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nulaya-proguard-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const other = path.join(root, 'other');
  await fs.mkdir(other);
  await fs.writeFile(path.join(other, 'proguard-rules.pro'), original);
  await fs.symlink(other, path.join(root, 'app'));
  await assert.rejects(plugin.patchWorkManagerProguard(root), /regular generated Android directory/);
  assert.equal(await fs.readFile(path.join(other, 'proguard-rules.pro'), 'utf8'), original);
});
test('installed Expo API registers only the Android dangerous mod', () => {
  const config = plugin({ name: 'Nulaya', slug: 'nulaya' });
  assert.equal(typeof config.mods?.android?.dangerous, 'function');
  assert.equal(config.mods?.ios, undefined);
});
