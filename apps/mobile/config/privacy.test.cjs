const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { mergePrivacyInfo } = require('@expo/config-plugins/build/ios/PrivacyInfo');
const plist = require('@expo/plist').default;

// Normal Expo configuration entry point; offline introspection does not generate
// an iOS project or run CocoaPods/Xcode. The writer merge below is Expo's CNG code.
const mobile = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nulaya-privacy-config-'));
const expoSettings = path.join(scratch, 'expo-settings');
fs.mkdirSync(expoSettings);
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
const config = JSON.parse(execFileSync(process.execPath,
  ['node_modules/expo/bin/cli', 'config', '--type', 'introspect', '--json'], {
    cwd: mobile,
    env: { PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
      TMPDIR: scratch, __UNSAFE_EXPO_HOME_DIRECTORY: expoSettings, LANG: 'C', LC_ALL: 'C',
      DITHAR_ADS_MODE: 'disabled', DITHAR_RELEASE_BUILD: '1',
      EXPO_OFFLINE: '1', EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1', CI: '1' },
    encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
  }));
const declarations = config.ios.privacyManifests;
const expectedTypes = [
  'NSPrivacyCollectedDataTypeCustomerSupport',
  'NSPrivacyCollectedDataTypeEmailAddress',
  'NSPrivacyCollectedDataTypeOtherDataTypes',
];

test('Expo declares retained security IP and operator support correspondence without copying SDK categories', () => {
  assert.deepEqual(declarations.NSPrivacyCollectedDataTypes.map(row => row.NSPrivacyCollectedDataType).sort(), expectedTypes);
  for (const row of declarations.NSPrivacyCollectedDataTypes) {
    assert.equal(row.NSPrivacyCollectedDataTypeLinked, true);
    assert.equal(row.NSPrivacyCollectedDataTypeTracking, false);
    assert.deepEqual(row.NSPrivacyCollectedDataTypePurposes, ['NSPrivacyCollectedDataTypePurposeAppFunctionality']);
  }
});

test('Expo CNG merge and plist readback retain required-reason entries and are idempotent', () => {
  const existing = {
    NSPrivacyTracking: false,
    NSPrivacyCollectedDataTypes: [],
    NSPrivacyAccessedAPITypes: [{
      NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
      NSPrivacyAccessedAPITypeReasons: ['CA92.1'],
    }, {
      NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp',
      NSPrivacyAccessedAPITypeReasons: ['C617.1', '0A2A.1'],
    }],
  };
  assert.ok(declarations, 'First-party privacy configuration must exist');
  const generated = JSON.parse(JSON.stringify(plist.parse(plist.build(mergePrivacyInfo(existing, declarations)))));
  assert.deepEqual(generated.NSPrivacyAccessedAPITypes, existing.NSPrivacyAccessedAPITypes);
  assert.deepEqual(generated.NSPrivacyCollectedDataTypes.map(row => row.NSPrivacyCollectedDataType).sort(), expectedTypes);
  assert.deepEqual(mergePrivacyInfo(generated, declarations), generated);
  assert.equal(generated.NSPrivacyTracking, false);
  assert.deepEqual(existing.NSPrivacyCollectedDataTypes, [], 'The input manifest must not be mutated');
});

test('privacy declaration leaves shipping identity and disabled-ad contract intact', () => {
  assert.equal(config.ios.version, '1.0');
  assert.equal(config.version, '0.1.0');
  assert.equal(config.android.package, 'org.example.nulaya');
  assert.equal(config.extra.ads.mode, 'disabled');
  assert.equal(config._internal.modResults.ios.infoPlist.GADDelayAppMeasurementInit, true);
});
