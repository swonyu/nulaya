import { sanitizeUrl } from '../../../../packages/core/index.ts';

export type AdsMode = 'disabled' | 'test' | 'live';
export type AdsRuntime = Readonly<{
  mode: AdsMode;
  enabled: boolean;
  unitId: string | null;
  privacyPolicyUrl: string | null;
}>;

const TEST_UNITS = {
  android: 'ca-app-pub-3940256099942544/9214589741',
  ios: 'ca-app-pub-3940256099942544/2435281174',
} as const;

const disabled: AdsRuntime = Object.freeze({
  mode: 'disabled',
  enabled: false,
  unitId: null,
  privacyPolicyUrl: null,
});

/** Public Expo config is still validated at the native-module boundary. Invalid means off. */
export function readAdsRuntime(value: unknown, platform: string): AdsRuntime {
  if (platform !== 'ios' && platform !== 'android') return disabled;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return disabled;
  const config = value as Record<string, unknown>;
  if (config.version !== 1 || (config.mode !== 'test' && config.mode !== 'live')) return disabled;
  const unitId = platform === 'ios' ? config.iosUnitId : config.androidUnitId;
  if (typeof unitId !== 'string') return disabled;
  if (config.mode === 'test') {
    return unitId === TEST_UNITS[platform]
      ? { mode: 'test', enabled: true, unitId, privacyPolicyUrl: null }
      : disabled;
  }
  if (!/^ca-app-pub-(?!3940256099942544|0{16})\d{16}\/(?!0{10})\d{10}$/.test(unitId))
    return disabled;
  // Runtime config can arrive separately from prebuild. Apply the same public-policy
  // boundary here so a malformed update cannot bypass the build-time live-ad gate.
  const privacyPolicyUrl = sanitizeUrl(config.privacyPolicyUrl);
  if (!privacyPolicyUrl) return disabled;
  const url = new URL(privacyPolicyUrl);
  if (url.hash || url.hostname.endsWith('.example') || /(^|\.)example\.(com|net|org)$/.test(url.hostname))
    return disabled;
  return { mode: 'live', enabled: true, unitId, privacyPolicyUrl };
}
