# 2026-05-27 SELECT Helper Formula Discovery

## Summary
Production deploy briefly served the fallback page because `web` and `worker` crashed on startup after a shared SELECT attachment helper was added under `imports/engine/formulas`. Moving the helper outside the formula auto-discovery directory fixed startup while preserving the SELECT attachment behavior.

## Trigger
The production `/app` Docker stack was rebuilt with the local working tree after `npm run check` exposed SELECT attachment-source guard violations.

## Impact
The public app returned the Caddy fallback `503` while `web` and `worker` restarted. Postgres, NATS, search, fallback, Caddy, and the SIP proxy stayed running, and named volumes were not touched.

## Root Cause
`imports/startup/server/validate-formulas.js` treats files in `imports/engine/formulas` as formula modules unless they are registered or explicitly ignored. The new helper file `imports/engine/formulas/attachment-source.js` was a utility, not a formula, so startup failed with `Formula file attachment-source.js exists on disk but was not registered by auto-discovery`.

## Fix
Moved the helper to `imports/engine/attachment-source.js`, updated SELECT imports, kept attachment source parsing/construction centralized, and updated the guard allowlists to point at the non-formula helper.

## Verification
Ran `node --test tests/select-formula-runtime.test.mjs`, `node --check` on the changed helper and SELECT modules, `npm run check`, `npm run typecheck:cell-state`, and `npm run build` until the accepted Windows VM packaging gate. Rebuilt production with `docker compose -f docker-compose.server.yml up -d --build`, verified `web`, `worker`, `search`, `postgres`, `nats`, and `caddy` are running, verified Postgres `/dev/shm` is `512M`, verified container-local and public `/api/auth/config` return `200`, verified `https://app.metacells.dev` returns `200`, and verified the running container has `imports/engine/attachment-source.js` without the old formulas helper.

## Follow-Ups
Avoid adding non-formula helper modules under `imports/engine/formulas` unless both formula discovery paths intentionally ignore them.

## Search Terms
SELECT, attachment-source, formula auto-discovery, validateDiscoveredFormulasOnServer, imports/engine/formulas, __ATTACHMENT__, production deploy, fallback 503
