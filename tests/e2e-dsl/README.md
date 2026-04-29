# Client E2E DSL: Attachment -> AI -> AI

These scenarios exercise the client-side chain:

1. attach a file into a file cell
2. wait until attachment extraction is resolved
3. create an AI formula that depends on the file cell
4. create a second AI formula that depends on the first AI cell
5. assert that all dependent cells resolve and do not stay stuck

By default, the runner creates a fresh temporary sheet tab inside the target workbook and runs the scenario there.
If you do not pass `--url` or `--sheet`, it also creates a fresh workbook first.

## Files

- `attachment-ai-chain-summary.dsl`
  - attach file in `D8`
  - compute summary in `E8`
  - compute one-sentence rewrite in `E11`
- `attachment-ai-chain-keypoints.dsl`
  - attach file in `D8`
  - extract beneficiary/amount in `E8`
  - narrow to beneficiary-only answer in `E11`
- `vecsearch.dsl`
  - seeds deterministic embedding cache entries
  - verifies `VECSEARCH(...)` resolves to the closest semantic match
- `veclookups.dsl`
  - seeds deterministic embedding cache entries
  - verifies `VECLOOKUPS(...)` resolves and spills ranked matches
- `interact-image.dsl`
  - creates `INTERACT(IMAGE(...))`
  - waits for pending interact request materialization
  - sends a refinement message through the action runtime
  - confirms the final image result
- `interact-video.dsl`
  - creates `INTERACT(VIDEO(...))`
  - waits for pending interact request materialization
  - sends a refinement message through the action runtime
  - confirms the final video result

For live AI latency profiling, use the opt-in scenarios in `tests/e2e-profile/`.

## Fixture

- `../fixtures/transaction-note.txt`

The fixture is plain text on purpose. It keeps the test focused on the attachment -> AI dependency chain without introducing PDF/docx converter variability.

## Run

Use a live workbook page:

```bash
cd app
npm run test:client:dsl -- --url http://127.0.0.1:3400/metacell/<sheetId>/sheet-1 --script tests/e2e-dsl/attachment-ai-chain-summary.dsl
```

Or let the runner create the workbook automatically:

```bash
cd app
npm run test:client:dsl -- --script tests/e2e-dsl/attachment-ai-chain-summary.dsl
```

Or:

```bash
cd app
npm run test:client:dsl -- --url http://127.0.0.1:3400/metacell/<sheetId>/sheet-1 --script tests/e2e-dsl/attachment-ai-chain-keypoints.dsl
```

If you intentionally want to run against the current active sheet instead of a fresh test sheet:

```bash
cd app
npm run test:client:dsl -- --url http://127.0.0.1:3400/metacell/<sheetId>/sheet-1 --script tests/e2e-dsl/attachment-ai-chain-summary.dsl --no-create-test-sheet
```

## Notes

- The scripts intentionally use `expect_eventually ... within <ms>` instead of fixed sleeps for AI cells.
- For manual AI mode, use `update <cell>` after `set <cell> ...` to trigger the same recompute path as the UI Update action.
- For media capture of a rendered workbook cell block, use `selector cells A1:D6` on `media_start` or `media_screenshot`; the runner crops to the union box of those real grid cells plus the matching row/column headers instead of the full workbook viewport.
- For media scenes with long text, use `cell_wrap A1:D6 on`, `column_width B 300`, and `row_height 2 58` before `media_start` so generated cells remain readable in the capture.
- For interact flows, use:
  - `interact_message <cell> "<text>"`
  - `interact_confirm <cell>`
  - `interact_cancel <cell>`
  - `expect_request_eventually <cell> <field.path> <op> <value> within <ms>`
- By default they run on a newly created writable sheet tab, so they do not depend on the workbook's existing `sheet-1` contents.
- The scenario itself still uses cells `D8`, `E8`, and `E11` on that fresh sheet.
- `vecsearch.dsl` and `veclookups.dsl` use `seed_embedding` to prefill workbook cache entries for deterministic semantic search in browser e2e runs.
- A passing run means the chain resolved on the client and did not remain in `pending`, `stale`, or skeleton state.
