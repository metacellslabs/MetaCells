---
sidebar_position: 4
---

# Local AI Providers

Local AI providers let the desktop app use a model running on the same workstation instead of a hosted AI API.

Use them when you want:

- local experimentation before choosing a hosted model;
- lower marginal cost for repeated drafts and internal workflows;
- offline or low-connectivity drafting when the local model is already installed;
- more control over which model handles workbook text;
- fewer external provider calls for non-sensitive first drafts.

Local providers still run through provider settings. Do not paste credentials, private keys, customer data, or private local paths into documentation, screenshots, shared workbooks, or Hub packages.

## Supported Local Providers

| Provider | Default Base URL | API Key | Best For |
| --- | --- | --- | --- |
| LM Studio | `http://127.0.0.1:1234/v1` | Empty unless your local server requires one | Desktop model testing, model switching from a GUI, local OpenAI-compatible chat completions |
| Ollama | `http://127.0.0.1:11434/v1` | Empty by default | Lightweight local models, CLI-managed model pulls, repeatable local text workflows |

Both providers are used as OpenAI-compatible endpoints. Text workflows use chat completions. Image generation is disabled for these provider definitions; use a dedicated image generation provider for `=IMAGE(...)`.

## Configure LM Studio

1. Install LM Studio.
2. Download a model that fits your machine.
3. Start the local server in LM Studio.
4. Enable the OpenAI-compatible API endpoint.
5. Open `Settings`.
6. Open `AI providers`.
7. Select `LM Studio`.
8. Set `Base URL` to `http://127.0.0.1:1234/v1` unless your server uses a different host or port.
9. Leave `API Key` empty unless your LM Studio setup explicitly requires one.
10. Use `Load models`, select or type the model id, then use `Test`.
11. Save and activate the provider.

## Configure Ollama

1. Install Ollama.
2. Start Ollama.
3. Pull a model, for example `llama3.2`.
4. Open `Settings`.
5. Open `AI providers`.
6. Select `Ollama`.
7. Set `Base URL` to `http://127.0.0.1:11434/v1` unless your server uses a different host or port.
8. Leave `API Key` empty for a default local Ollama setup.
9. Set `Model` to the pulled model name, for example `llama3.2`.
10. Use `Test`.
11. Save and activate the provider.

## Use In Workbooks

After activation, normal AI prompt cells and text AI formulas use the active local provider when the capability matches.

Example:

```text
Summarize @source_notes into decisions, risks, and next actions.
```

Use local providers for draft-heavy text work. Use hosted providers when you need stronger reasoning, managed reliability, specific model features, vision support, or image/video/audio generation.

## Troubleshooting

- `Base URL required`: enter the provider URL in Settings.
- `Choose a model`: load models or type the model id exactly as the local provider reports it.
- `Connection failed`: confirm LM Studio or Ollama is running and the local server is enabled.
- `No models found`: pull or download a model first, then use `Load models`.
- Desktop app cannot reach the provider: if the backend runs in Docker or another isolated runtime, replace `127.0.0.1` with a host reachable from that runtime.
- Image formulas do not use LM Studio or Ollama: these local provider definitions do not enable image generation.

## Related Docs

- [Desktop App](../app-desktop-app.md)
- [Learn: Desktop App](../learn/desktop-app.md)
- [AI Workflows](./ai-workflows.md)
