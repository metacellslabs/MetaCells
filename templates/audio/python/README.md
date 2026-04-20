# Audio Provider Template: Python

This example follows the local TTS-style endpoint shape.

Endpoint contract:

- `GET /health`
- `POST /tts` with `{ "text": "..." }`

Start:

```bash
python3 server.py
```

Then point the package to `http://127.0.0.1:5612`.

Notes:

- The sample returns a tiny generated WAV tone.
- Replace the tone generator with your real TTS engine.

