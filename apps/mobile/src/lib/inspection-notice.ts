import type { LocalizedText } from '../../../../packages/core/index.ts';

import { retryWaitDuration } from './search-failure-notice.ts';

export type InspectionNoticeInput = {
  status: 'ok' | 'blocked' | 'unsupported' | 'unavailable';
  warnings: readonly string[];
  products: readonly unknown[];
  retryAfterSeconds?: number;
};

/** Explain the observed outcome without turning access/network failure into empty evidence. */
export function inspectionNotice(response: InspectionNoticeInput): LocalizedText | null {
  if (response.status === 'ok' && response.products.length > 0) return null;

  // A safety rejection is different from a shop declining automated access.
  // In particular, never recommend opening an address the service rejected as unsafe.
  if (response.warnings.some(warning => ['blocked-address', 'blocked-url', 'invalid-url'].includes(warning))) {
    return {
      ar: 'لا يمكن فحص هذا الرابط بأمان. استخدمي رابط المنتج العام والآمن لدى المتجر.',
      en: 'This link cannot be checked safely. Use the shop’s public, secure product link.',
    };
  }
  if (response.warnings.includes('social-link-only')) {
    return {
      ar: 'يمكنك حفظ صفحات التواصل وفتحها لدى المصدر؛ لا تُفحص منشوراتها بوصفها عروض منتجات مؤكدة.',
      en: 'Social pages can be saved and opened at their source; their posts are not inspected as verified product offers.',
    };
  }
  if (response.status === 'unavailable') {
    if (response.warnings.includes('inspection-source-not-supported')) return {
      ar: 'لا يدعم التطبيق فحص منتجات هذا المتجر. افتحي صفحة المنتج في المتجر لقراءة التفاصيل.',
      en: 'This shop is not supported for in-app inspection. Open the product page in the shop to read its details.',
    };
    if (response.warnings.some(warning =>
      warning === 'inspection-path-not-supported' || warning === 'inspection-query-not-supported')) return {
      ar: 'لا يمكن فحص هذا الرابط. انسخي رابط صفحة المنتج مباشرة من المتجر.',
      en: 'This link cannot be inspected. Copy the product page link directly from the shop.',
    };
    if (response.warnings.includes('catalog-detail-rate-limited')) {
      const seconds = response.retryAfterSeconds;
      if (seconds !== undefined && seconds > 0) {
        const duration = retryWaitDuration(seconds);
        return {
          ar: `عند فحص المنتج، طلب المتجر الانتظار لمدة ${duration.ar}. يمكنك فتح صفحة المنتج مباشرة.`,
          en: `When the product was checked, the shop requested a wait of ${duration.en}. You can open the product page directly.`,
        };
      }
      return {
        ar: 'المتجر يحدّ من طلبات فحص المنتجات. يمكنك فتح صفحة المنتج مباشرة.',
        en: 'The shop is limiting product checks. You can open the product page directly.',
      };
    }
    return {
      ar: 'تعذّر فحص هذه الصفحة الآن. حاولي لاحقًا أو افتحي المصدر الأصلي.',
      en: 'This page could not be checked just now. Try again later or open the original source.',
    };
  }
  if (response.status === 'blocked') {
    if (response.warnings.some(warning => ['source-access-limited', 'source-robots-directive', 'robots-blocked'].includes(warning))) {
      return {
        ar: 'المصدر يقيّد الفحص داخل التطبيق. يمكنك فتح الصفحة العامة الأصلية لقراءة تفاصيلها.',
        en: 'The source limits inspection in the app. You can open the original public page to read its details.',
      };
    }
    return {
      ar: 'تعذّر السماح بفحص هذه الصفحة داخل التطبيق، ولم تُفحص تفاصيل المنتج.',
      en: 'Inspection of this page was blocked in the app. Its product details have not been checked.',
    };
  }
  if (response.warnings.some(warning => ['unsupported-content-type', 'unsupported-content-encoding'].includes(warning))) {
    return {
      ar: 'تنسيق هذه الصفحة غير مدعوم للفحص داخل التطبيق. افتحي المصدر الأصلي لقراءة التفاصيل.',
      en: 'This page’s format is not supported for inspection in the app. Open the original source to read its details.',
    };
  }
  if (response.status === 'ok' || response.warnings.includes('merchant-reported-snapshot')) {
    return {
      ar: 'فُحصت الصفحة، لكن تعذّر على التطبيق قراءة تفاصيل المنتج منها. يمكنك حفظ الرابط وقراءة المصدر الأصلي.',
      en: 'The page was checked, but the app could not read product details from it. You can save the link and read the original source.',
    };
  }
  return {
    ar: 'لا يدعم التطبيق فحص هذه الصفحة. يمكنك حفظ رابطها وقراءة المصدر الأصلي.',
    en: 'The app does not support inspecting this page. You can save its link and read the original source.',
  };
}
