# Video Provider Template: Python

This is a scaffold for a future local video adapter.

Endpoint contract used here:

- `GET /health`
- `POST /generate` with `{ "prompt": "..." }`

Start:

```bash
python3 server.py
```

Then point the package to `http://127.0.0.1:5712`.

Notes:

- The sample returns placeholder MP4 bytes.
- Replace the demo bytes with real generated video output.
- Current MetaCells runtime does not yet have a generic `local-video-generator` adapter.

