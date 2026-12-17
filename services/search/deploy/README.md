# Stable HTTPS search deployment

This is a prepared deployment bundle for an operator-owned Linux server, a stable public DNS hostname, Docker Engine and Docker Compose. It uses no paid API or community SearXNG instance. It does not create an account, provision a server, register DNS, purchase a domain or start a service automatically.

## Network and identity design

| Connection | Exposure and identity |
| --- | --- |
| Public client → Caddy | Host TCP ports 80/443 only; HTTP redirects to HTTPS. Caddy must be the direct public first hop. |
| Caddy → API | Internal Docker `proxy` network, subnet `172.30.240.0/29`. Caddy is `.2`; API is `.3`. |
| Trusted identity | API explicitly trusts only `172.30.240.2`; Caddy sets `X-Dithar-Client-IP` from `{http.request.remote.host}`. |
| API → SearXNG | Separate `search` bridge with outbound access; neither service publishes a host port. Caddy is absent from this network. |
| Public source notice | `/source`, with upstream source/archive/licence and the non-secret SearXNG configuration. |

The API never interprets `Forwarded`, `X-Forwarded-For`, `X-Real-IP` or CDN headers. A trusted peer without exactly one valid dedicated header receives HTTP 400. An untrusted peer cannot claim a different address using that header. Host/Docker administrators remain trusted; do not grant untrusted containers membership of the proxy network or mount the Docker socket into these services.

Do not put Cloudflare's proxy mode, a Quick Tunnel, another load balancer or a source-NAT ingress in front of this configuration. Those would collapse socket identity to that upstream's address. Use DNS-only records for a direct server connection. A future multi-proxy design needs its own verified trust boundary and tests; do not set `private_ranges`, a CIDR, `*` or arbitrary forwarded headers as a shortcut. Docker Desktop can also change source addressing, so production identity checks must run on the intended Linux host.

The API allows 30 requests per client address per minute, with 2,000 active windows, four concurrent searches and two inspections. Its limit table does not evict active penalties. Shared NAT clients share a quota. This is a small-service limit, not account identity or complete distributed-denial-of-service protection.

If `172.30.240.0/29` overlaps an existing host/VPN route, choose a free private subnet and review **all three** linked values: network subnet, Caddy/API static addresses and the API trusted address. Update the Caddy upstream too, then rerun the proxy/deployment tests and Compose validation.

## Prepare local files

Run from the repository root using Node 24 or later. Use an owned hostname and a monitored email address. A DuckDNS hostname may be used if the operator owns that subdomain and points it at the server; the bundle does not need a DuckDNS API token.

```sh
node services/search/deploy/prepare-production.ts \
  --hostname search.your-domain.sa \
  --acme-email operator@your-domain.sa \
  --out-dir "$PWD/.local/production"
```

The directory must not already exist. This generates:

- An owner-only `.env` with a new cryptographic SearXNG secret, pinned image references and the public-file path. The command prints paths and source revision, never the secret.
- A separate `public/source/` directory containing a bilingual notice, upstream source links, licence copy, non-secret settings and image/source manifest.

The source notice links to the unmodified SearXNG source and the applicable license.

Native clients do not need CORS. If an authorized browser app also uses the API, pass `--cors-origins https://app.your-domain.sa` (comma-separated exact HTTPS origins for several). CORS is not authentication.

## Validate and start on the chosen host

These commands use the generated file; do not replace the pinned image values with ambient environment overrides. Confirm the intended Docker context before running them. Build/start commands act only when the operator executes them.

```sh
docker context show
docker compose --env-file .local/production/.env \
  -f services/search/deploy/compose.production.yaml config --quiet

docker compose --env-file .local/production/.env \
  -f services/search/deploy/compose.production.yaml pull caddy searxng

node services/search/deploy/verify-production.ts .local/production/.env

docker compose --env-file .local/production/.env \
  -f services/search/deploy/compose.production.yaml build api

# Run before the Caddy service starts; this validation container uses its IP.
docker compose --env-file .local/production/.env \
  -f services/search/deploy/compose.production.yaml run --rm --no-deps \
  --entrypoint caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

docker compose --env-file .local/production/.env \
  -f services/search/deploy/compose.production.yaml up -d

docker compose --env-file .local/production/.env \
  -f services/search/deploy/compose.production.yaml ps
```

`verify-production.ts` validates the prepared files, the rendered Compose network/trust boundary, and the locally available SearXNG image's exact source/license labels. It never prints the rendered Compose document, which contains a secret. It never pulls, builds or starts containers. Missing Docker is a reported incomplete validation with exit code 2, not a pass.

The server's A record must point to its public IPv4 address. Publish an AAAA record only if IPv6 reaches the same ingress. Allow incoming TCP 80/443 through the host and provider firewalls; keep API port 8787 and SearXNG port 8080 unpublished. Preserve the Caddy data/config volumes for ACME state and renewals. `admin off` disables Caddy's management endpoint. Container logs have bounded rotation; review actual error/log retention before publishing privacy claims.

The SearXNG container runs as its official UID/GID 977, with a read-only root filesystem, writable cache volume and bounded temporary directory. Verify new-volume ownership and health on the selected image/host. If initialization fails, fix ownership for this deployment's cache volume; do not respond by granting broad host permissions or disabling API network safeguards.

## Deployment acceptance checks

1. Verify valid public HTTPS on the exact hostname and read `/health` and `/source`. Confirm image/source identity and certificate renewal storage.
2. Run a real Arabic and English query. Preserve `ok`, `partial`, `unavailable` and provider failure evidence. Datacenter egress may encounter different upstream restrictions than local QA; no CAPTCHA or access-control bypass is permitted.
3. Run a bounded real merchant inspection, verify robots/DNS/redirect safeguards and confirm source prices, observation time and unknown costs.
4. Verify header spoofing on this deployed ingress with harmless `/health` calls: fabricated identity/forwarding headers must not create new quotas. Test from two genuinely different source networks and observe independent quotas. Shared NAT networks are expected to share one.
5. Confirm only 80/443 are exposed; no public SearXNG endpoint, Docker socket or Caddy admin endpoint. Verify container restarts and bounded log retention.
6. Publish real privacy/support/operator information, set the native build's exact HTTPS API origin, and validate real devices against that origin.

Do not declare the service deployed from configuration validation or a temporary tunnel alone. Preserve the actual commands, image digests, source revision, architecture and success/failure receipts.

## Hosting and maintenance

Choose an operator-controlled host and verify the network, storage, capacity and costs before deploying.

Review image updates deliberately. Refresh the lock and platform/source receipts together, keep source notices accurate, and rerun validation. If SearXNG vendor code is modified later, publish the corresponding covered source and changes at an accessible location before deploying it; pointing to an unchanged upstream tree would no longer describe that deployment. Keep the licence and attribution notices intact. Updating Caddy or Node does not authorize changing repository visibility.

## Primary references

- [Caddy header replacement and forwarded-header handling](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)
- [Caddy socket-peer placeholder](https://caddyserver.com/docs/caddyfile/concepts)
- [Caddy automatic HTTPS prerequisites](https://caddyserver.com/docs/automatic-https)
- [Docker Compose networks and internal isolation](https://docs.docker.com/reference/compose-file/networks/)
- [Official SearXNG container installation](https://docs.searxng.org/admin/installation-docker.html)
- [SearXNG source at the pinned revision](https://github.com/searxng/searxng/tree/cf3c20177b661d37c1b20562944861c962e8261a)
- [SearXNG licence at the pinned revision](https://github.com/searxng/searxng/blob/cf3c20177b661d37c1b20562944861c962e8261a/LICENSE)
