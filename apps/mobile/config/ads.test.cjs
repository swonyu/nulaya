const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveAdsConfiguration, TEST_IDS } = require('./ads.cjs');

// Configuration-only synthetic values. These are never used for native requests or publication.
const liveFixture = {
  DITHAR_ADS_MODE: 'live',
  DITHAR_ADMOB_ANDROID_APP_ID: 'ca-app-pub-1234567890123456~1234567890',
  DITHAR_ADMOB_ANDROID_BANNER_ID: 'ca-app-pub-1234567890123456/1234567891',
  DITHAR_ADMOB_IOS_APP_ID: 'ca-app-pub-1234567890123456~1234567892',
  DITHAR_ADMOB_IOS_BANNER_ID: 'ca-app-pub-1234567890123456/1234567893',
  DITHAR_ADS_ACCOUNT_APPROVED: 'yes',
  DITHAR_ADS_APPS_APPROVED: 'yes',
  DITHAR_ADS_APP_ADS_VERIFIED: 'yes',
  DITHAR_ADS_PRIVACY_REVIEWED: 'yes',
  DITHAR_ADS_UMP_CONFIGURED: 'yes',
  DITHAR_ADS_PRIVACY_URL: 'https://privacy.dithar-fixture.org/policy',
};

test('default mode is disabled and has safe native sample IDs without requesting ads', () => {
  const config = resolveAdsConfiguration({});
  assert.equal(config.mode, 'disabled');
  assert.deepEqual(config.platforms, TEST_IDS);
});

test('test mode always selects Google demo units, even when owner live units exist in env', () => {
  const config = resolveAdsConfiguration({ ...liveFixture, DITHAR_ADS_MODE: 'test' });
  assert.equal(config.platforms.ios.unitId, TEST_IDS.ios.unitId);
  assert.equal(config.platforms.android.unitId, TEST_IDS.android.unitId);
  assert.equal(config.platforms.ios.appId, liveFixture.DITHAR_ADMOB_IOS_APP_ID);
});

test('production rejects test mode through every supported production build signal', () => {
  assert.throws(
    () => resolveAdsConfiguration({ DITHAR_ADS_MODE: 'test' }, { production: true }),
    /production/,
  );
  assert.throws(
    () => resolveAdsConfiguration({ DITHAR_ADS_MODE: 'test', DITHAR_RELEASE_BUILD: '1' }),
    /production/,
  );
  assert.throws(
    () => resolveAdsConfiguration({ DITHAR_ADS_MODE: 'test', EAS_BUILD_PROFILE: 'production' }),
    /production/,
  );
  assert.equal(resolveAdsConfiguration({}, { production: true }).mode, 'disabled');
});

test('live mode cannot fall back to sample IDs, mismatched publisher IDs, or invented readiness', () => {
  assert.throws(() => resolveAdsConfiguration({ DITHAR_ADS_MODE: 'live' }), /invalid/);
  assert.throws(
    () => resolveAdsConfiguration({ ...liveFixture, DITHAR_ADMOB_IOS_APP_ID: TEST_IDS.ios.appId }),
    /invalid/,
  );
  assert.throws(
    () =>
      resolveAdsConfiguration({
        ...liveFixture,
        DITHAR_ADMOB_IOS_BANNER_ID: 'ca-app-pub-6543210987654321/1234567890',
      }),
    /same publisher/,
  );
  for (const key of [
    'DITHAR_ADS_ACCOUNT_APPROVED',
    'DITHAR_ADS_APPS_APPROVED',
    'DITHAR_ADS_APP_ADS_VERIFIED',
    'DITHAR_ADS_PRIVACY_REVIEWED',
    'DITHAR_ADS_UMP_CONFIGURED',
  ]) {
    assert.throws(
      () => resolveAdsConfiguration({ ...liveFixture, [key]: undefined }),
      /Live ads require/,
    );
  }
  assert.equal(resolveAdsConfiguration(liveFixture, { production: true }).mode, 'live');
});

test('placeholder/local/insecure policy URLs cannot pass live preflight', () => {
  for (const value of [
    'https://example.com/privacy',
    'https://ads.test/policy',
    'https://localhost/privacy',
    'https://192.168.1.1/privacy',
    'http://privacy.dithar-fixture.org',
    'https://user:pass@privacy.dithar-fixture.org',
    'https://policy.internal/privacy',
    'https://policy.home/privacy',
    'https://policy.lan/privacy',
    'https://example.net./privacy',
    'https://bad_label.shop/privacy',
    'https://policy.shop/privacy#unpublished',
    ' https://policy.shop/privacy',
    'https://policy.shop/\nprivacy',
  ]) {
    assert.throws(
      () => resolveAdsConfiguration({ ...liveFixture, DITHAR_ADS_PRIVACY_URL: value }),
      /Live ads require/,
    );
  }
});

test('invalid mode and ID whitespace fail rather than selecting a fallback', () => {
  assert.throws(() => resolveAdsConfiguration({ DITHAR_ADS_MODE: 'production' }), /must be/);
  assert.throws(
    () =>
      resolveAdsConfiguration({
        DITHAR_ADS_MODE: 'test',
        DITHAR_ADMOB_IOS_APP_ID: ` ${TEST_IDS.ios.appId}`,
      }),
    /invalid/,
  );
});

test('live policy rejects infrastructure, alternative and conventional local namespaces', () => {
  for (const value of [
    'https://home.arpa/privacy', 'https://router.home.arpa/privacy', 'https://router.HOME.ARPA./privacy',
    'https://resolver.arpa/privacy', 'https://service.arpa/privacy', 'https://policy.alt/privacy',
    'https://ads.localdomain/privacy', 'https://nested.ads.LOCALDOMAIN./privacy',
  ]) {
    assert.throws(
      () => resolveAdsConfiguration({ ...liveFixture, DITHAR_ADS_PRIVACY_URL: value }),
      /Live ads require/,
      value,
    );
  }
});

test('live policy hostname checks preserve public lookalikes and default HTTPS port syntax', () => {
  for (const value of [
    'https://shop.localdomain.com/privacy', 'https://home.arpa.shop/privacy',
    'https://policy.alt.com/privacy', 'https://localhost.shop/privacy',
    'https://privacy.nulaya.sa:443/policy', 'https://privacy.nulaya.sa./policy',
  ]) {
    assert.equal(resolveAdsConfiguration({ ...liveFixture, DITHAR_ADS_PRIVACY_URL: value }).mode, 'live', value);
  }
});
