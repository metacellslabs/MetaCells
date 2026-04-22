# Workbook Compute Performance Findings (2026-04-23)

## Scope

This note captures the server-side profiling results for slow `sheets.computeGrid` requests observed during workbook refreshes in April 2026.

The goal was to determine whether the latency lived in:

- formula evaluation
- workbook hydration / diffing
- runtime patch construction
- attachment recovery

## Summary

The main cost was not formula compute.

Across repeated `sheets.computeGrid` traces, the dominant phase was:

- `reconcilePendingAttachmentJobs`

Typical trace shape during the investigation:

- total `sheets.computeGrid`: ~260-550 ms
- `reconcilePendingAttachmentJobs`: ~160-460 ms
- `computeSheetSnapshot`: ~38-72 ms
- `evaluateWorkbookMs`: ~2-20 ms
- `evaluateCellMs`: ~1-9 ms

Conclusion:

- the formula engine was already relatively cheap for the profiled requests
- the hot path cost came from attachment recovery work on the server

## What The Traces Showed

The investigation added phase detail and `computeMetrics` to slow `sheets.computeGrid` logs for requests above 250 ms.

Once the traces were expanded, the pattern became clear:

1. `computeGrid` was often called with only a small explicit target set.
2. The actual compute loop only evaluated a couple of cells.
3. Most of the latency was spent reconciling pending attachments before compute began.
4. The expensive recovery path often found no matching durable attachment jobs at all.

Representative findings from the traces:

- `targetCellCount` could be as low as `2`
- `effectiveTargetCellCount` could also be `2`
- `reconcilePendingAttachmentJobs` still dominated the request
- `matchedJobCount` was repeatedly `0`
- `recoveredCells` was initially `0`, then later became `2`

This ruled out "large recompute scope" as the primary cause for the slow requests.

## Root Cause

The profiled workbook had orphaned pending attachment cells:

- cells were still marked `pending` / `converting`
- no matching `files.extract_content` job existed anymore
- attachment recovery still performed job lookups on each `computeGrid`

Additional debug counters showed the broken metadata shape:

- `candidateWithStartedAtCount = 0`
- `candidateWithAttachmentRequestIdCount = 0`
- `missingStartedAtNoJobCount = 2`

Conclusion:

- the stale pending attachment records had lost both `startedAt` and `attachmentRequestId`
- because of that, normal recovery and timeout logic could not identify them as valid in-flight work
- `computeGrid` kept paying repeated lookup costs for attachment jobs that did not exist

## Fixes Added During The Investigation

### 1. Better Slow-Path Logging

`sheets.computeGrid` slow detail logging was lowered from a 1000 ms threshold to 250 ms and expanded to include:

- high-level phase timings
- `computeMetrics`
- runtime diff / patch phases
- attachment recovery sub-metrics

This turned the investigation from guesswork into a reproducible profiling loop.

### 2. Attachment Recovery Profiling

`reconcilePendingAttachmentJobsForSheetDocument` was instrumented with:

- `candidateCellCount`
- `jobQueryCount`
- `matchedJobCount`
- `jobCacheHitCount`
- `jobLookupMs`
- `payloadBuildMs`
- `cellWriteMs`
- `persistMutationMs`
- `candidateWithStartedAtCount`
- `candidateWithAttachmentRequestIdCount`
- `missingStartedAtNoJobCount`

This showed that the main cost inside the phase was repeated empty job lookup.

### 3. Fewer Job Queries Per Candidate Cell

Attachment recovery was changed from multiple status-specific queries per candidate cell to a single query plus in-memory status selection.

This reduced unnecessary lookup overhead, but it did not eliminate the root cause because the jobs were missing entirely.

### 4. Reuse Materialized Attachment Results

The durable `files.extract_content` result path was updated so completed job results could reuse:

- `contentArtifactId`
- `binaryArtifactId`
- `downloadUrl`
- `previewUrl`

This prevents `computeGrid` from rebuilding attachment payload artifacts when the job result is already materialized.

### 5. Fail Fast For Broken Pending Attachment State

Attachment recovery now treats "pending attachment with no `startedAt` and no matching job" as stale broken state and converts it to a failure payload instead of polling forever.

This is what finally removed the two orphaned attachment cells from the hot path.

## Final Performance Interpretation

For the investigated workbook:

- the slow `computeGrid` requests were not caused by the formula engine
- they were caused by stale attachment recovery work that happened synchronously before compute

After the stale pending attachments were recovered:

- the one-time recovery still cost time on that request
- future requests should stop paying that same attachment lookup penalty

The remaining steady-state costs in the traces were secondary:

- `computeSheetSnapshot`
- `persistSnapshotMs`
- `requireAccessibleSheetDocument`

Those are worth optimizing only after attachment orphan cleanup is no longer part of the request path.

## Operational Guidance

When `sheets.computeGrid` is slow, check these fields first:

1. `reconcilePendingAttachmentJobs.durationMs`
2. `matchedJobCount`
3. `candidateWithStartedAtCount`
4. `candidateWithAttachmentRequestIdCount`
5. `missingStartedAtNoJobCount`
6. `computeMetrics.evaluateWorkbookMs`
7. `computeMetrics.persistSnapshotMs`

Interpretation:

- high `reconcilePendingAttachmentJobs` + low `evaluateWorkbookMs` means the bottleneck is attachment recovery, not compute
- `matchedJobCount = 0` with pending candidates means stale or orphaned attachment state
- `candidateWithStartedAtCount = 0` or `candidateWithAttachmentRequestIdCount = 0` means pending metadata is being lost before recovery

## Follow-Up Work

The performance issue was mitigated on the hot path, but the underlying correctness gap still needs a proper fix:

- preserve `startedAt` end-to-end for pending attachment payloads
- preserve `attachmentRequestId` end-to-end for pending attachment payloads
- verify that pending attachment metadata survives client update, server persistence, runtime compaction, and read hydration

The best place to continue is the client-to-server attachment pending path around:

- `imports/ui/metacell/runtime/attachment-upload-runtime.js`
- `imports/api/sheets/index.js`
- attachment payload compaction / persistence helpers
