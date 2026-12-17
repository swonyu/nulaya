const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const path = require('node:path');

test('native source snapshot excludes untracked credentials and enforces its declared Git inputs', () => {
  const result = spawnSync('python3', ['-I', '-B', path.resolve(__dirname, '../../..', 'scripts/test-native-source-snapshot.py')], {
    env: {PATH: process.env.PATH || '/usr/bin:/bin'}, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran [1-9]\d* tests/);
});
