---
sidebar_position: 42
---

# Troubleshooting

Use this page when the app does not do what you expect. Start from the visible symptom, then check the smallest surface that can explain it.

## First Checks

1. Refresh the workbook.
2. Check whether the cell is in `Values` or `Formulas` display mode.
3. Open Cell Inspector for the active cell.
4. Check the Requests panel for pending `CONFIRM` or `INTERACT` work.
5. Open Settings if the issue mentions providers, channels, billing, or OAuth.
6. Try again with fake sample data before using real workflow data.

## AI Formulas Do Not Run

Symptom:

- cell shows `...Waiting for...`
- cell shows `...Asking...` for too long
- AI Assistant says provider setup is needed
- live indicator says AI formulas are unavailable

Check:

- Settings > AI Providers has an active text provider.
- The selected provider test passes.
- Desktop users have configured their own provider key when required.
- Hosted users have enough managed AI balance when managed billing is enabled.
- The prompt does not depend on a missing mentioned cell or file.

Do:

1. Open Settings > AI Providers.
2. Select the intended provider.
3. Run the provider test.
4. Save or set it active.
5. Return to the workbook.
6. Rerun the selected AI cell.

See [Runs](./runs.md) for run states, retries, and scheduled run history.

## Balance Low

Symptom:

- cell or assistant message says `Balance low`
- managed provider calls are blocked

Check:

- Billing page shows current prepaid balance.
- The workflow is using a managed provider, not a BYO/local provider.
- The app is not running as desktop-only provider mode.

Do:

1. Open Billing.
2. Top up credits if hosted billing is enabled.
3. Return to the workbook.
4. Rerun the blocked cell.

## Mention Resolves Wrong Content

Symptom:

- AI output uses stale or unexpected context
- a named cell points to the wrong value
- a range is too large or too small

Check:

- Use Cell Inspector on the prompt or formula cell.
- Compare `@name`, `@@name`, and `_@name`.
- Check whether a sheet name needs quotes.
- Check whether a range mention like `@A1:B10` includes the intended rows.

Do:

1. Replace raw coordinates with named cells.
2. Keep visible context as `@name`.
3. Use `@@name` only for hidden AI context.
4. Use `_@name` only when raw source metadata is needed.
5. Rerun with a tiny sample range first.

## Artifact Preview Is Unavailable

Symptom:

- preview says unavailable
- image, video, PDF, or HTML does not render
- a generated file only shows a label

Check:

- The source cell actually contains an attachment or generated artifact.
- The artifact type supports inline preview.
- Cell Inspector shows the expected file label and attachment metadata.
- The artifact was not generated from a failed or still-pending formula.
- Generated media that says `Click Update to generate it` needs a manual AI update.

Do:

1. Open Cell Inspector on the artifact cell.
2. Check the displayed value and raw content.
3. Try the download/open action if inline preview is unavailable.
4. Regenerate the artifact if the source formula failed.
5. Re-upload the file if the referenced attachment is missing.

## Channel Action Fails

Symptom:

- send/publish/update action fails
- OAuth or provider permission error appears
- channel test fails in Settings

Check:

- Channel is connected in Settings.
- Required OAuth scopes were approved.
- The selected account has access to the target resource.
- The workflow has a `CONFIRM` gate before external action.

Do:

1. Open Settings > Channels.
2. Reconnect the channel.
3. Approve requested permissions.
4. Test the channel if a test action is available.
5. Retry with fake output before sending real content.

## Approval Request Does Not Show

Symptom:

- `CONFIRM` or `INTERACT` formula exists, but no request appears
- Requests panel says no requests

Check:

- The formula cell has run.
- The formula is not waiting on an upstream dependency.
- You are looking at pending mode, not archive mode.
- The request may already be confirmed or cancelled.

Do:

1. Rerun the formula cell.
2. Open the Requests panel.
3. Toggle between Pending and Archive.
4. Open the formula origin from the request when available.

## AI Assistant Did Not Change The Workbook

Symptom:

- assistant replies, but the sheet did not change
- tool activity shows a failed action
- assistant asks for clarification repeatedly

Check:

- Recent tool activity in the assistant panel.
- The prompt names the target cells or sheet.
- The request is small enough to apply in one change.

Do:

1. Ask for one concrete workbook change.
2. Mention target cells or named cells.
3. Review tool activity.
4. Inspect changed cells.
5. Move stable logic into formulas or named cells.

## Desktop Update Controls Missing

Symptom:

- Settings does not show desktop update controls

Check:

- The app is running inside the Tauri desktop shell.
- Web deployments do not show desktop update controls.

Do:

1. Open the installed desktop app.
2. Open Settings.
3. Check the desktop update area.

## Mobile Workflow Cannot Run

Symptom:

- installed automation cannot start
- mobile flow asks for setup
- OAuth return does not complete the run

Check:

- Required inputs are declared.
- Required channels are connected server-side.
- The mobile app is only the operator surface; the backend owns channel tokens and run state.

Do:

1. Return to the builder workbook.
2. Check required inputs and channel setup.
3. Test the workflow from the web or desktop app.
4. Reinstall or rerun the mobile automation with fake data.

## Docs Page Is Blank Or Throws Runtime Errors

Symptom:

- Docusaurus page is blank
- browser console shows a runtime error

Check:

- The docs server was started with `npm run docs:start`.
- Generated Docusaurus files are not stale.
- The requested doc is included by `../../docs-site/docusaurus.config.cjs`.

Do:

1. Stop the old docs server if needed.
2. Run:

```bash
npm run docs:build
```

3. Start docs again:

```bash
npm run docs:start -- --port 3000
```

4. Open the route again.

## What To Share In A Bug Report

Share:

- page or route
- workbook action you took
- visible error text
- formula text with fake data
- screenshot with private data removed
- whether web, desktop, or mobile was used

Do not share:

- API keys
- OAuth tokens
- passwords
- private keys
- customer data
- raw provider payloads
- local credential paths
- private artifact URLs
