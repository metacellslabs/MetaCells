---
sidebar_position: 4
---

# App Runtime Operations

## Local Development

Install dependencies:

```bash
npm install
```

Run the local app:

```bash
npm run local
```

Run the standard development watcher:

```bash
npm run dev
```

Run the server directly:

```bash
npm start
```

Run split production-style roles:

```bash
npm run start:web
npm run start:worker
```

## Documentation Site

Generate the local docs search index:

```bash
npm run docs:search-index
```

Run Docusaurus locally:

```bash
npm run docs:start
```

Build static docs:

```bash
npm run docs:build
```

Serve the built docs:

```bash
npm run docs:serve
```

`docs:start`, `docs:build`, and `docs:serve` run from `apps/app`, regenerate `../../docs-site/static/search-index.json`, and start the Docusaurus site stored at the MetaCells workspace root. The navbar search button and `Cmd+K` / `Ctrl+K` palette are implemented by `../../docs-site/src/js/global-search.js` and styled in `../../docs-site/src/css/custom.css`.

The root `../../docs-site` directory is the Docusaurus site shell. It reads Markdown from `apps/app/docs` and uses the app dependency install through `../../docs-site/node_modules -> ../apps/app/node_modules`, so do not run a second Docusaurus install inside the site directory unless the dependency ownership model changes.

## Checks And Tests

General check entry point:

```bash
npm run check
```

Frontend build:

```bash
npm run build:frontend
```

Workbook client DSL tests:

```bash
npm run test:client:dsl
```

Many focused tests are executable with Node, for example:

```bash
node --test tests/select-formula-runtime.test.mjs
```

## Desktop Packaging

Prepare Tauri assets and runtime:

```bash
npm run desktop:prepare:tauri
```

Run desktop development shell:

```bash
npm run desktop:dev:tauri
```

Build desktop packages:

```bash
npm run desktop:dist:tauri
```

## Database And Migrations

Migration scripts in `scripts/` cover workbook payloads, attachment artifact migration, cache migration, runtime workbook compaction, and DB history compaction. Review the target script before running it against shared or production data.

## Configuration Safety

Configuration docs may list variable names, expected shape, defaults, and ownership. They must not include real secret values, OAuth tokens, private keys, passwords, database URLs with credentials, provider API keys, signed webhook secrets, or local credential file contents.
