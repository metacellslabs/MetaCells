# Video Provider Template: Node.js

This is a scaffold for a future local video adapter.

Endpoint contract used here:

- `GET /health`
- `POST /generate` with `{ "prompt": "..." }`

Start:

```bash
node server.js
```

Then point the package to `http://127.0.0.1:5711`.

Notes:

- The sample returns placeholder MP4 bytes.
- Replace `SAMPLE_MP4_BASE64` with real generated video output.
- Current MetaCells runtime does not yet have a generic `local-video-generator` adapter.

