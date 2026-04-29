import test from 'node:test';
import assert from 'node:assert/strict';

import { buildLtxVideoGenerationRequestPayload } from '../imports/api/ai/index.js';

test('hosted LTX video payload uses image_uri for reference image input', () => {
  const frameBase64 = Buffer.from([137, 80, 78, 71, 10, 20, 30, 40]).toString('base64');
  const payload = buildLtxVideoGenerationRequestPayload({
    prompt: 'animate this frame into a slow cinematic push-in',
    model: 'ltx-2-3-pro',
    videoConfig: {
      duration: 8,
      resolution: '1920x1080',
      fps: 24,
      generateAudio: true,
    },
    durationSeconds: 2,
    inferredDurationSeconds: null,
    referenceFrameImage: {
      mimeType: 'image/png',
      bytesBase64Encoded: frameBase64,
    },
  });

  assert.deepEqual(payload, {
    prompt: 'animate this frame into a slow cinematic push-in',
    model: 'ltx-2-3-pro',
    duration: 2,
    resolution: '1920x1080',
    fps: 24,
    generate_audio: true,
    image_uri: `data:image/png;base64,${frameBase64}`,
  });
});

test('hosted LTX video payload omits image_uri for text-to-video input', () => {
  const payload = buildLtxVideoGenerationRequestPayload({
    prompt: 'a majestic eagle soaring through clouds at sunset',
    model: 'ltx-2-3-fast',
    videoConfig: {
      duration: 8,
      resolution: '1920x1080',
      fps: 24,
      generateAudio: true,
    },
    durationSeconds: null,
    inferredDurationSeconds: null,
    referenceFrameImage: null,
  });

  assert.equal(payload.image_uri, undefined);
  assert.equal(payload.duration, 8);
  assert.equal(payload.model, 'ltx-2-3-fast');
});
