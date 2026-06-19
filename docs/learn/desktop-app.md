---
sidebar_position: 37
---

# Desktop App

The desktop app is the best surface for building workflows that need a full keyboard, local files, and repeated editing.

Use it for builder work. Use the mobile app for operator runs that should not require workbook editing.

## Desktop Strengths

- Fast sheet editing with keyboard shortcuts.
- Local file selection into file cells.
- Local AI provider setup with LM Studio, Ollama, or MetaCells Media Server.
- Workbook review on a larger screen.
- Approval and interaction handling in the same workspace.
- Desktop update controls in Settings when running inside the Tauri shell.

## Desktop Boundaries

- Do not paste provider keys or OAuth secrets into cells.
- Do not document local private paths or screenshots with private files.
- Do not assume desktop-only behavior exists in the web app.
- Do not use the desktop shell as the only place where workflow state exists.

## Typical Desktop Workflow

1. Create a workbook from the desktop app.
2. Put stable inputs in named cells.
3. Upload local files into file cells.
4. Build AI Value, AI List, or AI Table cells for generation.
5. Convert repeated logic into formulas where useful.
6. Add `CONFIRM` or `INTERACT` before risky actions.
7. Test with fake sample data.
8. Package or share the workflow for web, mobile, or Hub use.

## Local File Pattern

1. Select an input cell.
2. Use file selection to upload a file.
3. Name the cell `source_file`.
4. Mention it in a prompt:

```text
Summarize @source_file into facts, risks, and next actions.
```

5. Generate a reviewed output cell.
6. Export the output:

```text
=PDF("reviewed-report.pdf", @reviewed_output)
```

## Local AI Provider Pattern

Use this pattern when the desktop workflow can use a local text model.

1. Install and start a local provider.
2. For LM Studio, load a model and start the local OpenAI-compatible server.
3. For Ollama, pull a model such as `llama3.2`.
4. For MetaCells Media Server, start the local MetaCells AI Media Server.
5. Open `Settings`.
6. Open `AI providers`.
7. Select `LM Studio`, `Ollama`, or `MetaCells Media Server`.
8. Confirm the base URL: `http://127.0.0.1:1234/v1` for LM Studio, `http://127.0.0.1:11434/v1` for Ollama, or `http://127.0.0.1:8421` for MetaCells Media Server.
9. Leave API key empty unless your local server requires one.
10. Load or enter the model id when the provider exposes models.
11. Use `Test`, then save and activate the provider.

Good first test:

```text
Summarize @meeting_notes into 5 decisions and 5 follow-up actions.
```

Use LM Studio and Ollama for draft-heavy text work. Use MetaCells Media Server for local media formulas such as `=VIDEO(...)`, `=MUSIC(...)`, `=SAY(...)`, and `=CREATE_CONTENT(...)`. Switch back to a hosted or specialized provider when the workflow needs managed uptime, stronger reasoning, or higher reliability.

## Update Pattern

Desktop update controls are visible only in the desktop shell.

1. Open Settings.
2. Go to the general desktop update area.
3. Check for updates.
4. Review the available version.
5. Install and restart when ready.

For detailed local provider setup, see [Local AI Providers](../app-help-reference/local-ai-providers.md).

For release and packaging operations, use [App Runtime Operations](../miscellaneous/runtime-operations.md). Release operators can also search the repo-local `docs/desktop-updates.md` archive for updater rollout details.
