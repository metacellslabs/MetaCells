import base64
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse

HOST = os.getenv("HOST", "127.0.0.1")
PORT = int(os.getenv("PORT", "5512"))
SAMPLE_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9sX6lz8AAAAASUVORK5CYII="
)


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/health":
          return self._send_json(200, {"ok": True, "provider": "template-image-python"})
        if parsed.path == "/generate":
            text = parse_qs(parsed.query).get("text", [""])[0].strip()
            if not text:
                return self._send_json(400, {"error": "Missing text"})
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(SAMPLE_PNG)))
            self.end_headers()
            self.wfile.write(SAMPLE_PNG)
            return
        self._send_json(404, {"error": "Not found"})


if __name__ == "__main__":
    server = HTTPServer((HOST, PORT), Handler)
    print(f"template-image-python listening on http://{HOST}:{PORT}")
    server.serve_forever()

