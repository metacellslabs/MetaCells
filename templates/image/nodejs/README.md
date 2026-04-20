# Image Provider Template: Node.js

This example matches the current local image adapter shape.

Endpoint contract:

- `GET /health`
- `GET /generate?text=...`

Start:

```bash
node server.js
```

Then point the package to `http://127.0.0.1:5511`.

Notes:

- The sample returns a tiny built-in PNG.
- Replace `SAMPLE_PNG_BASE64` with real model output.

