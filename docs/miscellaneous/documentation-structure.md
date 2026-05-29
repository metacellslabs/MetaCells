---
sidebar_position: 7
---

# App Documentation Structure

This file is the routing map for documentation under `apps/app`. Use it during session closeout whenever files were changed, added, or deleted.

## Canonical Docs

| Information type | Primary location | Template |
| --- | --- | --- |
| Learning path, app concepts, working techniques, concrete examples | `docs/learn/` | `docs/templates/user-workflow.md` |
| Advanced formula composition, named refs, ranges, vector retrieval, generated files, review gates, schedules, formula safety | `docs/learn/advanced-formulas.md` and `docs/learn/example-advanced-formula-workflow.md` | `docs/templates/formula-reference.md` plus `docs/templates/user-workflow.md` for examples |
| AI Assistant behavior, workbook chat patterns, assistant examples | `docs/learn/ai-assistant.md` and `docs/learn/example-ai-assistant-workflow.md` | `docs/templates/user-workflow.md` |
| Side panels, inspector behavior, requests sidebar, formula tracker, generated-result review | `docs/learn/side-panels.md` | `docs/templates/user-workflow.md` |
| Artifacts, file/media previews, generated output preview, artifact safety | `docs/learn/artifacts-preview.md` | `docs/templates/user-workflow.md` |
| Report tabs, Report View, linked inputs, file inputs, report mentions | `docs/learn/reports.md` | `docs/templates/user-workflow.md` |
| Runs, retries, scheduled run history, run status, operator runs | `docs/learn/runs.md` | `docs/templates/user-workflow.md` |
| Runtime reusable formulas, `NEWFORMULA` package boundaries, multi-output packages, report/mobile-ready formula packages | `docs/learn/newformula.md` and `docs/learn/example-newformula-package.md` | `docs/templates/formula-reference.md` plus `docs/templates/user-workflow.md` for examples |
| Troubleshooting symptoms, user-facing fixes, debug checklists | `docs/learn/troubleshooting.md` | `docs/templates/user-workflow.md` |
| User-facing pages, workbook flows, actions, media, marketplace, settings, billing, publishing | `docs/app-user-guide.md` | `docs/templates/user-workflow.md` |
| Product overview pages for Web App, Mobile App, Desktop App, and Hub | `docs/products/` | `docs/templates/user-workflow.md` |
| Setup guides for AI providers, local providers, channels, billing, desktop setup, and mobile setup | `docs/setup/` | `docs/templates/user-workflow.md` |
| Desktop app behavior, local workstation workflow, update controls, desktop user docs | `docs/app-desktop-app.md` and `docs/learn/desktop-app.md` | `docs/templates/user-workflow.md` |
| In-app help index | `docs/app-help-reference.md` | `docs/templates/user-workflow.md` |
| In-app help sections: shortcuts, cell types, AI workflows, media, commands, billing, formulas, nested formulas, mentioning | `docs/app-help-reference/` | `docs/templates/formula-reference.md` when formulas change |
| Code ownership, subsystem map, changed modules, file responsibilities | `docs/miscellaneous/codebase-map.md` | `docs/templates/architecture-decision.md` for new boundaries |
| Local setup, commands, services, build/test/deploy, desktop packaging, operational checks | `docs/miscellaneous/runtime-operations.md` | `docs/templates/runtime-operations.md` |
| Documentation maintenance rules, closeout checklist, screenshot/formula example rules | `docs/miscellaneous/docs-maintenance.md` | This structure file plus templates |
| Mobile app behavior, operator runs, installed automations, mobile OAuth/setup blockers | `docs/app-mobile-app.md` | `docs/templates/user-workflow.md` |
| Role automation guides, solution packages, Hub packaging, reusable workflow blueprints | `docs/solutions/` | `docs/templates/solution-blueprint.md` |
| Architecture decisions, invariants, cross-module contracts, runtime boundaries | `docs/architecture/` or relevant RFC under `docs/` | `docs/templates/architecture-decision.md` |
| Errors, incidents, regressions, root cause, verification, follow-up | `docs/postmortems/` | `docs/templates/postmortem.md` |
| Durable project memory and indexes for future Codex sessions | `docs/memory/` | Use the local memory file pattern |

## Routing Rules

- Update the smallest relevant canonical doc first.
- Create a new doc only when the information does not fit an existing canonical page or would make it hard to scan.
- Keep Docusaurus-visible user docs in files matched by `../../docs-site/docusaurus.config.cjs`.
- Put learning content in `docs/learn/` when the goal is teaching how to work with the app rather than documenting one page or subsystem.
- Keep archival RFCs, implementation plans, memory, and postmortems searchable in `docs/` even when they are not in the curated Docusaurus sidebar.
- If a change affects multiple audiences, update one user-facing doc and one maintainer/operations doc rather than mixing concerns in a single section.
- If a new information type appears, update this file and add a matching template under `docs/templates/`.

## Template Use

1. Pick the closest file in `docs/templates/`.
2. Copy only the headings that apply.
3. Replace placeholder text with factual behavior, affected files, commands, and verification.
4. Add copyable formula examples for formula changes.
5. Add Puppeteer screenshots for visible UI states where they reduce ambiguity.
6. Delete unused headings before finalizing.

## Secret Hygiene

Do not put real secrets, credentials, private user data, raw provider payloads, local credential paths, private workbook content, or generated artifacts with user data into documentation.

Use placeholders such as `<provider-api-key>`, `<oauth-client-secret>`, `<webhook-secret>`, `<database-url>`, `<sample-customer>`, and `<placeholder-account>`.

## Closeout Checklist

- Inspect `git status --short --branch` and the relevant diff.
- Decide whether changes affect users, operators, maintainers, or future Codex sessions.
- Route the update using the table above.
- Apply the matching template where new content is needed.
- Run `npm run docs:build` from `apps/app` for Docusaurus-visible docs.
- Run a focused secret scan over changed docs.
- Mention changed docs and verification in the final response.
