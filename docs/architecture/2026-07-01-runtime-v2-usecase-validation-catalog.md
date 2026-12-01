# 2026-07-01 Runtime V2 Use Case Validation Catalog

## Status

Draft validation catalog.

## Purpose

This catalog lists the MetaCells product use cases that Runtime V2 must support
or intentionally reject. Use it to validate that the proposed architecture in
`docs/architecture/2026-07-01-runtime-v2-core-blueprint.md` is complete enough
before implementation and during shadow-compare rollout.

Each use case should map to the Runtime V2 primitive:

```text
source/input -> dependency edges -> runtime node -> optional operation -> output ref -> projection
```

## Sources Reviewed

- Formula registry: `imports/engine/formulas/index.js`
- Formula help: `docs/app-help-reference/formulas.md`
- Operator formulas: `docs/app-help-reference/ai-operator-formulas.md`
- Channel connectors: `imports/api/channels/connectors/index.js`
- Channel formula extensions: `imports/api/channels/extensions/formulas.js`
- AI provider registry: `imports/api/settings/providers/index.js`
- Artifact storage docs: `docs/artifact-storage-cloud.md`
- Mobile app docs: `docs/app-mobile-app.md`
- Runtime V2 blueprint: `docs/architecture/2026-07-01-runtime-v2-core-blueprint.md`

Registry snapshot on 2026-07-01:

- Registered formulas: 77.
- Registered AI providers: 13.
- Registered active channel connectors: 6.
- Discovered channel connectors in code: 21.

## Formula Use Cases

### Pure Spreadsheet And Text Formulas

These must evaluate locally with deterministic dependency tracking and no
operation/job unless a dependency is unresolved.

| Formula | Validation focus |
| --- | --- |
| `ABS(value)` | Numeric coercion and error handling. |
| `AND(value1, value2, ...)` | Truthiness over scalar and referenced cells. |
| `AVERAGE(value1, value2, ...)` | Range expansion and numeric aggregation. |
| `COUNT(value1, value2, ...)` | Count numeric values only. |
| `COUNTA(value1, value2, ...)` | Count non-empty values. |
| `COUNTIF(range, criteria)` | Criteria parsing and range dependency edges. |
| `FILTER(range, criteriaRange, criteria)` | Aligned range dependencies and spill/array output. |
| `IF(condition, valueIfTrue, valueIfFalse)` | Branch evaluation and dependency collection. |
| `IFERROR(value, fallback)` | Error-like value handling. |
| `INDEX(range, rowNumber, [columnNumber])` | Range lookup and bounds handling. |
| `LEFT(text, [count])` | Text slicing. |
| `LEN(value)` | Text length. |
| `LOWER(text)` | Text normalization. |
| `MATCH(lookupValue, lookupRange, [matchType])` | Lookup semantics and exact matching. |
| `MAX(value1, value2, ...)` | Numeric aggregation. |
| `MIN(value1, value2, ...)` | Numeric aggregation. |
| `OR(value1, value2, ...)` | Truthiness over scalar and referenced cells. |
| `RIGHT(text, [count])` | Text slicing. |
| `ROUND(value, [digits])` | Numeric rounding. |
| `SELECT(options)` | Dropdown source, selected value projection, and source edit preservation. |
| `SUM(value1, value2, ...)` | Numeric aggregation across ranges/lists. |
| `SUMIF(range, criteria, [sumRange])` | Criteria and optional sum range dependency edges. |
| `TRIM(value)` | Text cleanup. |
| `UPPER(text)` | Text normalization. |
| `VLOOKUP(lookupValue, table, columnIndex, [exactMatch])` | Table lookup and range dependencies. |
| `XLOOKUP(lookupValue, lookupRange, returnRange, [ifNotFound])` | Aligned range lookup. |

### Date And Time Formulas

These must keep spreadsheet date/time semantics in the engine, not in UI display
code.

| Formula | Validation focus |
| --- | --- |
| `DATE(year, month, day)` | Spreadsheet date serial/source output. |
| `DATEDIF(startDate, endDate, unit)` | Date difference semantics. |
| `DATEVALUE(dateText)` | Text/date parsing and locale-safe behavior. |
| `DAY(date)` | Date extraction. |
| `EDATE(startDate, months)` | Month arithmetic. |
| `EOMONTH(startDate, months)` | Month boundary arithmetic. |
| `HOUR(time)` | Time extraction. |
| `MINUTE(time)` | Time extraction. |
| `MONTH(date)` | Date extraction. |
| `NOW()` | Volatile runtime policy and recalculation trigger. |
| `SECOND(time)` | Time extraction. |
| `TIME(hour, minute, second)` | Time serial creation. |
| `TIMEVALUE(timeText)` | Time text parsing. |
| `TODAY()` | Volatile runtime policy and date output. |
| `WEEKDAY(date, [type])` | Weekday numbering. |
| `WEEKNUM(date, [type])` | Week number semantics. |
| `YEAR(date)` | Date extraction. |

### Search And Embedding Formulas

These validate local service dependency behavior and deterministic projection.

| Formula | Validation focus |
| --- | --- |
| `VECSEARCH(region, value)` | Search service availability, embedding cache, closest match output. |
| `VECLOOKUPS(region, value, columnToReturn, [numberOfResults])` | Ranked row output, spill behavior, search service degradation. |

### Workbook Metadata And Packaging Formulas

These mutate authoring/package metadata and must not be treated as ordinary pure
cell output only.

| Formula | Runtime V2 representation |
| --- | --- |
| `SET_NAME(cell_ref, name)` | Authoring/control-plane operation with idempotency and graph invalidation. |
| `NEWFORMULA(name, inputs, outputs)` | Package definition/revision authoring contract, dependency manifest, export validation. |

### File And Document Artifact Formulas

These must create immutable output refs and file preview/download projections.

| Formula | Operation kind | Validation focus |
| --- | --- | --- |
| `FILE(name, content, [type])` | `content:file` | Text/binary artifact output and file type handling. |
| `PDF(name, content)` | `content:pdf` | PDF artifact generation and preview/download. |
| `DOCX(name, content)` | `content:docx` | DOCX artifact generation and download. |
| `XLS(name, content...)` | `content:xlsx` | Multi-range export, formatting carryover, generated AI table inputs. |
| `WEBSITE(description, [context...])` | `content:website` | HTML artifact, context artifacts, `WEBSITE_ASSET` handling, preview/open. |

### AI And Generated Media Formulas

These must compile to operation-ledger work, provider execution, immutable
result refs, and verified runtime apply.

| Formula | Operation kind | Validation focus |
| --- | --- | --- |
| AI value cell / prompt cell | `ai:chat` | Prompt dependencies, provider result apply, cache, supersede, downstream recompute. |
| AI list/table cell | `ai:chat` + spill group | Source output version, generated spill cells, stale spill blocking. |
| `PERSON(description, [materials])` | `ai:person` | Reusable persona/profile output and mention reuse. |
| `BRAINSTORM(goal, [materials], participants, [config])` | `ai:brainstorm` | Multi-step progress timeline, transcript artifact, final output. |
| `IMAGE(prompt, [referenceImage])` | `ai:image` | Text-to-image, image-edit/reference input, artifact materialization. |
| `VIDEO(prompt, [referenceImage], [durationSeconds])` | `ai:video` | Text/image-to-video, provider polling/callback, artifact materialization. |
| `AUDIO(text)` | `ai:audio` | Text-to-speech artifact. |
| `SAY(text)` | `ai:audio` | Local/media-server speech artifact. |
| `MUSIC(prompt)` | `ai:audio` / music | Music generation artifact. |
| `CREATE_CONTENT(task, [medias])` | `ai:content` | Local media assistant with optional media attachments. |

### Human-In-The-Loop Formulas

These must create conversation/action operations and project to workbook,
Approvals, mobile, notifications, and run timelines.

| Formula | Operation kind | Validation focus |
| --- | --- | --- |
| `CONFIRM(message, [media], [channel_action], [action_title])` | `confirm-action` | Pending request, approve/reject, media context, deferred action execution once. |
| `INTERACT(formula, [system_prompt])` | `interactive-action` | Review conversation, revision loop, final confirmed output. |

### Scheduling And Link Formulas

These must be durable operations, not timer-only behavior.

| Formula | Operation kind | Validation focus |
| --- | --- | --- |
| `RUN_AT(when, target, [with_confirmation])` | `schedule-run-at` | One-time schedule, target preservation, due occurrence materialization. |
| `RUN_ON(description, target, [with_confirmation])` | `schedule-run-on` | Natural language/recurring schedule, re-enqueue, owner model. |
| `SHORT(url)` | `shortlink-create` | External shortener idempotency and public URL output. |
| `SHORT_STATS(shortlink, [full])` | `shortlink-stats` | External stats lookup and cache policy. |

### Client-Side Formula

| Formula | Validation focus |
| --- | --- |
| `SPEAK(text)` | Client system TTS side effect must remain UI/client-scoped, while returned cell value remains deterministic. |

### Channel Formula Extensions

These are formulas registered from channel extension modules and must be
capability-bound operations.

| Formula | Connector | Operation kind | Validation focus |
| --- | --- | --- | --- |
| `FACEBOOK_POST(text, [media], [channel])` | Facebook | `channel:facebook:post` | OAuth/page credential, text/media post, result URL. |
| `PLACES(request, [channelLabel])` | Google Places | `channel:google-places:places` | Search operation, spill rows: phone/address/name/website/rating. |
| `INSTAGRAM_POST(@MEDIA, text)` | Instagram | `channel:instagram:post` | Image/video publish, PNG-to-JPEG conversion, result URL. |
| `INSTAGRAM_COMMENTS(@URL)` | Instagram | `channel:instagram:comments` | Poll/comment append, seen-comment state, no duplicate comments. |
| `INSTAGRAM_COMMENT(@URL, text)` | Instagram | `channel:instagram:comment` | Comment action and idempotency. |
| `LINKEDIN_PAGES([channel])` | LinkedIn | `channel:linkedin:pages` | Available author/page listing. |
| `LINKEDIN_POST(text, [mediaUrl], [author])` | LinkedIn | `channel:linkedin:post` | Member/company page post, media upload, result URL. |
| `TIKTOK_POST(@MEDIA, caption, [channel])` | TikTok | `channel:tiktok:post` | Video publish, upload status, result. |
| `SMS(phone, text, [channelLabel])` | Voice | `channel:voice:sms` | SMS send status, provider idempotency. |
| `CALL(phone, task, [channelLabel])` | Voice | `channel:voice:call` | Outbound call lifecycle, live/operator side channels, transcript/result. |

## Formula Syntax And Mention Use Cases

Runtime V2 must collect these dependencies with one shared parser/mention engine:

- Direct cell refs: `A1`, `$A$1`, `Sheet 1!A1`.
- Ranges: `A1:B5`, `Sheet 1!A1:B5`.
- Mention refs: `@A1`, `@Sheet 1!A1`, `@A1:B5`.
- Source-preserving refs: `_@A1`, `_@Sheet 1!A1`.
- Named refs and named ranges: `@customer_notes`, `@PipelineTable`.
- Ref arrays: `[@A1, @B2:C4, @named_ref]`.
- Mentions inside AI prompts and string literals.
- Formula target preservation for `CONFIRM`, `RUN_AT`, `RUN_ON`, and
  `NEWFORMULA`.
- Cross-sheet dependencies.
- Attachment/media references in AI prompts and channel actions.
- Generated spill range dependencies.

Mention error and parity scenarios:

- Frontend autocomplete/preview and backend dependency collector return the same
  canonical tokens for every supported mention syntax.
- Unknown or ambiguous formula mentions block with structured validation errors
  instead of silently becoming empty dependencies.
- Unknown plain-text mentions remain literal only when the consuming formula
  explicitly allows text passthrough.
- Empty AI-prompt mentions produce an explicit validation/error or explicit
  empty value according to formula contract, never an infinite pending loop.
- `_@` source-preserving mentions read authored source, not display/computed
  output.
- Hidden-context mentions are provider context, not user-visible prompt text.
- Attachment/media mentions resolve to artifact refs and provider capability
  checks.
- Paste/fill/drag shifts prompt and plain-text mentions consistently with
  formula refs.
- Package export includes parser-discovered prompt-mentioned cells/ranges even
  when dependency signatures are empty.
- Generated spill mention refs are valid only for the matching source output
  version.

## AI Provider Use Cases

Runtime V2 must validate provider capability routing independently from formula
semantics.

| Provider id | Type | Capability focus |
| --- | --- | --- |
| `openai` | `openai` | Text chat, image generation with reference image support. |
| `gemini` | `gemini` | Text chat, image generation, video generation/polling. |
| `aws-bedrock` | `bedrock` | Text chat through Bedrock model/region/credential routing. |
| `google-vertex-ai` | `vertex` | Text/vision-capable model routing where configured. |
| `deepseek` | `deepseek` | Text/reasoning chat. |
| `grok` | `grok` | Text chat. |
| `nvidia` | `nvidia` | Text chat. |
| `ollama` | `openai` compatible | Local OpenAI-compatible text chat. |
| `lm-studio` | `lm_studio` | Local model routing and local availability. |
| `corporate-ai-model` | `corporate` | Enterprise model adapter/capability configuration. |
| `image-generator` | `image_generator` | Local image generation/polling. |
| `ltx-video` | `ltx_video` | Video generation, duration/resolution/audio options. |
| `metacells-media-server` | `metacells_media_server` | Image, video, TTS/audio, music, and content assistant operations. |

Provider validation scenarios:

- Provider unavailable or unconfigured.
- Provider model override per cell.
- Capability fallback by type: text, vision/image input, image generation, video
  generation, audio generation, music generation, content creation.
- Manual vs auto AI mode.
- Provider result cache hit/miss.
- Stale/superseded provider result cannot overwrite newer source.
- Provider polling uses durable operation lease or follow-up command.
- Provider payloads are redacted from projections and logs.
- Billing/profile events attach to the correct tenant/workbook/operation.

## Channel Connector Use Cases

### Active Registered Connectors

| Connector id | Capabilities to validate |
| --- | --- |
| `facebook` | OAuth/test, page post, text/media publish, result URL. |
| `google-places` | API-key search, place result normalization, spill rows. |
| `instagram` | OAuth/test, publish, reply/comment, poll, search, normalized events. |
| `linkedin` | OAuth/test, member/company post, media upload, attachments. |
| `tiktok` | OAuth/test, video upload/publish/status. |
| `voice` | SMS, outbound call, call status, live/operator events where enabled. |

### Discovered Connectors To Keep Architecturally Covered

These are present in connector manifests or handlers and should map to the same
channel operation/event model even when not active by default:

- `cards`
- `claude-code`
- `github`
- `gmail`
- `google-drive`
- `imap-email`
- `onedrive`
- `reddit`
- `revolut-cards`
- `sas-institute`
- `sharepoint`
- `shell`
- `telegram`
- `twitter`
- `wise-cards`

Channel validation scenarios:

- Connect/test/disconnect a credential.
- Send/publish/comment/reply action.
- Search/list/poll external data.
- Receive normalized event.
- Use channel labels in formulas and mentions.
- Use channel event payload as dependency.
- Defer channel action through `CONFIRM`.
- Include workbook artifacts/media as channel attachments.
- Retry safe action with idempotency key.
- Prevent unauthorized credential use across tenant/workspace.

## File, Attachment, And Artifact Use Cases

### Input Attachments

- Attach a local file to a workbook cell from the formula bar or workbook UI.
- Upload a file through assistant chat and place it into a workbook cell.
- Upload files as mobile automation inputs.
- Extract content from base64 upload through `files.extractContent`.
- Extract content from file path or URL through `files.extractContentFromPath`.
- Queue accepted extraction through `files.extractContentAccepted`.
- Handle extraction pending/running/failed/resolved states.
- Generate thumbnails or previews when supported.
- Preserve binary artifact id and content artifact id separately.

### Generated Artifacts

- Text artifacts.
- Binary artifacts.
- Image artifacts.
- Video artifacts.
- Audio/music artifacts.
- PDF/DOCX/XLSX/file artifacts.
- Website HTML bundle artifacts.
- Thumbnails and preview metadata.
- Generated attachment pending placeholder.
- Manual not-started generated attachment.
- Materialized attachment open/download.

### Storage And Delivery

- Local-file artifact driver.
- S3 artifact driver.
- GCS artifact driver.
- Azure Blob artifact driver.
- Authenticated `/artifacts/:id` route.
- Short-lived direct upload URL creation.
- Direct upload completion and size/checksum verification.
- Media public link creation through `artifacts.createMediaPublicLink`.
- Share through Media Library UI and browser `navigator.share` when available.
- Public report/media link access.
- Artifact owner/scope attribution.
- Account/workspace deletion cleanup.

## Workbook UI Use Cases

These validate that Runtime V2 projections remain compatible with the web app.

- Edit raw cell source.
- Edit through formula bar.
- Use formula autocomplete.
- Insert cell/range mentions by selection or drag.
- Attach file from workbook toolbar/formula bar.
- Switch AI mode/result mode for a cell.
- Manual Run/Run All/Update for generated/effectful cells.
- Retry stuck/pending cells.
- View cell inspector runtime state, dependencies, artifacts, and operations.
- Open workbook cell graph view.
- View generated list/table spills.
- Block generated spills before protected authored cells.
- Open attachment fullscreen preview.
- Download attachment.
- Create/share media public link from Media Library.
- Publish/export virtual formula package from workbook.
- Inspect schedule runs.
- Inspect formula tracker/run monitor.
- Open Approvals page and respond to requests.
- Receive websocket updates for runtime patches, action requests, and run status.
- Targeted compute refresh of explicit cells.
- Render stale/pending/resolved/failed statuses using status registry codes.

## Mobile And Operator Use Cases

- Install or expose an automation for mobile use.
- Submit scalar text input.
- Submit URL input.
- Submit one file input.
- Submit multiple file/range inputs.
- Run installed automation with fresh inputs.
- Poll/read mobile run status without mutating lifecycle.
- Show completed text output.
- Show completed image/video/audio/website/file output.
- Show multi-output results.
- Show pending/failed provider or artifact state.
- Respond to `CONFIRM` approval.
- Continue `INTERACT` conversation.
- Receive push notification for pending request or completed run.
- Return from channel OAuth flow.
- Return from billing top-up flow.
- Inspect run history.
- Schedule installed automation when Runtime V2 schedule target exists.
- Pause/resume/delete scheduled installed automation.

## Virtual Formula, Package, Hub, And Export Use Cases

- Create `NEWFORMULA` with single input/single output.
- Create `NEWFORMULA` with multiple inputs/multiple outputs.
- Create `NEWFORMULA` with range input.
- Create `NEWFORMULA` with report output.
- Export package with bundled file dependency.
- Export package with install-time file dependency.
- Publish package to Hub.
- Install package from Hub.
- Run package from workbook.
- Run package from mobile.
- Run package through `/api/runtime-formulas/run`.
- Bind package run to concrete revision.
- Use portable workbook snapshot.
- Include prompt-mentioned dependencies in snapshot.
- Preserve resource/artifact bindings in run snapshot.
- Execute internal AI chain.
- Execute internal media/artifact generation.
- Execute internal `CONFIRM`/`INTERACT`.
- Execute internal `RUN_AT`/`RUN_ON` through runtime-step scheduling.
- Project virtual formula output to output projection rows.
- Read operation timeline.
- Recover/replay projections without re-running effectful steps.

## Jobs, Queues, And Runtime Operations Use Cases

- AI chat job accepted/queued/running/completed/failed/retried.
- Image generation job.
- Video generation job.
- Audio/music generation job.
- Website/content generation job.
- File extraction job.
- Virtual formula advance job.
- Schedule due occurrence job.
- Channel action job.
- Projection rebuild job.
- Maintenance/backfill/compaction job.
- JetStream-backed durable job execution.
- Inline backend contract/test execution.
- Lease heartbeat.
- Timeout.
- Retry delay.
- Dead-letter path.
- Active job dedupe by idempotency key.
- Supersede older operation on source/dependency change.
- Completed job does not imply runtime node resolved until verified mutation.
- Worker restart during operation.
- Broker restart.
- Read endpoint does not enqueue/repair.

## Postmortem-Derived High-Risk Regression Cases

These cases are not optional edge cases. They are the scenarios that repeatedly
caused production or verification failures in Runtime V1 and must become named
Runtime V2 regression workflows.

| Case family | What failed before | Runtime V2 validation requirement | Golden check |
| --- | --- | --- | --- |
| AI job apply and dedupe | Repeated same-cell AI computes canceled or duplicated active jobs; skipped/control envelopes such as `waiting_dependencies`, `skip_superseded`, `skip_resolved`, or `cancelled` were treated like provider results; a completed job could be visible in history before its source runtime cell was authoritatively patched. | Exact idempotency-key reuse happens before same-cell supersede; control envelopes are operation states, never provider outputs; an AI operation is complete only after the source node mutation is committed and verified. | Start an AI chain, trigger repeated recompute while the source is pending, and assert one active provider operation, no cached control-envelope text, and downstream recompute only after verified source apply. |
| Runtime merge and source authority | Pending runtime cells shaped like empty raw snapshots were dropped or allowed to mask durable formula/AI source; metadata-only AI-mode cells were pruned as empty; stale payload refs survived after inline result replacement. | Authoring source and runtime state have separate authority; pending runtime state over durable formula source must merge; metadata-only AI cells persist; runtime patches clear or version payload refs. | Merge document workbook and runtime workbook with pending AI cells, empty AI-mode source cells, and long payload refs; assert merged reads match runtime authority without losing authored formula source. |
| Dependency graph and calc snapshots | Dependency signatures used transient uncommitted versions; target expansion missed pending upstream AI dependencies; calc graph snapshots were rejected after document revision advanced; implicit computed cells were omitted from runtime patches. | Dependency signatures are based on committed source/runtime versions; compute target expansion includes pending upstream dependencies; graph snapshots carry explicit authority and revision compatibility; patches include every changed runtime node. | Change a root input for an AI chain with list spill and downstream formulas; assert the affected graph is invalidated once, pending upstream nodes are included, and resolved downstream cells cannot reuse stale signatures. |
| AI list/table spill freshness | Generated spill rows stayed visible and reusable while their AI list/table source was pending, stale, or waiting; superseded AI errors propagated into generated rows; protected authored cells could make spill behavior ambiguous. | Generated cells are reusable only when their source node is resolved and fresh; old generated rows are cleared when the source becomes pending/waiting without a fresh matrix; spill conflicts produce explicit blocked state without overwriting authored cells. | Run an AI table source, change its prompt dependency, and assert old spill rows are not available to downstream formulas until the new source resolves; verify authored-cell spill conflict projection. |
| Manual AI/media artifacts | Manual generated media flickered between resolved artifact and generating placeholder; manual run state showed waiting instead of running; optional thumbnail errors failed otherwise successful jobs; provider-filtered media was passed as valid input; legacy failed video artifacts did not self-repair. | Manual mode reuses resolved cache until explicit run/force refresh; manual trigger creates a clear running operation state; preview/thumbnail failures are non-fatal; filtered/failed media refs are excluded from provider inputs; artifact repair is explicit. | Generate image/video in manual mode, refresh unrelated dependencies, then force-run; assert stable resolved artifact before force-run, correct running state during operation, and no full job failure from optional preview generation. |
| Mobile status and virtual formula progress | Mobile status polling called reconcile/start logic, created `virtual_formulas.advance_run` job storms, reset steps, or finalized impossible mixed states; completed advance jobs were mistaken for active progress. | Status/read endpoints are projection-only and side-effect-light; a run has at most one active advance job under lease; completed advance jobs do not dedupe future progress while a run is non-terminal; terminal repair is asynchronous maintenance. | Poll a non-terminal mobile run aggressively; assert polling creates no jobs, does not reset steps, and active advance job count stays bounded to one. |
| Portable virtual formula dependencies | Exported packages omitted prompt-mentioned cells/ranges, file/artifact bindings, or internal AI dependencies; compacted jobs were invisible to run guards; `appliedAIResultsByCell` was replaced instead of accumulated; multi-output runs materialized only the first output. | Package snapshots include parser-discovered prompt mentions, ranges, artifacts, and internal dependency graph; job visibility uses queue identity, not only full payload; applied AI results are cumulative; output projection materializes all declared outputs. | Run a mobile package with internal AI chain, prompt-mentioned range, media input, and multiple outputs; assert upstream jobs enqueue, compacted job records are visible, and every output resolves from the same revision-bound run. |
| Run scheduling and HITL actions | `RUN_AT`/`RUN_ON` targets inside virtual steps or mobile automations lacked durable ownership; `CONFIRM` could mix projection state with lifecycle mutation; deferred external action idempotency was unclear. | Schedules are durable operations with explicit owner, target snapshot, due occurrence, and queue command; approvals are action operations with exactly-once deferred execution; read/projection paths never advance lifecycle. | Schedule a package run with confirmation and channel action; assert due occurrence creates one command, approval executes the deferred action once, and status reads are passive. |
| UI edit and projection state | Formula bar blur dropped drafts; UI stayed stuck in asking/pending because runtime patch source/version/payload refs were incomplete; status display text was used as a predicate instead of canonical codes. | Draft commit rules are explicit; runtime patches carry canonical source version, state code, output refs, and stale-ref clearing; UI renders from status registry codes, not display strings. | Edit formula bar and blur across workbook/floating editor boundaries; then apply runtime patches for pending/resolved/failed states and assert no draft loss or stale display. |
| Channel and voice operations | External posts/comments/calls needed idempotent action semantics and credential isolation; voice call flows exposed private operator instructions, turn-taking gaps, repeated greeting/ack loops, and live-audio lifecycle coupling. | Channel actions use tenant-scoped credential refs, idempotency keys, audit records, and redacted logs; voice is a state machine over call/audio/operator events where private instructions are never user-facing output. | Execute a confirmed channel post and a voice call lifecycle with retry; assert no duplicate external effect, no cross-tenant credential access, correct transcript/result projection, and no leakage of operator-only text. |
| Operations, retention, and DLQ | Old terminal job logs and dead letters produced repeated noise; cleanup needed operator approval and backup; failures were hard to distinguish from active work. | Job logs, payloads, and dead letters have retention policy, compaction approval path, backup/export before destructive cleanup, and visible DLQ metrics; terminal rows never masquerade as active operations. | Seed terminal job/dead-letter history and run maintenance; assert active queues are unaffected, cleanup is auditable, and operators can inspect DLQ reasons without secrets. |

Recommended stable test tags:

- `ai-control-envelope-not-result`
- `verified-ai-result-apply`
- `same-cell-ai-dedupe`
- `pending-runtime-merge`
- `metadata-only-ai-cell`
- `payload-ref-freshness`
- `spill-source-freshness`
- `mobile-status-read-only`
- `virtual-run-one-active-advance`
- `portable-prompt-deps`
- `portable-multi-output-materialization`
- `manual-media-cache-reuse`
- `schedule-confirm-exactly-once`
- `projection-state-code`
- `channel-idempotent-effect`

## Architecture Applicability Checklist

For every use case above, validate these questions:

1. What is the authoring source or external input?
2. Which dependencies are captured by the shared parser or external event edge?
3. What runtime node owns the state?
4. Is there an operation? If yes, what is its operation kind and idempotency key?
5. Which queue family owns execution?
6. Which provider/channel/artifact capability is required?
7. What is the immutable output ref?
8. Which projections should update?
9. What happens on retry, timeout, cancellation, and supersede?
10. Can the projection be rebuilt without replaying external effects?
11. Can the use case run in workbook, virtual formula, package, schedule, and
    mobile contexts where applicable?
12. What tenant/workspace/actor/credential boundaries apply?

## Minimum Golden Workflows

Runtime V2 should keep a small set of golden workflows that cover the catalog:

1. Pure spreadsheet workflow: date arithmetic, lookup, aggregate, named refs,
   and range dependencies.
2. AI chain workflow: AI value cell -> downstream AI cell -> list/table spill ->
   downstream formula.
3. Artifact workflow: `IMAGE` -> `VIDEO` -> `WEBSITE` -> `PDF`/`XLS` export.
4. Approval workflow: generated output -> `CONFIRM` -> deferred channel action.
5. Interaction workflow: `INTERACT(WEBSITE(...))` with revision and final output.
6. Schedule workflow: `RUN_ON` target with confirmation and channel action.
7. Virtual formula workflow: `NEWFORMULA` with internal AI, artifact, approval,
   and multiple outputs.
8. Mobile workflow: installed automation with file input, AI/media outputs,
   approval response, and status polling.
9. Channel workflow: publish/comment/search/poll with authorized credential ref.
10. Recovery workflow: worker crash, retry, dead-letter, projection rebuild, and
    no duplicate external effect.
11. AI control-envelope workflow: waiting/skipped/superseded operation states
    never become cached provider text or downstream resolved values.
12. Pending runtime merge workflow: pending AI/formula runtime state survives
    merged reads without masking durable authored source.
13. Mobile status read-only workflow: aggressive polling cannot enqueue,
    reconcile, reset, or finalize a run.
14. Portable package dependency workflow: prompt-mentioned cells/ranges,
    artifacts, compacted jobs, cumulative AI results, and multiple outputs all
    survive export/run/projection.
15. Manual media cache workflow: resolved artifacts stay stable until explicit
    manual run or force refresh.
