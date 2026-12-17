const { resolveAdsConfiguration, ANDROID_AD_PRIVACY_PERMISSIONS } = require('./config/ads.cjs');
const skAdNetworks = require('./config/google-skadnetwork.json');

module.exports = ({ config }) => {
  const ads = resolveAdsConfiguration();
  return {
    ...config,
    android: {
      ...config.android,
      blockedPermissions: [
        ...new Set([
          ...(config.android?.blockedPermissions ?? []),
          ...ANDROID_AD_PRIVACY_PERMISSIONS,
        ]),
      ],
    },
    plugins: [
      ...(config.plugins ?? []),
      './config/with-workmanager-constructor.cjs',
      [
        'react-native-google-mobile-ads',
        {
          androidSdk: 'classic',
          androidAppId: ads.platforms.android.appId,
          iosAppId: ads.platforms.ios.appId,
          delayAppMeasurementInit: true,
          skAdNetworkItems: skAdNetworks.identifiers,
        },
      ],
    ],
    extra: { ...config.extra, ads: ads.runtime },
  };
};
