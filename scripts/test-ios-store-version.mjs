#!/usr/bin/env node
// Offline Expo introspection and archive-reader fixtures only: no native project generation/build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const mobile = fileURLToPath(new URL('../apps/mobile/', import.meta.url));
const requireMobile = createRequire(new URL('../apps/mobile/package.json', import.meta.url));
const { AndroidConfig } = requireMobile('@expo/config-plugins');
const config = JSON.parse(execFileSync(process.execPath,
  ['node_modules/expo/bin/cli', 'config', '--type', 'introspect', '--json'], {
    cwd: mobile,
    env: { ...process.env, EXPO_OFFLINE: '1', EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1', CI: '1' },
    encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
  }));
const plist = config._internal.modResults.ios.infoPlist;

test('actual Expo iOS plist matches the chosen App Store 1.0 version', () => {
  assert.equal(config.ios.version, '1.0');
  assert.equal(plist.CFBundleShortVersionString, '1.0');
});

test('shared QA and Android version remain 0.1.0', () => {
  assert.equal(config.version, '0.1.0');
  assert.equal(AndroidConfig.Version.getVersionName(config), '0.1.0');
});

test('archive guard accepts the resolved iOS version and rejects the stale shared version', () => {
  const guardPath = fileURLToPath(new URL('native-build.sh', import.meta.url));
  // Extract only the shipped reader function, following test-ios-archive-version-audit.py.
  // A fabricated archive is a regression fixture, never a compiled artifact receipt.
  const output = execFileSync('python3', ['-c', `
import ast, json, plistlib, sys, tempfile
from pathlib import Path
script = Path(sys.argv[1])
embedded = script.read_text().split("<<'PY'\\n", 1)[1].rsplit("\\nPY", 1)[0]
node = next(n for n in ast.parse(embedded).body if isinstance(n, ast.FunctionDef) and n.name == 'inspect_ios_archive_versions')
namespace = {'plistlib': plistlib, 'BuildFailure': RuntimeError}
exec(compile(ast.Module(body=[node], type_ignores=[]), str(script), 'exec'), namespace)
config = json.load(sys.stdin)
with tempfile.TemporaryDirectory(prefix='nulaya-store-version-') as temporary:
    archive = Path(temporary) / 'Fixture.xcarchive'
    app = archive / 'Products/Applications/Fixture.app'
    app.mkdir(parents=True)
    plist = config['_internal']['modResults']['ios']['infoPlist']
    (app / 'Info.plist').write_bytes(plistlib.dumps(plist))
    metadata = namespace['inspect_ios_archive_versions'](archive, config)[2]
    assert metadata['versionSource'] == 'ios.version'
    assert metadata['CFBundleShortVersionString'] == '1.0'
    (app / 'Info.plist').write_bytes(plistlib.dumps({**plist, 'CFBundleShortVersionString': config['version']}))
    try:
        namespace['inspect_ios_archive_versions'](archive, config)
    except RuntimeError as error:
        assert 'CFBundleShortVersionString' in str(error)
    else:
        raise AssertionError('Stale 0.1.0 app plist was accepted')
print('accepted-resolved-ios; rejected-stale-shared-version')
`, guardPath], { input: JSON.stringify(config), encoding: 'utf8', timeout: 10_000 });
  assert.match(output, /accepted-resolved-ios; rejected-stale-shared-version/);
});
