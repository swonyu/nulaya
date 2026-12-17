import type { LocalizedText } from '../../../../packages/core/index.ts';


/** Exact units only: do not round a provider's minimum wait down. */
export function retryWaitDuration(seconds: number): LocalizedText {
  const unit = seconds % 3600 === 0 ? 'hour' : seconds % 60 === 0 ? 'minute' : 'second';
  const amount = seconds / (unit === 'hour' ? 3600 : unit === 'minute' ? 60 : 1);
  const digits = String(amount).replace(/\d/g, digit => '٠١٢٣٤٥٦٧٨٩'[Number(digit)]);
  const arabic = {
    hour: ['ساعة واحدة', 'ساعتين', 'ساعات', 'ساعة'],
    minute: ['دقيقة واحدة', 'دقيقتين', 'دقائق', 'دقيقة'],
    second: ['ثانية واحدة', 'ثانيتين', 'ثوانٍ', 'ثانية'],
  }[unit];
  return {
    en: `${amount} ${unit}${amount === 1 ? '' : 's'}`,
    ar: amount === 1 ? arabic[0] : amount === 2 ? arabic[1] : `${digits} ${amount % 100 >= 3 && amount % 100 <= 10 ? arabic[2] : arabic[3]}`,
  };
}

/** Keep the observed failure distinct from an empty or partially completed search. */
export function searchFailureNotice(error: unknown): LocalizedText {
  const details = error && typeof error === 'object' ? error as { message?: unknown; name?: unknown; retryAfter?: unknown } : null;
  const code = typeof error === 'string' ? error : typeof details?.message === 'string' ? details.message : '';
  const name = typeof details?.name === 'string' ? details.name : '';

  if (code === 'HTTP_429') {
    const wait = details?.retryAfter;
    if (wait && typeof wait === 'object' && !Array.isArray(wait) && 'kind' in wait && wait.kind === 'known' &&
      'seconds' in wait && typeof wait.seconds === 'number' && Number.isSafeInteger(wait.seconds) &&
      wait.seconds >= 0 && wait.seconds <= 31_536_000) {
      if (wait.seconds === 0) return {
        ar: 'طلبات البحث كثيرة الآن. يمكنك المحاولة مجددًا أو مواصلة البحث في المتصفح.',
        en: 'Too many searches right now. You can try again or continue in your browser.',
      };
      const duration = retryWaitDuration(wait.seconds);
      return {
        ar: `عند تعذّر هذا البحث، طلبت الخدمة الانتظار لمدة ${duration.ar}. حاولي بعد هذه المدة أو واصلي البحث في المتصفح.`,
        en: `When this search failed, the service requested a wait of ${duration.en}. Try again after that wait, or continue in your browser.`,
      };
    }
    return {
      ar: 'طلبات البحث كثيرة الآن. حاولي لاحقًا أو واصلي البحث في المتصفح.',
      en: 'Too many searches right now. Try again later or continue in your browser.',
    };
  }
  if (code === 'HTTP_503') {
    return {
      ar: 'خدمة البحث مشغولة أو غير متاحة مؤقتًا. حاولي لاحقًا أو واصلي البحث في المتصفح.',
      en: 'Search is busy or temporarily unavailable. Try again later or continue in your browser.',
    };
  }
  if (code === 'UNCONFIGURED' || code === 'unconfigured') {
    return {
      ar: 'البحث داخل التطبيق غير متاح في هذه النسخة. واصلي البحث في المتصفح.',
      en: 'In-app search is not available in this version. Continue searching in your browser.',
    };
  }
  if (code === 'INVALID_RESPONSE' || code === 'RESPONSE_TOO_LARGE' || name === 'SyntaxError') {
    return {
      ar: 'تعذّرت قراءة ردّ خدمة البحث. حاولي مجددًا أو واصلي البحث في المتصفح.',
      en: 'Search returned a response the app could not read. Try again or continue in your browser.',
    };
  }
  // The screen suppresses its own cancellations before asking for a notice.
  // The API client's separate deadline can therefore surface as AbortError here.
  if (name === 'AbortError' || name === 'TimeoutError' || code === 'HTTP_408' || code === 'HTTP_504') {
    return {
      ar: 'استغرق البحث وقتًا أطول من المسموح. حاولي مجددًا أو واصلي البحث في المتصفح.',
      en: 'The search took too long. Try again or continue in your browser.',
    };
  }
  if (code === 'unavailable' || /^HTTP_5\d\d$/.test(code)) {
    return {
      ar: 'خدمة البحث غير متاحة الآن. حاولي لاحقًا أو واصلي البحث في المتصفح.',
      en: 'The search service is unavailable right now. Try again later or continue in your browser.',
    };
  }
  if (code === 'INVALID_QUERY' || code === 'INVALID_SOURCE') {
    return {
      ar: 'تعذّر استخدام كلمات البحث أو مصدره. راجعي البحث ثم حاولي مجددًا.',
      en: 'These search terms or this source could not be used. Review your search and try again.',
    };
  }
  if (name === 'TypeError') {
    return {
      ar: 'تعذّر الاتصال بالبحث. تحقّقي من اتصالك وحاولي مجددًا، أو واصلي البحث في المتصفح.',
      en: 'The search connection failed. Check your connection and try again, or continue in your browser.',
    };
  }
  return {
    ar: 'تعذّر إكمال البحث. حاولي مجددًا أو واصلي البحث في المتصفح.',
    en: 'Search could not be completed. Try again or continue in your browser.',
  };
}
