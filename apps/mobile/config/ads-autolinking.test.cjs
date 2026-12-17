const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');

// Graph resolution only: no Gradle, CocoaPods, prebuild, native compilation or SDK requests.
const mobile = path.resolve(__dirname, '..');
const packageName = 'react-native-google-mobile-ads';
const fixture = {
  DITHAR_RELEASE_BUILD: '0', EAS_BUILD_PROFILE: 'privacy-fixture',
  DITHAR_ADMOB_ANDROID_APP_ID: 'ca-app-pub-1234567890123456~1234567890',
  DITHAR_ADMOB_ANDROID_BANNER_ID: 'ca-app-pub-1234567890123456/1234567891',
  DITHAR_ADMOB_IOS_APP_ID: 'ca-app-pub-1234567890123456~1234567892',
  DITHAR_ADMOB_IOS_BANNER_ID: 'ca-app-pub-1234567890123456/1234567893',
  DITHAR_ADS_ACCOUNT_APPROVED: 'yes', DITHAR_ADS_APPS_APPROVED: 'yes',
  DITHAR_ADS_APP_ADS_VERIFIED: 'yes', DITHAR_ADS_PRIVACY_REVIEWED: 'yes',
  DITHAR_ADS_UMP_CONFIGURED: 'yes',
  DITHAR_ADS_PRIVACY_URL: 'https://privacy.nulaya-fixture.org/policy',
};
function resolve(platform, mode) {
  return JSON.parse(execFileSync(process.execPath,
    ['node_modules/expo-modules-autolinking/bin/expo-modules-autolinking.js',
      'react-native-config', '--platform', platform, '--json'], {
      cwd: mobile, env: { PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
        TMPDIR: os.tmpdir(), LANG: 'C', LC_ALL: 'C', ...fixture, DITHAR_ADS_MODE: mode,
        EXPO_OFFLINE: '1', EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1' },
      encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
    }));
}
const ios = Object.fromEntries(['disabled', 'test', 'live'].map(mode => [mode, resolve('ios', mode)]));
const android = Object.fromEntries(['disabled', 'test', 'live'].map(mode => [mode, resolve('android', mode)]));

test('disabled iOS removes only the Google native dependency from the normal Expo graph', () => {
  assert.ok(ios.test.dependencies[packageName]?.platforms.ios?.podspecPath);
  assert.equal(ios.disabled.dependencies[packageName], undefined);
  const expected = structuredClone(ios.test);
  delete expected.dependencies[packageName];
  assert.deepEqual(ios.disabled, expected);
});

test('test/live iOS graphs remain identical', () => {
  assert.deepEqual(ios.test, ios.live);
});

test('Android retains the Google dependency and its full graph in every mode', () => {
  assert.ok(android.disabled.dependencies[packageName]?.platforms.android?.sourceDir);
  assert.deepEqual(android.disabled, android.test);
  assert.deepEqual(android.test, android.live);
});
