import test from 'node:test';
import assert from 'node:assert/strict';
import { readAdsRuntime } from './runtime.ts';

const testConfig = {
  version: 1,
  mode: 'test',
  androidUnitId: 'ca-app-pub-3940256099942544/9214589741',
  iosUnitId: 'ca-app-pub-3940256099942544/2435281174',
};

test('web never enables a native advertising SDK, even with valid test configuration', () => {
  assert.equal(readAdsRuntime(testConfig, 'web').enabled, false);
});

test('test mode accepts only the platform demo unit; no accidental live unit fallback', () => {
  assert.equal(readAdsRuntime(testConfig, 'ios').enabled, true);
  assert.equal(readAdsRuntime(testConfig, 'android').enabled, true);
  assert.equal(
    readAdsRuntime({ ...testConfig, iosUnitId: 'ca-app-pub-1234567890123456/1234567890' }, 'ios')
      .enabled,
    false,
  );
  assert.equal(
    readAdsRuntime({ ...testConfig, iosUnitId: testConfig.androidUnitId }, 'ios').enabled,
    false,
  );
});

test('missing, unsupported or malformed configuration is disabled', () => {
  for (const value of [
    undefined,
    null,
    [],
    {},
    { ...testConfig, version: 2 },
    { ...testConfig, mode: 'LIVE' },
  ]) {
    assert.equal(readAdsRuntime(value, 'ios').enabled, false);
  }
});

test('live mode rejects demo IDs and missing/insecure policy URL', () => {
  const fixture = {
    ...testConfig,
    mode: 'live',
    iosUnitId: 'ca-app-pub-1234567890123456/1234567890',
  };
  assert.equal(readAdsRuntime(fixture, 'ios').enabled, false);
  assert.equal(
    readAdsRuntime({ ...fixture, privacyPolicyUrl: 'http://privacy.example.org' }, 'ios').enabled,
    false,
  );
  assert.equal(
    readAdsRuntime(
      { ...fixture, privacyPolicyUrl: 'https://user:secret@privacy.example.org' },
      'ios',
    ).enabled,
    false,
  );
  assert.equal(
    readAdsRuntime(
      { ...testConfig, mode: 'live', privacyPolicyUrl: 'https://privacy.example.org' },
      'ios',
    ).enabled,
    false,
  );
});

test('live runtime rejects local, placeholder and malformed privacy destinations before enabling ads', () => {
  const fixture = { ...testConfig, mode: 'live', iosUnitId: 'ca-app-pub-1234567890123456/1234567890' };
  for (const privacyPolicyUrl of [
    'https://localhost/privacy', 'https://127.0.0.1/privacy', 'https://2130706433/privacy',
    'https://[::1]/privacy', 'https://policy.internal/privacy', 'https://policy.local/privacy',
    'https://policy.home/privacy', 'https://policy.lan/privacy', 'https://policy.invalid/privacy',
    'https://policy.test/privacy', 'https://policy.example/privacy', 'https://privacy.example.org/',
    'https://example.com/privacy', 'https://example.net./privacy', 'https://bad_label.shop/privacy',
    'https://policy.shop:8443/privacy', 'https://policy.shop/privacy#unpublished',
    ' https://policy.shop/privacy', 'https://policy.shop/\nprivacy',
  ]) {
    assert.equal(readAdsRuntime({ ...fixture, privacyPolicyUrl }, 'ios').enabled, false, privacyPolicyUrl);
  }
});

test('a valid public policy keeps the existing live configuration and platform unit', () => {
  const fixture = {
    version: 1, mode: 'live',
    iosUnitId: 'ca-app-pub-1234567890123456/1234567890',
    androidUnitId: 'ca-app-pub-1234567890123456/2345678901',
    privacyPolicyUrl: 'https://shop.nulaya.app/privacy',
  };
  for (const platform of ['ios', 'android']) {
    const result = readAdsRuntime(fixture, platform);
    assert.equal(result.enabled, true);
    assert.equal(result.privacyPolicyUrl, fixture.privacyPolicyUrl);
    assert.equal(result.unitId, platform === 'ios' ? fixture.iosUnitId : fixture.androidUnitId);
  }
});

test('live runtime inherits the shared non-public hostname boundary on both platforms', () => {
  const fixture = {
    version: 1, mode: 'live',
    iosUnitId: 'ca-app-pub-1234567890123456/1234567890',
    androidUnitId: 'ca-app-pub-1234567890123456/2345678901',
  };
  for (const platform of ['ios', 'android']) {
    for (const privacyPolicyUrl of [
      'https://home.arpa/privacy', 'https://router.HOME.ARPA./privacy',
      'https://resolver.arpa/privacy', 'https://service.arpa/privacy',
      'https://policy.alt/privacy', 'https://nested.ads.LOCALDOMAIN./privacy',
    ]) assert.equal(readAdsRuntime({ ...fixture, privacyPolicyUrl }, platform).enabled, false, privacyPolicyUrl);
    for (const privacyPolicyUrl of [
      'https://shop.localdomain.com/privacy', 'https://home.arpa.shop/privacy',
      'https://policy.alt.com/privacy', 'https://localhost.shop/privacy',
    ]) assert.equal(readAdsRuntime({ ...fixture, privacyPolicyUrl }, platform).enabled, true, privacyPolicyUrl);
  }
});
