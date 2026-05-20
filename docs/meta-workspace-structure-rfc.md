# MetaCells Workspace Structure RFC

## Goal

Create a clearer workspace layout for MetaCells so that product code, shared project knowledge, secrets, terminology, marketing, business planning, media, support services, and generated/local artifacts have obvious homes.

This RFC is intentionally a migration guide before any bulk file moves. The current workspace contains multiple standalone git repositories, local credentials, generated media, large AI/video toolchains, and active app changes. Reorganization should happen in small batches with path updates and verification after each batch.

## Current State

The workspace root `/Users/zentelechia/projects/MetaCells` is a container, not one single git repository. Several child folders are their own repositories.

Current high-level ownership:

- `apps/app` - primary MetaCells runtime: workbook UI/runtime, formula engine, app auth, jobs, files, artifacts, channels, desktop packaging.
- `apps/mobile` - mobile app, store metadata, mobile build and TestFlight tooling.
- `apps/hub` - marketplace product.
- `apps/admin` - local-first control plane for registry inventory, commands, audit/events, settings, users, finance, and quality views.
- `apps/website` - marketing website and website-specific public media.
- `apps/services/*` - support services such as search, TTS, shortener, and image generation.
- `docs` - repo-level product and operational documents.
- `plans` and `plan` - planning documents; `plans` is the preferred broad planning home.
- `quality` - release policy, test coverage policy, quality catalog, and runbooks.
- `codex` - repo-local agent memory, session context, skills, and working instructions.
- `registry` - machine-readable admin inventory for apps, commands, settings, media, plans, credentials, prompts, quality, and business terms.
- `credentials` - sensitive local keys and private credential material.
- `media` - shared public media, generated social media work, reusable media scripts.
- `Marketing`, `Promotion`, `Promotion_files`, `Insta` - marketing and social content currently split across several folders.
- `EnZu` - large local AI/audio/video toolchain and experiments.
- `worktrees`, `tmp`, `.data`, `dist`, `.desktop-*`, root `*.db` files - local worktrees, scratch data, generated outputs, caches, or runtime state.

## Target Structure

```text
MetaCells/
  apps/
    app/
    mobile/
    hub/
    admin/
    website/

  services/
    search/
    tts/
    shortener/
    image-generator/

  docs/
    README.md
    terminology/
    product/
    architecture/
    runbooks/
    security/
    decisions/

  business/
    plans/
    pricing/
    sponsorship/
    partnerships/
    legal/

  marketing/
    content/
    campaigns/
    social/
    competitors/
    launch/
    website-copy/

  media/
    shared/
    generated/
    social/
    scripts/

  registry/
    apps.json
    business.json
    commands.json
    credentials.json
    media.json
    plans.json
    prompts.json
    quality.json
    settings.json
    skills.json

  credentials/
    README.md
    desktop-updater/
    apple/
    google/
    android/

  quality/
    policies/
    catalog/
    runbooks/
    reports/

  codex/
    session-context/
    project-memory/
    skills/

  labs/
    voice-video-toolchain/
    experiments/

  worktrees/
  tmp/
  .data/
```

## Ownership Rules

### Products

Keep product applications under `apps/`.

- `apps/app` remains the default source of truth for workbook runtime, formula engine, app auth, jobs, files, artifacts, channels, and desktop packaging.
- `apps/mobile` owns mobile shell, mobile assets that are used by the app, store metadata, and native build tooling.
- `apps/hub` owns marketplace backend/frontend code and Hub-local assets.
- `apps/admin` owns the local control plane UI/server.
- `apps/website` owns the website runtime and website-local public files.

### Support Services

Move standalone services toward root-level `services/` when safe.

Recommended mapping:

- `apps/services/search` -> `services/search`
- `apps/services/tts_service` -> `services/tts`
- `apps/services/shortener` -> `services/shortener`
- `apps/services/image_generator` -> `services/image-generator`

Do this only after checking each service's git status, deployment references, registry entries, README files, and any app imports or compose paths.

### Shared Project Content

Use root `docs/` for project-wide human-readable knowledge:

- terminology and glossary
- product concepts
- architecture overview
- operating runbooks
- security policy and secrets handling
- durable decisions that are not Codex-only memory

Keep app-specific implementation docs in the owning app, for example `apps/app/docs`.

### Terminology

Use two layers:

- `registry/business.json` remains the machine-readable glossary for admin/control-plane use.
- `docs/terminology/glossary.md` should become the readable source for humans, with the same core terms.

The first glossary should include at least:

- Workbook
- Worksheet
- Cell
- Formula
- Channel
- Provider
- Skill
- Solution
- Artifact
- Job
- Extension
- Hub
- Runtime
- Control plane

### Secrets

Keep real secret material only in `credentials/` or local `.env` files.

Rules:

- Do not copy private keys, tokens, passwords, `.p8`, `.jks`, `.pem`, `.p12`, or client secret JSON files into docs, media, app code, or marketing folders.
- Keep `.env.example` and `.env.server.example` files near the app/service that reads them.
- Add human-readable credential inventories to `registry/credentials.json`, but do not put secret values there.
- Add `credentials/README.md` with ownership, rotation, and "never commit" rules before reorganizing credential files.

### Business

Use root `business/` for material that is neither product code nor marketing content:

- business plans
- pricing
- sponsorship
- partnerships
- finance assumptions
- legal/compliance notes

Candidate moves:

- `apps/app/docs/sponsorship.md` -> `business/sponsorship/`
- `apps/app/docs/RFC_builder_preview_monetization.md` -> `business/pricing/` or `business/plans/`

Move only after deciding whether those docs are product-local or company-level.

### Marketing And Promotion

Use root `marketing/` for strategy, campaign planning, generated copy, competitor notes, and launch calendars.

Candidate mapping:

- `Marketing/Metacells Content Factory.md` -> `marketing/content/content-factory.md`
- `Promotion/` -> `marketing/campaigns/`
- `Promotion.html` and `Promotion_files/` -> `marketing/campaigns/promotion-page/`
- `Insta/` -> `marketing/social/instagram/`
- `apps/app/docs/instagram-tiktok-launch-week-plan.md` -> `marketing/launch/` or `marketing/social/`
- `apps/app/docs/instagram-tiktok-week1-generated-content.md` -> `marketing/social/`

Keep rendered or large reusable public assets in `media/`, not `marketing/`, unless they are source copy/docs.

### Media

Keep `media/` as the public media and generated asset catalog.

- `media/shared` is the cross-product browsing/reuse catalog.
- `media/social/work` is for generated Instagram/TikTok/Reels working outputs.
- `media/scripts` owns reusable media scripts.
- App-local media folders remain working targets when an app imports or serves the asset.

When adding a new public media collection, update:

- `media/README.md`
- `media/scripts/sync-public-media.mjs`
- `registry/media.json`

### Labs And Vendor Toolchains

Move large local AI/audio/video tooling under `labs/` when safe.

Candidate mapping:

- `EnZu/` -> `labs/voice-video-toolchain/`

This folder is very large and contains nested repositories and virtual environments. It should not be moved until scripts, approved commands, and any skills that reference absolute paths are updated.

### Runtime Artifacts

Treat these as generated or local-only:

- `worktrees/`
- `tmp/`
- `.data/`
- root `*.db`, `*.db-shm`, `*.db-wal`
- app `dist/`, `.desktop-runtime/`, `.desktop-cache/`, `.desktop-tools/`
- service `.venv/`, `node_modules/`, `__pycache__/`

They should not become canonical documentation or product source.

## Migration Plan

### Phase 1: Document The Target

- Add this RFC.
- Add or update a root project structure document when root-level edits are safe.
- Add `docs/terminology/glossary.md`.
- Add `credentials/README.md`.
- Do not move files yet.

### Phase 2: Marketing And Business Docs

- Move marketing docs and launch content into `marketing/`.
- Move broad business/monetization/sponsorship docs into `business/`.
- Leave app-local product implementation docs in `apps/app/docs`.
- Update links from open docs and registry plan/media records.

### Phase 3: Plan Folder Cleanup

- Stop adding new material to `plan/`.
- Move remaining `plan/*` files into matching `plans/*` topic folders.
- Keep `plans/PLAN_TEMPLATE.md` as the canonical planning template.
- Update `codex/session-context` references if any paths change.

### Phase 4: Services Split

- For each `apps/services/*` service:
  - check whether it is its own git repository
  - check `git status`
  - update `registry/apps.json`
  - update README/runbooks/compose references
  - move one service at a time
  - run that service's tests or smoke check

### Phase 5: Labs Cleanup

- Inventory `EnZu` scripts, virtual environments, nested git repositories, and skills that reference it.
- Move only if path updates are straightforward.
- Keep generated caches and environments out of durable docs.

### Phase 6: Registry And Admin Alignment

- Update `registry/apps.json`, `registry/business.json`, `registry/media.json`, `registry/plans.json`, and `registry/credentials.json`.
- Verify `apps/admin` still loads registry data.
- Add redirects or compatibility wrappers only where scripts depend on old paths.

## Immediate Candidate Moves

These are low-risk candidates after a clean status check:

```text
Marketing/Metacells Content Factory.md
  -> marketing/content/content-factory.md

apps/app/docs/instagram-tiktok-launch-week-plan.md
  -> marketing/launch/instagram-tiktok-launch-week-plan.md

apps/app/docs/instagram-tiktok-week1-generated-content.md
  -> marketing/social/instagram-tiktok-week1-generated-content.md

Promotion.html
  -> marketing/campaigns/promotion-page/index.html

Promotion_files/
  -> marketing/campaigns/promotion-page/files/
```

Higher-risk candidates:

```text
apps/services/search
  -> services/search

apps/services/tts_service
  -> services/tts

apps/services/shortener
  -> services/shortener

apps/services/image_generator
  -> services/image-generator

EnZu
  -> labs/voice-video-toolchain
```

## Verification Checklist

Before each migration batch:

- Check git status in every affected child repository.
- Check for path references with `rg`.
- Update registry entries in the same batch.
- Update README/runbook references in the same batch.
- Run relevant tests or smoke checks.
- Avoid mixing structure moves with unrelated code changes.

After each migration batch:

- Run app/admin registry smoke checks if registry files changed.
- Run affected app/service tests.
- Confirm no secret values were copied into tracked docs.
- Record durable path decisions in `codex/project-memory` if the move changes future workflow.

## Non-Goals

- Do not merge all child repositories into one git repository as part of this cleanup.
- Do not move credentials into app folders.
- Do not move generated large media into product source folders.
- Do not physically split formulas/channels out of `apps/app` in this structure pass; extension packaging has its own architecture path.
- Do not relocate `apps/app` internals unless the app runtime architecture itself changes.
