# Local Provider Templates

This folder contains scaffolds for local AI providers that can be installed as provider packages.

Structure:

- `image/nodejs`
- `image/python`
- `video/nodejs`
- `video/python`
- `audio/nodejs`
- `audio/python`

Each example includes:

- `provider.package.json`
- a tiny local HTTP server
- a short `README.md`

## Contract

A local provider package is expected to include:

1. `provider.package.json`
2. a runnable local service
3. a health endpoint
4. one or more capability declarations

Minimal package shape:

```json
{
  "provider": {
    "id": "my-provider",
    "name": "My Provider",
    "type": "local_service",
    "baseUrlTemplate": "http://127.0.0.1:{port}",
    "enabled": true,
    "capabilities": {
      "text2image": {
        "enabled": true,
        "apiStyle": "local-image-generator",
        "defaultModelId": "demo-model"
      }
    }
  },
  "runtime": {
    "kind": "local-service",
    "network": {
      "bind": "127.0.0.1",
      "preferredPort": 5510,
      "portRange": [5510, 5599]
    },
    "start": {
      "type": "command",
      "cwd": ".",
      "cmd": "node server.js",
      "env": {
        "HOST": "{host}",
        "PORT": "{port}"
      }
    },
    "health": {
      "path": "/health"
    }
  }
}
```

## Capability IDs

Preferred IDs for the provider universe:

- `text2text`
- `image2text`
- `text2image`
- `text2video`
- `text2audio`
- `text2embedding`

Current MetaCells code also understands legacy aliases:

- `imageGeneration`
- `videoGeneration`
- `audioGeneration`
- `embeddingGeneration`

## Current Runtime Notes

- `=IMAGE(...)` already supports a local adapter with `apiStyle: "local-image-generator"`.
- `=AUDIO(...)` currently goes through the TTS service path; these templates are the target package shape for unification.
- `=VIDEO(...)` currently supports Gemini Veo. Local video examples here are scaffolds for a future local adapter.

## HTTP Endpoint Conventions Used In These Templates

- Image: `GET /generate?text=...` -> returns image bytes
- Audio: `POST /tts` with `{ "text": "..." }` -> returns audio bytes
- Video: `POST /generate` with `{ "prompt": "..." }` -> returns video bytes or a stub payload

## Recommended Workflow

1. Copy the closest template.
2. Rename provider ids, model ids, and ports.
3. Replace the demo generation code with your real model call.
4. Keep `/health` stable.
5. Import the package through the provider package flow.

