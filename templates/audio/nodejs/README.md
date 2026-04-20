# Audio Provider Template: Node.js

This example follows the local TTS-style endpoint shape.

Endpoint contract:

- `GET /health`
- `POST /tts` with `{ "text": "..." }`

Start:

```bash
node server.js
```

Then point the package to `http://127.0.0.1:5611`.

Notes:

- The sample returns a tiny generated WAV tone.
- Replace `buildSineWaveWav` with your real TTS engine.

