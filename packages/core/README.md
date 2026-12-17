# Nulaya comparison core

This dependency-free TypeScript module is shared by the mobile application and search service. It does not contact merchants, retain customer data, or perform background polling.

## When delivery changes the result

Both stores list the same black abaya in size 54. Store A charges SAR 190 plus SAR 50 for delivery. Store B charges SAR 210 delivered. Both prices include VAT. What happens if Store A stops showing the delivery charge?

Run this from the [repository root](../../README.md#compare-two-offers) with Node.js 24 or newer. The two fictional offers use the [same clock as the tests](core.test.ts#L14-L46). The loop changes just one field, in halalas.

Each store has its own product card in this example. The app [saves one selected offer per product ID](../../apps/mobile/src/lib/persistence.ts#L101-L127), so the [Compare screen](../../apps/mobile/src/app/%28tabs%29/compare.tsx#L69-L83) reads two different IDs. The [matching rule](index.ts#L394-L399) still identifies the same item by brand, manufacturer code, color and size.

```sh
node <<'JS'
import { compareOffers } from './packages/core/index.ts'

function offer(id, price, delivery) {
  const websiteUrl = 'https://store-' + id + '.example.com/'
  return {
    id, productId: 'classic-crepe-' + id, url: websiteUrl + 'abaya',
    merchant: { id, websiteUrl, name: { en: 'Store ' + id, ar: 'متجر ' + id } },
    identity: { brand: 'Sample', mpn: 'AB-101' },
    variant: { color: 'black', size: '54' },
    price: { amountHalalas: price, currency: 'SAR', vat: 'included' },
    shipping: { amountHalalas: delivery, destination: 'SA' },
    observedAt: '2026-11-17T08:00:00Z', availability: 'in-stock',
    verification: 'merchant-page'
  }
}

const options = { now: Date.parse('2026-11-17T09:00:00Z'), destination: 'Riyadh' }
for (const delivery of [5000, null, 0, 2000]) {
  const result = compareOffers([offer('a', 19000, delivery), offer('b', 21000, 0)], options)
  console.log(delivery, result.bestOfferIds.join(',') || 'none')
}
JS
```

```text
5000 b
null none
0 a
2000 a,b
```

Store A lists no free delivery threshold in this example. With `null`, [`calculateTotal`](index.ts#L204-L244) records `unknown-shipping` for A. Look at `row.total.issues` for the cause and `row.issues` for the comparison decision, `incomplete-total`. Only B qualifies. [`compareOffers`](index.ts#L492-L503) needs two eligible stores before it names a winner.

Set the charge to `0` only when delivery is free. A now costs SAR 190. At `2000`, both totals reach SAR 210. Reading only `bestOfferId` would hide the tie. The [Compare screen](../../apps/mobile/src/app/%28tabs%29/compare.tsx#L182-L191) uses `bestOfferKeys` so both offers get the [lowest price label](../../apps/mobile/src/app/%28tabs%29/compare.tsx#L250-L258).

If all four cases return `none`, check the [variant match](index.ts#L376-L410), [delivery destination](index.ts#L290-L300) and [observation time](index.ts#L260-L271). Replacing the fixed clock with today's date can make both offers stale. Run `npm run test:core` from the root to check the [missing charge and tie cases](core.test.ts#L226-L244).

## Data contracts

- Money is represented as integer halalas. `null` means unknown. Unknown shipping, VAT treatment, unsupported currency, invalid amounts and unresolved delivery destinations cannot become a complete checkout total.
- `calculateTotal(offer, { destination: city, now })` checks the destination, freshness and expiry. A documented `shipping.destination: 'SA'` applies throughout Saudi Arabia. A Riyadh-only quote does not apply to Jeddah. Only nationwide Saudi delivery covers `Other`. Omit `now` for historical arithmetic. Supply the current time when showing a checkout total.
- `offerEligibility`, comparison, total-price ranking, total-budget filters and price watches require fresh, available, non-demo evidence and a complete destination-applicable total. The default freshness window is 24 hours. Device time is injectable for tests.
- Offer expiry and observation freshness are independent. A date-only `price.validUntil` covers the full calendar day in Saudi time (UTC+03:00). A complete timestamp keeps its specified time zone.
- Exact matching requires agreeing source identifiers and non-conflicting variants. A valid GTIN check digit confirms the number's syntax. The merchant still supplies the identifier, and the check cannot establish product authenticity or ownership.
- A lowest-store claim requires at least two eligible matching offers from different merchant domains. Similar products, another size/color, old snapshots, unknown stock and demo fixtures cannot win that comparison. Ties are retained.
- Product reviews and store reputation remain separate. Review scores are never pooled across potentially overlapping sources. The chosen product rating retains its source and observation date. Demo ratings are excluded.
- Price watches retain the selected product, offer, merchant, source URL, identity, variant, destination and total-price target. Changed identities, missing identity evidence, old data and incomplete totals cannot trigger them. The evaluator runs in the foreground.
- `validateProduct`, `validateOffer` and `projectProduct` form the untrusted-data boundary. Projection copies only recognized fields. Reserved object keys and malformed nested values are rejected before rendering or persistence.
- `sanitizeUrl` provides client-side HTTPS URL hygiene. Servers must additionally check DNS results, every redirect and their allowed fetch policy. It is not an SSRF defense on its own.

## Public interfaces used by the app

```ts
calculateTotal(offer, { destination: 'Riyadh', now });
compareOffers(offers, { reference: selected, destination: 'Riyadh', now });
filterProducts(products, { query: 'عباية كتان', destination: 'Riyadh', maxTotalHalalas: 30000 }, now);
sortProducts(products, 'total-asc', now, 'Riyadh');
evaluatePriceAlert(watch, refreshedOffer, now);
projectProduct(untrustedPayload);
```

The app's [persistence code](../../apps/mobile/src/lib/persistence.ts) limits the browsing cache and serialized UTF-8 size. It preserves saved, compared and watched items, keeps unsupported originals and uses an epoch counter to coordinate deletion with pending writes.
