# Nulaya · نولايا

قارني العبايات حسب المقاس والسعر والتوصيل واحفظي اختياراتك على جهازك. تعرض نولايا مصدر كل معلومة ووقت التحقق منها وتبيّن ما لم يتوفر من تفاصيل.

[في هذا المثال](packages/core/README.md#when-delivery-changes-the-result) يعرض متجران العباية السوداء نفسها بمقاس ٥٤. سعرها في المتجر الأول ١٩٠ ريالًا وتكلفة التوصيل ٥٠ ريالًا، وفي الثاني ٢١٠ ريالات مع توصيل مجاني. إذا لم يذكر المتجر الأول تكلفة التوصيل، تبقى مجهولة إلا إذا بلغ سعر العباية شاملًا الضريبة الحد الأدنى الذي حدده المتجر للتوصيل المجاني إلى مدينتك.

Nulaya helps shoppers compare abayas across independent stores in Saudi Arabia. You can save pieces, keep garment measurements on your device and see which offers include delivery and tax. A missing delivery charge stays unknown unless the item price including VAT meets the store's [documented free delivery threshold](packages/core/core.test.ts#L121-L133) for your destination. Search results link back to their sources.

The app supports Arabic and English, right-to-left layouts and light and dark themes. This repository contains development source. It includes no signed builds, live service configuration or production catalog.

## Compare two offers

With Node.js 24 or newer and npm, run the core tests from the repository root. No package install or mobile build is needed.

```sh
npm run test:core
```

In the [comparison tests](packages/core/core.test.ts#L209-L239), an abaya at SAR 210 with free delivery beats the same variant at SAR 190 plus SAR 50 delivery. If one of two stores leaves delivery unknown, [`compareOffers`](packages/core/index.ts#L462-L503) returns no winner.

[Change the delivery charge and follow the result to the Compare screen](packages/core/README.md#when-delivery-changes-the-result). The example uses two fictional stores and a fixed clock.

## Run locally

Use Node.js 24 or newer, npm and Python 3. From the repository root, install the mobile dependencies and start the development preview.

```sh
cd apps/mobile
npm ci
npm run web
```

The public project uses the example application ID `org.example.nulaya`. Choose your own identifier before signing a native build.

The preview starts without a backend. To enable the local API, set `EXPO_PUBLIC_API_URL=http://127.0.0.1:8787` in `apps/mobile/.env.local` and restart the preview. In another terminal at the repository root, start the service with the exact origin printed by the preview server.

```sh
CORS_ORIGINS=http://localhost:8081 node services/search/src/server.ts
```

The service can report that search is unconfigured. Follow the [search service guide](services/search/README.md) to connect a provider you operate. On a physical phone, loopback points to the phone itself. Use a reachable HTTPS origin. Do not put credentials in public environment variables.

To show help and privacy links in Settings, set `EXPO_PUBLIC_SUPPORT_URL` to the HTTPS origin of your own [support site](website/README.md). Advertising stays off by default. The configuration requires separate review before live ads can run.

## Project layout

- [Mobile app](apps/mobile) contains the Expo Router screens and local storage.
- [Comparison core](packages/core) handles currency, variant matching, delivery and freshness.
- [Search service](services/search) supports provider selection, rate limits and inspection of public product pages.
- [Worker](hosting/cloudflare-workers) provides an optional edge runtime. The supplied configuration disables remote features.
- [Support site](website) renders Arabic and English help and privacy pages locally.

Dithar is the earlier project name. Existing package names, storage identifiers and build variables retain it for compatibility. Choose your own application identifiers before distributing a build.

## Verification

After installing mobile dependencies, run these checks from the repository root.

```sh
npm test
npm run typecheck
node --test website/*.test.mjs
cd apps/mobile
npm run lint
```

The tests use synthetic catalog responses and example search results. Product codes and URL formats exercise merchant-specific parsing. Test records are never loaded as real shopping data. Node integration tests may open local loopback sockets. The native snapshot test uses a temporary Git repository.

Native builds require the corresponding Xcode or Android toolchain. Use `npm run build:ios` or `npm run build:android` in `apps/mobile`. The separate `scripts/native-build.sh` helper expects a clean Git checkout and a machine-specific `.local/native-toolchain/env.sh`. Its plan mode lists the expected tool paths. No signing material is included.

## Assets and notices

The mobile icons and editorial illustrations were created for Nulaya. They are separate from merchant listings. The [currency symbol attribution](apps/mobile/assets/saudi-riyal-provenance.json) describes the Saudi riyal sign and its display font. The [Expo notice](apps/mobile/LICENSE), [Noto Sans Arabic license](website/assets/NotoSansArabic-OFL.txt) and [SearXNG license](services/search/deploy/AGPL-3.0.txt) cover their respective components.
