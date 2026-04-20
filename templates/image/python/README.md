# Image Provider Template: Python

This example matches the current local image adapter shape.

Endpoint contract:

- `GET /health`
- `GET /generate?text=...`

Start:

```bash
python3 server.py
```

Then point the package to `http://127.0.0.1:5512`.

Notes:

- The sample returns a tiny built-in PNG.
- Replace the demo bytes with real model output.

