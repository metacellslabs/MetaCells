# MetaCells App Server Deploy

This runbook describes the current Docker Compose production deploy for `apps/app`.

Scope:

- single server
- Caddy reverse proxy in front of the app
- public HTTPS endpoint on the host
- SQLite for app state
- NATS JetStream for jobs and runtime events

## Files

- `Caddyfile.server`
- `Dockerfile`
- `docker-compose.server.yml`
- `.env.server.example`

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

## Prepare Environment

Create the server env file:

```bash
cp .env.server.example .env
```

Important:

- create and edit `.env` inside `apps/app`
- do not edit a repo-root `.env` and expect this deploy to use it
- `APP_DOMAIN` must be a bare hostname like `app.example.com`, without `https://`

Fill at least:

- `APP_DOMAIN`
- `ROOT_URL`
- `METACELLS_PUBLIC_APP_URL`
- `METACELLS_AUTH_SECRET`
- `METACELLS_GOOGLE_CLIENT_ID`
- `METACELLS_GOOGLE_CLIENT_SECRET`

If mobile push is enabled, also fill:

- `METACELLS_FIREBASE_*`
- `METACELLS_APNS_*`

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
./ops/deploy.sh up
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

Recommended SSL/TLS mode:

- `Full (strict)`

Recommended origin app settings:

- `ROOT_URL=https://app.example.com`
- `METACELLS_PUBLIC_APP_URL=https://app.example.com`

Recommended browser origin:

- use `https://app.example.com` for the web app

Use the same origin for UI, API, and websocket traffic.

Do not add Cloudflare cache rules for:

- `/api*`
- `/ws`
- `/artifacts*`
- `/channel-events*`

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
  - SQLite files under `/app/.data/sqlite`
  - artifacts under `/app/.data/artifacts`
- `metacells_nats_data`
  - JetStream storage under `/data`
- `metacells_search_model_cache`
  - cached Hugging Face model snapshots for the `search` service

The default server env example already points `METACELLS_SEARCH_API_URL` at
`http://search:8000`, so the bundled `web` and `worker` containers talk to the
internal Docker service without extra host-level port exposure.

On the first deploy, `search` may take a while to become healthy because it
checks the local cache and downloads the model if it is missing. The cache is
stored in the dedicated Docker volume so later restarts do not have to download
the model again.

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
docker compose -f docker-compose.server.yml up -d --build
```

Or:

```bash
git pull
./ops/deploy.sh up
```

If you want to rebuild from scratch:

```bash
docker compose -f docker-compose.server.yml build --no-cache
docker compose -f docker-compose.server.yml up -d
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

Check sqlite files exist:

```bash
docker compose -f docker-compose.server.yml exec web \
  ls -la /app/.data/sqlite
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

- Postgres migration
- multi-node clustering

The current deploy is a single-server operational model around Caddy, SQLite, and JetStream.
