import http from 'http';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 5711);
const SAMPLE_MP4_BASE64 = 'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMQAAAAhmcmVlAAAAG21kYXQAAAGzABAHAAABthY=';
const SAMPLE_MP4 = Buffer.from(SAMPLE_MP4_BASE64, 'base64');

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

http
  .createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      return sendJson(res, 200, { ok: true, provider: 'template-video-node' });
    }
    if (req.method === 'POST' && req.url === '/generate') {
      let body = '';
      req.on('data', (chunk) => {
        body += String(chunk);
      });
      req.on('end', () => {
        let payload = {};
        try {
          payload = JSON.parse(body || '{}');
        } catch (_error) {}
        const prompt = String(payload.prompt || '').trim();
        if (!prompt) return sendJson(res, 400, { error: 'Missing prompt' });
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Content-Length': SAMPLE_MP4.length,
        });
        res.end(SAMPLE_MP4);
      });
      return;
    }
    sendJson(res, 404, { error: 'Not found' });
  })
  .listen(PORT, HOST, () => {
    console.log(`template-video-node listening on http://${HOST}:${PORT}`);
  });

