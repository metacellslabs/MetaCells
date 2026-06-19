---
sidebar_position: 7
---

# Desktop App

The MetaCells desktop app is the local workstation surface for building and running workbooks. It uses the same app concepts as the web app: sheets, cells, formulas, files, channels, approvals, and generated artifacts.

Use the desktop app when the workflow benefits from a local shell, local files, desktop clipboard behavior, or desktop update management.

![Desktop shell with workbook, local files, settings, and update controls](/img/docs-ui/desktop-shell.png)

## What It Is For

- Build and edit workbooks on a desktop workstation.
- Run local and server-backed workbook workflows from the same UI.
- Upload files from the local machine into file cells.
- Use desktop clipboard and keyboard shortcuts while editing sheets.
- Review approval and interaction requests in the app.
- Connect local AI providers such as LM Studio or Ollama for desktop text workflows.
- Check and install desktop updates from Settings when the Tauri shell is available.

## What Stays Server-Side

The desktop app is not a place to store provider secrets in documentation or workbook examples. Auth, channel tokens, billing state, provider configuration, file persistence, run state, and durable jobs remain owned by the app backend or configured server-side services.

## Local AI Providers

Desktop users can connect local AI providers when they want workbook AI cells to call a model running on the same machine.

Use this for:

- local draft generation before sending work to a hosted provider;
- repeated text workflows where hosted API cost is not necessary;
- offline or low-connectivity work after the local model is installed;
- comparing model behavior before choosing a default provider;
- keeping early drafts on the workstation instead of sending them to an external AI API.

Supported local provider options in Settings include:

| Provider | Base URL | Setup |
| --- | --- | --- |
| LM Studio | `http://127.0.0.1:1234/v1` | Install LM Studio, load a model, start the local server, then use the OpenAI-compatible endpoint. |
| Ollama | `http://127.0.0.1:11434/v1` | Install Ollama, pull a model such as `llama3.2`, then use the OpenAI-compatible endpoint. |
| MetaCells Media Server | `http://127.0.0.1:8421` | Start the local MetaCells AI Media Server, then use it for local image, video, music, speech, and assistant-planned content formulas. |

Leave the API key or bearer token empty unless your local server is explicitly configured to require one. Use `Settings` -> `AI providers` -> provider -> `Load models` or type the model id when the provider exposes models, then `Test`, then save and activate.

LM Studio and Ollama are best for text. Use MetaCells Media Server when a desktop workflow needs local media generation through `=VIDEO(...)`, `=MUSIC(...)`, `=SAY(...)`, or `=CREATE_CONTENT(...)`. Use hosted providers when a workflow needs stronger reasoning, managed uptime, or managed media generation.

## User Flow

1. Open the desktop app.
2. Open or create a workbook.
3. Add inputs, formulas, AI prompt cells, and file cells.
4. Run the workflow.
5. Review generated output and pending approvals.
6. Use Settings to manage local preferences, providers, channels, and desktop updates.

## Related Docs

- [Learn: Desktop App](./learn/desktop-app.md)
- [Local AI Providers](./app-help-reference/local-ai-providers.md)
- [App Runtime Operations](./miscellaneous/runtime-operations.md)
- [App Help Reference](./app-help-reference.md)

Release operators can also use the repo-local `docs/desktop-updates.md` archive for desktop updater rollout details.
