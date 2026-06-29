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
    /buildGeminiVeoGenerationParameters/,
  );
  assert.match(
    source,
    /normalizeGeminiVeoDurationSeconds/,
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

test('Gemini Veo defaults track current Gemini API video models', async () => {
  const providerSource = await fs.readFile(
    path.resolve('imports/api/settings/providers/GEMINI.js'),
    'utf8',
  );
  const settingsSource = await fs.readFile(
    path.resolve('imports/api/settings/index.js'),
    'utf8',
  );

  assert.match(providerSource, /veo-3\.1-fast-generate-preview/);
  assert.match(providerSource, /veo-3\.1-generate-preview/);
  assert.doesNotMatch(providerSource, /model: 'veo-3\.0-fast-generate-001'/);
  assert.match(settingsSource, /GEMINI_VEO_LEGACY_MODEL_IDS/);
  assert.match(settingsSource, /normalizeGeminiCapabilityModels/);
});

test('Gemini image defaults track current Gemini API image models', async () => {
  const providerSource = await fs.readFile(
    path.resolve('imports/api/settings/providers/GEMINI.js'),
    'utf8',
  );
  const settingsSource = await fs.readFile(
    path.resolve('imports/api/settings/index.js'),
    'utf8',
  );

  assert.match(providerSource, /gemini-3\.1-flash-image/);
  assert.match(providerSource, /gemini-3-pro-image/);
  assert.doesNotMatch(providerSource, /model: 'gemini-2\.5-flash-image'/);
  assert.match(settingsSource, /GEMINI_IMAGE_LEGACY_MODEL_IDS/);
  assert.match(settingsSource, /normalizeGeminiCapabilityModels/);
});

test('Gemini image formula requests image-only responses', async () => {
  const source = await fs.readFile(
    path.resolve('imports/api/ai/index.js'),
    'utf8',
  );

  assert.match(source, /responseModalities: \['IMAGE'\]/);
  assert.doesNotMatch(source, /responseModalities: \['TEXT', 'IMAGE'\]/);
  assert.match(source, /buildGeminiImageGenerationPrompt/);
  assert.match(source, /Create an image from this user prompt/);
  assert.match(source, /finishReasons=/);
  assert.match(source, /promptFeedback=/);
});

test('Gemini Veo video extraction supports REST and SDK response shapes', async () => {
  const source = await fs.readFile(
    path.resolve('imports/api/ai/index.js'),
    'utf8',
  );

  assert.match(source, /function extractGeminiVeoVideoUri/);
  assert.match(source, /generateVideoResponse/);
  assert.match(source, /generatedSamples/);
  assert.match(source, /generatedVideos/);
  assert.match(source, /generated_videos/);
  assert.match(source, /summarizeGeminiVeoTerminalResponse/);
  assert.match(source, /responseKeys=/);
  assert.match(source, /raiMediaFilteredReasons/);
  assert.match(source, /buildGeminiVeoProviderPolicyErrorMessage/);
  assert.match(source, /blocked by provider policy/);
  assert.match(source, /provider_policy_restriction/);
  assert.match(source, /personGeneration = 'allow_adult'/);
});
