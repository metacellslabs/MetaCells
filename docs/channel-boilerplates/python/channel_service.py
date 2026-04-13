#!/usr/bin/env python3
"""
Minimal Python sidecar for provider-specific channel logic.

This service exposes a tiny HTTP API that a MetaCells JavaScript channel handler can call.
Keep OAuth session orchestration inside MetaCells JS. Use this process for provider SDK calls,
payload normalization, webhooks, or heavy parsing where Python is a better fit.
"""

from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from urllib.parse import parse_qs, urlparse


HOST = os.environ.get("CHANNEL_SERVICE_HOST", "127.0.0.1")
PORT = int(os.environ.get("CHANNEL_SERVICE_PORT", "8787"))


def json_response(handler, status_code, payload):
    body = json.dumps(payload).encode("utf-8")
    handler.send_response(status_code)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def read_json(handler):
    length = int(handler.headers.get("Content-Length", "0") or "0")
    if length <= 0:
        return {}
    raw = handler.rfile.read(length).decode("utf-8")
    if not raw:
        return {}
    return json.loads(raw)


def normalize_text(value):
    return str("" if value is None else value).strip()


def provider_test_connection(settings):
    # Replace with a real provider SDK call.
    if not normalize_text(settings.get("apiKey") or settings.get("oauthAccessToken")):
        raise ValueError("Missing provider credentials")
    return {
        "ok": True,
        "accountId": normalize_text(settings.get("accountId") or "demo-account"),
        "accountLabel": normalize_text(settings.get("accountLabel") or "Demo account"),
    }


def provider_search(settings, query, limit):
    # Replace with provider-specific search logic.
    _ = settings
    normalized_query = normalize_text(query)
    capped_limit = max(1, min(int(limit or 20), 100))
    items = [
        {
            "id": "demo-1",
            "title": "Example item",
            "summary": normalized_query,
            "url": "https://example.test/items/demo-1",
            "createdAt": "2026-01-01T00:00:00.000Z",
            "connectorId": "__CHANNEL_ID__",
            "label": "__PROVIDER_SLUG__",
            "event": "message.new",
            "raw": {"query": normalized_query},
        }
    ] if normalized_query else []
    return {
        "ok": True,
        "query": normalized_query,
        "source": "remote",
        "total": len(items),
        "items": items[:capped_limit],
    }


def provider_send(settings, payload):
    # Replace with provider-specific send or upload logic.
    _ = settings
    return {
        "ok": True,
        "id": "sent-demo-1",
        "raw": payload,
    }


class ChannelServiceHandler(BaseHTTPRequestHandler):
    server_version = "MetaCellsPythonChannel/0.1"

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            json_response(self, 200, {"ok": True})
            return

        if parsed.path == "/search":
            query = parse_qs(parsed.query)
            settings = {
                "apiKey": self.headers.get("X-Provider-Api-Key", ""),
                "oauthAccessToken": self.headers.get("Authorization", "").removeprefix("Bearer ").strip(),
            }
            payload = provider_search(
                settings,
                query.get("q", [""])[0],
                int(query.get("limit", ["20"])[0] or "20"),
            )
            json_response(self, 200, payload)
            return

        json_response(self, 404, {"ok": False, "error": "Not found"})

    def do_POST(self):
        parsed = urlparse(self.path)
        try:
            payload = read_json(self)
            if parsed.path == "/test-connection":
                json_response(self, 200, provider_test_connection(payload.get("settings", {})))
                return
            if parsed.path == "/send":
                json_response(
                    self,
                    200,
                    provider_send(payload.get("settings", {}), payload.get("payload", {})),
                )
                return
            json_response(self, 404, {"ok": False, "error": "Not found"})
        except Exception as error:  # noqa: BLE001
            json_response(self, 400, {"ok": False, "error": normalize_text(error)})

    def log_message(self, fmt, *args):
        return


def main():
    server = HTTPServer((HOST, PORT), ChannelServiceHandler)
    print(f"Python channel service listening on http://{HOST}:{PORT}")
    server.serve_forever()


if __name__ == "__main__":
    main()
