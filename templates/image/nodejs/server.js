import http from 'http';
import { URL } from 'url';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 5511);
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9sX6lz8AAAAASUVORK5CYII=';
const SAMPLE_PNG = Buffer.from(SAMPLE_PNG_BASE64, 'base64');

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

http
  .createServer((req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { ok: true, provider: 'template-image-node' });
    }
    if (req.method === 'GET' && url.pathname === '/generate') {
      const text = String(url.searchParams.get('text') || '').trim();
      if (!text) return sendJson(res, 400, { error: 'Missing text' });
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': SAMPLE_PNG.length,
        'X-Provider-Prompt': text.slice(0, 120),
      });
      res.end(SAMPLE_PNG);
      return;
    }
    sendJson(res, 404, { error: 'Not found' });
  })
  .listen(PORT, HOST, () => {
    console.log(`template-image-node listening on http://${HOST}:${PORT}`);
  });

