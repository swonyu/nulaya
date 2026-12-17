import { cleanQuery, formatSar } from '../../lib/domain';
import React, { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Keyboard, Modal, Platform, Pressable, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useApp } from '../../lib/store';
import { type CatalogCoverage, type CatalogMode, type LocalizedText, type Product, type SearchScope, sanitizeUrl, searchSourceForUrl } from '../../lib/domain';
import {
  searchWeb,
  inspectProduct,
  externalLinks,
  type WebResult,
  type SearchResponse,
} from '../../lib/api';
import { openPage } from '../../lib/actions';
import { SourcePressable } from '../../components/source-pressable';
import { captureProductInspection, unconfirmedInspectionProducts } from '../../lib/product-refresh';
import { inspectionNotice } from '../../lib/inspection-notice';
import { searchFailureNotice } from '../../lib/search-failure-notice';
import { catalogRequestOptions, catalogStatusText, mergeSearchRows, retainCatalogCoverage,
  searchCoverageDisclosure, searchResultControlIds, searchResultNameOrdinals, searchResultDisclaimer } from '../../lib/catalog-presentation';
import {
  Screen,
  PageHeader,
  Row,
  Txt,
  Icon,
  IconButton,
  Button,
  Field,
  Card,
  Pill,
  Notice,
  EmptyState,
  SectionTitle,
} from '../../components/ui';
import { productTitle } from '../../components/product';
import { SearchCopy } from '../../components/search-copy';
import { ShopListSearch } from '../../components/shop-list-search';
import { SortFilterControl, SortFilterTile } from '../../components/sort-filter';
import { SearchResultPreview } from '../../components/search-result-preview';
import { createEarlierSearchPreviewLookup } from '../../lib/search-result-preview';
import { savedLinkRemovalFailure } from '../../lib/ui-saved-search';
import { DeliveryDestination } from '../../components/delivery-destination';
import {
  blankSearchPreferences as blank,
  searchOptions as options,
  searchPreferenceTitles,
  searchPreferenceLabel as filterLabel,
  buildSearchQuery as buildQuery,
  parseSearchBudget,
  parseSearchLength,
  type SearchPreferences as Filters,
  type SearchPreferenceKey,
} from '../../lib/search-preferences';
import {
  acceptSearchPage,
  retainIncompleteSources,
  retainShownPartial,
  searchFailureTarget,
  searchJourneyState,
  incompleteSourcesSentence,
  searchQueryNeedsInlineDirection,
  searchResultAccessibleName,
  type IncompleteSearchSource,
} from '../../lib/search-presentation';

type ShopListReturnControl = 'shop-list-search-entry' | 'shop-list-search-recovery' | 'search-sort-filter';

function first(v: string | string[] | undefined) {
  return Array.isArray(v) ? v[0] || '' : v || '';
}
const primaryPreferences: SearchPreferenceKey[] = ['fabric', 'color', 'occasion'];
const extraPreferences: SearchPreferenceKey[] = ['season', 'cut', 'closure'];
const sourceChoices: SearchScope[] = ['all', 'web', 'instagram', 'x'];

/** Web reads `lang`. iOS reads `accessibilityLanguage`. The prop types omit `lang`, so this keeps both at runtime. */
function contentLanguageProps<T extends object>(code: 'ar-SA' | 'en'): T {
  return { accessibilityLanguage: code, lang: code } as T;
}

export default function SearchScreen() {
  const { t, state, theme, rtl, addHistory, addProducts, beginProductInspection, markProductSourceUnconfirmed, saveLink, removeLink, dataEpoch } =
    useApp();
  const params = useLocalSearchParams<{ q?: string; budget?: string; searchIntent?: string }>();
  const [query, setQuery] = useState(first(params.q));
  const [showShopLists, setShowShopLists] = useState(false);
  const [shopQuery, setShopQuery] = useState('');
  const [filters, setFilters] = useState<Filters>({ ...blank, budget: first(params.budget) });
  const [draft, setDraft] = useState<Filters>(blank);
  const [source, setSource] = useState<SearchScope>('all');
  const [draftSource, setDraftSource] = useState<SearchScope>('all');
  const [lastSource, setLastSource] = useState<SearchScope>('all');
  const [lastLanguage, setLastLanguage] = useState<'ar' | 'en'>(state.language);
  const [filterOpen, setFilterOpen] = useState(false);
  const [draftView, setDraftView] = useState<'search' | 'shop-lists'>('search');
  const [extraOpen, setExtraOpen] = useState(false);
  const [results, setResults] = useState<WebResult[]>([]);
  const resultControlIds = useMemo(() => searchResultControlIds(results), [results]);
  const resultNameOrdinals = useMemo(() => searchResultNameOrdinals(results), [results]);
  const previewForUrl = useMemo(() => createEarlierSearchPreviewLookup(Object.values(state.products)), [state.products]);
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [catalogCoverage, setCatalogCoverage] = useState<CatalogCoverage | undefined>();
  const [loading, setLoading] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [lastQuery, setLastQuery] = useState('');
  const [error, setError] = useState<LocalizedText | null>(null);
  const [continuationPage, setContinuationPage] = useState<number | null>(null);
  const [shownPartial, setShownPartial] = useState(false);
  const [incompleteSources, setIncompleteSources] = useState<IncompleteSearchSource[]>([]);
  const [notice, setNotice] = useState<LocalizedText | null>(null);
  const [importNotice, setImportNotice] = useState<LocalizedText | null>(null);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [choices, setChoices] = useState<Product[]>([]);
  const [urlEntry, setUrlEntry] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const pendingSearch = useRef<{ key: string; controller: AbortController } | null>(null);
  const pendingInspection = useRef<{ controller: AbortController; location: 'search' | 'import' } | null>(null);
  const importGeneration = useRef(0);
  const requestId = useRef(0);
  const searchVisitId = useRef(0);
  const mounted = useRef(true);
  const searchRouteFocused = useRef(false);
  const shopListReturnControl = useRef<ShopListReturnControl | null>(null);
  const shopListReturnPending = useRef(false);
  const announcedStatus = useRef<string | null>(null);
  const language = state.language;
  const submitted = useRef<{ query: string; filters: Filters; language: 'ar' | 'en'; source: SearchScope; catalog?: CatalogMode } | null>(null);
  const perform = useCallback(
    async (q: string, f: Filters, page = 1, scope: SearchScope = source, submittedLanguage?: 'ar' | 'en', submittedCatalog?: CatalogMode) => {
      const frozen = page > 1 ? submitted.current : null;
      const trimmedQuery = (frozen?.query || q).trim();
      const active = frozen?.filters || f;
      const requestLanguage = frozen?.language || submittedLanguage || language;
      const activeSource = frozen?.source || scope;
      const requestCatalog = frozen ? frozen.catalog : submittedCatalog ?? catalogRequestOptions(activeSource).catalog;
      // A rejected search is still the latest user action on this surface.
      // Older browser/inspection completions must not replace its validation.
      const validationNotice = (message: LocalizedText) => {
        searchVisitId.current++;
        setNotice(message);
      };
      if (parseSearchBudget(active.budget) === null) {
        validationNotice({ ar: 'اكتبي ميزانية بالريال بدون كسور، من 1 إلى 99,999، أو امسحيها.', en: 'Enter a whole-riyal budget from 1 to 99,999, or clear it.' });
        return;
      }
      if (parseSearchLength(active.lengthCm) === null) {
        validationNotice({
          ar: 'اكتبي طولًا من 30 إلى 220 سم، بخانتين عشريتين كحد أقصى، أو امسحيه.',
          en: 'Enter a length from 30 to 220 cm, with at most two decimals, or clear it.',
        });
        return;
      }
      if (cleanQuery(trimmedQuery).length < 2) {
        validationNotice({ ar: 'اكتبي حرفين على الأقل للبحث.', en: 'Enter at least two characters to search.' });
        return;
      }
      const effective = buildQuery(trimmedQuery, active, requestLanguage);
      const key = JSON.stringify([effective, requestLanguage, page, activeSource, requestCatalog]);
      if (pendingSearch.current?.key === key && !pendingSearch.current.controller.signal.aborted) return;
      if (page === 1) {
        pendingInspection.current?.controller.abort();
        setInspectId(null);
        setChoices([]);
        submitted.current = { query: trimmedQuery, filters: { ...active }, language: requestLanguage, source: activeSource, catalog: requestCatalog };
        setQuery(trimmedQuery);
      }
      Keyboard.dismiss();
      pendingSearch.current?.controller.abort();
      const controller = new AbortController();
      pendingSearch.current = { key, controller };
      const id = ++requestId.current;
      setLoading(true);
      setAttempted(true);
      setError(null);
      setNotice(null);
      setContinuationPage(null);
      setLastQuery(effective);
      setLastSource(activeSource);
      setLastLanguage(requestLanguage);
      if (page === 1) {
        setResults([]);
        setResponse(null);
        setCatalogCoverage(undefined);
        setShownPartial(false);
        setIncompleteSources([]);
      }
      addHistory(trimmedQuery);
      try {
        const data = await searchWeb(effective, requestLanguage, page, controller.signal, activeSource, { catalog: requestCatalog });
        if (!mounted.current || id !== requestId.current) return;
        // A later page that did not finish must not erase the rows or the next-page token already shown.
        if (acceptSearchPage(page, data.status, data.results.length) === 'keep-and-fail') {
          setContinuationPage(page);
          return;
        }
        setContinuationPage(null);
        setResponse(data);
        setCatalogCoverage(previous => retainCatalogCoverage(page, previous, data.coverage.catalog));
        setShownPartial(previous => retainShownPartial(page, previous, data.status));
        setIncompleteSources(previous => retainIncompleteSources(
          page,
          previous,
          data.coverage.sources.filter(item => item.status !== 'ok').map(item => item.source),
        ));
        setResults(previous => mergeSearchRows(previous, data.results, page));
      } catch (cause) {
        if (!mounted.current || id !== requestId.current) return;
        const target = searchFailureTarget(page, controller.signal.aborted);
        if (target === 'continuation') setContinuationPage(page);
        else if (target === 'request') {
          setContinuationPage(null);
          setError(searchFailureNotice(cause));
        }
      } finally {
        if (pendingSearch.current?.controller === controller) pendingSearch.current = null;
        if (mounted.current && id === requestId.current) setLoading(false);
      }
    },
    [language, source, addHistory],
  );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pendingSearch.current?.controller.abort();
      pendingInspection.current?.controller.abort();
    };
  }, []);
  useFocusEffect(useCallback(() => {
    searchRouteFocused.current = true;
    return () => {
      // Tabs remain mounted. Leaving this route ends any inspection that could navigate later.
      searchRouteFocused.current = false;
      shopListReturnPending.current = false;
      pendingInspection.current?.controller.abort();
      importGeneration.current++;
      searchVisitId.current++;
      setInspectId(null);
      setChoices([]);
      setImportOpen(false);
      setFilterOpen(false);
    };
  }, []));
  useEffect(() => {
    if (Platform.OS !== 'web' || showShopLists || !shopListReturnPending.current || !searchRouteFocused.current) return;
    shopListReturnPending.current = false;
    const origin = shopListReturnControl.current;
    shopListReturnControl.current = null;
    const frame = requestAnimationFrame(() => {
      if (!searchRouteFocused.current) return;
      const control = origin ? document.querySelector<HTMLElement>(`[data-testid="${origin}"]`) : null;
      const fallback = document.querySelector<HTMLElement>('[data-testid="shop-list-search-entry"]');
      const target = [control, fallback].find(element => element?.isConnected && element.getClientRects().length);
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [showShopLists]);
  const startFromParams = useEffectEvent(() => {
    const q = first(params.q);
    if (q) {
      setShowShopLists(false);
      const f = { ...blank, budget: first(params.budget) };
      setQuery(q);
      setFilters(f);
      setSource('all');
      setDraftSource('all');
      void perform(q, f, 1, 'all');
    }
  });
  useEffect(() => {
    const scheduled = setTimeout(() => startFromParams(), 0);
    return () => clearTimeout(scheduled);
  }, [params.q, params.budget, params.searchIntent]);
  useEffect(() => {
    if (dataEpoch === 0) return;
    importGeneration.current++;
    pendingSearch.current?.controller.abort();
    pendingInspection.current?.controller.abort();
    requestId.current++;
    submitted.current = null;
    const scheduled = setTimeout(() => {
      setQuery('');
      setShopQuery('');
      setShowShopLists(false);
      setFilters(blank);
      setSource('all');
      setDraftSource('all');
      setLastSource('all');
      setResults([]);
      setResponse(null);
      setCatalogCoverage(undefined);
      setChoices([]);
      setLoading(false);
      setAttempted(false);
      setError(null);
      setContinuationPage(null);
      setShownPartial(false);
      setIncompleteSources([]);
      setNotice(null);
      setImportNotice(null);
      setInspectId(null);
      setImportOpen(false);
      setFilterOpen(false);
      setUrlEntry('');
    }, 0);
    return () => clearTimeout(scheduled);
  }, [dataEpoch]);
  const openImport = () => {
    importGeneration.current++;
    Keyboard.dismiss();
    pendingInspection.current?.controller.abort();
    setInspectId(null);
    setImportNotice(null);
    setImportOpen(true);
  };
  const closeImport = () => {
    importGeneration.current++;
    if (pendingInspection.current?.location === 'import') {
      pendingInspection.current.controller.abort();
      setInspectId(null);
    }
    setImportOpen(false);
  };
  const visit = async (url: string, location: 'search' | 'import' = 'search') => {
    const generation = location === 'import' ? ++importGeneration.current : importGeneration.current;
    const searchGeneration = requestId.current;
    const visitId = location === 'search' ? ++searchVisitId.current : searchVisitId.current;
    (location === 'import' ? setImportNotice : setNotice)(null);
    const opened = await openPage(url);
    // Native browser callbacks may settle after this form has been replaced.
    if (
      opened ||
      !mounted.current ||
      (location === 'import' && generation !== importGeneration.current) ||
      (location === 'search' && (searchGeneration !== requestId.current || visitId !== searchVisitId.current))
    ) return;
    (location === 'import' ? setImportNotice : setNotice)({
      ar: 'تعذّر فتح الرابط. حاولي مجددًا.', en: 'The link could not be opened. Please try again.',
    });
  };
  const inspect = async (url: string, location: 'search' | 'import' = 'search') => {
    // The URL is the exact result identity. A provider ID can recur on another
    // page, or even equal a reserved UI name such as 'import'.
    const id = location === 'import' ? 'import' : url;
    const noticeGeneration = location === 'import' ? ++importGeneration.current : ++searchVisitId.current;
    pendingInspection.current?.controller.abort();
    const controller = new AbortController();
    pendingInspection.current = { controller, location };
    const inspection = beginProductInspection();
    const captured = captureProductInspection(Object.values(inspection.products), url);
    // Inspection and link actions share feedback within their own surface.
    // A late inspection can finish its work without replacing a newer action's notice.
    const publishNotice = (message: LocalizedText | null) => {
      if (!mounted.current || controller.signal.aborted) return;
      if (noticeGeneration !== (location === 'import' ? importGeneration.current : searchVisitId.current)) return;
      (location === 'import' ? setImportNotice : setNotice)(message);
    };
    Keyboard.dismiss();
    setInspectId(id);
    publishNotice(null);
    if (searchSourceForUrl(url) !== 'web') {
      pendingInspection.current = null;
      setInspectId(null);
      publishNotice({ ar: 'روابط التواصل تُحفظ وتُفتح لدى المصدر؛ لا نعتمد أسعارًا من منشوراتها.', en: 'Social links can be saved and opened at their source; posts do not establish a verified price.' });
      return;
    }
    try {
      const data = await inspectProduct(url, controller.signal);
      if (!mounted.current || controller.signal.aborted) return;
      for (const previous of unconfirmedInspectionProducts(captured, data)) markProductSourceUnconfirmed(previous, inspection.epoch);
      if (data.products.length) {
        const products = addProducts(data.products, inspection, data.offerObservations);
        if (!products) {
          publishNotice({
            ar: 'تعذّر حفظ القطعة؛ قد تكون البيانات مُسحت أو المساحة ممتلئة.',
            en: 'Could not save this item: data may have been cleared or saved storage may be full.',
          });
          return;
        }
        importGeneration.current++;
        setImportOpen(false);
        if (products.length === 1)
          router.push({ pathname: '/product/[id]', params: { id: products[0].id } });
        else setChoices(products);
      } else {
        publishNotice(inspectionNotice(data));
      }
    } catch {
      if (mounted.current && !controller.signal.aborted)
        publishNotice({
          ar: 'تعذّر فحص الصفحة الآن. افتحي المصدر أو حاولي لاحقًا.',
          en: 'This page could not be checked now. Open the source or try again later.',
        });
    } finally {
      if (pendingInspection.current?.controller === controller) pendingInspection.current = null;
      if (mounted.current && !controller.signal.aborted) setInspectId(null);
    }
  };
  const failureNotice = error ?? searchFailureNotice(response?.status);
  const preferenceCount = Object.values(filters).filter(Boolean).length;
  const activeFilters = preferenceCount + (source === 'all' ? 0 : 1);
  const sourceLabel = (scope: SearchScope) => scope === 'all' ? t('الكل', 'All')
    : scope === 'web' ? t('المواقع', 'Websites') : scope === 'instagram' ? t('إنستغرام', 'Instagram') : 'X';
  const openSourceLabel = (scope: SearchScope) => scope === 'instagram' ? t('افتحي في إنستغرام', 'Open on Instagram')
    : scope === 'x' ? t('افتحي في X', 'Open on X') : t('افتحي المصدر', 'Open source');
  const limitedSources = incompleteSources.map(item => sourceLabel(item));
  const catalogMessage = catalogStatusText(catalogCoverage, language);
  const catalogFailureMessage = catalogCoverage?.status === 'ok' ? '' : catalogMessage;
  const hasCatalogRows = results.some(row => row.verification === 'catalog-result');
  const importSource = searchSourceForUrl(urlEntry);
  const socialImport = importSource === 'instagram' || importSource === 'x';
  const retrySearch = () => {
    const previous = submitted.current;
    if (previous) void perform(previous.query, previous.filters, 1, previous.source, previous.language, previous.catalog);
    else void perform(query, filters);
  };
  const searchAllSources = () => {
    const previous = submitted.current;
    const refinements = previous?.filters || filters;
    setSource('all');
    setFilters(refinements);
    void perform(previous?.query || query.trim() || t('عباية', 'abaya'), refinements, 1, 'all', previous?.language);
  };
  const changeSearchTerms = (value: string) => {
    if (value === query) return;
    searchVisitId.current++;
    setNotice(null);
    const inspection = pendingInspection.current;
    if (inspection?.location === 'search') {
      pendingInspection.current = null;
      inspection.controller.abort();
      setInspectId(null);
    }
    setQuery(value);
  };
  const clearSearch = () => {
    pendingSearch.current?.controller.abort();
    pendingInspection.current?.controller.abort();
    requestId.current++;
    submitted.current = null;
    setQuery('');
    setResults([]);
    setResponse(null);
    setCatalogCoverage(undefined);
    setLastQuery('');
    setAttempted(false);
    setLoading(false);
    setInspectId(null);
    setChoices([]);
    setError(null);
    setContinuationPage(null);
    setShownPartial(false);
    setIncompleteSources([]);
    setNotice(null);
  };
  const preferenceGroup = (key: SearchPreferenceKey) => (
    <View key={key} style={{ gap: 11 }}>
      <Txt weight="bold">{t(...searchPreferenceTitles[key])}</Txt>
      <Row style={{ flexWrap: 'wrap' }}>
        {options[key].map(([ar, en]) => (
          <SortFilterTile
            key={en}
            testID={'search-preference-' + key + '-' + en.toLowerCase().replace(/\s+/g, '-')}
            label={t(ar, en)}
            selected={draft[key] === en}
            onPress={() => setDraft((d) => ({ ...d, [key]: d[key] === en ? '' : en }))}
          />
        ))}
      </Row>
    </View>
  );
  const contentLanguage = language === 'ar' ? 'ar-SA' : 'en';
  const journey = searchJourneyState({
    loading,
    attempted,
    resultCount: results.length,
    responseStatus: response?.status ?? null,
    requestError: !!error,
    continuationPage,
    resultsIncomplete: shownPartial,
  });
  const loadingTitle = t("جارٍ البحث...", "Searching…");
  const loadingMoreTitle = t('جارٍ تحميل نتائج أكثر', 'Loading more results');
  const unavailableTitle = t('البحث غير متاح الآن', 'Search is unavailable right now');
  const continuationTitle = t('تعذّر تحميل نتائج أكثر', 'More results could not be loaded');
  const continuationBody = t(
    'النتائج الظاهرة ما زالت متاحة. حاولي مجددًا لتحميل الصفحة التالية.',
    'The results already shown are still available. Try again to load the next page.',
  );
  const incompleteTitle = t('لم يكتمل البحث', 'Search is incomplete');
  const noMatchTitle = t('ما لقينا نتائج لهذا البحث', 'No matches for this search');
  const partialTitle = t('هذه بعض النتائج', 'Some results are available');
  const statusAnnouncement = notice ? t(notice.ar, notice.en) : journey.showLoading
    ? loadingTitle
    : journey.showLoadingMore
      ? loadingMoreTitle
      : journey.totalFailure
        ? unavailableTitle
        : journey.showContinuation
          ? continuationTitle
          : journey.showEmpty && journey.emptyKind === 'incomplete'
            ? incompleteTitle
            : journey.showEmpty
              ? noMatchTitle
              : journey.showPartialResults
                ? partialTitle
                : '';
  useFocusEffect(useCallback(() => {
    if (showShopLists) return;
    if (announcedStatus.current === null) {
      announcedStatus.current = statusAnnouncement;
      return;
    }
    if (announcedStatus.current === statusAnnouncement) return;
    announcedStatus.current = statusAnnouncement;
    if (Platform.OS === 'ios' && statusAnnouncement) AccessibilityInfo.announceForAccessibility(statusAnnouncement);
  }, [statusAnnouncement, showShopLists]));
  const openShopListSearch = (returnControl: ShopListReturnControl) => {
    shopListReturnControl.current = returnControl;
    shopListReturnPending.current = false;
    pendingSearch.current?.controller.abort();
    pendingInspection.current?.controller.abort();
    requestId.current++;
    setLoading(false);
    setInspectId(null);
    setChoices([]);
    setShopQuery(query);
    setFilterOpen(false);
    setShowShopLists(true);
    if (loading) setNotice({
      ar: 'توقف البحث العام. يمكنك استئنافه عند العودة.',
      en: 'The broader search was stopped. You can retry it when you return.',
    });
  };
  if (showShopLists) return <ShopListSearch query={shopQuery} onQueryChange={setShopQuery}
    onBack={() => { shopListReturnPending.current = true; setShowShopLists(false); }} hasPreferences={preferenceCount > 0}
    socialScope={source === 'instagram' || source === 'x' ? source : null} />;
  return (
    <Screen>
      <PageHeader
        back={false}
        title={t("البحث عن عبايات", "Search abayas")}
        subtitle={t(
          'بحث بالعربية والإنجليزية في المواقع وإنستغرام وX',
          'Search websites, Instagram and X · Arabic + English',
        )}
        action={
          <IconButton
            name="Link"
            label={t('افحصي رابط منتج', 'Check a product link')}
            onPress={openImport}
          />
        }
      />
      <Row>
        <Field
          value={query}
          onChangeText={changeSearchTerms}
          placeholder={t('مثلاً: عباية كريب سوداء', 'Try: black crepe abaya')}
          testID="search-query-field"
          accessibilityLabel={t('كلمات البحث', 'Search terms')}
          {...contentLanguageProps<React.ComponentProps<typeof Field>>(contentLanguage)}
          returnKeyType="search"
          maxLength={150}
          onSubmitEditing={() => perform(query, filters)}
          style={{ flex: 1, minWidth: 0 }}
        />
        {query.length > 0 ? (
          <IconButton
            name="X"
            testID="search-clear-query"
            label={t('مسح البحث', 'Clear search')}
            onPress={clearSearch}
          />
        ) : null}
        <IconButton
          name="Search"
          testID="search-submit-query"
          label={t('ابدئي البحث', 'Run search')}
          onPress={() => perform(query, filters)}
        />
      </Row>
      <SortFilterControl testID="search-sort-filter"
        summary={sourceLabel(source) + ' · ' + t('ترتيب المصدر', 'Source order')}
        activeCount={activeFilters} open={filterOpen}
        onPress={() => {
          setDraft(filters);
          setDraftSource(source);
          setDraftView('search');
          setExtraOpen(extraPreferences.some(key => !!filters[key]));
          setFilterOpen(true);
        }}
      />
      <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <DeliveryDestination compact />
        {loading ? (
          <Button
            label={t('إلغاء', 'Cancel')}
            variant="ghost"
            onPress={() => {
              pendingSearch.current?.controller.abort();
              requestId.current++;
              setLoading(false);
              setNotice({
                ar: 'تم إلغاء البحث. يمكنك تعديل الكلمات والمحاولة مجددًا.',
                en: 'Search canceled. You can edit your terms and try again.',
              });
            }}
          />
        ) : null}
      </Row>
      <Button testID="shop-list-search-entry" label={t('ابحثي في قوائم المتاجر', 'Search shop lists')}
        icon="Search" variant="secondary" onPress={() => openShopListSearch('shop-list-search-entry')} />
      {activeFilters > 0 ? (
        <Row style={{ flexWrap: 'wrap' }}>
          {source !== 'all' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('امسحي مصدر البحث: ' + sourceLabel(source), 'Remove source filter: ' + sourceLabel(source))}
              accessibilityLanguage={language === 'ar' ? 'ar-SA' : 'en'}
              onPress={() => {
                setSource('all');
                if (attempted) searchAllSources();
              }}
              style={({ pressed }) => ({ minHeight: Platform.OS === 'android' ? 48 : 44, borderRadius: 30, paddingHorizontal: 17, paddingVertical: 8, justifyContent: 'center', backgroundColor: theme.tint, borderWidth: 1, borderColor: theme.border, opacity: pressed ? 0.65 : 1 })}
            >
              <Row style={{ gap: 7 }}>
                <Icon name="X" size={16} color={theme.brand} />
                <Txt size={13} weight="medium" tone="brand">{sourceLabel(source)}</Txt>
              </Row>
            </Pressable>
          ) : null}
          {Object.entries(filters)
            .filter(([, v]) => v)
            .map(([k, v]) => {
              const label = k === 'budget'
                ? t('حتى ', 'Up to ') + formatSar(Number(v) * 100, state.language)
                : k === 'lengthCm'
                  ? t(`طول ${v} سم`, `length ${v} cm`)
                  : filterLabel(k as SearchPreferenceKey, v, language);
              return (
                <Pill
                  key={k}
                  label={label}
                  accessibilityLabel={t('إزالة تفضيل البحث: ', 'Remove preference: ') + label}
                  icon="X"
                  onPress={() => {
                    const f = { ...filters, [k]: '' };
                    setFilters(f);
                    if (attempted) void perform(query, f);
                  }}
                />
              );
            })}
        </Row>
      ) : null}
      {notice ? (
        <View collapsable={false} accessibilityRole={Platform.OS === 'web' ? 'alert' : undefined} accessibilityLiveRegion="assertive">
          <Notice warning body={t(notice.ar, notice.en)} />
        </View>
      ) : null}
      {!attempted ? (
        <>
          <View style={{ gap: 13 }}>
            <SectionTitle title={t("اقتراحات للبحث", "Search suggestions")} />
            <Row style={{ flexWrap: 'wrap' }}>
              {[
                ['عباية سوداء عملية', 'Everyday black abaya'],
                ['عباية كتان', 'Linen abaya'],
                ['عباية مناسبات', 'Occasion abaya'],
                ['عباية بجيوب', 'Abaya with pockets'],
              ].map(([ar, en]) => (
                <Pill
                  key={en}
                  label={t(ar, en)}
                  onPress={() => {
                    setQuery(t(ar, en));
                    void perform(t(ar, en), filters);
                  }}
                />
              ))}
            </Row>
          </View>
          {state.history.length > 0 ? (
            <View style={{ gap: 12 }}>
              <SectionTitle title={t("عمليات البحث الأخيرة", "Recent searches")} />
              {state.history.slice(0, 6).map((q) => (
                <Pressable
                  key={q}
                  accessibilityRole="button"
                  accessibilityLabel={q}
                  accessibilityHint={t('بحث سابق', 'Recent search')}
                  {...contentLanguageProps<React.ComponentProps<typeof Pressable>>(contentLanguage)}
                  onPress={() => {
                    setQuery(q);
                    void perform(q, filters);
                  }}
                  style={{ minHeight: Platform.OS === 'android' ? 48 : 46, justifyContent: 'center' }}
                >
                  <Row>
                    <Icon name="Clock" size={17} color={theme.muted} />
                    <SearchCopy size={15} style={{ flex: 1 }}>{q}</SearchCopy>
                    <Icon name={rtl ? 'ArrowLeft' : 'ArrowRight'} size={17} color={theme.muted} />
                  </Row>
                </Pressable>
              ))}
            </View>
          ) : null}
          <Card>
            <Row>
              <Icon name="Link" color={theme.brand} />
              <Txt weight="bold">{t("رابط منتج", "Product link")}</Txt>
            </Row>
            <Txt size={13} tone="muted">
              {t(
                "الصقي رابط المنتج لعرض التفاصيل المتاحة.",
                "Paste a product link to view the available details.",
              )}
            </Txt>
            <Button
              label={t('الصقي رابط المنتج', 'Paste a product link')}
              variant="secondary"
              onPress={openImport}
            />
          </Card>
        </>
      ) : null}
      {journey.showLoading ? (
        <View collapsable={false} accessibilityLiveRegion="polite" style={{ alignItems: 'center', paddingVertical: 35, gap: 14 }}>
          <ActivityIndicator color={theme.brand} size="large" />
          <Txt weight="medium">{loadingTitle}</Txt>
          <Txt size={12} tone="muted">
            {t(
              'نبحث بالعربية والإنجليزية في المصادر المتاحة.',
              'Searching available sources in Arabic and English.',
            )}
          </Txt>
        </View>
      ) : null}
      {journey.totalFailure ? (
        <>
          <View collapsable={false} accessibilityLiveRegion="assertive">
            <EmptyState
              icon="Search"
              title={unavailableTitle}
              body={[t(failureNotice.ar, failureNotice.en), catalogFailureMessage].filter(Boolean).join(' ')}
              action={t('حاولي مجددًا', 'Try again')}
              onPress={retrySearch}
            />
          </View>
          {lastSource !== 'all' ? <Button label={t('ابحثي في كل المصادر', 'Search all sources')} variant="secondary" onPress={searchAllSources} /> : null}
          <ExternalSearch query={lastQuery || query} source={lastSource} language={lastLanguage} visit={visit} />
          {lastSource === 'all' || lastSource === 'web' ? (
            <Card>
              <Txt size={13} tone="muted">{t(
                'ابحثي بالكلمات نفسها داخل قوائم المتاجر المتاحة. تغطيتها محدودة، ولا تطبق الميزانية أو تفضيلات البحث.',
                'Use the same words in the available shop lists. Coverage is limited; budget and search preferences are not applied.')}</Txt>
              <Button testID="shop-list-search-recovery" label={t('ابحثي في قوائم المتاجر', 'Search shop lists')}
                variant="secondary" onPress={() => openShopListSearch('shop-list-search-recovery')} />
            </Card>
          ) : null}
        </>
      ) : null}
      {journey.showPartialResults ? (
        <View collapsable={false} accessibilityLiveRegion="polite">
          <Notice
            warning
            title={partialTitle}
            body={[incompleteSourcesSentence(rtl, limitedSources, 'partial'), catalogFailureMessage].filter(Boolean).join(' ')}
          />
        </View>
      ) : null}
      {journey.showResults ? (
        <>
          <Txt size={12} tone="muted">
            {t('نتائج: ', 'Results for: ')}
            {searchQueryNeedsInlineDirection(rtl, lastQuery) ? (
              <Txt
                size={12}
                tone="muted"
                style={{ writingDirection: 'ltr' }}
                {...contentLanguageProps<React.ComponentProps<typeof Txt>>('en')}
              >
                {lastQuery}
              </Txt>
            ) : lastQuery}
          </Txt>
          <Row style={{ justifyContent: 'space-between' }}>
            <Txt weight="bold" size={16}>
              {t(results.length === 2 ? 'نتيجتان' : results.length + (results.length >= 3 && results.length <= 10 ? ' نتائج' : ' نتيجة'),
                results.length + (results.length === 1 ? ' result' : ' results'))}
            </Txt>
            <Txt size={10} tone="muted">
              {results.some(result => searchSourceForUrl(result.url) === 'web')
                ? t('افحصي التفاصيل قبل المقارنة', 'Check details before comparing')
                : t('افتحي الصفحة الأصلية', 'Open the original page')}
            </Txt>
          </Row>
          {results.map((r, index) => {
            const controlId = resultControlIds[index];
            const resultSource = searchSourceForUrl(r.url) || 'web';
            const social = resultSource !== 'web';
            const disclaimer = searchResultDisclaimer(r.verification, resultSource, language);
            const preview = previewForUrl(r.url);
            // Use the same sanitized title and source already shown in this result.
            const ordinal = resultNameOrdinals[index];
            const distinction = ordinal ? t(
              `، النتيجة ${ordinal.position} من ${ordinal.total} بهذا الاسم`,
              `, listing ${ordinal.position} of ${ordinal.total} with this title`,
            ) : '';
            const resultName = t(`${r.title} من ${r.domain}`, `${r.title} from ${r.domain}`) + distinction;
            const openResultLabel = t(`افتحي صفحة ${r.title} على ${r.domain}`, `Open ${r.title} on ${r.domain}`) + distinction;
            return (
              <Card key={r.url} testID={'search-result-' + controlId}>
                <Row>
                  <View style={{ height: 36, width: 36, borderRadius: 12, backgroundColor: theme.tint, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name="Globe" size={17} color={theme.brand} />
                  </View>
                  <Txt size={11} tone="muted" style={{ flex: 1, writingDirection: 'ltr' }}>
                    {social ? sourceLabel(resultSource) + ' · ' + r.domain : r.domain}
                  </Txt>
                  <IconButton
                    testID={'save-result-' + controlId}
                    name={state.links.some((l) => l.url === r.url) ? 'Check' : 'Bookmark'}
                    label={state.links.some((l) => l.url === r.url)
                      ? t('أزيلي الرابط من المحفوظات', 'Remove saved link')
                      : t('احفظي الرابط', 'Save link')}
                    accessibilityLabel={state.links.some((l) => l.url === r.url)
                      ? t(`أزيلي رابط ${resultName} من المحفوظات`, `Remove saved link for ${resultName}`)
                      : t(`احفظي رابط ${resultName}`, `Save link for ${resultName}`)}
                    selected={state.links.some((l) => l.url === r.url)}
                    onPress={() => {
                      // A newer save/remove action owns the result feedback.
                      searchVisitId.current++;
                      setNotice(null);
                      const saved = state.links.find((l) => l.url === r.url);
                      if (saved) {
                        if (!removeLink(saved.id)) setNotice(savedLinkRemovalFailure);
                      } else if (!saveLink(r)) setNotice({ ar: 'تعذّر حفظ الرابط. قد تكون المحفوظات ممتلئة.', en: 'The link could not be saved. Saved links may be full.' });
                    }}
                  />
                </Row>
                <SourcePressable
                  sourceUrl={r.url}
                  accessibilityRole="link"
                  testID={'search-title-' + controlId}
                  accessibilityLabel={searchResultAccessibleName(resultName, disclaimer)}
                  {...contentLanguageProps<React.ComponentProps<typeof Pressable>>(contentLanguage)}
                  onPress={() => visit(r.url)}
                  style={{ minHeight: Platform.OS === 'android' ? 48 : 44, justifyContent: 'center' }}
                >
                  <SearchCopy size={17} weight="bold">{r.title}</SearchCopy>
                </SourcePressable>
                <SearchResultPreview preview={preview} resultId={controlId} />
                <SearchCopy size={13} tone="muted" numberOfLines={4}>
                  {r.snippet || t('افتحي الصفحة لقراءة التفاصيل.', 'Open the page to read the details.')}
                </SearchCopy>
                <Txt size={10} tone="muted">{disclaimer}</Txt>
                {social ? (
                  <Button
                    testID={'open-result-' + controlId}
                    label={openSourceLabel(resultSource)}
                    accessibilityLabel={openResultLabel}
                    sourceUrl={r.url}
                    onPress={() => visit(r.url)}
                    icon="ArrowUpRight"
                    variant="secondary"
                  />
                ) : (
                  <Row>
                    <Button
                      label={t('افحصي التفاصيل', 'Check details')}
                      accessibilityLabel={t(`افحصي تفاصيل ${resultName}`, `Check details for ${resultName}`)}
                      onPress={() => inspect(r.url)}
                      loading={inspectId === r.url}
                      disabled={!!inspectId && inspectId !== r.url}
                      icon="Search"
                      variant="secondary"
                      style={{ flex: 1 }}
                    />
                    <IconButton sourceUrl={r.url} testID={'open-result-' + controlId} name="ArrowUpRight" label={t('افتحي المصدر', 'Open source')} accessibilityLabel={openResultLabel} onPress={() => visit(r.url)} />
                  </Row>
                )}
              </Card>
            );
          })}
          {journey.showLoadingMore ? (
            <View collapsable={false} accessibilityLiveRegion="polite">
              <Txt size={13} tone="muted">{loadingMoreTitle}</Txt>
            </View>
          ) : null}
          {journey.showContinuation ? (
            <View collapsable={false} accessibilityLiveRegion="assertive">
              <Notice warning title={continuationTitle} body={continuationBody} />
            </View>
          ) : null}
          {response?.nextPage ? (
            <Button
              label={t('ابحثي في صفحة أخرى', 'Check another page')}
              variant="secondary"
              loading={loading}
              onPress={() => perform(query, filters, response.nextPage!)}
            />
          ) : null}
          <Notice
            body={[searchCoverageDisclosure(hasCatalogRows, language), catalogCoverage?.status === 'ok' ? catalogMessage : ''].filter(Boolean).join(' ')}
          />
        </>
      ) : null}
      {journey.showEmpty ? (
        <>
          <View collapsable={false} accessibilityLiveRegion={journey.emptyKind === 'incomplete' ? 'assertive' : 'polite'}>
            <EmptyState
              title={journey.emptyKind === 'incomplete' ? incompleteTitle : noMatchTitle}
              body={[journey.emptyKind === 'incomplete'
                ? incompleteSourcesSentence(rtl, limitedSources, 'empty')
                : t(
                  'جرّبي اسم القماش أو اللون، أو قللي تفضيلات البحث.',
                  'Try a fabric or colour, or use fewer search preferences.',
                ), catalogMessage].filter(Boolean).join(' ')}
              action={journey.emptyKind === 'incomplete'
                ? t('حاولي مجددًا', 'Try again')
                : lastSource !== 'all'
                  ? t('ابحثي في كل المصادر', 'Search all sources')
                  : preferenceCount > 0
                    ? t('امسحي التفضيلات', 'Clear preferences')
                    : t('ابدئي بحثًا جديدًا', 'Start a new search')}
              onPress={() => {
                if (journey.emptyKind === 'incomplete') retrySearch();
                else if (lastSource !== 'all') searchAllSources();
                else if (preferenceCount > 0) {
                  setFilters(blank);
                  void perform(query.trim() || submitted.current?.query || t('عباية', 'abaya'), blank, 1, 'all');
                } else clearSearch();
              }}
            />
          </View>
          {journey.emptyKind === 'incomplete' && lastSource !== 'all' ? <Button label={t('ابحثي في كل المصادر', 'Search all sources')} variant="secondary" onPress={searchAllSources} /> : null}
          <ExternalSearch query={lastQuery || query} source={lastSource} language={lastLanguage} visit={visit} />
        </>
      ) : null}
      <Modal
        visible={filterOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setFilterOpen(false)}
      >
        <Screen style={{ maxWidth: 740 }}>
          <PageHeader
            back={false}
            title={t("ترتيب وتصفية", "Sort & filter")}
            action={
              <IconButton
                name="X"
                label={t('إغلاق', 'Close')}
                onPress={() => setFilterOpen(false)}
              />
            }
          />
          <Txt weight="bold">{t('ماذا تريدين عرضه؟', 'What would you like to see?')}</Txt>
          <Row style={{ flexWrap: 'wrap', gap: 10 }}>
            <SortFilterTile testID="search-view-results" label={t('نتائج البحث', 'Search results')}
              detail={t('بنفس ترتيب المصدر', 'Keep the source’s result order')}
              selected={draftView === 'search'} onPress={() => setDraftView('search')} />
            <SortFilterTile testID="search-view-shop-lists"
              label={t('الأكثر مبيعًا لدى المتاجر', 'Shop bestsellers')}
              detail={t('قوائم المتاجر المذكورة فقط', 'Lists from the named shops only')}
              selected={draftView === 'shop-lists'} onPress={() => setDraftView('shop-lists')} />
          </Row>
          {draftView === 'search' ? <>
          <Txt size={12} tone="muted">{t(
            'روابط البحث لا تتضمن أسعارًا مؤكدة. يمكنك ترتيب القطع المحفوظة حسب السعر بعد فحص تفاصيلها.',
            'Search links do not include confirmed prices. Checked saved products can be sorted by price.')}</Txt>
          <View style={{ gap: 11 }}>
            <Txt weight="bold">{t('مصادر البحث', 'Search sources')}</Txt>
            <Row style={{ flexWrap: 'wrap' }}>
              {sourceChoices.map(scope => (
                <SortFilterTile key={scope} testID={'search-source-' + scope} label={sourceLabel(scope)}
                  selected={draftSource === scope} onPress={() => setDraftSource(scope)} />
              ))}
            </Row>
            <Txt size={12} tone="muted">{draftSource === 'all' || draftSource === 'web'
              ? t('صفحات عامة مفهرسة، وكتالوج آيا لبعض عمليات البحث عن الموديلات. التغطية غير شاملة.', "Indexed public pages, with Aya's catalog for supported model searches. Coverage is not exhaustive.")
              : t('صفحات عامة مفهرسة؛ ليست تغطية شاملة لكل المحتوى.', 'Indexed public pages; coverage is not exhaustive.')}</Txt>
          </View>
          {primaryPreferences.map(preferenceGroup)}
          <View style={{ gap: 8 }}>
            <Txt weight="bold">{t('حد الميزانية بالريال', 'Budget limit in SAR')}</Txt>
            <Field
              value={draft.budget}
              onChangeText={(value) =>
                setDraft((d) => ({
                  ...d,
                  budget: value,
                }))
              }
              keyboardType="number-pad"
              placeholder={t('بدون حد', 'No limit')}
              accessibilityLabel={t('حد الميزانية بالريال', 'Budget limit in SAR')}
            />
            {parseSearchBudget(draft.budget) === null ? (
              <View collapsable={false} accessibilityLiveRegion="assertive">
                <Notice warning body={t('اكتبي ميزانية بالريال بدون كسور، من 1 إلى 99,999، أو امسحيها.', 'Enter a whole-riyal budget from 1 to 99,999, or clear it.')} />
              </View>
            ) : null}
          </View>
          <View style={{ gap: 8 }}>
            <Txt weight="bold">{t('طول العباءة بالسنتيمتر', 'Garment length in cm')}</Txt>
            <Field
              value={draft.lengthCm}
              onChangeText={(value) => setDraft((d) => ({ ...d, lengthCm: value }))}
              keyboardType="decimal-pad"
              placeholder={t('بدون طول', 'No length')}
              accessibilityLabel={t('طول العباءة بالسنتيمتر', 'Garment length in cm')}
            />
            <Txt size={12} tone="muted">
              {t(
                'طول بالسنتيمتر للبحث، من 30 إلى 220. ليس مقاسًا مؤكدًا، ولا يغيّر ملاحظات الدليل.',
                'A centimetre length to search for, from 30 to 220. It is not a confirmed size, and it does not change Guide notes.',
              )}
            </Txt>
            {parseSearchLength(draft.lengthCm) === null ? (
              <View collapsable={false} accessibilityRole={Platform.OS === 'web' ? 'alert' : undefined} accessibilityLiveRegion="assertive">
                <Notice warning body={t('اكتبي طولًا من 30 إلى 220 سم، بخانتين عشريتين كحد أقصى، أو امسحيه.', 'Enter a length from 30 to 220 cm, with at most two decimals, or clear it.')} />
              </View>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('خيارات إضافية', 'More preferences')}
            accessibilityHint={t('الموسم والقَصّة ونوع الإغلاق', 'Season, cut and front opening')}
            accessibilityState={{ expanded: extraOpen }}
            onPress={() => setExtraOpen(value => !value)}
            style={{ minHeight: 48, backgroundColor: theme.inset, borderRadius: 14, padding: 12, justifyContent: 'center' }}
          >
            <Row style={{ justifyContent: 'space-between' }}>
              <Txt size={14} weight="medium">{t('خيارات إضافية', 'More preferences')}</Txt>
              <Icon name={extraOpen ? 'X' : 'Plus'} size={18} color={theme.brand} />
            </Row>
          </Pressable>
          {extraOpen ? extraPreferences.map(preferenceGroup) : null}
          <Notice
            body={t(
              'هذه تفضيلات تُضاف لعبارات البحث. لا نعتمد سعرًا من الوصف وحده؛ افحصي صفحة المنتج للتأكد.',
              'These preferences refine your search terms. A description alone does not establish a price; check the product page to confirm.',
            )}
          />
          </> : <Notice body={t(
            'كلماتك تُطابق أسماء القطع والمتاجر على جهازك. التفضيلات السابقة محفوظة للبحث العام ولا تُطبّق على هذه القوائم. لا تتضمن القوائم أسعارًا أو ترتيبًا لمبيعات السعودية.',
            'Your words match titles and shops on your device. Your existing preferences are kept for broader search and do not filter these lists. The lists contain no prices or Saudi-wide sales ranking.')} />}
          <Button
            testID="search-filter-apply"
            label={draftView === 'shop-lists' ? t('افتحي قوائم المتاجر', 'Open shop lists') : t('اعرضي النتائج', 'Show results')}
            disabled={draftView === 'search' && (parseSearchBudget(draft.budget) === null || parseSearchLength(draft.lengthCm) === null)}
            onPress={() => {
              if (draftView === 'shop-lists') { openShopListSearch('search-sort-filter'); return; }
              const budget = parseSearchBudget(draft.budget);
              const lengthCm = parseSearchLength(draft.lengthCm);
              if (budget === null || lengthCm === null) return;
              const validated = { ...draft, budget, lengthCm };
              setFilters(validated);
              setSource(draftSource);
              setFilterOpen(false);
              void perform(query.trim() || t('عباية', 'abaya'), validated, 1, draftSource);
            }}
          />
          <Button
            variant="ghost"
            label={t('مسح التفضيلات', 'Reset preferences')}
            onPress={() => { setDraft(blank); setDraftSource('all'); setDraftView('search'); }}
          />
        </Screen>
      </Modal>
      <Modal
        visible={importOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={closeImport}
      >
        <Screen>
          <PageHeader
            back={false}
            title={t('أضيفي رابط قطعة', 'Add a product link')}
            action={
              <IconButton
                name="X"
                label={t('إغلاق', 'Close')}
                onPress={closeImport}
              />
            }
          />
          <Txt tone="muted">
            {t(
              'الصقي رابط منتج من متجر، أو رابطًا عامًا من إنستغرام أو \u2066X.\u2069 روابط التواصل تُحفظ وتُفتح لدى المصدر.',
              'Paste a shop product page or a public Instagram or X link. Social links can be saved and opened at their source.',
            )}
          </Txt>
          <Field
            value={urlEntry}
            onChangeText={(value) => {
              importGeneration.current++;
              if (pendingInspection.current?.location === 'import') {
                pendingInspection.current.controller.abort();
                setInspectId(null);
              }
              setImportNotice(null);
              setUrlEntry(value);
            }}
            placeholder="https://…"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            accessibilityLabel={t('رابط المنتج', 'Product URL')}
            accessibilityHint={t('أدخلي رابط صفحة عامة يبدأ بـ \u2066https://\u2069', 'Enter a full public page link starting with https://')}
            style={{ textAlign: 'left', writingDirection: 'ltr' }}
          />
          {urlEntry.trim() && !sanitizeUrl(urlEntry) ? (
            <View accessibilityLiveRegion="polite">
              <Notice warning body={t('أدخلي رابطًا كاملًا لصفحة عامة يبدأ بـ \u2066https://\u2069، ثم حاولي مجددًا.', 'Enter a full public page link starting with https://, then try again.')} />
            </View>
          ) : null}
          {importNotice ? (
            <View collapsable={false} accessibilityLiveRegion="assertive">
              <Notice warning body={t(importNotice.ar, importNotice.en)} />
            </View>
          ) : null}
          {!socialImport ? (
            <Button
              label={t('افحصي الرابط', 'Check link')}
              loading={inspectId === 'import'}
              disabled={!sanitizeUrl(urlEntry)}
              onPress={() => inspect(urlEntry, 'import')}
              icon="Search"
            />
          ) : (
            <Txt size={12} tone="muted">{t('يمكنك حفظ هذا الرابط وفتحه؛ لا نؤكد الأسعار من منشورات التواصل.', 'Save or open this link; social posts do not establish verified prices.')}</Txt>
          )}
          {sanitizeUrl(urlEntry) ? (
            <Row>
              <Button
                variant="secondary"
                label={socialImport ? openSourceLabel(importSource) : t('افتحي الصفحة', 'Open page')}
                icon="ExternalLink"
                sourceUrl={urlEntry}
                onPress={() => visit(urlEntry, 'import')}
                style={{ flex: 1 }}
              />
              <Button
                variant="secondary"
                label={t('احفظي الرابط', 'Save link')}
                icon="Bookmark"
                style={{ flex: 1 }}
                onPress={() => {
                  importGeneration.current++;
                  const url = sanitizeUrl(urlEntry);
                  if (url) {
                    const domain = new URL(url).hostname;
                    const saved = saveLink({
                      id: `link-${encodeURIComponent(url).slice(0, 270)}`,
                      title: domain,
                      url,
                      domain,
                      source: searchSourceForUrl(url) || 'web',
                      snippet: '',
                      engines: [],
                      observedAt: new Date().toISOString(),
                      verification: 'search-result',
                    });
                    setImportNotice(
                      saved
                        ? { ar: 'تم حفظ الرابط.', en: 'Link saved.' }
                        : {
                            ar: 'تعذّر حفظ الرابط. قد تكون المحفوظات ممتلئة.',
                            en: 'The link could not be saved. Saved links may be full.',
                          },
                    );
                  }
                }}
              />
            </Row>
          ) : null}
          <Notice
            body={t(
              "قد لا تتوفر تفاصيل لبعض الصفحات. يمكنك فتح الرابط مباشرة لدى المتجر.",
              "Details may be unavailable for some pages. You can open the link directly at the shop.",
            )}
          />
        </Screen>
      </Modal>
      <Modal
        visible={choices.length > 0}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setChoices([])}
      >
        <Screen>
          <PageHeader
            back={false}
            title={t('أي قطعة تقصدين؟', 'Which item did you mean?')}
            subtitle={t('وجدنا أكثر من منتج في الصفحة', 'This page contains more than one product')}
            action={
              <IconButton name="X" label={t('إغلاق', 'Close')} onPress={() => setChoices([])} />
            }
          />
          {choices.map((p) => (
            <Card key={p.id}>
              <SearchCopy size={15} weight="bold">{productTitle(p, language)}</SearchCopy>
              <Button
                label={t('اختاري هذه القطعة', 'Choose this item')}
                onPress={() => {
                  setChoices([]);
                  router.push({ pathname: '/product/[id]', params: { id: p.id } });
                }}
              />
            </Card>
          ))}
        </Screen>
      </Modal>
    </Screen>
  );
}

function ExternalSearch({ query, source, language, visit }: { query: string; source: SearchScope; language: 'ar' | 'en'; visit: (url: string) => void }) {
  const { t } = useApp();
  return (
    <Card>
      <Txt weight="bold">{t('واصلي في المتصفح', 'Continue in your browser')}</Txt>
      <Txt size={12} tone="muted">
        {t(
          'يفتح محرك بحث خارجي. هذه النتائج ليست مقارنة أسعار داخل نولايا.',
          'Opens an external search engine. These results are not an in-app price comparison.',
        )}
      </Txt>
      <Row style={{ flexWrap: 'wrap' }}>
        {externalLinks(query, language, source)
          .slice(0, 2)
          .map((l) => (
            <Button
              key={l.provider}
              label={l.provider}
              icon="ExternalLink"
              variant="secondary"
              sourceUrl={l.url}
              onPress={() => visit(l.url)}
              style={{ flex: 1 }}
            />
          ))}
      </Row>
    </Card>
  );
}
