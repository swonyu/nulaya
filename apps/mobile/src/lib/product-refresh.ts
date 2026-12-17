import { normalizeGtin, projectProduct, sanitizeUrl, validateProduct, type Offer, type Product } from '../../../../packages/core/index.ts';

/** Transient coverage belongs to this exact parsed product, never an ID lookup
 * or a persisted product field. Only the strict API decoder declares its basis.
 */
export type ProductOfferObservation = Readonly<{
  product: Product;
  scope: 'selected-variant' | 'product';
  basis: 'producer-declared' | 'validated-legacy-aya-selector';
}>;

/** Reject detached, duplicated or truncated metadata before any projection. */
export function bindProductOfferObservations(incoming: readonly unknown[], observations?: readonly ProductOfferObservation[]): Map<Product, ProductOfferObservation> | undefined {
  const result = new Map<Product, ProductOfferObservation>();
  if (observations === undefined) return result;
  if (!Array.isArray(observations) || observations.length > incoming.length || observations.length && incoming.length > 100) return;
  for (const observation of observations) {
    if (!observation || typeof observation !== 'object' ||
      (observation.scope !== 'selected-variant' && observation.scope !== 'product') ||
      (observation.basis !== 'producer-declared' && observation.basis !== 'validated-legacy-aya-selector') ||
      (observation.basis === 'validated-legacy-aya-selector' && observation.scope !== 'selected-variant') ||
      !validateProduct(observation.product) || observation.scope === 'selected-variant' && observation.product.offers.length !== 1 ||
      incoming.filter(product => product === observation.product).length !== 1 || result.has(observation.product)) return;
    result.set(observation.product, observation);
  }
  return result;
}

type PreparedOffer = { offer: Offer; merchant: string | null; url: string | null; identity: (string | undefined)[]; key: string | null };
type PreparedProduct = { product: Product; source: string | null; offers: PreparedOffer[]; byId: Map<string, PreparedOffer>; duplicateIds: boolean };
const identityFields = ['gtin', 'brand', 'mpn', 'merchantSku'] as const;
const nonempty = (value: string | undefined): boolean => Boolean(value?.trim());

function prepare(product: Product): PreparedProduct {
  const offers = product.offers.map((offer): PreparedOffer => {
    const website = sanitizeUrl(offer.merchant.websiteUrl);
    const merchant = website ? JSON.stringify([offer.merchant.id, website]) : null;
    const url = sanitizeUrl(offer.url);
    const identity = identityFields.map(field => field === 'gtin' ? normalizeGtin(offer.identity.gtin) ?? offer.identity.gtin : offer.identity[field]);
    const strong = Boolean(normalizeGtin(offer.identity.gtin)) || nonempty(offer.identity.merchantSku) ||
      (nonempty(offer.identity.brand) && nonempty(offer.identity.mpn));
    const key = strong && merchant && url ? JSON.stringify([merchant, url, identity,
      offer.variant.color, offer.variant.size, offer.variant.lengthInches, offer.variant.lengthCm]) : null;
    return { offer, merchant, url, identity, key };
  });
  const byId = new Map(offers.map(offer => [offer.offer.id, offer]));
  return { product, source: sanitizeUrl(product.sourceUrl), offers, byId, duplicateIds: byId.size !== offers.length };
}

/** A reused ID cannot silently change the merchant, option or known identifiers. */
function sameExistingOffer(previous: PreparedOffer, incoming: PreparedOffer): boolean {
  if (!previous.merchant || previous.merchant !== incoming.merchant || !previous.url || previous.url !== incoming.url) return false;
  for (const key of ['color', 'size', 'lengthInches', 'lengthCm'] as const) {
    if (previous.offer.variant[key] !== incoming.offer.variant[key]) return false;
  }
  return previous.identity.every((value, index) => value === undefined || incoming.identity[index] === undefined || value === incoming.identity[index]);
}

function reconcile(previous: PreparedProduct, incoming: PreparedProduct): Product | undefined {
  if (!previous.source || previous.source !== incoming.source || previous.duplicateIds || incoming.duplicateIds) return undefined;
  if (previous.product.brand !== undefined && incoming.product.brand !== undefined && previous.product.brand !== incoming.product.brand) return undefined;
  const sameId = previous.product.id === incoming.product.id;
  const merchants = new Set(previous.offers.map(offer => offer.merchant));
  if (previous.offers.length && incoming.offers.some(offer => !offer.merchant || !merchants.has(offer.merchant))) return undefined;
  const matched = new Map<string, PreparedOffer>();
  const used = new Set<string>();
  let strongAnchor = false;

  // Existing IDs are unambiguous anchors for an ordinary refresh. Strong
  // evidence is still required before moving a different product ID onto them.
  for (const next of incoming.offers) {
    const prior = previous.byId.get(next.offer.id);
    if (!prior) continue;
    if (!sameExistingOffer(prior, next) || (!sameId && (!prior.key || prior.key !== next.key))) return undefined;
    matched.set(next.offer.id, prior);
    used.add(prior.offer.id);
    if (prior.key && prior.key === next.key) strongAnchor = true;
  }

  const remaining = new Map<string, PreparedOffer[]>();
  for (const prior of previous.offers) {
    if (!prior.key || used.has(prior.offer.id)) continue;
    const group = remaining.get(prior.key) ?? [];
    group.push(prior);
    remaining.set(prior.key, group);
  }
  const incomingCounts = new Map<string, number>();
  for (const next of incoming.offers) {
    if (next.key && !matched.has(next.offer.id)) incomingCounts.set(next.key, (incomingCounts.get(next.key) ?? 0) + 1);
  }
  for (const next of incoming.offers) {
    if (!next.key || matched.has(next.offer.id)) continue;
    const candidates = remaining.get(next.key);
    if (!candidates?.length) continue;
    // Never choose the first of several indistinguishable offers.
    if (candidates.length !== 1 || incomingCounts.get(next.key) !== 1) return undefined;
    matched.set(next.offer.id, candidates[0]);
    strongAnchor = true;
  }
  if (!sameId && !strongAnchor) return undefined;
  return { ...incoming.product, id: previous.product.id, offers: incoming.offers.map(next => ({
    ...next.offer, id: matched.get(next.offer.id)?.offer.id ?? next.offer.id, productId: previous.product.id,
  })) };
}

/**
 * Select one confirmed refresh. A title or canonical URL alone is insufficient
 * to migrate historical IDs whose original tracking URL was not persisted.
 */
export function selectProductRefresh(previous: Product, candidates: readonly Product[]): Product | undefined {
  // Detail refresh must honor the same exact-ID reservations and ambiguity
  // checks as persistence before narrowing the response to the saved product.
  return selectProductRefreshWithObservation(previous, candidates)?.product;
}

/** Rebind coverage only alongside the uniquely reconciled product and offers. */
export function selectProductRefreshWithObservation(previous: Product, candidates: readonly Product[], observations?: readonly ProductOfferObservation[]): {product: Product; offerObservation?: ProductOfferObservation} | undefined {
  const bound = bindProductOfferObservations(candidates, observations);
  if (!bound) return;
  const reconciled = reconcileProductBatchWithOrigins([previous], candidates);
  if ([...bound.keys()].some(original => !reconciled.some(match => match.incoming === original))) return;
  const matches = reconciled.filter(match => match.product.id === previous.id);
  if (matches.length !== 1) return;
  const {incoming, product} = matches[0];
  const observation = bound.get(incoming);
  return {product, ...(observation ? {offerObservation: {...observation, product}} : {})};
}

/** Capture before the request; guards later require these exact saved objects. */
export function captureProductInspection(existing: readonly Product[], requestedUrl: string): Product[] {
  const source = sanitizeUrl(requestedUrl);
  return source ? existing.filter(product => sanitizeUrl(product.sourceUrl) === source) : [];
}

type InspectionConfirmation = {
  status: 'ok' | 'blocked' | 'unsupported' | 'unavailable';
  products: readonly Product[];
  warnings: readonly string[];
};

/** Access/network failures say nothing about the saved identity. Parsed contradictory or missing data does. */
export function unconfirmedInspectionProducts(captured: readonly Product[], response: InspectionConfirmation): Product[] {
  const completed = response.status === 'ok' ||
    (response.status === 'unsupported' && response.warnings.includes('merchant-reported-snapshot'));
  if (!completed) return [];
  // Classify source identity before any storage fitting: ambiguous aliases and
  // rejected exact IDs must use the same whole-batch rules as persistence.
  const confirmedIds = new Set(reconcileProductBatch(captured, response.products).map(product => product.id));
  return captured.filter(product => !confirmedIds.has(product.id));
}

/**
 * Preserve saved IDs only for a unique match in both directions across the whole
 * batch. Persistence returns these accepted products for routing and choosers.
 */
export function reconcileProductBatch(existing: readonly Product[], incoming: readonly Product[]): Product[] {
  return reconcileProductBatchWithOrigins(existing, incoming).map(match => match.product);
}

/** The original input reference keeps transient coverage attached across aliases. */
export function reconcileProductBatchWithOrigins(existing: readonly Product[], incoming: readonly Product[]): {incoming: Product; product: Product}[] {
  const previous = existing.map(prepare);
  const next = incoming.map(prepare);
  const previousBySource = new Map<string, PreparedProduct[]>();
  for (const product of previous) {
    if (!product.source) continue;
    const group = previousBySource.get(product.source) ?? [];
    group.push(product);
    previousBySource.set(product.source, group);
  }
  const incomingIds = new Map<string, number>();
  for (const product of next) incomingIds.set(product.product.id, (incomingIds.get(product.product.id) ?? 0) + 1);
  const existingIds = new Set(existing.map(product => product.id));
  const reservedIds = new Set(next.filter(product => existingIds.has(product.product.id)).map(product => product.product.id));
  const matches = next.map(product => {
    const group = product.source ? previousBySource.get(product.source) ?? [] : [];
    // An explicit stored ID takes precedence without absorbing another saved
    // duplicate. Fallback matches cannot claim an ID already present in this batch.
    const candidates = existingIds.has(product.product.id)
      ? group.filter(prior => prior.product.id === product.product.id)
      : group.filter(prior => !reservedIds.has(prior.product.id));
    return candidates.map(prior => ({ prior, product: reconcile(prior, product) }))
      .filter((match): match is { prior: PreparedProduct; product: Product } => Boolean(match.product));
  });
  const claims = new Map<PreparedProduct, number>();
  for (const group of matches) for (const match of group) claims.set(match.prior, (claims.get(match.prior) ?? 0) + 1);
  return next.flatMap((product, index) => {
    if (incomingIds.get(product.product.id) !== 1) return [];
    const group = matches[index];
    if (group.length === 1 && claims.get(group[0].prior) === 1) return [{incoming: incoming[index], product: group[0].product}];
    // An unresolved ID collision must not overwrite the already saved item.
    return existingIds.has(product.product.id) ? [] : [{incoming: incoming[index], product: product.product}];
  });
}

export type ProductInspectionSnapshot = Readonly<Record<string, Product>>;

/** A successful response may update only the product generations it captured.
 * Check whole-batch reconciliation before comparing affected objects: an alias
 * must not become a new product merely because another response changed its anchor.
 * Selection/preferences changes retain product objects and remain valid.
 */
export function productInspectionIsCurrent(captured: ProductInspectionSnapshot, current: ProductInspectionSnapshot, incoming: readonly unknown[]): boolean {
  const projected = incoming.slice(0, 100).map(projectProduct).filter((product): product is Product => product !== null);
  const expected = reconcileProductBatch(Object.values(captured), projected);
  const targets = reconcileProductBatch(Object.values(current), projected);
  return expected.length === targets.length && targets.every((product, index) =>
    expected[index].id === product.id && captured[product.id] === current[product.id]);
}
