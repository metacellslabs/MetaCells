# RFC: Persona Catalog And `@@` Mention Search

## Status

Draft.

## Goal

Create a first-party catalog of `PERSON` entries and surface it inside the `@@` autocomplete flow.

When a user types `@@`, MetaCells should show:

- personas created by the user in the current workbook or workspace
- live search over MetaCells-created personas by name, title, company, and aliases
- semantic similarity search over the persona description and operating context

The result should let users quickly add people-shaped AI context to prompts without manually describing the same roles, companies, or public figures repeatedly.

Examples:

```text
=AI("Write an outreach email to @@vp sales")
=AI("Summarize this for @@nolan")
=AI("Rewrite the deck feedback as @@series a investor")
```

## Non-Goals

- Do not make `@@` a general workbook reference syntax.
- Do not replace normal `@cell` and `@named_ref` mentions.
- Do not claim exact identity, private facts, contact details, or real-time biography for public figures.
- Do not allow catalog personas to execute actions or grant channel credentials.
- Do not block prompt editing on slow remote search.
- Do not mix user-private personas into global search indexes.

## Problem

`@@...` is already documented as AI-only hidden context syntax in [formula-syntax-and-editing-architecture.md](formula-syntax-and-editing-architecture.md). The current mention autocomplete implementation lives in [mention-runtime.js](../imports/ui/metacell/runtime/mention-runtime.js) and handles `@`, `@@`, and `/channel` as local synchronous suggestions.

That is enough for named cells and workbook references, but not enough for a richer AI prompt workflow:

- users need reusable role context, not only cell references
- many useful personas are common across workbooks, such as CFO, founder, HR lead, product manager, director, customer, procurement lead, or investor
- some workflows need recognizable public creative or business voices, such as directors, founders, writers, operators, or analysts
- lookup should work even when the user remembers only a description, not the exact name

The product should treat `@@` as a prompt-context picker. User-created personas should remain the highest-trust source, and MetaCells-created personas should extend the picker with a curated catalog.

## Core Decision

`@@` autocomplete becomes a multi-source AI context provider.

The v1 sources are:

1. User personas from the current workbook or workspace.
2. First-party catalog personas created by MetaCells.
3. Optional semantic matches against catalog persona descriptions.

The UI may show all sources in one list, but the data model and ranking should keep source and trust boundaries explicit.

## Persona Model

### Formula Shape

The user-facing creation primitive should be a `PERSON` formula:

```text
=PERSON(name, description, [options])
```

Examples:

```text
=PERSON("Procurement Lead", "A risk-aware buyer at a 500 person manufacturing company")
=PERSON("Maya", "Our internal finance reviewer", { role: "Finance", company: "Acme" })
```

`PERSON` should return a structured persona value, not only plain text.

### Stored Shape

```js
{
  type: "persona",
  id: "persona_...",
  source: "user" | "catalog",
  name: "Procurement Lead",
  displayName: "Procurement Lead",
  aliases: ["buyer", "purchasing manager"],
  role: "Procurement",
  organization: "Mid-market manufacturing company",
  description: "A risk-aware buyer...",
  tags: ["business", "buyer", "b2b"],
  promptContext: "You are responding to a procurement lead who...",
  visibility: "workbook" | "workspace" | "catalog",
  embeddingVersion: "text-embedding-...",
  embeddingTextHash: "sha256:...",
  createdAt: "...",
  updatedAt: "..."
}
```

`promptContext` is the text inserted into AI prompt preparation when the persona is selected. It should be concise, behavior-oriented, and model-safe.

## Catalog Strategy

MetaCells should generate and ship a large catalog of first-party personas in batches.

Initial catalog families:

- company roles: CEO, CFO, COO, CTO, CMO, VP Sales, HR lead, recruiter, operations manager, customer support lead, procurement lead, legal counsel, investor, board member
- company stages and contexts: startup, SMB, enterprise, agency, marketplace, school, nonprofit, local business
- customer types: skeptical buyer, champion, budget holder, technical evaluator, end user, executive sponsor
- public-style references: known directors, writers, founders, investors, and cultural figures where useful for creative tone or decision framing

Public-figure personas must be framed as high-level public style or professional context, not private biography. They should avoid unsupported claims and avoid implying endorsement.

## Search Contract

### Query Sources

When the user types:

```text
@@query
```

the client should ask a unified persona autocomplete provider for:

- exact and prefix matches on `name`
- fuzzy matches on `aliases`, `role`, and `organization`
- full-text matches over `description`, `tags`, and `promptContext`
- semantic matches over catalog embedding text

### Result Shape

```js
{
  kind: "persona",
  source: "user" | "catalog",
  id: "persona_...",
  label: "@@Procurement Lead",
  mentionToken: "@@persona:<persona-id>",
  displayName: "Procurement Lead",
  subtitle: "Catalog persona - B2B buyer",
  description: "Risk-aware buyer at a mid-market company",
  score: 0.87,
  matchReasons: ["alias: buyer", "semantic: purchasing approvals"]
}
```

The inserted token should use a stable id form:

```text
@@persona:persona_...
```

The editor may display a friendlier chip, but the formula source should preserve a durable reference. This avoids breaking prompts when names change.

## Ranking

Recommended ranking order:

1. User-created persona exact name match.
2. User-created persona prefix or alias match.
3. Catalog exact name match.
4. Catalog prefix or alias match.
5. Catalog semantic match.
6. Lower-confidence fuzzy matches.

User personas should rank above catalog personas at comparable scores because they reflect private workbook intent.

For very short queries, semantic search should either be skipped or downweighted. A query like `@@ce` should prefer deterministic prefix matches over embedding similarity.

## Runtime Flow

### Client

The current synchronous `getMentionAutocompleteItems(app, query, marker)` path should remain for local named cells and fast user-persona matches.

For `marker === "@@"`, add an async provider path:

```text
input change
  -> local user persona suggestions immediately
  -> debounced catalog request
  -> merge results if the input token is still current
  -> rerender without moving the active selection unexpectedly
```

Requirements:

- debounce remote search, for example 120-200 ms
- cancel or ignore stale responses
- show local results immediately
- keep keyboard navigation stable when async results arrive
- cap results, for example 8 user personas and 8 catalog personas

### Server

Add a read-only search endpoint:

```text
GET /api/personas/search?q=...&limit=...
```

The endpoint should return only personas visible to the user:

- current workbook personas
- current workspace personas
- public catalog personas

If semantic search is unavailable, the endpoint should still return lexical results.

### Prompt Preparation

Prompt preparation should resolve durable persona tokens:

```text
@@persona:persona_...
```

into hidden context blocks before calling the AI provider.

Example internal expansion:

```text
[Persona: Procurement Lead]
Use this audience context when answering: risk-aware buyer...
[/Persona]
```

The visible cell text should not be replaced with the expanded context.

## Data And Indexing

### User Personas

User personas can be discovered from:

- `PERSON(...)` formula results in the current workbook
- explicit saved workspace personas, if that store exists
- future Hub-installed persona packs

Do not index private user persona descriptions into a global shared index.

### Catalog Personas

Catalog personas should be stored as versioned seed data. A practical v1 can use a JSON or JSONL seed file and a migration/import job.

Recommended fields:

- stable id
- slug
- display name
- aliases
- role
- organization archetype
- description
- prompt context
- tags
- locale
- safety notes
- catalog version

### Embeddings

Build embeddings from a controlled `embeddingText` string:

```text
displayName
aliases
role
organization archetype
description
tags
```

Do not include user-private workbook content in catalog embeddings.

## UI Behavior

The autocomplete list should visually distinguish sources:

- `User` for workbook/workspace personas
- `Catalog` for MetaCells-created personas
- optional short match reason for semantic results

The list should avoid long descriptions. Keep rows compact:

```text
Procurement Lead
Catalog - B2B buyer - matches "purchase approval"
```

Selecting a catalog persona should insert the durable token. If needed, the UI can lazily materialize the catalog persona into the workbook later, but selection should not require copying the whole persona object into the sheet.

## Safety And Moderation

Catalog generation and public-figure personas need constraints:

- avoid private personal data
- avoid medical, legal, financial, or political persuasion claims unless explicitly safe and generic
- avoid impersonation language such as "be this exact person"
- phrase public figures as "style/context inspired by public work" only when allowed by product policy
- keep catalog prompt context descriptive rather than manipulative

For user-created personas, enforce the same safety policy used for AI prompt execution. The existence of a persona should not bypass model or channel safety checks.

## Implementation Plan

### Phase 1: Local User Personas

- Add `PERSON` formula contract and structured result shape.
- Add user persona extraction from workbook state.
- Show user personas in `@@` autocomplete.
- Resolve `@@persona:...` during AI prompt preparation.
- Add tests for token insertion and prompt expansion.

### Phase 2: Catalog Lexical Search

- Add catalog seed file and import path.
- Add `/api/personas/search`.
- Add name, alias, role, tag, and description search.
- Merge async catalog results into `@@` autocomplete.
- Add stale-response and keyboard-navigation tests.

### Phase 3: Semantic Search

- Generate embeddings for catalog personas.
- Add vector similarity search over catalog embedding text.
- Blend lexical and semantic rankings.
- Add fallbacks for environments without embedding support.

### Phase 4: Catalog Expansion

- Generate broad company-role packs.
- Add curated public-style persona packs.
- Add admin/review tooling for catalog entries.
- Add telemetry for query coverage and failed searches without logging private prompt text.

## Open Questions

- Should `PERSON` be a formula only, or should there also be a persona manager UI?
- Should selecting a catalog persona copy it into the workbook for portability, or keep it as a catalog reference?
- What is the exact storage home for workspace personas?
- Which embedding backend should desktop use when offline?
- Should catalog personas be installable packages from Hub, or bundled with the app?
- How should public-figure persona policy be worded in product UI?

## Acceptance Criteria

- Typing `@@proc` shows user-created procurement personas before catalog matches.
- Typing `@@buyer approval` can find a procurement persona by description even when the name does not contain those words.
- Selecting a persona inserts a durable token, not a fragile display name.
- AI prompt preparation expands the token into hidden persona context.
- Private user personas are never added to a shared catalog index.
- Slow or failed catalog search does not break local autocomplete.
