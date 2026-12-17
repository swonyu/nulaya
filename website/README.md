# Nulaya help and privacy pages

Run the preview and tests locally from the repository root using Node.js 24 or newer.

```sh
node website/build.mjs --preview
node --test website/*.test.mjs
```

The preview writes four Arabic and English pages to `website/dist` using the [draft notice](../docs/PRIVACY.md). It does not send files anywhere. The preview excludes contact links until an operator supplies reviewed details.

`site.config.example.json` lists the required fields for a release candidate. Keep your completed `site.config.json` and reviewed policy local. Live advertising also requires an authentic `public/app-ads.txt` from the publisher account. The renderer refuses malformed records. Generated output is separate from deployment.
