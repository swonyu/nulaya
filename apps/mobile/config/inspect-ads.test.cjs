const test = require('node:test');
const assert = require('node:assert/strict');
const { inspectNativeAds, inspectCompiledAndroidPermissions } = require('./inspect-ads.cjs');
const { resolveAdsConfiguration } = require('./ads.cjs');
const skAdNetworks = require('./google-skadnetwork.json');

function fixture() {
  const expected = resolveAdsConfiguration({ DITHAR_ADS_MODE: 'test' });
  return {
    expected,
    config: {
      extra: { ads: expected.runtime },
      _internal: {
        modResults: {
          ios: {
            infoPlist: {
              GADApplicationIdentifier: expected.platforms.ios.appId,
              GADDelayAppMeasurementInit: true,
              SKAdNetworkItems: skAdNetworks.identifiers.map((SKAdNetworkIdentifier) => ({ SKAdNetworkIdentifier })),
            },
          },
          android: {
            gradleProperties: [{ key: 'RNGMA_ANDROID_BACKEND', value: 'classic' }],
            manifest: {
              manifest: {
                'uses-permission': [
                  'com.google.android.gms.permission.AD_ID',
                  'android.permission.ACCESS_ADSERVICES_AD_ID',
                  'android.permission.ACCESS_ADSERVICES_ATTRIBUTION',
                  'android.permission.ACCESS_ADSERVICES_TOPICS',
                  'android.permission.ACCESS_COARSE_LOCATION',
                  'android.permission.ACCESS_FINE_LOCATION',
                ].map((name) => ({ $: { 'android:name': name, 'tools:node': 'remove' } })),
                application: [
                  {
                    'meta-data': [
                      {
                        $: {
                          'android:name': 'com.google.android.gms.ads.APPLICATION_ID',
                          'android:value': expected.platforms.android.appId,
                        },
                      },
                      {
                        $: {
                          'android:name': 'com.google.android.gms.ads.DELAY_APP_MEASUREMENT_INIT',
                          'android:value': 'true',
                        },
                      },
                    ],
                  },
                ],
              },
            },
          },
        },
      },
    },
  };
}

test('native introspection receipt distinguishes generated rules from an inspected compiled binary', () => {
  const { config, expected } = fixture();
  const receipt = inspectNativeAds(config, expected, { android: { googleMobileAds: '25.5.0' } });
  assert.equal(receipt.compiledManifestAndPrivacyReportVerified, false);
  assert.match(receipt.nativeConfigurationSha256, /^[a-f0-9]{64}$/);
});

test('missing delay, accidental ATT configuration, or lost AD_ID removal fails native config validation', () => {
  for (const mutate of [
    (mods) => {
      mods.ios.infoPlist.GADDelayAppMeasurementInit = false;
    },
    (mods) => {
      mods.ios.infoPlist.NSUserTrackingUsageDescription = 'unexpected';
    },
    (mods) => {
      delete mods.android.manifest.manifest['uses-permission'][0].$['tools:node'];
    },
    (mods) => {
      mods.android.gradleProperties[0].value = 'nextgen';
    },
  ]) {
    const { config, expected } = fixture();
    mutate(config._internal.modResults);
    assert.throws(() => inspectNativeAds(config, expected, {}));
  }
});

test('native/JS mode mismatch and application ID mismatch cannot pass as the reviewed setup', () => {
  const first = fixture();
  first.config.extra = { ads: { ...first.expected.runtime, mode: 'live' } };
  assert.throws(() => inspectNativeAds(first.config, first.expected, {}), /differ/);
  const second = fixture();
  second.config._internal.modResults.ios.infoPlist.GADApplicationIdentifier = 'another-id';
  assert.throws(() => inspectNativeAds(second.config, second.expected, {}), /differ/);
});

test('each missing or conflicting AdServices removal fails actual native configuration validation', () => {
  for (const suffix of ['AD_ID', 'ATTRIBUTION', 'TOPICS']) {
    for (const conflict of [false, true]) {
      const { config, expected } = fixture();
      const manifest = config._internal.modResults.android.manifest.manifest;
      const name = `android.permission.ACCESS_ADSERVICES_${suffix}`;
      if (conflict) manifest['uses-permission'].push({ $: { 'android:name': name } });
      else manifest['uses-permission'] = manifest['uses-permission'].filter((entry) => entry.$['android:name'] !== name);
      assert.throws(() => inspectNativeAds(config, expected, {}), /permission removal/);
    }
  }
});

const compiledBase = [
  "package: name='org.example.nulaya' versionCode='1' compileSdkVersion='37'",
  "targetSdkVersion:'36'",
  "uses-permission: name='android.permission.INTERNET'",
  "uses-permission: name='android.permission.ACCESS_NETWORK_STATE'",
].join('\n');

test('compiled audit preserves different compile/target SDK values and never claims runtime consent', () => {
  const result = inspectCompiledAndroidPermissions(compiledBase);
  assert.equal(result.compileSdk, '37');
  assert.equal(result.targetSdk, '36');
  assert.equal(result.blockedPermissionsChecked.length, 6);
  assert.deepEqual(result.adServicesPermissions, []);
  assert.equal(result.runtimeConsentOrAdDisplayVerified, false);
});

test('compiled audit rejects the original transitive AdServices permissions and SDK-qualified declarations', () => {
  for (const permission of [
    'com.google.android.gms.permission.AD_ID',
    'android.permission.ACCESS_ADSERVICES_AD_ID',
    'android.permission.ACCESS_ADSERVICES_ATTRIBUTION',
    'android.permission.ACCESS_ADSERVICES_TOPICS',
    'android.permission.ACCESS_COARSE_LOCATION',
    'android.permission.ACCESS_FINE_LOCATION',
  ]) {
    for (const declaration of ['uses-permission', 'uses-permission-sdk-23']) {
      assert.throws(() => inspectCompiledAndroidPermissions(`${compiledBase}\n${declaration}: name='${permission}'`), /remain in the APK/);
    }
  }
});

test('compiled audit cannot pass incomplete or unrecognized permission metadata', () => {
  for (const badging of ['', compiledBase.replace("targetSdkVersion:'36'", ''),
    compiledBase.replace("uses-permission: name='android.permission.INTERNET'", ''),
    `${compiledBase}\nuses-permission: malformed`]) {
    assert.throws(() => inspectCompiledAndroidPermissions(badging));
  }
});

test('native introspection requires every reviewed SKAdNetwork identifier', () => {
  const complete = fixture();
  complete.config._internal.modResults.ios.infoPlist.SKAdNetworkItems.reverse();
  assert.equal(inspectNativeAds(complete.config, complete.expected, {}).skAdNetworkCount, skAdNetworks.identifiers.length);
  for (const identifier of skAdNetworks.identifiers) {
    const { config, expected } = fixture();
    config._internal.modResults.ios.infoPlist.SKAdNetworkItems =
      config._internal.modResults.ios.infoPlist.SKAdNetworkItems.filter((item) => item.SKAdNetworkIdentifier !== identifier);
    assert.throws(() => inspectNativeAds(config, expected, {}), /SKAdNetwork/, identifier);
  }
});

test('duplicate, substituted or unreviewed SKAdNetwork entries cannot satisfy the reviewed set', () => {
  for (const mutation of ['duplicate', 'substitute', 'extra']) {
    const { config, expected } = fixture();
    const networks = config._internal.modResults.ios.infoPlist.SKAdNetworkItems;
    if (mutation === 'duplicate') networks.push({ ...networks[0] });
    if (mutation === 'substitute') networks[1] = { SKAdNetworkIdentifier: 'abcdefghij.skadnetwork' };
    if (mutation === 'extra') networks.push({ SKAdNetworkIdentifier: 'abcdefghij.skadnetwork' });
    assert.throws(() => inspectNativeAds(config, expected, {}), /SKAdNetwork/, mutation);
  }
});

test('Android advertising app ID and delayed measurement metadata must be unambiguous', () => {
  for (const name of ['com.google.android.gms.ads.APPLICATION_ID', 'com.google.android.gms.ads.DELAY_APP_MEASUREMENT_INIT']) {
    for (const conflicting of [false, true]) {
      const { config, expected } = fixture();
      const metadata = config._internal.modResults.android.manifest.manifest.application[0]['meta-data'];
      const original = metadata.find((entry) => entry.$['android:name'] === name);
      metadata.push({ $: { ...original.$, ...(conflicting ? { 'android:value': name.endsWith('APPLICATION_ID') ? 'incorrect-app-id' : 'false' } : {}) } });
      assert.throws(() => inspectNativeAds(config, expected, {}), /metadata/, name + ' conflict=' + conflicting);
    }
  }
});
