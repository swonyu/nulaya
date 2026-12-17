import type { AdsAdapter } from './controller';

export const nativeAdsAvailable = false;
// Web never imports the native SDK or requests advertising/consent services.
export const adsAdapter: AdsAdapter = {
  updateConsent: async () => ({ canRequestAds: false, privacyOptionsRequired: false }),
  showFormIfRequired: async () => ({ canRequestAds: false, privacyOptionsRequired: false }),
  showPrivacyOptions: async () => ({ canRequestAds: false, privacyOptionsRequired: false }),
  initialize: async () => {
    throw new Error('ads-native-only');
  },
};
