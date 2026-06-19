import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

test('local video parameter inference prompt distinguishes clip duration from scene timings', async () => {
  const source = await fs.readFile(
    path.resolve('imports/api/ai/index.js'),
    'utf8',
  );

  assert.match(
    source,
    /infer duration_seconds only when the prompt describes the total intended clip length/,
  );
  assert.match(
    source,
    /Do not use scene timings, shot timings, beat timings, timestamps, or per-action seconds as the total duration/,
  );
  assert.match(
    source,
    /"10 sec video: \.\.\.", "10 sec video : \.\.\.", "15-second video", "15 sec ad", "15 seconds total", or "duration: 15 seconds"/,
  );
  assert.match(
    source,
    /A title or opening directive before a colon has high priority for total duration, including when there are spaces around the colon/,
  );
  assert.match(
    source,
    /videoGeneration\.apiStyle === 'metacells-media-server-video'/,
  );
  assert.match(
    source,
    /videoGeneration\.apiStyle === 'gemini-veo'/,
  );
  assert.match(
    source,
    /inferVideoGenerationDurationSecondsFromPrompt/,
  );
  assert.match(
    source,
    /durationSeconds: Math\.round\(effectiveDurationSeconds\)/,
  );
});

test('video jobs serialize local generation and provider fetch errors name the endpoint', async () => {
  const source = await fs.readFile(
    path.resolve('imports/api/ai/index.js'),
    'utf8',
  );

  assert.match(source, /const AI_VIDEO_QUEUE_CONCURRENCY = 1;/);
  assert.match(source, /registerJobHandler\('ai\.generate_video'/);
  assert.match(source, /Math\.min\(\s*AI_VIDEO_QUEUE_CONCURRENCY,/);
  assert.match(source, /function formatProviderRequestTarget\(url\)/);
  assert.match(
    source,
    /AI provider request to \$\{formatProviderRequestTarget\(url\)\} failed/,
  );
});
