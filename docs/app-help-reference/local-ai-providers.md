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
| MetaCells Media Server | `http://127.0.0.1:8421` | Empty unless the local media server requires a bearer token | Local image, video, music, speech, and assistant-planned media generation |
| MetaCells Mock AI Provider | `http://127.0.0.1:8422` and `http://127.0.0.1:8422/v1` | Empty | Deterministic local testing of text, image, video, audio, music, content, delays, hangs, rate limits, and provider errors |

LM Studio and Ollama are used as OpenAI-compatible endpoints. Text workflows use chat completions. Image generation is disabled for these provider definitions; use a dedicated image generation provider or MetaCells Media Server for media formulas such as `=IMAGE(...)`, `=VIDEO(...)`, `=MUSIC(...)`, `=SAY(...)`, and `=CREATE_CONTENT(...)`.

`=IMAGE(prompt, @image)` reference-image editing is currently enabled for OpenAI and Gemini image providers. Local Image Generator and MetaCells Media Server image generation use their text-to-image request paths unless their local API contract is extended to accept reference images.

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

## Configure MetaCells Media Server

1. Start the local MetaCells AI Media Server.
2. Open `Settings`.
3. Open `AI providers`.
4. Select `MetaCells Media Server`.
5. Set `Base URL` to `http://127.0.0.1:8421` unless your server uses a different host or port.
6. Leave `Bearer token` empty unless the local server requires one.
7. Save the provider.
8. In capability defaults, select MetaCells Media Server for the media capabilities you want to use.

## Configure MetaCells Mock AI Provider

The mock provider is for development and automated testing. It returns fixed text, image, video, and audio values, stores only a small capped in-memory job table, and uses timers instead of real generation work.

1. Start it from `apps/app`:

```bash
npm run mock:ai-provider
```

2. For text and image-description testing, configure an OpenAI-compatible provider such as LM Studio with base URL `http://127.0.0.1:8422/v1` and model `metacells-mock-text`.
3. For generated media testing, configure MetaCells Media Server with base URL `http://127.0.0.1:8422`, empty token, and model `metacells-mock-video`.
4. In capability defaults, select the mock media provider for image, video, audio, music, and content creation capabilities.

Default simulated delays:

| Capability | Delay |
| --- | ---: |
| Text | 250 ms |
| Image | 1 s |
| Audio | 1 s |
| Music | 2.5 s |
| Video | 30 s |
| Content creation | 2.5 s |

Override delays with env vars such as `METACELLS_MOCK_AI_VIDEO_DELAY_MS=30000`, `METACELLS_MOCK_AI_IMAGE_DELAY_MS=1000`, and `METACELLS_MOCK_AI_PORT=8422`.

To exercise provider failures, pass a scenario with query string `?scenario=rate_limit`, request header `x-mock-ai-scenario: error`, or include one of these markers in the prompt: `[mock:error]`, `[mock:rate_limit]`, `[mock:hang]`, `[mock:timeout]`. Supported scenarios are `error`, `server_error`, `rate_limit`, `auth`, `safety`, `hang`, and `timeout`.

Useful formulas:

```text
=VIDEO("10 second product reveal with sound")
=MUSIC("30 second upbeat synth intro with light drums")
=SAY("Welcome to the weekly update.")
=CREATE_CONTENT("Use this first frame and make a short video with sound", @frame)
```

## Use In Workbooks

After activation, normal AI prompt cells and text AI formulas use the active local provider when the capability matches.

Example:

```text
Summarize @source_notes into decisions, risks, and next actions.
```

Use LM Studio and Ollama for draft-heavy text work. Use MetaCells Media Server for local media generation when the media server is running. Use hosted providers when you need stronger reasoning, managed reliability, specific model features, or managed media generation.

## Troubleshooting

- `Base URL required`: enter the provider URL in Settings.
- `Choose a model`: load models or type the model id exactly as the local provider reports it.
- `Connection failed`: confirm LM Studio or Ollama is running and the local server is enabled.
- `No models found`: pull or download a model first, then use `Load models`.
- Desktop app cannot reach the provider: if the backend runs in Docker or another isolated runtime, replace `127.0.0.1` with a host reachable from that runtime.
- Image formulas do not use LM Studio or Ollama: these local provider definitions do not enable image generation.
- MetaCells Media Server formulas stay pending or fail: confirm the media server is running, the base URL matches its host and port, and any required bearer token is saved in Settings.

## Related Docs

- [Desktop App](../app-desktop-app.md)
- [Learn: Desktop App](../learn/desktop-app.md)
- [AI Workflows](./ai-workflows.md)
