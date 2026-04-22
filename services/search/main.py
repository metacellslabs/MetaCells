from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path
from typing import Literal

from fastapi import FastAPI
from huggingface_hub import snapshot_download
from pydantic import BaseModel
from sentence_transformers import SentenceTransformer


DEFAULT_MODEL = "intfloat/multilingual-e5-base"


class EmbedRequest(BaseModel):
    input: str | None = None
    inputs: list[str] | None = None
    input_type: Literal["query", "passage"] = "passage"


class EmbedResponse(BaseModel):
    model: str
    input_type: str
    vectors: list[list[float]]


def get_model_name() -> str:
    return os.getenv("SEARCH_E5_MODEL", DEFAULT_MODEL).strip() or DEFAULT_MODEL


def get_model_cache_dir() -> Path:
    configured = os.getenv("SEARCH_MODEL_CACHE_DIR", "").strip()
    if configured:
        return Path(configured).expanduser()
    return Path.home() / ".cache" / "metacells-search"


def ensure_model_snapshot(model_name: str) -> tuple[Path, bool]:
    cache_dir = get_model_cache_dir()
    cache_dir.mkdir(parents=True, exist_ok=True)

    print(
        f"[search] startup.cache_check model={model_name} cache_dir={cache_dir}",
        flush=True,
    )

    try:
        snapshot_path = snapshot_download(
            repo_id=model_name,
            cache_dir=str(cache_dir),
            local_files_only=True,
        )
        print(
            f"[search] startup.cache_hit model={model_name} snapshot={snapshot_path}",
            flush=True,
        )
        return Path(snapshot_path), False
    except Exception:
        print(
            f"[search] startup.cache_miss model={model_name} action=download",
            flush=True,
        )
        snapshot_path = snapshot_download(
            repo_id=model_name,
            cache_dir=str(cache_dir),
        )
        print(
            f"[search] startup.download_complete model={model_name} snapshot={snapshot_path}",
            flush=True,
        )
        return Path(snapshot_path), True


@lru_cache(maxsize=1)
def get_model() -> SentenceTransformer:
    model_name = get_model_name()
    snapshot_path, _downloaded = ensure_model_snapshot(model_name)
    return SentenceTransformer(str(snapshot_path))


def normalize_inputs(payload: EmbedRequest) -> list[str]:
    if payload.inputs is not None:
        return [str(item or "") for item in payload.inputs]
    if payload.input is not None:
        return [str(payload.input or "")]
    return []


def prefix_texts(values: list[str], input_type: str) -> list[str]:
    prefix = "query: " if input_type == "query" else "passage: "
    return [f"{prefix}{value}".strip() for value in values]


app = FastAPI(title="MetaCells Search Service", version="0.2.0")


@app.on_event("startup")
def warmup_model() -> None:
    model_name = get_model_name()
    print(f"[search] startup.loading_model name={model_name}", flush=True)
    get_model()
    print(f"[search] startup.model_ready name={model_name}", flush=True)


@app.get("/health")
def health() -> dict[str, str]:
    return {
        "status": "ok",
        "model": get_model_name(),
        "cache_dir": str(get_model_cache_dir()),
    }


@app.post("/embed", response_model=EmbedResponse)
def embed(payload: EmbedRequest) -> EmbedResponse:
    values = normalize_inputs(payload)
    if not values:
        return EmbedResponse(
            model=get_model_name(),
            input_type=payload.input_type,
            vectors=[],
        )

    model = get_model()
    vectors = model.encode(
        prefix_texts(values, payload.input_type),
        normalize_embeddings=True,
    )
    return EmbedResponse(
        model=get_model_name(),
        input_type=payload.input_type,
        vectors=[list(map(float, row)) for row in vectors.tolist()],
    )
