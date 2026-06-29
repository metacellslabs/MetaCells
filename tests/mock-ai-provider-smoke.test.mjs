import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';

function pickPort() {
  return 19_000 + Math.floor(Math.random() * 20_000);
}

async function startMockProvider() {
  const port = pickPort();
  const child = spawn(process.execPath, ['scripts/mock-ai-provider.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      METACELLS_MOCK_AI_PORT: String(port),
      METACELLS_MOCK_AI_VIDEO_DELAY_MS: '500',
      METACELLS_MOCK_AI_IMAGE_DELAY_MS: '25',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const [chunk] = await once(child.stdout, 'data');
  const line = String(chunk || '').trim();
  assert.match(line, /mock-ai-provider/);
  return {
    child,
    baseUrl: `http://127.0.0.1:${port}`,
  };
}

async function stopMockProvider(child) {
  if (!child || child.killed) return;
  child.kill('SIGTERM');
  await Promise.race([
    once(child, 'exit'),
    new Promise((resolve) => setTimeout(resolve, 500)),
  ]);
}

test('mock AI provider serves deterministic text and media jobs', async () => {
  const { child, baseUrl } = await startMockProvider();
  try {
    const chatResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'metacells-mock-text',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    });
    assert.equal(chatResponse.status, 200);
    const chat = await chatResponse.json();
    assert.equal(chat.choices[0].message.content, 'MetaCells mock AI response.');

    const createResponse = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'video' }),
    });
    assert.equal(createResponse.status, 202);
    const createPayload = await createResponse.json();
    assert.ok(createPayload.job_id);

    const earlyDownload = await fetch(`${baseUrl}/jobs/${createPayload.job_id}/download`);
    assert.equal(earlyDownload.status, 202);

    await new Promise((resolve) => setTimeout(resolve, 550));
    const download = await fetch(`${baseUrl}/jobs/${createPayload.job_id}/download`);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'video/mp4');
    assert.ok((await download.arrayBuffer()).byteLength > 0);

    const rateLimit = await fetch(`${baseUrl}/v1/chat/completions?scenario=rate_limit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'metacells-mock-text',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    });
    assert.equal(rateLimit.status, 429);
  } finally {
    await stopMockProvider(child);
  }
});
