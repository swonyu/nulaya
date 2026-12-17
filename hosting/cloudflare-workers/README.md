# Optional edge runtime

This directory contains the Worker entry point, request policies, the Durable Object and the source modules it imports. The public source notices retain the separate SearXNG license and the catalog capability profile.

`wrangler.workers-only.json` has no account ID, public development route or scheduled job. The example origin is reserved for tests. Merchant inspection, popularity refresh and external search remain disabled. The initial feed contains no products. Test data lives separately under `test/fixtures`.

Before enabling a service, review the origin, exact allowed clients, traffic limits, data retention, provider permissions and required secrets. Keep any deployment-specific configuration outside version control. The local Node service described in the [main guide](../../README.md) runs independently of this Worker.
