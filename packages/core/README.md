# Nulaya comparison core

This dependency-free TypeScript module is shared by the mobile application and search service. It does not contact merchants, retain customer data, or perform background polling.

## Data contracts

- Money is represented as integer halalas. `null` means unknown. Unknown shipping, VAT treatment, unsupported currency, invalid amounts and unresolved delivery destinations cannot become a complete checkout total.
- `calculateTotal(offer, { destination: city, now })` checks the delivery destination and current freshness/expiry. A documented `shipping.destination: 'SA'` applies throughout Saudi Arabia. A Riyadh-only quote does not apply to Jeddah. `Other` is not a specific destination; only nationwide Saudi scope satisfies it. Omitting `now` requests arithmetic for a historical observation; purchase UI must supply its current clock.
- `offerEligibility`, comparison, total-price ranking, total-budget filters and price watches require fresh, available, non-demo evidence and a complete destination-applicable total. The default freshness window is 24 hours. Device time is injectable for tests.
- Explicit offer expiry is independent of observation freshness. A date-only `price.validUntil` is interpreted as valid through that calendar day in Saudi time (UTC+03:00); a complete timestamp preserves its specified timezone.
- Exact matching requires agreeing source identifiers and non-conflicting variants. A GTIN check digit validates the number's syntax, not the authenticity or ownership of the product. Merchant-declared identifiers remain merchant-reported evidence.
- A lowest-store claim requires at least two eligible matching offers from different merchant domains. Similar products, another size/color, old snapshots, unknown stock and demo fixtures cannot win that comparison. Ties are retained.
- Product reviews and store reputation remain separate. Review scores are never pooled across potentially overlapping sources. The chosen product rating retains its source and observation date. Demo ratings are excluded.
- Price watches retain the selected product, offer, merchant, source URL, identity, variant, destination and total-price target. Changed identities, missing identity evidence, old data and incomplete totals cannot trigger them. This is a foreground evaluator, not a background notification service.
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

The app's pure persistence boundary lives in `apps/mobile/src/lib/persistence.ts`. It bounds browsing cache and serialized UTF-8 bytes, preserves saved/compared/watched items, retains unsupported originals instead of overwriting them with an empty state, and serializes deletion with an epoch barrier.
