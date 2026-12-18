// Build-time policy only. No credentials belong in Expo's public configuration.
const SAMPLE_PUBLISHER = '3940256099942544';
const TEST_IDS = Object.freeze({
  android: {
    appId: `ca-app-pub-${SAMPLE_PUBLISHER}~3347511713`,
    unitId: `ca-app-pub-${SAMPLE_PUBLISHER}/9214589741`,
  },
  ios: {
    appId: `ca-app-pub-${SAMPLE_PUBLISHER}~1458002511`,
    unitId: `ca-app-pub-${SAMPLE_PUBLISHER}/2435281174`,
  },
});

function validId(value, separator, allowSample) {
  if (typeof value !== 'string') return false;
  const match = value.match(new RegExp(`^ca-app-pub-([0-9]{16})${separator}([0-9]{10})$`));
  return Boolean(
    match &&
    !/^0+$/.test(match[1]) &&
    !/^0+$/.test(match[2]) &&
    (allowSample || match[1] !== SAMPLE_PUBLISHER),
  );
}

function publicHttps(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[^\x21-\x7e\x80-\uffff]|[\\\u202a-\u202e\u2066-\u2069]/.test(value)) return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      host.includes('.') &&
      // IANA reserves .alt for non-DNS names and .arpa for infrastructure,
      // including home.arpa. .localdomain is conservatively treated as local.
      !/(?:^|\.)(?:localhost|local|localdomain|internal|invalid|test|lan|home|onion|alt|arpa)$/.test(host) &&
      !host.endsWith('.example') &&
      !/(^|\.)example\.(com|net|org)$/.test(host) &&
      !/^[\d.]+$/.test(host) &&
      !host.includes(':') &&
      host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    );
  } catch {
    return false;
  }
}

function resolveAdsConfiguration(env = process.env, options = {}) {
  const mode = env.DITHAR_ADS_MODE ?? 'disabled';
  if (!['disabled', 'test', 'live'].includes(mode)) {
    throw new Error('DITHAR_ADS_MODE must be disabled, test or live.');
  }
  const production =
    options.production === true ||
    env.DITHAR_RELEASE_BUILD === '1' ||
    env.EAS_BUILD_PROFILE === 'production';
  if (production && mode === 'test') {
    throw new Error(
      'A production release cannot use test advertising. Select disabled or a reviewed live setup.',
    );
  }
  const platforms = {};
  for (const platform of ['android', 'ios']) {
    const key = platform.toUpperCase();
    // Test mode may use the owner's app ID to exercise real published UMP messages,
    // but ALWAYS uses Google's demo ad unit, regardless of any live unit environment value.
    const appId =
      mode === 'disabled'
        ? TEST_IDS[platform].appId
        : env[`DITHAR_ADMOB_${key}_APP_ID`] || (mode === 'test' ? TEST_IDS[platform].appId : '');
    const unitId =
      mode === 'live' ? env[`DITHAR_ADMOB_${key}_BANNER_ID`] : TEST_IDS[platform].unitId;
    if (!validId(appId, '~', mode !== 'live') || !validId(unitId, '/', mode !== 'live')) {
      throw new Error(`Missing or invalid ${platform} AdMob IDs for ${mode} mode.`);
    }
    if (mode === 'live' && appId.split('~')[0] !== unitId.split('/')[0]) {
      throw new Error(
        `The ${platform} application and banner unit must belong to the same publisher.`,
      );
    }
    platforms[platform] = { appId, unitId };
  }
  if (mode === 'live') {
    // These are operator attestations, not an automated claim about Google's review state.
    // Do not set them until the actual owner configuration and binary disclosures were reviewed.
    if (
      env.DITHAR_ADS_ACCOUNT_APPROVED !== 'yes' ||
      env.DITHAR_ADS_APPS_APPROVED !== 'yes' ||
      env.DITHAR_ADS_APP_ADS_VERIFIED !== 'yes' ||
      env.DITHAR_ADS_PRIVACY_REVIEWED !== 'yes' ||
      env.DITHAR_ADS_UMP_CONFIGURED !== 'yes' ||
      !publicHttps(env.DITHAR_ADS_PRIVACY_URL)
    ) {
      throw new Error(
        'Live ads require owner account/app approval, verified app-ads.txt, published UMP messages, a real HTTPS policy URL and completed binary privacy review.',
      );
    }
  }
  return {
    mode,
    platforms,
    runtime: {
      version: 1,
      mode,
      androidUnitId: platforms.android.unitId,
      iosUnitId: platforms.ios.unitId,
      ...(mode === 'live' ? { privacyPolicyUrl: env.DITHAR_ADS_PRIVACY_URL } : {}),
    },
  };
}

// Google documents opting out of its optional Android Privacy Sandbox APIs by
// preventing these SDK permissions from merging into the application manifest.
const ANDROID_AD_PRIVACY_PERMISSIONS = Object.freeze([
  'com.google.android.gms.permission.AD_ID',
  'android.permission.ACCESS_ADSERVICES_AD_ID',
  'android.permission.ACCESS_ADSERVICES_ATTRIBUTION',
  'android.permission.ACCESS_ADSERVICES_TOPICS',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_FINE_LOCATION',
]);

module.exports = { resolveAdsConfiguration, TEST_IDS, ANDROID_AD_PRIVACY_PERMISSIONS };
