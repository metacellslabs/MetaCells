---
sidebar_position: 6
---

# RFC: APP Formula For AI-Generated Server-Served Apps

## Status

Draft.

## Goal

Add an effectful `APP` formula that takes an app description, asks the configured AI provider to generate source code, stores that generated app as a durable artifact, builds it on the server, and serves the built app from a stable MetaCells URL.

Canonical examples:

```text
=APP("Build a simple CRM for tracking leads and follow-ups")
=APP(@A1)
=APP(@A1, { title: "Lead Tracker", framework: "react" })
```

The cell should behave like other long-running generated artifact formulas: it first shows a pending result, then resolves to an app attachment or link when the server has generated and prepared the app.

## Non-Goals

- Do not run arbitrary AI-generated backend services in v1.
- Do not allow the model to choose shell commands.
- Do not let generated source write outside its app artifact directory.
- Do not require users to understand build tooling before trying `APP`.
- Do not make `APP` a replacement for virtual formulas or workbook-native UI.

## Problem

MetaCells can already generate values, lists, tables, images, video, and audio through formulas. A natural next step is a formula that generates a small interactive app from a plain-English description.

The risky version of this feature would let the model produce arbitrary server code and run it directly. That creates an unnecessary security boundary problem for v1.

The useful v1 is narrower:

```text
description
  -> AI source generation
  -> server-side source validation
  -> static app build
  -> static serving URL
  -> workbook cell result
```

This gives the user the core product experience while keeping generated code behind a static build and serve boundary.

## Core Decision

`APP` is an effectful generated artifact formula.

It should use the same broad runtime shape as `IMAGE`, `VIDEO`, and `AUDIO`:

- formula definition declares an effect policy
- formula evaluation returns a pending app attachment/status while work is queued
- AI work runs through the server queue
- stale source protection prevents old generated results from overwriting newer cell source
- the final result is materialized into workbook cell state as a durable app artifact

## Formula Contract

### Signature

```text
APP(description, [options])
```

Arguments:

- `description`: scalar text, cell reference, or formula result that describes the app to build
- `options`: optional object for constrained product options

Supported v1 options:

- `title`: display title for the generated app
- `framework`: initially only `"react"` or omitted
- `theme`: optional short text hint

Examples:

```text
=APP("Kanban board for this week's launch tasks")
=APP(@A1, { title: "Campaign Planner" })
=APP("Expense approval dashboard", { framework: "react", theme: "dense operations UI" })
```

### Result Shape

While pending, `APP` should return an attachment-like value:

```js
{
  name: "app.html",
  type: "text/html",
  generated: true,
  pending: true,
  statusText: "Generating app..."
}
```

When complete, it should return an attachment-like app artifact:

```js
{
  name: "lead-tracker",
  type: "application/vnd.metacells.app",
  generated: true,
  artifactId: "artifact_...",
  previewUrl: "/api/apps/artifact_.../",
  sourceArtifactId: "artifact_...",
  buildArtifactId: "artifact_..."
}
```

The UI may render this as an app preview, an open button, or a link. The formula should not return raw source code into the cell by default.

## AI Provider Contract

The AI provider must be asked for strict JSON, not prose.

Expected v1 response:

```json
{
  "title": "Lead Tracker",
  "framework": "react",
  "files": {
    "package.json": "{...}",
    "src/App.jsx": "...",
    "src/main.jsx": "...",
    "src/styles.css": "..."
  },
  "entry": "src/App.jsx",
  "startCommand": "npm run dev",
  "buildCommand": "npm run build",
  "outputDir": "dist"
}
```

The server must treat this as untrusted input.

Validation rules:

- response must parse as JSON
- `files` must be an object
- file paths must be relative
- file paths must not contain `..`
- file paths must not be absolute
- file paths must not target dot-directories such as `.git`
- file count and total byte size must be capped
- only allow an approved v1 file extension set, such as `.json`, `.js`, `.jsx`, `.ts`, `.tsx`, `.css`, `.html`, `.md`
- ignore or reject AI-provided commands outside a server-owned allowlist

## Server Pipeline

### Job Type

Add a job type:

```text
ai.generate_app
```

The job input should include:

- normalized description
- normalized options
- queue metadata from `engine.buildAsyncCellQueueMeta(...)`
- expected source version/hash
- target workbook, sheet, and cell

The job output should include:

- app artifact id
- source artifact id
- static build artifact id
- preview URL
- title
- build metadata
- validation warnings

### Materialization Steps

1. Normalize formula arguments.
2. Build the AI prompt with strict JSON instructions.
3. Request app source from the active AI provider.
4. Parse and validate the generated file map.
5. Create a source artifact containing the generated files and app manifest.
6. Materialize files into an isolated build directory.
7. Run a server-owned static build command for the approved template.
8. Store the built static directory as an app artifact.
9. Serve the built directory from a stable app URL.
10. Apply the completed app attachment to the source cell if the source is still current.

## Serving Contract

Generated apps should be served from a route such as:

```text
/api/apps/:artifactId/
```

The route should:

- serve only built static files, not raw generated source by default
- resolve paths within the app artifact directory
- serve `index.html` for client-side routes
- apply a restrictive content security policy where feasible
- prevent path traversal
- avoid exposing other workbook artifacts unless explicitly referenced through signed/authorized URLs

## Security Model

The v1 security model is static apps only.

Allowed:

- AI-generated React/Vite-style source
- server-owned package/template choices
- static build output
- static serving

Not allowed in v1:

- generated backend servers
- generated shell scripts
- generated Dockerfiles
- generated server-side API routes
- model-selected install or start commands
- network calls during build unless explicitly allowed by the server environment

The model may generate source code, but the server owns execution policy.

## Runtime Integration

Implementation touchpoints:

- add `imports/engine/formulas/APP.js`
- register `APP` in `imports/engine/formulas/index.js`
- update AI async formula detection in `imports/lib/ai-formula.js`
- add an AI service method such as `generateAppAttachment`
- add RPC methods for app generation and accepted/background queue behavior
- add `ai.generate_app` job handling in `imports/api/ai/index.js`
- add app artifact creation and static serving route
- add UI rendering for `application/vnd.metacells.app` attachments

`APP` should use queue metadata with:

```js
{
  formulaKind: "app",
  triggeredBy: "auto" | "user",
  promptTemplate: "...",
  forceRefresh: true | false
}
```

## Caching And Recompute

`APP` should use once-per-input effect semantics.

The cache key should include:

- formula name
- normalized description
- normalized options
- relevant provider/model identity where available
- source cell version/hash

Normal recompute should not regenerate the app if the source inputs have not changed. Manual refresh should be able to force regeneration.

## Error States

User-facing errors should distinguish:

- empty description
- provider unavailable
- provider returned invalid JSON
- generated file validation failed
- build failed
- serving artifact missing
- stale result ignored because source changed

Build errors should be recorded in metadata and exposed through the app attachment detail view. The source cell should not be replaced with a large raw compiler log.

## Testing

Required focused tests:

- formula registration includes `APP`
- `APP` is classified as an explicit async AI formula
- empty descriptions return blank or a clear validation error
- pending attachment shape is stable during dependency collection
- generated file path validation rejects traversal and absolute paths
- stale queued result does not overwrite newer source
- static serving route blocks traversal and serves `index.html`
- build failure materializes a concise workbook error

## Open Questions

- Should v1 store source files as a separate downloadable artifact by default?
- Should the preview render inside the workbook or open in a separate route only?
- Should generated apps get access to workbook values through a read-only data snapshot?
- Should `APP` support templates beyond React after v1, such as plain HTML or Svelte?
- How should billing estimate and record build-time provider usage separately from static app hosting?
