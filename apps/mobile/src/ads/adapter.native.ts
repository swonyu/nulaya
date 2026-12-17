import type { AdsAdapter, ConsentInfo } from './controller';

export const nativeAdsAvailable = true;
type AdsSdk = typeof import('react-native-google-mobile-ads');
let sdk: Promise<AdsSdk> | null = null;
let initialization: Promise<void> | null = null;

function loadSdk(): Promise<AdsSdk> {
  // An absent native module (for example an old pre-ads binary) fails here, not at app import.
  if (!sdk) sdk = import('react-native-google-mobile-ads');
  return sdk;
}

function consent(value: {
  canRequestAds: boolean;
  privacyOptionsRequirementStatus: string;
}): ConsentInfo {
  if (
    typeof value.canRequestAds !== 'boolean' ||
    !['REQUIRED', 'NOT_REQUIRED'].includes(value.privacyOptionsRequirementStatus)
  ) {
    throw new Error('ads-consent-unavailable');
  }
  return {
    canRequestAds: value.canRequestAds,
    privacyOptionsRequired: value.privacyOptionsRequirementStatus === 'REQUIRED',
  };
}

export const adsAdapter: AdsAdapter = {
  async updateConsent() {
    const { AdsConsent } = await loadSdk();
    return consent(await AdsConsent.requestInfoUpdate());
  },
  async showFormIfRequired() {
    const { AdsConsent } = await loadSdk();
    return consent(await AdsConsent.loadAndShowConsentFormIfRequired());
  },
  async showPrivacyOptions() {
    const { AdsConsent } = await loadSdk();
    return consent(await AdsConsent.showPrivacyOptionsForm());
  },
  async initialize() {
    if (!initialization) {
      const work = (async () => {
        const { default: mobileAds, MaxAdContentRating } = await loadSdk();
        await mobileAds().setRequestConfiguration({ maxAdContentRating: MaxAdContentRating.G });
        await mobileAds().initialize();
      })();
      initialization = work;
      void work.catch(() => {
        if (initialization === work) initialization = null;
      });
    }
    return initialization;
  },
};
