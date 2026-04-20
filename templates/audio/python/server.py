import io
import json
import math
import os
import wave
from http.server import BaseHTTPRequestHandler, HTTPServer

HOST = os.getenv("HOST", "127.0.0.1")
PORT = int(os.getenv("PORT", "5612"))


def build_sine_wave_wav(duration_ms=400, frequency=440):
    sample_rate = 16000
    samples = max(1, int(sample_rate * duration_ms / 1000))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)
        frames = bytearray()
        for i in range(samples):
            value = math.sin(2 * math.pi * frequency * i / sample_rate)
            sample = int(max(-1.0, min(1.0, value)) * 16383)
            frames.extend(int(sample).to_bytes(2, "little", signed=True))
        wav_file.writeframes(bytes(frames))
    return buf.getvalue()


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
            return self._send_json(200, {"ok": True, "provider": "template-audio-python"})
        return self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        if self.path != "/tts":
            return self._send_json(404, {"error": "Not found"})
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b""
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            payload = {}
        text = str(payload.get("text", "")).strip()
        if not text:
            return self._send_json(400, {"error": "Missing text"})
        wav_data = build_sine_wave_wav()
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(wav_data)))
        self.end_headers()
        self.wfile.write(wav_data)


if __name__ == "__main__":
    server = HTTPServer((HOST, PORT), Handler)
    print(f"template-audio-python listening on http://{HOST}:{PORT}")
    server.serve_forever()

