# AI Request Profiling

These scenarios are opt-in and intended for live latency profiling, not for the default smoke suite.

They run a real AI request, wait for the cell to resolve, and save a structured profile into the runner JSON output:

- client timings from the browser console
- server timings from the dedicated `ai_profile_events` trace store
- queue, provider, and apply durations for the latest AI trace
- an input-to-render SLA check: rendered result must be no later than provider response time + 2000 ms

## Run

```bash
cd app
npm run test:client:profile:ai
```

Or against an existing workbook:

```bash
cd app
npm run test:client:dsl -- --url http://127.0.0.1:3400/metacell/<sheetId>/sheet-1 --script tests/e2e-profile/ai-request-profile.dsl
```

## Output

The runner writes the profile summary into the step entry and into `result.profiles[]`.
Use `--output testing/ai-profile.json` if you want a file on disk.

The summary now includes:

- `profile.summary.aiProviderDurationMs`
- `profile.server.aiProvider.startedAt`
- `profile.server.aiProvider.finishedAt`
- `profile.server.aiProvider.durationMs`
- `profile.summary.inputToRenderMs`
- `profile.summary.inputToRenderOverProviderMs`
- `profile.summary.withinInputToRenderSla`
