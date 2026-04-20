import base64
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

HOST = os.getenv("HOST", "127.0.0.1")
PORT = int(os.getenv("PORT", "5712"))
SAMPLE_MP4 = base64.b64decode(
    "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMQAAAAhmcmVlAAAAG21kYXQAAAGzABAHAAABthY="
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
        if self.path == "/health":
            return self._send_json(200, {"ok": True, "provider": "template-video-python"})
        return self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        if self.path != "/generate":
            return self._send_json(404, {"error": "Not found"})
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b""
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            payload = {}
        prompt = str(payload.get("prompt", "")).strip()
        if not prompt:
            return self._send_json(400, {"error": "Missing prompt"})
        self.send_response(200)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Content-Length", str(len(SAMPLE_MP4)))
        self.end_headers()
        self.wfile.write(SAMPLE_MP4)


if __name__ == "__main__":
    server = HTTPServer((HOST, PORT), Handler)
    print(f"template-video-python listening on http://{HOST}:{PORT}")
    server.serve_forever()
