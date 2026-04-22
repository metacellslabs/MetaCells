# Search Service

Python embedding service for MetaCells vector formulas.

It exposes E5 embeddings over HTTP and is used by `/app` formulas such as
`VECSEARCH(...)` and `VECLOOKUPS(...)`.

The model itself is not committed into the repo or baked into the container
image. On startup the service:

- checks the configured model cache directory
- reuses the local snapshot if present
- downloads the model if it is missing

## Local Run

```bash
cd /Users/zentelechia/projects/MetaCells/apps/app/services/search
python3.11 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
SEARCH_MODEL_CACHE_DIR="$HOME/.cache/metacells-search" \
python -m uvicorn main:app --host 0.0.0.0 --port 8001
```

Notes:

- Prefer `python3.11` or `python3.12`. `python3.13` and conda-global binaries can
  lead to `torch` / `sentence-transformers` dependency mismatches.
- Use `python -m uvicorn ...` instead of bare `uvicorn` so the server always runs
  from the active virtualenv.
- Port `8001` is recommended locally because `8000` is often already occupied by Docker/Desktop tooling.

## Docker

Build and run only the search service:

```bash
cd /Users/zentelechia/projects/MetaCells/apps/app/services/search
docker compose up --build
```

Or build the image directly:

```bash
cd /Users/zentelechia/projects/MetaCells/apps/app/services/search
docker build -t metacells-search .
docker run --rm -p 8001:8000 \
  -e SEARCH_MODEL_CACHE_DIR=/app/.cache/search-models \
  -v metacells_search_model_cache:/app/.cache/search-models \
  metacells-search
```

## Model

- default: `intfloat/multilingual-e5-base`
- override with `SEARCH_E5_MODEL`
- override cache location with `SEARCH_MODEL_CACHE_DIR`
- the service prefixes inputs with `query:` or `passage:` before encoding, as required by E5

## Health Check

```bash
curl -s http://127.0.0.1:8001/health
```

Expected shape:

```json
{
  "status": "ok",
  "model": "intfloat/multilingual-e5-base",
  "cache_dir": "/Users/you/.cache/metacells-search"
}
```

## API

`POST /embed`

```json
{
  "inputs": ["hello", "how are you"],
  "input_type": "passage"
}
```

Response:

```json
{
  "model": "intfloat/multilingual-e5-base",
  "input_type": "passage",
  "vectors": [[...], [...]]
}
```

Single-input requests are also supported:

```json
{
  "input": "hello",
  "input_type": "query"
}
```

## App Integration

`/app` reads the service base URL from `METACELLS_SEARCH_API_URL`.

Local example:

```bash
cd /Users/zentelechia/projects/MetaCells/apps/app
METACELLS_SEARCH_API_URL=http://127.0.0.1:8001 npm run start
```

If you run the worker separately:

```bash
cd /Users/zentelechia/projects/MetaCells/apps/app
METACELLS_SEARCH_API_URL=http://127.0.0.1:8001 npm run start:worker
```
