import {isHalalas, MAX_PRODUCT_IMAGES, merchantCatalogProductURL, sanitizeUrl, validateProduct} from '../../../packages/core/index.ts';
import type {Offer, Product} from '../../../packages/core/index.ts';

export type AyaCatalogDetailTarget = Readonly<{url: string; productURL: string; model: string; variantId?: string}>;
export type AyaCatalogDetailFailure = {status: 'unavailable'; reason:
  'unsupported-target' | 'invalid-detail' | 'ambiguous-detail' | 'product-not-found' | 'variant-not-found'};
export type AyaCatalogDetailProvenance = Readonly<{
  kind: 'merchant-catalog-detail'; merchantId: 'aya'; ucpVersion: '2026-08-25'; operation: 'search_catalog';
  productGid: string; marketContext: 'unspecified'; taxTreatment: 'unspecified'; responseStorage: 'not-cached';
  // Observation coverage is distinct from the historical URL-template evidence.
  offerObservation?: {version: 1; scope: 'selected-variant' | 'product'; offerIds: string[]};
  variants: Array<{offerId: string; variantGid: string; merchantSku?: string;
    price: {amount: number; currency: 'SAR'; unit: 'ISO-4217-minor'};
    catalogAvailable?: boolean}>;
  variantURL: {
    method: 'merchant-specific-shopify-query-template';
    documentationURL: string; evidenceId: string; observedProductURL: string; observedVariantIds: readonly string[];
    observationScope: 'one-product-two-variants'; derived: true;
  };
}>;
export type AyaCatalogDetailSuccess = {status: 'ok'; products: Product[]; observedAt: string; provenance: AyaCatalogDetailProvenance};
export type AyaCatalogDetailProjection = AyaCatalogDetailSuccess | AyaCatalogDetailFailure;

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const safeText = (value: unknown, limit: number): value is string => typeof value === 'string' && !!value.trim() &&
  value === value.trim() && value.length <= limit && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value);
const numericId = /^[1-9][0-9]{0,24}$/;
const fail = (reason: AyaCatalogDetailFailure['reason']): AyaCatalogDetailFailure => ({status: 'unavailable', reason});

/** Only the existing model-token catalog contract is eligible. The base URL is
 * validated before normalization can erase a dangerous path. Query expansion,
 * duplicate selectors and invented product URLs are not supported.
 */
export function ayaCatalogDetailTarget(input: unknown): AyaCatalogDetailTarget | undefined {
  if (typeof input !== 'string' || input.length > 2048) return;
  try {
    const url = new URL(input);
    if (url.search && !/^\?variant=[1-9][0-9]{0,24}$/.test(url.search)) return;
    const base = merchantCatalogProductURL(input.split(/[?#]/, 1)[0]);
    if (!base) return;
    const path = new URL(base).pathname;
    const match = /^\/(?:(?:ar|en)\/)?products\/([A-Za-z]{1,12}[0-9]{2,12}[A-Za-z]{0,4})$/.exec(path);
    if (!match) return;
    const variantId = url.search ? url.search.slice('?variant='.length) : undefined;
    return {url: base + (variantId ? '?variant=' + variantId : ''), productURL: base, model: match[1].toUpperCase(),
      ...(variantId ? {variantId} : {})};
  } catch {return;}
}

function gid(value: unknown, kind: 'Product' | 'ProductVariant'): string | undefined {
  if (typeof value !== 'string') return;
  const prefix = 'gid://shopify/' + kind + '/';
  const id = value.startsWith(prefix) ? value.slice(prefix.length) : '';
  return numericId.test(id) ? id : undefined;
}
function money(value: unknown): value is {amount: number; currency: 'SAR'} {
  return object(value) && isHalalas(value.amount) && value.currency === 'SAR';
}
function range(value: unknown): value is {min: {amount: number; currency: 'SAR'}; max: {amount: number; currency: 'SAR'}} {
  return object(value) && money(value.min) && money(value.max) && value.min.amount <= value.max.amount;
}
function options(value: unknown): Map<string, Set<string>> | undefined {
  if (!Array.isArray(value) || value.length !== 2) return;
  const result = new Map<string, Set<string>>();
  for (const item of value) {
    if (!object(item) || (item.name !== 'Size' && item.name !== 'Color') || result.has(item.name) ||
      !Array.isArray(item.values) || !item.values.length || item.values.length > 100) return;
    const labels = new Set<string>();
    for (const option of item.values) {
      if (!object(option) || !safeText(option.label, 100) || labels.has(option.label)) return;
      labels.add(option.label);
    }
    result.set(item.name, labels);
  }
  return result;
}
function variantOptions(value: unknown, declared: Map<string, Set<string>>): Offer['variant'] | undefined {
  if (!Array.isArray(value) || value.length !== declared.size) return;
  const values = new Map<string, string>();
  for (const option of value) {
    if (!object(option) || typeof option.name !== 'string' || !safeText(option.label, 100) ||
      values.has(option.name) || !declared.get(option.name)?.has(option.label)) return;
    values.set(option.name, option.label);
  }
  return {size: values.get('Size')!, color: values.get('Color')!};
}

/** This is a typed detail projection of an admitted API response, never a
 * promotion of a discovery row or a historical fixture into a current offer.
 * No response body or success result is cached here. Caller supplies the actual
 * response observation time, including the historical time in offline fixtures.
 */
export function projectAyaCatalogDetail(products: unknown[], target: AyaCatalogDetailTarget, observedAt: string): AyaCatalogDetailProjection {
  if (!Number.isFinite(Date.parse(observedAt)) || new Date(observedAt).toISOString() !== observedAt) return fail('invalid-detail');
  // Targets must come from our strict parser, including when this pure seam is
  // used without the HTTP route. An object supplied by a caller is not authority.
  const parsed = ayaCatalogDetailTarget(target.url);
  if (!parsed || parsed.productURL !== target.productURL || parsed.model !== target.model || parsed.variantId !== target.variantId)
    return fail('unsupported-target');
  if (!Array.isArray(products) || products.length > 10) return fail('invalid-detail');
  const ids = new Set<string>();
  const matches: Record<string, unknown>[] = [];
  for (const item of products) {
    if (!object(item) || !gid(item.id, 'Product') || !safeText(item.title, 2000)) return fail('invalid-detail');
    if (ids.has(item.id as string)) return fail('ambiguous-detail');
    ids.add(item.id as string);
    if (item.url === undefined) continue;
    if (typeof item.url !== 'string' || item.url.length > 2048) return fail('invalid-detail');
    const canonical = merchantCatalogProductURL(item.url);
    if (canonical === target.productURL) matches.push(item);
  }
  if (!matches.length) return fail('product-not-found');
  if (matches.length !== 1) return fail('ambiguous-detail');
  const item = matches[0], productNumber = gid(item.id, 'Product')!;
  if (!range(item.price_range) || item.list_price_range !== undefined && !range(item.list_price_range) ||
    !Array.isArray(item.variants) || !item.variants.length || item.variants.length > 100) return fail('invalid-detail');
  const declared = options(item.options);
  if (!declared) return fail('invalid-detail');
  const productId = 'aya-ucp-product-' + productNumber;
  const offerIds = new Set<string>(), optionKeys = new Set<string>();
  const offers: Offer[] = [];
  const variants: AyaCatalogDetailProvenance['variants'] = [];
  for (const raw of item.variants) {
    if (!object(raw)) return fail('invalid-detail');
    const variantNumber = gid(raw.id, 'ProductVariant');
    if (!variantNumber || !money(raw.price) || raw.list_price !== undefined && !money(raw.list_price) ||
      raw.price.amount < item.price_range.min.amount || raw.price.amount > item.price_range.max.amount ||
      raw.sku !== undefined && !safeText(raw.sku, 300) ||
      raw.availability !== undefined && (!object(raw.availability) || typeof raw.availability.available !== 'boolean'))
      return fail('invalid-detail');
    const variant = variantOptions(raw.options, declared);
    if (!variant) return fail('invalid-detail');
    const optionKey = JSON.stringify([variant.size, variant.color]);
    if (offerIds.has(variantNumber) || optionKeys.has(optionKey)) return fail('ambiguous-detail');
    offerIds.add(variantNumber); optionKeys.add(optionKey);
    // Shopify documents numeric variant deep links; Aya's own selector was
    // observed writing this template for two API IDs on 19 Nov 2026. General
    // derived links remain distinguished from those two browser observations.
    // Start only from the API's matching canonical product URL, never a handle.
    const offerURL = target.productURL + '?variant=' + variantNumber;
    if (raw.url !== undefined && raw.url !== offerURL) return fail('invalid-detail');
    const offerId = 'aya-ucp-variant-' + variantNumber;
    offers.push({id: offerId, productId,
      merchant: {id: 'aya.app', name: {ar: 'aya.app', en: 'aya.app'}, websiteUrl: 'https://www.aya.app'},
      url: offerURL, identity: {...(raw.sku !== undefined ? {merchantSku: raw.sku as string} : {})}, variant,
      // API money already is ISO 4217 minor units: SAR 30435 means SAR 304.35.
      // Neither the website/API difference nor list_price establishes VAT.
      price: {amountHalalas: raw.price.amount, currency: 'SAR', vat: 'unknown'},
      shipping: {amountHalalas: null}, availability: 'unknown', observedAt, verification: 'merchant-feed'});
    variants.push({offerId, variantGid: raw.id as string, ...(raw.sku !== undefined ? {merchantSku: raw.sku as string} : {}),
      price: {amount: raw.price.amount, currency: 'SAR', unit: 'ISO-4217-minor'},
      ...(object(raw.availability) ? {catalogAvailable: raw.availability.available as boolean} : {})});
  }
  if (target.variantId && !offerIds.has(target.variantId)) return fail('variant-not-found');
  const selected = target.variantId ? offers.filter(offer => offer.id === 'aya-ucp-variant-' + target.variantId) : offers;
  const selectedIds = new Set(selected.map(offer => offer.id));
  const images: string[] = [];
  if (item.media !== undefined) {
    if (!Array.isArray(item.media) || item.media.length > 100) return fail('invalid-detail');
    for (const media of item.media) {
      if (!object(media)) return fail('invalid-detail');
      if (media.type !== 'image') continue;
      const image = typeof media.url === 'string' ? sanitizeUrl(media.url) : null;
      if (!image || new URL(image).protocol !== 'https:') return fail('invalid-detail');
      if (images.length < MAX_PRODUCT_IMAGES && !images.includes(image)) images.push(image);
    }
  }
  const product: Product = {id: productId, title: {ar: item.title as string, en: item.title as string},
    // Canonical base provenance also allows the app's strict HTML/feed refresh
    // reconciliation. No guessed old product/offer ID is manufactured.
    sourceUrl: target.productURL, observedAt, offers: selected,
    ...(images.length ? {imageUrl: images[0], imageUrls: images} : {})};
  if (!validateProduct(product)) return fail('invalid-detail');
  return {status: 'ok', products: [product], observedAt, provenance: {
    kind: 'merchant-catalog-detail', merchantId: 'aya', ucpVersion: '2026-08-25', operation: 'search_catalog',
    productGid: item.id as string, marketContext: 'unspecified', taxTreatment: 'unspecified', responseStorage: 'not-cached',
    offerObservation: {version: 1, scope: target.variantId ? 'selected-variant' : 'product',
      offerIds: selected.map(offer => offer.id)},
    variants: variants.filter(variant => selectedIds.has(variant.offerId)),
    variantURL: {method: 'merchant-specific-shopify-query-template',
      documentationURL: 'https://shopify.dev/docs/storefronts/themes/product-merchandising/variants',
      evidenceId: 'aya-browser-variant-verification-2026-11-19',
      observedProductURL: 'https://www.aya.app/products/mwt5284',
      observedVariantIds: ['67896256463068', '67896256594140'],
      observationScope: 'one-product-two-variants', derived: true},
  }};
}
