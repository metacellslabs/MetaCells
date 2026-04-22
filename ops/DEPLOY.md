# MetaCells App Server Deploy

This runbook describes the current Docker Compose production deploy for `apps/app`.

Scope:

- single server
- no reverse proxy
- public app port exposed directly
- SQLite for app state
- NATS JetStream for jobs and runtime events

## Files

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

Fill at least:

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
docker compose -f docker-compose.server.yml logs -f web
docker compose -f docker-compose.server.yml logs -f worker
docker compose -f docker-compose.server.yml logs -f nats
```

Or:

```bash
./ops/deploy.sh logs web
./ops/deploy.sh logs worker
./ops/deploy.sh logs nats
```

## Exposed Port

The stack exposes:

- `3400/tcp` from the `web` container

If the server firewall is enabled, allow it:

```bash
sudo ufw allow 3400/tcp
```

Then open:

```text
https://your-domain-or-ip:3400
```

If you are not terminating TLS elsewhere, use:

```text
http://your-domain-or-ip:3400
```

And make sure `ROOT_URL` and `METACELLS_PUBLIC_APP_URL` match the real public URL scheme and host.

## Runtime Layout

The current stack runs:

- `web`
  - Express app
  - websocket server
- `worker`
  - background jobs
  - channel polling
- `nats`
  - JetStream broker

Persistent Docker volumes:

- `metacells_app_data`
  - SQLite files under `/app/.data/sqlite`
  - artifacts under `/app/.data/artifacts`
- `metacells_nats_data`
  - JetStream storage under `/data`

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

## Common Problems

`web` starts but auth fails:

- `ROOT_URL` or `METACELLS_PUBLIC_APP_URL` does not match the real public origin
- Google OAuth callback settings do not match the deployed URL
- `METACELLS_AUTH_SECRET` differs between containers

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

- reverse proxy setup
- TLS termination
- Postgres migration
- multi-node clustering

The current deploy is a single-server operational model around SQLite plus JetStream.
