import * as WebBrowser from 'expo-web-browser';
import { Platform, Share } from 'react-native';
import { sanitizeUrl, shareDisplayText } from './domain';
import type { SavedLinksCopy } from './saved-links-copy';
import type { ComparisonShareCopy } from './comparison-share-copy';

export async function openPage(url: string): Promise<boolean> {
  const safe = sanitizeUrl(url);
  if (!safe) return false;
  try {
    await WebBrowser.openBrowserAsync(safe, {
      showTitle: true, enableBarCollapsing: true,
    });
    return true;
  } catch {
    return false;
  }
}
type ShareResult = 'shared' | 'dismissed' | 'unavailable';

// A single native/web share operation may be in flight across all screens.
let platformSharePending = false;
async function requestShare(
  content: Parameters<typeof Share.share>[0],
  options?: Parameters<typeof Share.share>[1],
): Promise<ShareResult> {
  if (platformSharePending) return 'unavailable';
  platformSharePending = true;
  try {
    const result = await Share.share(content, options);
    // React Native Web forwards navigator.share(), which resolves without a value.
    if (Platform.OS === 'web') return 'shared';
    return result.action === Share.sharedAction ? 'shared' : 'dismissed';
  } catch (error) {
    if (Platform.OS === 'web' && error !== null && typeof error === 'object' &&
      'name' in error && error.name === 'AbortError') return 'dismissed';
    return 'unavailable';
  } finally {
    platformSharePending = false;
  }
}

export async function shareSavedLinks(copy: SavedLinksCopy): Promise<ShareResult> {
  if (!copy.count) return 'unavailable';
  return requestShare({ title: copy.title, message: copy.message }, { subject: copy.title });
}

export async function shareComparison(copy: ComparisonShareCopy): Promise<ShareResult> {
  if (!Number.isInteger(copy.count) || copy.count < 2 || copy.count > 4) return 'unavailable';
  return requestShare({ title: copy.title, message: copy.message }, { subject: copy.title });
}

export async function sharePage(title: string, url: string): Promise<boolean> {
  const safe = sanitizeUrl(url);
  const publicTitle = shareDisplayText(title, 4000);
  if (!safe || !publicTitle) return false;
  return (await requestShare({ title: publicTitle, message: `${publicTitle}\n${safe}` })) !== 'unavailable';
}
