# RFC: LANDING_PAGE And DECK Formulas With Interaction-Guided Generation

## Status

Draft.

## Goal

Add two effectful formulas for producing complete communication artifacts from workbook context:

```text
=LANDING_PAGE(description, [options])
=DECK(description, [options])
=PRESENTATION(description, [options])
```

Both formulas should use the shared interaction model for clarifying inputs, previewing intermediate steps, collecting user changes, and confirming the final generated output.

`PRESENTATION` is an alias for `DECK`.

## Non-Goals

- Do not create separate formula-specific chat surfaces.
- Do not make generated landing pages or decks block normal workbook recompute.
- Do not run arbitrary AI-generated backend code.
- Do not require every user to provide a perfect brief before generation starts.
- Do not replace `APP`; landing pages and decks are presentation artifacts, not arbitrary interactive apps.

## Problem

MetaCells can generate media and app-like artifacts, but two common business outputs need more structured iteration than a single prompt/result cycle:

- a landing page needs positioning, audience, offer, sections, copy, visual direction, and final HTML/static output
- a deck needs audience, story arc, slide outline, speaker-ready content, charts/media, and final presentation export

If these formulas only call an AI provider once, failures are likely:

- missing audience or offer
- weak outline
- wrong visual style
- no chance to review key sections before final output
- large final artifacts that hide the useful intermediate decisions

The existing runtime interaction direction already provides the right communication layer. These formulas should produce and consume `payload.interaction` sessions rather than inventing their own chat or wizard state.

## Core Decision

`LANDING_PAGE` and `DECK` are effectful, interaction-guided artifact formulas.

They should use the shared interaction session model:

- formula creates a generation run
- run emits interaction steps when input is missing or review is useful
- user replies in the same interaction thread
- runtime stores slot overrides, revisions, and confirmation state
- rerun resumes from the relevant step when practical
- final result materializes as a durable artifact in the source cell

The UI should render one generic interaction panel/thread based on `payload.interaction`, not separate "landing page chat" or "deck chat" UI.

## Formula Contract

### LANDING_PAGE

```text
LANDING_PAGE(description, [options])
```

Examples:

```text
=LANDING_PAGE("Landing page for MetaCells desktop launch")
=LANDING_PAGE(@A1)
=LANDING_PAGE(@A1, { audience: "finance ops teams", cta: "Download for Mac" })
```

Supported v1 options:

- `title`: page title
- `audience`: target audience
- `offer`: product or campaign offer
- `cta`: primary call to action
- `tone`: concise style direction
- `assets`: optional refs or artifact ids for logos, screenshots, or product images
- `format`: initially `"static-html"` or omitted

Final result:

- `application/vnd.metacells.landing-page`
- preview URL for a static served page
- source artifact with generated copy, structure, and files
- build artifact with final static output

### DECK / PRESENTATION

```text
DECK(description, [options])
PRESENTATION(description, [options])
```

Examples:

```text
=DECK("Investor update for May with growth, risks, and roadmap")
=DECK(@A1, { slides: 8, audience: "enterprise buyers" })
=PRESENTATION(@brief, { format: "pptx", style: "editorial analytics" })
```

Supported v1 options:

- `title`: deck title
- `audience`: target audience
- `goal`: persuade, update, teach, sell, recruit, report
- `slides`: target slide count
- `style`: visual and narrative style hint
- `assets`: optional refs or artifact ids for images, charts, screenshots, tables, or documents
- `format`: initially `"pptx"` for export, with optional `"html-preview"` for preview

Final result:

- `application/vnd.openxmlformats-officedocument.presentationml.presentation` for PPTX output
- companion preview artifact where available
- source artifact with outline, slide specs, speaker notes, and asset map

## Interaction Model

These formulas should not require users to wrap them in `INTERACT(...)`.

Instead, they are native producers of interaction sessions. This keeps the syntax simple:

```text
=LANDING_PAGE(@brief)
=DECK(@brief)
```

but still gives users the same communication loop that `INTERACT` uses.

### Interaction Session Shape

Generated requests should carry `payload.interaction` with a source kind:

```json
{
  "sourceKind": "landing-page-generation",
  "wrappedFormulaSource": "LANDING_PAGE(@A1)",
  "effectiveFormulaSource": "LANDING_PAGE(\"...\")",
  "slots": [],
  "revisions": [],
  "preview": {},
  "controls": {
    "canMessage": true,
    "canConfirm": true,
    "canCancel": true,
    "canRerun": true,
    "canRetry": true,
    "canEditParameters": true
  },
  "rewriteStrategy": "runtime_step_state"
}
```

For decks:

```json
{
  "sourceKind": "deck-generation",
  "wrappedFormulaSource": "DECK(@A1)",
  "effectiveFormulaSource": "DECK(\"...\")",
  "rewriteStrategy": "runtime_step_state"
}
```

The important difference from formula-preview `INTERACT(...)` is that rerun should be runtime-controlled. User messages update generation state and resume or rerun the paused generation step rather than rewriting the formula source.

## Generation Steps

### Shared Step Pattern

Both formulas should run through named steps:

1. `brief`: normalize user input and workbook context
2. `clarify`: ask targeted questions only when required information is missing
3. `outline`: create the artifact structure
4. `review-outline`: pause for user review when confidence is low or review is requested
5. `draft`: generate copy/content and asset plan
6. `preview`: produce a lightweight preview
7. `review-preview`: allow chat-based changes and rerun
8. `build`: produce final artifact
9. `finalize`: store artifacts and materialize the cell result

Each review step should use the same interaction thread. The run should append progress and preview messages to the thread instead of replacing the whole conversation.

### LANDING_PAGE Steps

Landing page generation should produce:

- normalized campaign brief
- information architecture
- section outline
- copy draft
- asset plan
- static HTML/CSS/JS files or static site bundle
- final preview URL

Recommended section model:

```json
{
  "hero": {},
  "proof": [],
  "features": [],
  "workflow": [],
  "objections": [],
  "cta": {}
}
```

### DECK Steps

Deck generation should produce:

- normalized presentation brief
- narrative thesis
- slide outline
- slide-by-slide specs
- data/chart requirements
- visual direction
- generated deck source
- exported PPTX
- optional preview images

Recommended slide spec model:

```json
{
  "slideNumber": 1,
  "title": "Market shift",
  "purpose": "Establish urgency",
  "layout": "title-with-chart",
  "content": {},
  "speakerNotes": "",
  "assets": []
}
```

## AI Provider Contracts

Provider output must be structured JSON for intermediate steps.

### Landing Page Outline

```json
{
  "title": "MetaCells Desktop",
  "audience": "operators who work in spreadsheets",
  "offer": "AI-native spreadsheet automation",
  "primaryCta": "Download for Mac",
  "sections": []
}
```

### Deck Outline

```json
{
  "title": "May Investor Update",
  "audience": "seed investors",
  "goal": "update and build confidence",
  "slides": []
}
```

The server must treat all generated JSON and files as untrusted input.

## Artifact Contracts

### Landing Page Artifact

```js
{
  name: "campaign-landing-page",
  type: "application/vnd.metacells.landing-page",
  generated: true,
  artifactId: "artifact_...",
  previewUrl: "/api/landing-pages/artifact_.../",
  sourceArtifactId: "artifact_...",
  buildArtifactId: "artifact_..."
}
```

### Deck Artifact

```js
{
  name: "may-investor-update.pptx",
  type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  generated: true,
  artifactId: "artifact_...",
  previewArtifactId: "artifact_...",
  sourceArtifactId: "artifact_..."
}
```

## Runtime Integration

Implementation touchpoints:

- add `imports/engine/formulas/LANDING_PAGE.js`
- add `imports/engine/formulas/DECK.js`
- register `PRESENTATION` as an alias for `DECK`
- update async/effectful formula detection
- add AI service methods for landing page and deck generation
- add job types such as `ai.generate_landing_page` and `ai.generate_deck`
- add runtime-controlled interaction payload support for these job steps
- add artifact builders for static landing pages and PPTX decks
- add preview routes for generated landing pages and deck previews
- add UI rendering for the new artifact MIME types

Queue metadata should include:

```js
{
  formulaKind: "landing_page" | "deck",
  triggeredBy: "auto" | "user",
  promptTemplate: "...",
  interaction: {
    sourceKind: "landing-page-generation" | "deck-generation",
    runId: "...",
    stepId: "review-outline"
  }
}
```

## Serving And Export

Landing pages should be served as static artifacts from a stable route such as:

```text
/api/landing-pages/:artifactId/
```

Decks should export as downloadable PPTX artifacts. Preview support may use rendered slide images or an HTML preview route.

Generated static routes must:

- prevent path traversal
- serve only built output
- avoid exposing raw source by default
- apply restrictive content security policy where feasible
- require normal workbook/artifact authorization

## Caching And Recompute

Both formulas should use once-per-input effect semantics.

Cache keys should include:

- formula name
- normalized description
- normalized options
- referenced artifact ids and workbook ranges
- provider/model identity where relevant
- accepted interaction revisions

Normal recompute should not regenerate final artifacts when inputs and accepted revisions are unchanged. Manual refresh should start a new generation run.

## Error States

User-facing errors should distinguish:

- empty description
- missing required clarification after user cancellation
- provider unavailable
- provider returned invalid JSON
- outline validation failed
- asset reference unavailable
- landing page build failed
- PPTX export failed
- stale result ignored because source changed

Long provider or build logs should live in artifact/job metadata, not directly in the cell display.

## Testing

Required focused tests:

- formulas register with expected names and aliases
- formulas are classified as async/effectful
- empty descriptions do not queue provider work
- interaction payload uses `landing-page-generation` or `deck-generation`
- runtime-controlled user message updates step state without rewriting formula source
- confirm resumes a paused review step
- cancel fails or stops the generation run cleanly
- stale queued result does not overwrite newer source
- landing page route blocks traversal
- deck export materializes a PPTX artifact

## Open Questions

- Should outline review be automatic only for low-confidence generations, or always shown in v1?
- Should `LANDING_PAGE` reuse the same static serving route planned for `APP`?
- Should decks be generated through local presentation tooling, provider-generated JSON plus renderer, or a hybrid?
- Should generated landing pages and decks be publishable to Hub as templates?
- Should user interaction revisions be stored inside the source artifact for reproducibility?
