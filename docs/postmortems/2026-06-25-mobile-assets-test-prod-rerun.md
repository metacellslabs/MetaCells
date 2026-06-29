# 2026-06-25 Mobile Assets Test Production Rerun

## Summary
The latest production `ASSETS_TEST` mobile run failed immediately with `asPlainObject is not defined`, and a fresh rerun initially completed server-side while the mobile status endpoint still showed `Generating attachment...`. The fix restores the missing sheet helper and lets mobile status hydrate completed run-scoped image and website jobs into materialized outputs.

## Trigger
A production `POST /api/mobile/automations/run` created run `75333a538bfb92a204e67b15` for `ASSETS_TEST` with input `Humanoid dog`. The first `eval-output-source` step failed before queuing media jobs.

## Impact
Mobile users saw the automation fail or remain in a waiting attachment state instead of receiving the scenario text, generated image, and generated website outputs.

## Root Cause
`imports/api/sheets/index.js` used `asPlainObject(source.snapshot)` in portable virtual-formula evaluation without defining that helper in the module. After that was fixed, completed self-contained runs still projected pending attachment placeholders because `server.js` enriched mobile outputs only from source-workbook `ai.generate_image` jobs. Fresh self-contained runs store producer jobs under `sheetDocumentId = virtual-formula-run:<runId>`, and website outputs are completed `ai.request_chat` jobs whose materialized filename can differ from the pending placeholder name.

## Fix
Added a local `asPlainObject` helper to `imports/api/sheets/index.js`. Updated mobile output enrichment in `server.js` to recover pending generated attachment cells from completed jobs scoped either to the source workbook or `virtual-formula-run:<runId>`, and to include completed website/chat jobs as well as image jobs.

## Verification
- `node --check imports/api/sheets/index.js`
- `node --check server.js`
- `node --test tests/reference-runtime-formula-benchmarks.test.mjs`
- `npm run check`
- `npm run typecheck:cell-state`
- `npm run build` reached successful Vite/macOS desktop packaging and failed only at the known missing Windows VM packaging gate.
- Production `COMPOSE_PROJECT_NAME=metacells ./ops/deploy.sh up` rebuilt/recreated `web` and `worker`; `search` was not rebuilt.
- Restarted only `caddy` after the known fallback state, then verified public `https://app.metacells.dev` and `/api/auth/config` return HTTP 200.
- Created production run `a812bd121ab56b8e6c43e559`; it completed with output projection cells `sheet-1:I2`, `sheet-1:H3`, and `sheet-1:H4`.
- Verified `GET /api/mobile/automations/runs/a812bd121ab56b8e6c43e559` returns `status: completed`, two result files, and three result outputs.

## Follow-Ups
Run the same `ASSETS_TEST` flow from the actual mobile app UI to confirm the native screen renders the completed text, image, and website sections from `resultOutputs`.

Later mobile run `131e528b7bc5d56453f0cddd` completed with a website output whose HTML referenced `WEBSITE_ASSET/robot-dog-forest.jpg` even though the website job had no `websiteContextArtifacts`. The public app served that path as an app fallback HTML page instead of an image, so the website preview showed a broken image link. The WEBSITE HTML normalizer now rewrites generated `WEBSITE_ASSET/<filename>` paths when matching context artifacts exist and strips unresolved generated asset links when no artifact can safely back them.

## Search Terms
ASSETS_TEST, mobile automation, asPlainObject is not defined, virtual-formula-run sheetDocumentId, pending attachment, ai.request_chat website, completed media job enrichment, resultOutputs, WEBSITE_ASSET, broken image link
