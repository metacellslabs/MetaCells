---
sidebar_position: 5
---

# App Docs Maintenance

Every meaningful change under `apps/app` should leave the documentation as useful as the code.

## When To Update Docs

Update app docs when a change affects:

- user-facing pages, workflow behavior, settings, channels, formulas, approvals, media, publishing, billing, or auth
- local setup, run commands, build commands, desktop packaging, deployment, migrations, or tests
- API contracts, formula syntax, runtime events, workbook patch semantics, storage, jobs, schedules, or channel behavior
- security, privacy, secret handling, package moderation, or export behavior
- troubleshooting steps, known limitations, postmortems, or architecture invariants

## Where To Put Updates

Use [App Documentation Structure](./documentation-structure.md) as the source of truth for routing new information.

- User-facing workflow behavior: `docs/app-user-guide.md`
- In-app help index: `docs/app-help-reference.md`
- In-app help sections, formula quick reference, and mention syntax: `docs/app-help-reference/`
- Code ownership and subsystem inventory: `docs/miscellaneous/codebase-map.md`
- Local commands and operations: `docs/miscellaneous/runtime-operations.md`
- Mobile behavior: `docs/app-mobile-app.md`
- Solutions and role automation blueprints: `docs/solutions/`
- Architecture decisions and invariants: `docs/architecture/` or the relevant RFC in `docs/`
- Error investigations: `docs/postmortems/`
- Durable project memory: `docs/memory/`

When creating a new section or page, start from the closest file in `docs/templates/` and remove headings that do not apply.

## Screenshots And Formula Examples

When documentation describes visible UI, include a current screenshot where it helps users recognize the screen or state. Capture screenshots with Puppeteer against a local app or docs server using sanitized workbooks, placeholder accounts, and non-secret test data.

When documentation describes formula behavior, include one or more copyable formula examples. Prefer small examples that show inputs, expected outputs, and any required channel/provider setup by name only. Do not include real tokens, private prompts, user workbook content, or provider payloads.

Good screenshot targets:

- new or changed pages, panels, dialogs, sidebars, toolbar states, menus, run monitors, media views, marketplace flows, settings tabs, and error states
- formula UX such as autocomplete, result rendering, attachment previews, approval prompts, and run status displays
- before/after states only when the contrast materially helps a user understand the change

Skip screenshots for backend-only, test-only, internal refactor, or config-only changes unless the user-facing result is hard to explain without an image.

## Frontend UI Text Rule

All new React UI text under `imports/ui/app` and `imports/ui/help` must go through `imports/ui/i18n/index.js`.

- Add English copy to `imports/ui/i18n/en.js`; do not hardcode visible text in JSX, component props, placeholders, titles, `aria-label`, dialog copy, notification copy, or page subtitles.
- Use short semantic keys grouped by product area or purpose, for example `action.close`, `nav.settings`, `label.status`, `billing.overviewSubtitle`, `workflow.noMatches`, or `publish.privateNamed`.
- Reuse an existing key when the exact same user-facing text already exists. Do not create duplicate values under component-specific keys.
- Avoid generated keys such as `app.components.WorkbookDialog.001`, numeric suffixes, and long component-path prefixes.
- If text includes injected values, store the catalog value as a function and call it with `t(key, params)`.
- Runtime status copy is separate: use the runtime status helpers documented in `docs/architecture/2026-05-29-cell-status-registry.md` instead of local UI i18n keys for persisted cell/job lifecycle status.

## Secret Hygiene Rule

Never copy real secrets or private runtime data into docs. This includes:

- values from `.env`, `.env.local`, `.env.server.example` when the value is private, or any untracked credential file
- API keys, OAuth client secrets, refresh/access tokens, webhook signing secrets, passwords, private keys, certificates, `.p8`, `.pem`, `.p12`, `.jks`, database URLs with credentials, or bearer tokens
- private workbook content, local database rows, raw provider payloads, user files, and generated artifacts that could contain user data
- screenshots that show credentials, real user data, local private files, raw provider payloads, or private workbook content

Use placeholder names such as `<provider-api-key>`, `<oauth-client-secret>`, or `<database-url>` when examples need a value shape.

## Closeout Checklist

Before ending a code-changing session:

- Check whether the change affects users or operators.
- Route the update through `docs/miscellaneous/documentation-structure.md`.
- Update the smallest relevant doc file using a `docs/templates/` template when new content is needed.
- Add Puppeteer screenshots for UI docs and copyable formula examples for formula docs where they materially improve the documentation.
- Run `npm run docs:build` from `apps/app` when documentation structure or root `../../docs-site` Docusaurus config changed.
- Run the repo secret scanner or a focused grep when docs mention env, auth, credentials, providers, webhooks, tokens, or billing.
- Mention any docs intentionally left unchanged in the final response.
