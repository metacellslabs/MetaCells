# MetaCells App Server Deploy

This runbook describes the current Docker Compose production deploy for `apps/app`.

Scope:

- single server
- Caddy reverse proxy in front of the app
- public HTTPS endpoint on the host
- Postgres for app state
- NATS JetStream for jobs and runtime events

## Files

- `Caddyfile.server`
- `Dockerfile`
- `docker-compose.server.yml`
- `docker-compose.sip.yml`
- `docker-compose.postgres.yml`
- `.env.server.example`
- `ops/sip/Dockerfile`
- `ops/sip/kamailio.cfg`
- `ops/sip/tls.cfg`

## Recommended Host

For about 50 concurrent users:

- `8 vCPU`
- `16 GB RAM`
- `100+ GB NVMe SSD`
- Ubuntu 24.04 LTS or Debian 12

Minimum starting point:

- `4 vCPU`
- `8 GB RAM`

## Required Software

Install:

- Docker Engine
- Docker Compose plugin
- Git

Example check:

```bash
docker --version
docker compose version
git --version
```

## Clone Repository

```bash
git clone <your-repo-url> metacells
cd metacells/apps/app
```

## Production Release Gate

Do not deploy production until the local release gate has passed, unless the
owner explicitly accepts a named failing check for that rollout.

Run from `apps/app` before touching the server:

```bash
npm install
npm run check
npm run build
npm run typecheck:cell-state
```

Also run the strongest focused checks for the changed surface:

- workbook runtime, formula engine, attachment, sync, or AI behavior:
  relevant `tests/*.test.mjs`, workbook specs, or DSL scripts
- auth, billing, provider, artifact, or deploy behavior:
  the matching auth, billing, provider, artifact, or deploy tests
- deploy topology or env changes:
  `docker compose ... config`, `ops/deploy.sh config`, and this runbook

If the deployment uses a local working tree instead of a committed release,
record that explicitly in the final rollout notes. Keep `.env`, `.data`,
`node_modules`, build output, local databases, and transient database files out of
sync operations.

## Deploying a verified image when server disk is constrained

Inspect `uname -m` on the server and the running image architecture before
building. The current host is `aarch64`, requiring `linux/arm64`; do not assume
`linux/amd64`. Build from a clean, verified main checkout, label the image with
the full source commit, and keep an immutable release tag. Preserve a hashed
`git archive` under `/opt/MetaCells/releases/<commit>/` for provenance. In this
mode the image supplies application code; retain server-specific compose/env.

Before replacing web/worker, stream a custom-format PostgreSQL dump to a private
local backup and validate its catalog with `pg_restore -l`. Keep the prior image
tagged for rollback. Load and inspect the new image on the server, including its
architecture and revision. Run a container smoke check before activating it.
Stop the old worker, tag the verified image as `metacells-app:server`, then use
`docker compose ... up -d --no-deps --no-build web worker`. Verify both image IDs,
startup, health, public auth config and a workbook. Before promotion, test
workbook loading locally with NODE_ENV=production and no V2 allowlist; development
defaults alone do not cover the production shadow rollout. On startup failure, restore
the rollback image tag and recreate only web/worker immediately. Never prune
named data volumes or the retained rollback image.

Production Runtime V2 defaults to `shadow`. Image deployment does not authorize
global workbook migration or switching all workbooks to V2-only execution.

## Prepare Environment

Create the server env file:

```bash
cp .env.server.example .env
```

Important:

- create and edit `.env` inside `apps/app`
- do not edit a repo-root `.env` and expect this deploy to use it
- `APP_DOMAIN` must be a bare hostname like `app.example.com`, without `https://`
- `APP_DOMAIN` must be the real public DNS hostname, not a local `/etc/hosts`
  alias such as `metacells.prod`

Fill at least:

- `APP_DOMAIN`
- `ROOT_URL`
- `METACELLS_PUBLIC_APP_URL`
- `METACELLS_AUTH_SECRET`
- `METACELLS_GOOGLE_CLIENT_ID`
- `METACELLS_GOOGLE_CLIENT_SECRET`

Enable server-side scheduled formula runs so `=RUN_AT` and `=RUN_ON` can enqueue
durable jobs from workbook and mobile formula execution:

- `METACELLS_ENABLE_SERVER_SCHEDULES=true`

If mobile push is enabled, also fill:

- `METACELLS_FIREBASE_*`
- `METACELLS_APNS_*`

If managed AI billing is enabled, fill:

- `BILLING_MANAGED_PROVIDER_IDS`
- `BILLING_ENFORCEMENT_ENABLED`
- `BILLING_USD_EUR_RATE`
- `BILLING_PLATFORM_MARKUP_RATE`
- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`

To make operator-paid AI providers available to users without asking every user
for a personal key, set server-managed provider keys:

- `METACELLS_AI_PROVIDER_OPENAI_API_KEY`
- `METACELLS_AI_PROVIDER_GEMINI_API_KEY`
- `METACELLS_AI_PROVIDER_DEEPSEEK_API_KEY`
- `METACELLS_AI_PROVIDER_NVIDIA_API_KEY`
- `METACELLS_AI_PROVIDER_LTX_VIDEO_API_KEY`

The generic pattern is `METACELLS_AI_PROVIDER_<PROVIDER_ID>_API_KEY`, where
`<PROVIDER_ID>` is uppercased and non-alphanumeric characters become `_`.
Optional overrides use the same prefix with `_MODEL`, `_BASE_URL`, or `_ENABLED`.
For example:

```bash
BILLING_MANAGED_PROVIDER_IDS=openai
METACELLS_AI_PROVIDER_OPENAI_API_KEY=sk-...
METACELLS_AI_PROVIDER_OPENAI_MODEL=gpt-4.1-mini
```

Server-managed key values stay server-side. The browser receives only a
configured flag, so users can select the provider in Capabilities without
seeing the secret. Add the provider id to `BILLING_MANAGED_PROVIDER_IDS` if
calls should debit prepaid credits.

Optional daily pricing observation:

- `BILLING_PRICE_REFRESH_ENABLED`
- `BILLING_PRICE_REFRESH_INTERVAL_MS`
- `BILLING_PUBLIC_RETURN_BASE_URL`

Optional managed provider balance monitoring:

- `BILLING_PROVIDER_BALANCE_CHECK_ENABLED`
- `BILLING_PROVIDER_BALANCE_CHECK_INTERVAL_MS`
- `BILLING_PROVIDER_BALANCE_MINIMUM_CENTS`
- `BILLING_PROVIDER_BALANCE_TOP_UP_CENTS`
- `BILLING_PROVIDER_BALANCE_TOP_UP_WEBHOOK_URL`
- `BILLING_PROVIDER_BALANCE_TOP_UP_WEBHOOK_SECRET`

The balance monitor checks providers listed in `BILLING_MANAGED_PROVIDER_IDS`.
DeepSeek uses its `/user/balance` endpoint. Other providers can expose a
normalized balance endpoint with `METACELLS_AI_PROVIDER_<PROVIDER_ID>_BALANCE_URL`
returning `balanceCents`, `availableCents`, `balance`, or `available`. When the
reported balance is below `BILLING_PROVIDER_BALANCE_MINIMUM_CENTS`, the runtime
posts a top-up request to the configured operator webhook. If no webhook is
configured, the low balance is forwarded as an admin event for manual follow-up.
Provider-specific webhook URLs can be set with
`METACELLS_AI_PROVIDER_<PROVIDER_ID>_TOP_UP_WEBHOOK_URL`.

Keep `BILLING_ENFORCEMENT_ENABLED=false` until Stripe Checkout and the `/api/billing/stripe/webhook` endpoint are configured and tested. `BILLING_MANAGED_PROVIDER_IDS` must contain provider ids paid by MetaCells; user-owned BYO provider ids are observed but not debited by default.

The Stripe webhook endpoint should receive:

- `checkout.session.completed`
- `checkout.session.expired`
- `setup_intent.succeeded`
- `payment_intent.succeeded`
- `payment_intent.payment_failed`

The setup/payment intent events are required for user auto top-up. Users enable
auto top-up from `/settings?tab=billing`, set the threshold and top-up amount,
then save a payment method through Stripe Checkout. The default threshold is
5 EUR.

If this deployment should be visible from `apps/admin` staging/prod environment views, also set:

- `METACELLS_ENVIRONMENT_ID`
- `METACELLS_ADMIN_DATA_TOKEN`

`METACELLS_ADMIN_DATA_TOKEN` protects `GET /api/admin/data`, which returns admin-facing users and finance aggregates. The local admin process must use the same token through `METACELLS_ADMIN_APP_STAGING_TOKEN` or `METACELLS_ADMIN_APP_PROD_TOKEN`.

Operator-facing billing/Stripe setting definitions live in `registry/settings.json` and can be viewed from `apps/admin` on the Settings screen. Local admin overrides are written to `apps/admin/.data/settings-overrides.json`; production deployments should still provide the same values through the runtime environment.
For local development, `apps/app` reads `apps/admin/.data/settings-overrides.json`
at server and worker startup when a matching env var is missing, so managed AI
provider keys can also be entered from `/admin`. Real env vars still take
precedence. This local bridge is disabled by default when `NODE_ENV=production`
unless `METACELLS_LOAD_ADMIN_SETTINGS_OVERRIDES=true` is set.

To disable specific channel connectors in production without changing the active
extension profile, set:

```env
METACELLS_DISABLED_CHANNEL_CONNECTORS=google-places,cards,wise-cards,revolut-cards
```

Connector ids listed here are removed from both the channel connector registry
and the server handler registry after `web` and `worker` restart.

Artifact storage defaults to the app data volume:

- `METACELLS_ARTIFACT_STORAGE_DRIVER=local-file`

To store binary artifacts in cloud object storage and enable presigned browser-to-cloud uploads, set one of:

- `METACELLS_ARTIFACT_STORAGE_DRIVER=s3`
- `METACELLS_ARTIFACT_STORAGE_DRIVER=gcs`
- `METACELLS_ARTIFACT_STORAGE_DRIVER=azure-blob`

For S3, set:

- `METACELLS_ARTIFACT_S3_BUCKET`
- `METACELLS_ARTIFACT_S3_REGION`
- `METACELLS_ARTIFACT_S3_PREFIX`
- `AWS_ACCESS_KEY_ID`
- `AWS_SECRET_ACCESS_KEY`

For GCS, set:

- `METACELLS_ARTIFACT_GCS_BUCKET`
- `METACELLS_ARTIFACT_GCS_CLIENT_EMAIL`
- `METACELLS_ARTIFACT_GCS_PRIVATE_KEY`
- `METACELLS_ARTIFACT_GCS_PREFIX`

For Azure Blob, set:

- `METACELLS_ARTIFACT_AZURE_ACCOUNT_NAME`
- `METACELLS_ARTIFACT_AZURE_ACCOUNT_KEY`
- `METACELLS_ARTIFACT_AZURE_CONTAINER`
- `METACELLS_ARTIFACT_AZURE_PREFIX`

Keep cloud permissions scoped to the configured bucket/container and prefix. See `apps/app/docs/artifact-storage-cloud.md` for the full contract.

Important:

- In containers, prefer raw env secrets over host file paths.
- Prefer `METACELLS_APNS_PRIVATE_KEY` over `METACELLS_APNS_PRIVATE_KEY_PATH`.
- Prefer `METACELLS_FIREBASE_PRIVATE_KEY` over `METACELLS_FIREBASE_SERVICE_ACCOUNT_PATH` unless you explicitly mount secret files.

Generate `METACELLS_AUTH_SECRET`:

```bash
openssl rand -hex 32
```

## First Start

Build and start:

```bash
docker compose -f docker-compose.server.yml up -d --build
```

Or use the helper script:

```bash
./ops/deploy.sh stack-up
```

`ops/deploy.sh` validates required `.env` values before it runs Compose.

Check status:

```bash
docker compose -f docker-compose.server.yml ps
```

Or:

```bash
./ops/deploy.sh ps
```

Follow logs:

```bash
docker compose -f docker-compose.server.yml logs -f caddy
docker compose -f docker-compose.server.yml logs -f fallback
docker compose -f docker-compose.server.yml logs -f search
docker compose -f docker-compose.server.yml logs -f web
docker compose -f docker-compose.server.yml logs -f worker
docker compose -f docker-compose.server.yml logs -f nats
```

Or:

```bash
./ops/deploy.sh logs caddy
./ops/deploy.sh logs fallback
./ops/deploy.sh logs search
./ops/deploy.sh logs web
./ops/deploy.sh logs worker
./ops/deploy.sh logs nats
```

## Cloudflare

Recommended DNS records:

- `app.example.com`
  - `A` record to the Hetzner server IP
  - `Proxied`
- `sip.example.com`, when the Zadarma/OpenAI SIP bridge is enabled
  - `A` record to the same server IP
  - `DNS only`, not proxied. Cloudflare HTTP proxy does not proxy SIP.

Recommended SSL/TLS mode:

- `Full (strict)`

Recommended origin app settings:

- `ROOT_URL=https://app.example.com`
- `METACELLS_PUBLIC_APP_URL=https://app.example.com`

## SIP Proxy

The optional SIP proxy is a separate Kamailio compose stack used while routing
Zadarma SIP traffic to OpenAI Realtime SIP and observing call setup. It is
deliberately separate from `docker-compose.server.yml` so app/web/worker deploys
do not restart the SIP listener.

Start or update it from the server deploy directory:

```bash
docker compose -f docker-compose.sip.yml up -d --build
```

Verify the listener:

```bash
docker ps --filter name=metacells-sip-proxy --format "{{.Names}} {{.Status}}"
ss -lntu | grep -E ':5060'
docker logs --tail 100 metacells-sip-proxy
```

The current proxy listens on UDP/TCP `5060`, allows localhost, the host IP, and
Zadarma source ranges, accepts `OPTIONS` and `REGISTER`, and relays `INVITE` to
the configured OpenAI SIP project over TLS. It is intended as a focused bridge
and diagnostic surface, not as a general-purpose public PBX.

DNS requirements for `sip.metacells.dev`:

- create only an `A` record to the production server IP
- set it to `DNS only`
- do not proxy it through Cloudflare
- do not leave a Cloudflare-proxied `AAAA` record for the same name

For Zadarma external-line testing, configure:

- server host: `sip.metacells.dev`
- port: `5060`
- connection type: server, where Zadarma connects to MetaCells
- login/password: any non-secret placeholder unless SIP auth is added later
- SIP domain: empty or `sip.metacells.dev`

For Zadarma PBX extension forwarding tests, use one of:

```text
metacells@sip.metacells.dev:5060
sip.metacells.dev:5060
```

Do not point extension forwarding directly at
`sip.api.openai.com` when testing the MetaCells SIP proxy path; that bypasses
Kamailio and removes proxy observability.

Production treats Zadarma as a system-level voice provider, not as a
user-configured Settings channel. Keep these server env values set on the
production app stack:

```text
METACELLS_SYSTEM_VOICE_PROVIDER=zadarma
METACELLS_VOICE_SIP_DESTINATION_URI=sip:metacells@sip.metacells.dev:5060
ZADARMA_FROM_NUMBER=<verified caller id in E.164 format>
ZADARMA_CALLBACK_FROM=100
ZADARMA_SIP_ID=997105
METACELLS_ZADARMA_CALLBACK_PREDICTED=1
```

Telnyx can also run as the system-level `=call(...)` provider. It uses Telnyx
Call Control to create an OpenAI SIP leg first, then creates and bridges the
PSTN leg to the target phone number:

```text
METACELLS_SYSTEM_VOICE_PROVIDER=telnyx
METACELLS_VOICE_CALLS_ENABLED=1
METACELLS_VOICE_SIP_DESTINATION_URI=sip:proj_...@sip.api.openai.com;transport=tls
TELNYX_API_KEY=<secret>
TELNYX_CONNECTION_ID=<Call Control App connection_id>
TELNYX_FROM_NUMBER=+358942721719
TELNYX_SMS_FROM_NUMBER=+358942721719
TELNYX_PUBLIC_KEY=<Mission Control webhook public key>
OPENAI_API_KEY=<secret>
OPENAI_WEBHOOK_SECRET=<secret>
```

The Settings UI intentionally hides the `voice` connector; production `=call(...)`
is inert unless `METACELLS_VOICE_CALLS_ENABLED=1` is set, then resolves the
system provider from env.

Production verification sequence:

```bash
getent ahostsv4 sip.metacells.dev
docker ps --filter name=metacells-sip-proxy --format "{{.Names}} {{.Status}}"
ss -lntu | grep -E ':5060'
docker logs --since 10m metacells-sip-proxy | grep -E 'metacells-sip|INVITE|REGISTER|rejected|relay'
docker compose -f docker-compose.server.yml logs --since=10m web worker | grep -E 'voice.call|openai|zadarma|telnyx|realtime.call|webhook|SIP'
```

Interpretation:

- `REGISTER` in Kamailio logs confirms Zadarma can reach the SIP proxy.
- `INVITE` is required for an actual call attempt to reach the proxy.
- `metacells-sip relaying INVITE to OpenAI` is the first proxy-side evidence
  that the call was handed to OpenAI.
- no `INVITE` after a successful `=call(...)` result means the remaining issue
  is Zadarma PBX/callback routing, not Caddy, Postgres, or the OpenAI HTTP
  webhook.

Observed 2026-04-30 state:

- production app runs with `METACELLS_DB_BACKEND=postgres`
- `ZADARMA_SIP_ID=997105`
- `ZADARMA_CALLBACK_FROM=100` was the latest routing attempt
- Zadarma PBX registered to the SIP proxy from `185.45.152.184`
- one `INVITE` from `172.110.223.159` reached the proxy and that source is
  temporarily allowlisted in `ops/sip/kamailio.cfg`
- later `=call(...)` runs returned Zadarma API `success` but produced only
  `REGISTER`, not `INVITE`; continue from Zadarma PBX routing/extension `100`
  setup in the next session

For the current production app deployment:

- public app origin: `https://app.metacells.dev`
- use root@178.104.211.23 for server access and deploys
- backend/origin host: `app.metacells.dev` (under CloudFlare proxy)
- server deploy path: `/opt/MetaCells` (this directory is the `apps/app`
  application root, not the workspace root)
- server Git remote should use SSH (`git@github.com:metacellslabs/MetaCells.git`)
  for unattended pulls; HTTPS remotes can fail in non-interactive SSH sessions.
- SSH transport may use the operator host alias `metacells.prod`, but
  production env values such as `APP_DOMAIN`, `ROOT_URL`, and
  `METACELLS_PUBLIC_APP_URL` must stay on the public `app.metacells.dev`
  origin
- Google OAuth callback:
  `https://app.metacells.dev/api/auth/google/callback`

Recommended browser origin:

- use `https://app.example.com` for the web app

Use the same origin for UI, API, and websocket traffic.

Do not add Cloudflare cache rules for:

- `/api*`
- `/ws`
- `/artifacts*`
- `/channel-events*`

### Cloudflare Pages frontend

If the browser frontend is deployed separately on Cloudflare Pages, keep the
Node runtime as the API/WebSocket origin and set:

Pages build environment:

- `VITE_METACELLS_API_ORIGIN=https://api.example.com`

Backend environment:

- `ROOT_URL=https://api.example.com`
- `METACELLS_PUBLIC_APP_URL=https://api.example.com`
- `METACELLS_CORS_ALLOWED_ORIGINS=https://app.example.com`
- `METACELLS_AUTH_ALLOWED_RETURN_ORIGINS=https://app.example.com`

Google OAuth callback remains on the API origin:

```text
https://api.example.com/api/auth/google/callback
```

The app auth return target is the Pages origin:

```text
https://app.example.com/auth/callback
```

Do not cache the API origin routes listed above. WebSocket traffic still uses
`wss://api.example.com/ws`.

## Exposed Ports

The stack exposes:

- `80/tcp` on the host for ACME HTTP challenge and redirect traffic
- `443/tcp` on the host for HTTPS
- internal `web:3400` only inside Docker

If the server firewall is enabled, allow it:

```bash
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
```

Then open:

```text
https://app.example.com
```

Make sure `ROOT_URL` and `METACELLS_PUBLIC_APP_URL` match the real public URL scheme and host.

## Runtime Layout

The current stack runs:

- `caddy`
  - TLS termination
  - reverse proxy for the public app hostname
  - automatic failover to the static fallback service when `web` is unavailable
- `fallback`
  - static emergency page served when the main app container is down
- `search`
  - local E5 embedding service used by vector formulas
  - downloads the configured model on first boot if the cache volume is empty
- `web`
  - Express app
  - websocket server
- `worker`
  - background jobs
  - channel polling
- `nats`
  - JetStream broker

Failover behavior:

- `caddy` sends traffic to `web` first
- if `web` fails health checks or cannot be reached, traffic is routed to `fallback`
- the fallback service returns a static `503 Service Unavailable` page until `web` becomes healthy again

Persistent Docker volumes:

- `caddy_data`
  - ACME account and issued certificates
- `caddy_config`
  - Caddy runtime state
- `metacells_app_data`
  - artifacts under `/app/.data/artifacts`
- `metacells_nats_data`
  - JetStream storage under `/data`
- `metacells_search_model_cache`
  - cached Hugging Face model snapshots for the `search` service
- `metacells_postgres_data`
  - Postgres data when `docker-compose.postgres.yml` is used

The default server env example already points `METACELLS_SEARCH_API_URL` at
`http://search:8000`, so the bundled `web` and `worker` containers talk to the
internal Docker service without extra host-level port exposure.

On the first deploy, `search` may take a while to become healthy because it
checks the local cache and downloads the model if it is missing. The cache is
stored in the dedicated Docker volume so later restarts do not have to download
the model again.

## Postgres Server

Production `docker-compose.server.yml` includes the bundled Postgres service and
passes the Postgres backend env to `web` and `worker`. The Postgres service uses
`shm_size: 512m`; keep this above Docker's default `64m` so larger JSONB
workbook/admin queries do not fail with `No space left on device` while resizing
Postgres shared-memory segments.

Set these values in `.env` first:

```env
METACELLS_DB_BACKEND=postgres
DATABASE_URL=postgresql://metacells:<password>@postgres:5432/metacells
POSTGRES_DB=metacells
POSTGRES_USER=metacells
POSTGRES_PASSWORD=<password>
METACELLS_JOBS_BACKEND=jetstream
METACELLS_EVENTS_BACKEND=jetstream
METACELLS_NATS_URL=nats://nats:4222
```

This creates a Postgres document store and initializes the app tables at startup.

Optional system-level job policy overrides can be set in `.env` when production
needs different retry/timeout behavior without changing database settings or
code. Precedence is:

```text
METACELLS_JOBS_<JOB_TYPE>_* > METACELLS_<GROUP>_JOBS_* > METACELLS_JOBS_* > app settings/code defaults
```

Job type dots become underscores. For example, `ai.generate_video` can use:

```env
METACELLS_JOBS_AI_GENERATE_VIDEO_TIMEOUT_MS=900000
METACELLS_JOBS_AI_GENERATE_VIDEO_CONCURRENCY=1
```

Available suffixes are `MAX_ATTEMPTS`, `RETRY_DELAY_MS`,
`MAX_RETRY_DELAY_MS`, `BACKOFF_MULTIPLIER`, `TIMEOUT_MS`,
`LEASE_TIMEOUT_MS`, `HEARTBEAT_INTERVAL_MS`, and `CONCURRENCY`. Group examples
include `METACELLS_AI_JOBS_RETRY_DELAY_MS` and global defaults such as
`METACELLS_JOBS_MAX_ATTEMPTS`.

Start the full production stack with the helper:

```bash
./ops/deploy.sh stack-up
```

After a successful deploy and verification, clean up old Docker artifacts so
rebuilds do not keep consuming disk:

```bash
docker system df
docker container prune -f
docker image prune -f
docker builder prune -f --filter until=168h
docker system df
```

This cleanup is intentionally limited to stopped containers, dangling images,
and build cache older than seven days. Do not run `docker volume prune`,
`docker system prune --volumes`, or any cleanup that can delete named volumes
such as Postgres, NATS, Caddy, search model cache, or app artifact volumes.
Do not add `--remove-orphans` automatically; `metacells-sip-proxy` and other
intentionally separate sidecars may look like Compose orphans.

For a managed external Postgres database, keep the same app env variables but
replace the bundled `postgres` service/dependency with the provider connection
before deploying.

## Postgres Verification

Minimum verification:

- app starts with `METACELLS_DB_BACKEND=postgres`
- Postgres contains `documents_state` and `documents_runtime`
- Postgres shared memory is sized correctly:
  `docker exec metacells-postgres-1 df -h /dev/shm` should show `512M`, not
  Docker's default `64M`
- `/api/auth/config` returns `200`
- Google sign-in works
- a representative workbook opens
- a formula recompute completes
- artifact or attachment access works if existing data includes artifacts
- the worker can complete at least one durable job

## Health Checks

Current compose healthcheck uses:

```text
GET /api/auth/config
```

The `web` service is also labeled for `autoheal`, and the stack includes an `autoheal` container.
If `web` becomes `unhealthy`, `autoheal` restarts it automatically.

Manual check:

```bash
curl -i http://127.0.0.1:3400/api/auth/config
```

Public ingress check:

```bash
curl -I https://app.example.com
curl -I https://app.example.com/api/auth/config
```

## Updating

From `apps/app`:

```bash
git pull
./ops/deploy.sh up
```

This is the default production update path. The `web` and `worker` services share
the `metacells-app:server` image. The helper builds that app image directly with
`docker build`, then recreates only `web` and `worker` with `--no-deps
--no-build`, so Compose does not rebuild or recreate `search`.

Use `stack-up` only when you intentionally want Compose to rebuild every local
image and reconcile the full stack, including `search`:

```bash
git pull
./ops/deploy.sh stack-up
```

If the running production web container has `METACELLS_DB_BACKEND=postgres`
and `DATABASE_URL` set, include the Postgres override and keep the Compose
project name stable:

```bash
docker compose -p metacells \
  -f docker-compose.server.yml \
  -f docker-compose.postgres.yml \
  build web
docker compose -p metacells \
  -f docker-compose.server.yml \
  -f docker-compose.postgres.yml \
  up -d --no-deps --no-build web worker
```

If the running web container does not have those Postgres env vars, fix `.env`
before recreating the stack.

Do not add the Postgres override only because a `metacells-postgres-1`
container exists; it may be an orphan from an earlier run.

If you want to rebuild from scratch:

```bash
docker compose -f docker-compose.server.yml build --no-cache
docker compose -f docker-compose.server.yml up -d
```

Rebuild `search` only when `services/search`, `services/search/Dockerfile`, or
the search runtime dependencies change:

```bash
docker compose -f docker-compose.server.yml build search
docker compose -f docker-compose.server.yml up -d --no-build search web worker
```

## Restarting

Restart all:

```bash
docker compose -f docker-compose.server.yml restart
```

Or:

```bash
./ops/deploy.sh restart
```

Restart one service:

```bash
docker compose -f docker-compose.server.yml restart caddy
docker compose -f docker-compose.server.yml restart web
docker compose -f docker-compose.server.yml restart worker
docker compose -f docker-compose.server.yml restart nats
```

## Backups

Back up the app data volume:

```bash
docker run --rm \
  -v app_metacells_app_data:/source \
  -v "$PWD":/backup \
  alpine \
  tar czf /backup/metacells-app-data.tgz -C /source .
```

Back up JetStream data:

```bash
docker run --rm \
  -v app_metacells_nats_data:/source \
  -v "$PWD":/backup \
  alpine \
  tar czf /backup/metacells-nats-data.tgz -C /source .
```

For consistent backups, stop the stack first:

```bash
docker compose -f docker-compose.server.yml stop
```

Then back it up and start it again:

```bash
docker compose -f docker-compose.server.yml start
```

## Restore

Stop the stack:

```bash
docker compose -f docker-compose.server.yml down
```

Restore app volume:

```bash
docker run --rm \
  -v app_metacells_app_data:/target \
  -v "$PWD":/backup \
  alpine \
  sh -lc "cd /target && tar xzf /backup/metacells-app-data.tgz"
```

Restore JetStream volume:

```bash
docker run --rm \
  -v app_metacells_nats_data:/target \
  -v "$PWD":/backup \
  alpine \
  sh -lc "cd /target && tar xzf /backup/metacells-nats-data.tgz"
```

Start again:

```bash
docker compose -f docker-compose.server.yml up -d
```

## Troubleshooting

See container status:

```bash
docker compose -f docker-compose.server.yml ps
```

See recent logs:

```bash
docker compose -f docker-compose.server.yml logs --tail=200 caddy
docker compose -f docker-compose.server.yml logs --tail=200 web
docker compose -f docker-compose.server.yml logs --tail=200 worker
docker compose -f docker-compose.server.yml logs --tail=200 nats
```

`nats` now has a Compose healthcheck against:

```text
http://127.0.0.1:8222/healthz
```

Important:

- Docker marks containers as `healthy` / `unhealthy`
- Docker Compose alone does not restart a container just because it is `unhealthy`
- this stack uses the `autoheal` sidecar to restart the `web` container when its healthcheck fails

Inspect env inside the web container:

```bash
docker compose -f docker-compose.server.yml exec web env | sort
```

Check NATS health endpoint from inside the stack:

```bash
docker compose -f docker-compose.server.yml exec web \
  curl -s http://nats:8222/healthz
```

Check artifacts directory:

```bash
docker compose -f docker-compose.server.yml exec web \
  ls -la /app/.data/artifacts
```

Check Caddy from the host:

```bash
curl -I http://127.0.0.1
curl -I https://127.0.0.1 -k
```

## Common Problems

`web` starts but auth fails:

- `ROOT_URL` or `METACELLS_PUBLIC_APP_URL` does not match the real public origin
- Google OAuth callback settings do not match the deployed URL
- `METACELLS_AUTH_SECRET` differs between containers

HTTPS does not come up:

- `APP_DOMAIN` does not resolve to the server
- `80` or `443` is blocked by firewall
- Cloudflare SSL mode is wrong
- Cloudflare DNS records are not proxied or point to the wrong IP

`worker` runs but jobs do not move:

- `METACELLS_JOBS_BACKEND` is not `jetstream`
- `METACELLS_NATS_URL` is wrong
- `nats` container is unhealthy

App boots but realtime updates do not propagate:

- `METACELLS_EVENTS_BACKEND` is not `jetstream`
- `web` and `worker` are not pointing to the same NATS instance

Push notifications fail:

- APNs/Firebase secrets are missing
- you used host file paths in `.env` without mounting those files into the container

## Not In Scope

This runbook does not cover:

- multi-node clustering

The current deploy is a single-server operational model around Caddy, Postgres,
and JetStream.
