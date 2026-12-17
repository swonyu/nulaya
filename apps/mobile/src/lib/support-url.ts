import { sanitizeUrl } from '../../../../packages/core/index.ts';

/** Optional publisher origin. Never attach local preferences or shopping data to a link. */
export function supportPageUrl(value: string | undefined, language: string): string | null {
  if (!value || !sanitizeUrl(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
        url.href !== url.origin + '/') return null;
    return url.origin + (language === 'en' ? '/en/' : '/');
  } catch {
    return null;
  }
}
