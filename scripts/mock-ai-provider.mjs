#!/usr/bin/env node

import http from 'node:http';
import { randomUUID } from 'node:crypto';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8422;
const DEFAULT_TEXT_DELAY_MS = 250;
const DEFAULT_IMAGE_DELAY_MS = 1_000;
const DEFAULT_AUDIO_DELAY_MS = 1_000;
const DEFAULT_MUSIC_DELAY_MS = 2_500;
const DEFAULT_VIDEO_DELAY_MS = 30_000;
const DEFAULT_CONTENT_DELAY_MS = 2_500;
const MAX_JOBS = 250;
const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';

const FIXED_TEXT = 'MetaCells mock AI response.';
const FIXED_IMAGE_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
const FIXED_MP4_BASE64 =
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAGbW9vdg==';
const FIXED_WAV_BASE64 =
  'UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

const jobs = new Map();

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function numberFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

const config = {
  host: normalizeText(process.env.METACELLS_MOCK_AI_HOST) || DEFAULT_HOST,
  port: numberFromEnv('METACELLS_MOCK_AI_PORT', DEFAULT_PORT),
  textDelayMs: numberFromEnv('METACELLS_MOCK_AI_TEXT_DELAY_MS', DEFAULT_TEXT_DELAY_MS),
  imageDelayMs: numberFromEnv('METACELLS_MOCK_AI_IMAGE_DELAY_MS', DEFAULT_IMAGE_DELAY_MS),
  audioDelayMs: numberFromEnv('METACELLS_MOCK_AI_AUDIO_DELAY_MS', DEFAULT_AUDIO_DELAY_MS),
  musicDelayMs: numberFromEnv('METACELLS_MOCK_AI_MUSIC_DELAY_MS', DEFAULT_MUSIC_DELAY_MS),
  videoDelayMs: numberFromEnv('METACELLS_MOCK_AI_VIDEO_DELAY_MS', DEFAULT_VIDEO_DELAY_MS),
  contentDelayMs: numberFromEnv('METACELLS_MOCK_AI_CONTENT_DELAY_MS', DEFAULT_CONTENT_DELAY_MS),
};

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, Number(ms) || 0));
    if (typeof timer.unref === 'function') timer.unref();
  });
}

function jsonResponse(res, statusCode, payload, headers = {}) {
  res.writeHead(statusCode, {
    'content-type': JSON_CONTENT_TYPE,
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(`${JSON.stringify(payload)}\n`);
}

function binaryResponse(res, statusCode, base64Data, mimeType, headers = {}) {
  res.writeHead(statusCode, {
    'content-type': mimeType,
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(Buffer.from(base64Data, 'base64'));
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8').trim();
  if (!body) return {};
  return JSON.parse(body);
}

function parseDelay(url, fallback) {
  if (!url.searchParams.has('delay_ms')) return fallback;
  const value = Number(url.searchParams.get('delay_ms'));
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function resolveScenario(req, url, payload = {}) {
  const headerScenario = normalizeText(req.headers['x-mock-ai-scenario']).toLowerCase();
  const queryScenario = normalizeText(url.searchParams.get('scenario')).toLowerCase();
  const payloadScenario = normalizeText(payload.scenario || payload.mock_scenario).toLowerCase();
  const promptText = JSON.stringify(payload || {}).toLowerCase();
  const scenario = headerScenario || queryScenario || payloadScenario;
  if (scenario) return scenario;
  if (promptText.includes('[mock:error]')) return 'error';
  if (promptText.includes('[mock:rate_limit]')) return 'rate_limit';
  if (promptText.includes('[mock:hang]')) return 'hang';
  if (promptText.includes('[mock:timeout]')) return 'timeout';
  return 'ok';
}

async function applyScenario(req, res, url, payload, fallbackDelayMs) {
  const scenario = resolveScenario(req, url, payload);
  if (scenario === 'hang' || scenario === 'timeout') {
    await new Promise(() => {});
    return false;
  }
  if (scenario === 'rate_limit') {
    jsonResponse(res, 429, {
      error: {
        type: 'rate_limit_error',
        code: 'mock_rate_limit',
        message: 'Mock provider rate limit.',
      },
    });
    return false;
  }
  if (scenario === 'auth') {
    jsonResponse(res, 401, {
      error: {
        type: 'authentication_error',
        code: 'mock_auth_failed',
        message: 'Mock provider authentication failed.',
      },
    });
    return false;
  }
  if (scenario === 'safety') {
    jsonResponse(res, 400, {
      error: {
        type: 'invalid_request_error',
        code: 'mock_safety_block',
        message: 'Mock provider safety block.',
      },
    });
    return false;
  }
  if (scenario === 'server_error' || scenario === 'error') {
    jsonResponse(res, scenario === 'server_error' ? 503 : 500, {
      error: {
        type: 'mock_provider_error',
        code: 'mock_error',
        message: 'Mock provider failure.',
      },
    });
    return false;
  }
  await sleep(parseDelay(url, fallbackDelayMs));
  return true;
}

function capJobs() {
  while (jobs.size > MAX_JOBS) {
    const oldestKey = jobs.keys().next().value;
    if (!oldestKey) return;
    jobs.delete(oldestKey);
  }
}

function createJob(kind, delayMs, mimeType, base64Data, extra = {}) {
  const id = `mock-${kind}-${randomUUID()}`;
  jobs.set(id, {
    id,
    kind,
    createdAt: Date.now(),
    readyAt: Date.now() + Math.max(0, Number(delayMs) || 0),
    mimeType,
    base64Data,
    error: '',
    ...extra,
  });
  capJobs();
  return jobs.get(id);
}

function jobStatus(job) {
  if (!job) return 'failed';
  if (job.error) return 'failed';
  return Date.now() >= job.readyAt ? 'done' : 'processing';
}

function modelList() {
  return {
    object: 'list',
    data: [
      {
        id: 'metacells-mock-text',
        object: 'model',
        owned_by: 'metacells',
        input_modalities: ['text', 'image'],
        output_modalities: ['text'],
      },
      {
        id: 'metacells-mock-image',
        object: 'model',
        owned_by: 'metacells',
      },
      {
        id: 'metacells-mock-video',
        object: 'model',
        owned_by: 'metacells',
      },
    ],
  };
}

async function handleChat(req, res, url) {
  const payload = await readJson(req);
  if (!(await applyScenario(req, res, url, payload, config.textDelayMs))) return;
  jsonResponse(res, 200, {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: normalizeText(payload.model) || 'metacells-mock-text',
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: FIXED_TEXT,
        },
      },
    ],
    usage: {
      prompt_tokens: 8,
      completion_tokens: 5,
      total_tokens: 13,
    },
  });
}

async function handleGeminiGenerate(req, res, url) {
  const payload = await readJson(req);
  if (!(await applyScenario(req, res, url, payload, config.textDelayMs))) return;
  jsonResponse(res, 200, {
    candidates: [
      {
        content: {
          role: 'model',
          parts: [{ text: FIXED_TEXT }],
        },
        finishReason: 'STOP',
      },
    ],
  });
}

async function handleOpenAIImage(req, res, url) {
  const payload = await readJson(req);
  if (!(await applyScenario(req, res, url, payload, config.imageDelayMs))) return;
  jsonResponse(res, 200, {
    created: Math.floor(Date.now() / 1000),
    data: [{ b64_json: FIXED_IMAGE_BASE64 }],
  });
}

async function handleLocalImageCreate(req, res, url) {
  const payload = await readJson(req);
  const delayMs = parseDelay(url, config.imageDelayMs);
  if (!(await applyScenario(req, res, url, payload, 0))) return;
  const job = createJob('image', delayMs, 'image/png', FIXED_IMAGE_BASE64);
  jsonResponse(res, 200, { jobId: job.id, status: 'queued' });
}

function handleLocalImageJob(res, jobId) {
  const job = jobs.get(jobId);
  if (!job) {
    jsonResponse(res, 404, { status: 'failed', error: 'Unknown mock job.' });
    return;
  }
  const status = jobStatus(job);
  jsonResponse(res, 200, { jobId, status, error: job.error || undefined });
}

function handleLocalImageFile(res, jobId) {
  const job = jobs.get(jobId);
  if (!job) {
    jsonResponse(res, 404, { error: 'Unknown mock job.' });
    return;
  }
  if (jobStatus(job) !== 'done') {
    jsonResponse(res, 202, { status: 'processing' });
    return;
  }
  binaryResponse(res, 200, job.base64Data, job.mimeType);
}

async function handleMediaGenerate(req, res, url, kind) {
  const payload = await readJson(req);
  const defaults = {
    image: [config.imageDelayMs, 'image/png', FIXED_IMAGE_BASE64, '/images'],
    audio: [config.audioDelayMs, 'audio/wav', FIXED_WAV_BASE64, '/audio'],
    music: [config.musicDelayMs, 'audio/wav', FIXED_WAV_BASE64, '/music'],
    video: [config.videoDelayMs, 'video/mp4', FIXED_MP4_BASE64, '/jobs'],
  };
  const [defaultDelayMs, mimeType, base64Data, downloadBasePath] = defaults[kind];
  const delayMs = parseDelay(url, defaultDelayMs);
  if (!(await applyScenario(req, res, url, payload, 0))) return;
  const job = createJob(kind, delayMs, mimeType, base64Data);
  jsonResponse(res, 202, {
    id: job.id,
    job_id: job.id,
    status: 'queued',
    download_url: `${downloadBasePath}/${encodeURIComponent(job.id)}/download`,
  });
}

function handleMediaDownload(res, jobId) {
  const job = jobs.get(jobId);
  if (!job) {
    jsonResponse(res, 404, { error: 'Unknown mock job.' });
    return;
  }
  const status = jobStatus(job);
  if (status !== 'done') {
    jsonResponse(res, 202, { status, job_id: job.id });
    return;
  }
  binaryResponse(res, 200, job.base64Data, job.mimeType);
}

async function handleAssistantRequest(req, res, url) {
  const payload = await readJson(req);
  const delayMs = parseDelay(url, config.contentDelayMs);
  if (!(await applyScenario(req, res, url, payload, 0))) return;
  const job = createJob('content', delayMs, 'text/plain; charset=utf-8', '', {
    text: FIXED_TEXT,
  });
  jsonResponse(res, 202, {
    run_id: job.id,
    id: job.id,
    status: 'queued',
  });
}

function handleAssistantResult(res, runId) {
  const job = jobs.get(runId);
  if (!job) {
    jsonResponse(res, 404, { error: 'Unknown mock run.' });
    return;
  }
  const status = jobStatus(job);
  if (status !== 'done') {
    jsonResponse(res, 200, { status, run_id: runId });
    return;
  }
  jsonResponse(res, 200, {
    status: 'done',
    run_id: runId,
    reply: job.text || FIXED_TEXT,
    text: job.text || FIXED_TEXT,
  });
}

async function handleLtxVideo(req, res, url) {
  const payload = await readJson(req);
  if (!(await applyScenario(req, res, url, payload, config.videoDelayMs))) return;
  binaryResponse(res, 200, FIXED_MP4_BASE64, 'video/mp4');
}

async function handleGeminiPredict(req, res, url) {
  const payload = await readJson(req);
  const delayMs = parseDelay(url, config.videoDelayMs);
  if (!(await applyScenario(req, res, url, payload, 0))) return;
  const job = createJob('gemini-video', delayMs, 'video/mp4', FIXED_MP4_BASE64);
  jsonResponse(res, 200, {
    name: `operations/${job.id}`,
    done: false,
  });
}

function handleGeminiOperation(res, operationId) {
  const job = jobs.get(operationId);
  if (!job) {
    jsonResponse(res, 404, { error: { message: 'Unknown mock operation.' } });
    return;
  }
  if (jobStatus(job) !== 'done') {
    jsonResponse(res, 200, { name: `operations/${operationId}`, done: false });
    return;
  }
  jsonResponse(res, 200, {
    name: `operations/${operationId}`,
    done: true,
    response: {
      generateVideoResponse: {
        generatedSamples: [
          {
            video: {
              uri: `http://${config.host}:${config.port}/mock-assets/${encodeURIComponent(operationId)}.mp4`,
            },
          },
        ],
      },
    },
  });
}

async function route(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || `${config.host}:${config.port}`}`);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  try {
    if (req.method === 'GET' && (path === '/' || path === '/health')) {
      jsonResponse(res, 200, {
        ok: true,
        provider: 'metacells-mock-ai-provider',
        capabilities: [
          'text2text',
          'image2text',
          'imageGeneration',
          'videoGeneration',
          'audioGeneration',
          'musicGeneration',
          'contentCreation',
        ],
      });
      return;
    }
    if (req.method === 'GET' && path === '/description') {
      jsonResponse(res, 200, {
        name: 'MetaCells Mock AI Provider',
        description: 'Deterministic local provider for MetaCells tests.',
        capabilities: {
          text2text: true,
          image2text: true,
          imageGeneration: true,
          videoGeneration: true,
          audioGeneration: true,
          musicGeneration: true,
          contentCreation: true,
        },
      });
      return;
    }
    if (req.method === 'GET' && (path === '/models' || path === '/v1/models')) {
      jsonResponse(res, 200, modelList());
      return;
    }
    if (req.method === 'GET' && path === '/templates') {
      jsonResponse(res, 200, {
        templates: [
          {
            id: 'mock-fast',
            parameters: { width: 768, height: 512, fps: 24, num_frames: 121 },
          },
        ],
      });
      return;
    }
    if (req.method === 'POST' && (path === '/chat/completions' || path === '/v1/chat/completions')) {
      await handleChat(req, res, url);
      return;
    }
    if (req.method === 'POST' && (path === '/images/generations' || path === '/v1/images/generations' || path === '/images/edits' || path === '/v1/images/edits')) {
      await handleOpenAIImage(req, res, url);
      return;
    }
    if (req.method === 'POST' && path === '/create') {
      await handleLocalImageCreate(req, res, url);
      return;
    }
    const imageJobMatch = path.match(/^\/job\/([^/]+)$/);
    if (req.method === 'GET' && imageJobMatch) {
      handleLocalImageJob(res, decodeURIComponent(imageJobMatch[1]));
      return;
    }
    const imageFileMatch = path.match(/^\/file\/([^/]+)$/);
    if (req.method === 'GET' && imageFileMatch) {
      handleLocalImageFile(res, decodeURIComponent(imageFileMatch[1]));
      return;
    }
    if (req.method === 'POST' && path === '/images/generate') {
      await handleMediaGenerate(req, res, url, 'image');
      return;
    }
    if (req.method === 'POST' && path === '/audio/generate') {
      await handleMediaGenerate(req, res, url, 'audio');
      return;
    }
    if (req.method === 'POST' && path === '/music/generate') {
      await handleMediaGenerate(req, res, url, 'music');
      return;
    }
    if (req.method === 'POST' && path === '/generate') {
      await handleMediaGenerate(req, res, url, 'video');
      return;
    }
    const mediaDownloadMatch = path.match(/^\/(?:images|audio|music|jobs)\/([^/]+)\/download$/);
    if (req.method === 'GET' && mediaDownloadMatch) {
      handleMediaDownload(res, decodeURIComponent(mediaDownloadMatch[1]));
      return;
    }
    if (req.method === 'POST' && path === '/assistant/request') {
      await handleAssistantRequest(req, res, url);
      return;
    }
    const assistantMatch = path.match(/^\/assistant\/result\/([^/]+)$/);
    if (req.method === 'GET' && assistantMatch) {
      handleAssistantResult(res, decodeURIComponent(assistantMatch[1]));
      return;
    }
    if (req.method === 'POST' && (path === '/text-to-video' || path === '/image-to-video' || path === '/v1/text-to-video' || path === '/v1/image-to-video')) {
      await handleLtxVideo(req, res, url);
      return;
    }
    const geminiGenerateMatch = path.match(/^\/(?:v1\/)?models\/([^/]+):generateContent$/);
    if (req.method === 'POST' && geminiGenerateMatch) {
      await handleGeminiGenerate(req, res, url);
      return;
    }
    const geminiPredictMatch = path.match(/^\/(?:v1\/)?models\/([^/]+):predictLongRunning$/);
    if (req.method === 'POST' && geminiPredictMatch) {
      await handleGeminiPredict(req, res, url);
      return;
    }
    const operationMatch = path.match(/^\/(?:v1\/)?operations\/([^/]+)$/);
    if (req.method === 'GET' && operationMatch) {
      handleGeminiOperation(res, decodeURIComponent(operationMatch[1]));
      return;
    }
    const assetMatch = path.match(/^\/mock-assets\/([^/]+)\.mp4$/);
    if (req.method === 'GET' && assetMatch) {
      handleMediaDownload(res, decodeURIComponent(assetMatch[1]));
      return;
    }
    jsonResponse(res, 404, { error: 'Unknown mock provider endpoint.' });
  } catch (error) {
    jsonResponse(res, 500, {
      error: {
        type: 'mock_server_error',
        message: error && error.message ? error.message : String(error),
      },
    });
  }
}

const server = http.createServer(route);

server.listen(config.port, config.host, () => {
  console.log(
    JSON.stringify({
      scope: 'mock-ai-provider',
      event: 'listening',
      baseUrl: `http://${config.host}:${config.port}`,
      openAIBaseUrl: `http://${config.host}:${config.port}/v1`,
      mediaBaseUrl: `http://${config.host}:${config.port}`,
      videoDelayMs: config.videoDelayMs,
    }),
  );
});
