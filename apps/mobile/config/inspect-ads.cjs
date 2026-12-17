const { createHash } = require('node:crypto');
const { ANDROID_AD_PRIVACY_PERMISSIONS } = require('./ads.cjs');
const skAdNetworks = require('./google-skadnetwork.json');

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stable(value[key])]),
    );
  }
  return value;
}

function inspectNativeAds(config, expected, sdk) {
  const mods = config?._internal?.modResults;
  const plist = mods?.ios?.infoPlist;
  const manifest = mods?.android?.manifest?.manifest;
  const application = manifest?.application?.[0];
  const metadata = application?.['meta-data'] ?? [];
  const value = (name) => {
    const entries = metadata.filter((entry) => entry.$?.['android:name'] === name);
    if (entries.length !== 1) {
      throw new Error(`Expected exactly one Android advertising metadata entry: ${name}`);
    }
    return entries[0].$?.['android:value'];
  };
  if (
    plist?.GADApplicationIdentifier !== expected.platforms.ios.appId ||
    value('com.google.android.gms.ads.APPLICATION_ID') !== expected.platforms.android.appId
  ) {
    throw new Error('Native AdMob application IDs differ from the reviewed build configuration.');
  }
  if (
    plist.GADDelayAppMeasurementInit !== true ||
    value('com.google.android.gms.ads.DELAY_APP_MEASUREMENT_INIT') !== 'true'
  ) {
    throw new Error('Both native platforms must delay app measurement initialization.');
  }
  if (Object.hasOwn(plist, 'NSUserTrackingUsageDescription')) {
    throw new Error(
      'This ads design does not request ATT; remove unexpected tracking permission configuration.',
    );
  }
  for (const permission of ANDROID_AD_PRIVACY_PERMISSIONS) {
    const entries = (manifest['uses-permission'] ?? []).filter(
      (entry) => entry.$?.['android:name'] === permission,
    );
    if (entries.length !== 1 || entries[0].$?.['tools:node'] !== 'remove') {
      throw new Error(`Missing unambiguous Android permission removal rule: ${permission}`);
    }
  }
  const backends = (mods.android.gradleProperties ?? []).filter(
    (entry) => entry.key === 'RNGMA_ANDROID_BACKEND',
  );
  if (backends.length !== 1 || backends[0].value !== 'classic')
    throw new Error('Expected the classic Android ads backend.');
  const networks = (plist.SKAdNetworkItems ?? []).map((item) => item.SKAdNetworkIdentifier);
  if (
    networks.length !== skAdNetworks.identifiers.length ||
    skAdNetworks.identifiers.some((id) => !networks.includes(id)) ||
    networks.some((id) => typeof id !== 'string' || !/^[a-z0-9]{10}\.skadnetwork$/.test(id)) ||
    new Set(networks).size !== networks.length
  )
    throw new Error('Missing or invalid SKAdNetwork configuration.');
  if (JSON.stringify(stable(config.extra?.ads)) !== JSON.stringify(stable(expected.runtime))) {
    throw new Error('Native and JavaScript advertising configuration differ.');
  }
  const nativeConfigurationSha256 = createHash('sha256')
    .update(
      JSON.stringify(
        stable({
          ios: plist,
          android: manifest,
          androidGradle: mods.android.gradleProperties,
          runtime: config.extra.ads,
          nativeDependencyPins: sdk,
        }),
      ),
    )
    .digest('hex');
  return {
    status: 'native-config-introspection-passed',
    mode: expected.mode,
    nativeConfigurationSha256,
    nativeDependencyPins: sdk,
    skAdNetworkCount: networks.length,
    measurementInitializationDelayed: true,
    adIdAndLocationRemovalRulesPresent: true,
    adServicesRemovalRulesPresent: true,
    attUsageDescriptionAbsent: true,
    compiledManifestAndPrivacyReportVerified: false,
  };
}

function inspectCompiledAndroidPermissions(badging) {
  if (typeof badging !== 'string' || badging.length > 2 * 1024 * 1024)
    throw new Error('Expected bounded aapt2 badging output.');
  const packageLine = badging.split('\n').find((line) => line.startsWith('package:'));
  const applicationId = packageLine?.match(/\bname='([^']+)'/)?.[1];
  const compileSdk = packageLine?.match(/\bcompileSdkVersion='([^']+)'/)?.[1];
  const targetSdk = badging.match(/^targetSdkVersion:'([^']+)'/m)?.[1];
  if (!applicationId || !compileSdk || !targetSdk)
    throw new Error('Compiled package, compile SDK and target SDK metadata are required.');
  const permissions = [];
  for (const line of badging.split('\n').filter((value) => value.startsWith('uses-permission'))) {
    const permission = line.match(/^uses-permission(?:-sdk-\d+)?:\s+name='([^']+)'/);
    if (!permission) throw new Error('Unrecognized compiled permission declaration.');
    permissions.push(permission[1]);
  }
  const present = [...new Set(permissions)].sort();
  const forbidden = present.filter((name) => ANDROID_AD_PRIVACY_PERMISSIONS.includes(name));
  if (forbidden.length) throw new Error(`Blocked advertising/location permissions remain in the APK: ${forbidden.join(', ')}`);
  if (!present.includes('android.permission.INTERNET'))
    throw new Error('Compiled APK lacks Internet permission required for shopping.');
  return {
    status: 'compiled-android-permission-audit-passed',
    applicationId, compileSdk, targetSdk,
    manifestPermissions: present,
    blockedPermissionsChecked: [...ANDROID_AD_PRIVACY_PERMISSIONS],
    adServicesPermissions: present.filter((name) => name.startsWith('android.permission.ACCESS_ADSERVICES_')),
    runtimeConsentOrAdDisplayVerified: false,
  };
}

module.exports = { inspectNativeAds, inspectCompiledAndroidPermissions };
