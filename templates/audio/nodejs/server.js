import http from 'http';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 5611);

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function buildSineWaveWav(durationMs = 400, frequency = 440) {
  const sampleRate = 16000;
  const samples = Math.max(1, Math.floor((sampleRate * durationMs) / 1000));
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const t = i / sampleRate;
    const value = Math.sin(2 * Math.PI * frequency * t);
    const sample = Math.max(-1, Math.min(1, value)) * 0x3fff;
    pcm.writeInt16LE(sample, i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

http
  .createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      return sendJson(res, 200, { ok: true, provider: 'template-audio-node' });
    }
    if (req.method === 'POST' && req.url === '/tts') {
      let body = '';
      req.on('data', (chunk) => {
        body += String(chunk);
      });
      req.on('end', () => {
        let payload = {};
        try {
          payload = JSON.parse(body || '{}');
        } catch (_error) {}
        const text = String(payload.text || '').trim();
        if (!text) return sendJson(res, 400, { error: 'Missing text' });
        const wav = buildSineWaveWav();
        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'Content-Length': wav.length,
          'X-Provider-Prompt': text.slice(0, 120),
        });
        res.end(wav);
      });
      return;
    }
    sendJson(res, 404, { error: 'Not found' });
  })
  .listen(PORT, HOST, () => {
    console.log(`template-audio-node listening on http://${HOST}:${PORT}`);
  });

