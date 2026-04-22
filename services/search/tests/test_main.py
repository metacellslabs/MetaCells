import importlib
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path


class _FakeEncodedVectors:
    def __init__(self, rows):
        self._rows = rows

    def tolist(self):
        return self._rows


class _FakeModel:
    def __init__(self, model_name):
        self.model_name = model_name
        self.calls = []

    def encode(self, values, normalize_embeddings=True):
        self.calls.append(
            {
                "values": list(values),
                "normalize_embeddings": normalize_embeddings,
            }
        )
        return _FakeEncodedVectors([[0.1, 0.2], [0.3, 0.4]][: len(values)])


try:
    import fastapi  # noqa: F401
    from fastapi.testclient import TestClient  # noqa: E402
except ModuleNotFoundError as error:
    raise unittest.SkipTest(f"search test dependencies are not installed: {error}") from error


fake_sentence_transformers = types.ModuleType("sentence_transformers")
fake_sentence_transformers.SentenceTransformer = _FakeModel
sys.modules.setdefault("sentence_transformers", fake_sentence_transformers)


def _fake_snapshot_download(repo_id, cache_dir=None, local_files_only=False):
    cache_root = Path(cache_dir or tempfile.gettempdir())
    snapshot_dir = cache_root / "models--" / repo_id.replace("/", "--")
    if local_files_only and not snapshot_dir.exists():
        raise FileNotFoundError(repo_id)
    snapshot_dir.mkdir(parents=True, exist_ok=True)
    return str(snapshot_dir)


fake_huggingface_hub = types.ModuleType("huggingface_hub")
fake_huggingface_hub.snapshot_download = _fake_snapshot_download
sys.modules.setdefault("huggingface_hub", fake_huggingface_hub)

search_main = importlib.import_module("main")


class SearchMainTests(unittest.TestCase):
    def setUp(self):
        search_main.get_model.cache_clear()
        self._previous_cache_dir = os.environ.get("SEARCH_MODEL_CACHE_DIR")
        self._tempdir = tempfile.TemporaryDirectory()
        os.environ["SEARCH_MODEL_CACHE_DIR"] = self._tempdir.name

    def tearDown(self):
        if self._previous_cache_dir is None:
            os.environ.pop("SEARCH_MODEL_CACHE_DIR", None)
        else:
            os.environ["SEARCH_MODEL_CACHE_DIR"] = self._previous_cache_dir
        self._tempdir.cleanup()

    def test_normalize_inputs_prefers_inputs_list(self):
        payload = search_main.EmbedRequest(inputs=["hello", None], input_type="passage")
        self.assertEqual(search_main.normalize_inputs(payload), ["hello", ""])

    def test_prefix_texts_applies_query_prefix(self):
        self.assertEqual(
            search_main.prefix_texts(["hello", "world"], "query"),
            ["query: hello", "query: world"],
        )

    def test_ensure_model_snapshot_downloads_missing_model(self):
        snapshot_path, downloaded = search_main.ensure_model_snapshot("fake/model")
        self.assertTrue(downloaded)
        self.assertTrue(snapshot_path.exists())

    def test_health_returns_ok(self):
        client = TestClient(search_main.app)
        response = client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "ok")

    def test_embed_returns_empty_vectors_for_empty_payload(self):
        client = TestClient(search_main.app)
        response = client.post("/embed", json={"inputs": [], "input_type": "passage"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["vectors"], [])

    def test_embed_uses_prefixed_values_and_returns_vectors(self):
        fake_model = _FakeModel("fake-model")
        search_main.get_model = lambda: fake_model
        client = TestClient(search_main.app)

        response = client.post(
            "/embed",
            json={"inputs": ["alpha", "beta"], "input_type": "query"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            fake_model.calls[0]["values"],
            ["query: alpha", "query: beta"],
        )
        self.assertEqual(response.json()["vectors"], [[0.1, 0.2], [0.3, 0.4]])


if __name__ == "__main__":
    unittest.main()
