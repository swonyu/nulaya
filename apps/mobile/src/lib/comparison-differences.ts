import {
  calculateTotal, garmentLengthDifferenceCm, isHalalas, listedGarmentLength, priceValidity,
  sourceFreshness, type Language, type Offer,
} from '../../../../packages/core/index.ts';

export type ComparisonFactName = 'total' | 'itemPrice' | 'shipping' | 'returns' | 'length';
export type IdenticalComparisonFacts = Record<ComparisonFactName, boolean>;
type ListedLength = NonNullable<ReturnType<typeof listedGarmentLength>>;

function allKnownEqual<T>(values: readonly (T | null)[], equal: (left: T, right: T) => boolean): boolean {
  if (values.length < 2 || values.length > 4 || values.some(value => value === null)) return false;
  // Cross-unit arithmetic equality need not be transitive with strict original-unit evidence.
  // Every pair must agree, so the result cannot depend on comparison order.
  for (let left = 0; left < values.length; left++) {
    for (let right = left + 1; right < values.length; right++) {
      if (!equal(values[left] as T, values[right] as T)) return false;
    }
  }
  return true;
}
const exact = <T>(left: T, right: T): boolean => left === right;
const sameLength = (left: ListedLength, right: ListedLength): boolean =>
  left.unit === right.unit ? left.value === right.value
    : garmentLengthDifferenceCm(left.centimeters, right.centimeters) === 0;

/** Only public facts from the actual chosen offers. Unknowns never establish equality.
 * No selection, ordering, state write, conversion request or personal measurement belongs here.
 */
export function identicalComparisonFacts(
  offers: readonly (Offer | undefined)[],
  options: { language: Language; destination: string; now: number },
): IdenticalComparisonFacts {
  const rows = offers.map(offer => {
    if (!offer) return null;
    const confirmed = offer.sourceConfirmation !== 'unconfirmed' &&
      ['merchant-page', 'merchant-feed', 'snapshot'].includes(offer.verification);
    const current = confirmed && sourceFreshness(offer.observedAt, options.now) === 'fresh' &&
      priceValidity(offer.price.validUntil, options.now) === 'valid';
    const total = calculateTotal(offer, { destination: options.destination, now: options.now });
    const currency = offer.price.currency;
    const amount = offer.price.amountHalalas;
    const policy = offer.returnPolicy?.text[options.language];
    return {
      // Compare original merchant units, never rounded or reference-FX display strings.
      itemPrice: current && /^[A-Z]{3}$/.test(currency) && isHalalas(amount)
        ? currency + ':' + String(amount) : null,
      total: confirmed && total.status === 'complete' ? total.totalHalalas : null,
      shipping: current && !total.issues.some(issue =>
        ['invalid-shipping', 'invalid-free-threshold', 'shipping-destination-unconfirmed', 'unsupported-currency'].includes(issue))
        ? total.shippingHalalas : null,
      returns: confirmed && typeof policy === 'string' && policy.trim() ? policy : null,
      // A numeric shop size is not length. Original units remain intact.
      length: confirmed ? listedGarmentLength(offer.variant) : null,
    };
  });
  return {
    total: allKnownEqual(rows.map(row => row?.total ?? null), exact),
    itemPrice: allKnownEqual(rows.map(row => row?.itemPrice ?? null), exact),
    shipping: allKnownEqual(rows.map(row => row?.shipping ?? null), exact),
    returns: allKnownEqual(rows.map(row => row?.returns ?? null), exact),
    length: allKnownEqual(rows.map(row => row?.length ?? null), sameLength),
  };
}
