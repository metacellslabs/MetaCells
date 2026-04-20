import { randomUUID } from 'node:crypto';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import { defineModel } from '../../../lib/orm.js';
import { FormulaEngine } from '../../engine/formula-engine.js';
import { AIService } from '../../ui/metacell/runtime/ai-service.js';
import { StorageService } from '../../engine/storage-service.js';
import { GRID_COLS, GRID_ROWS } from '../../engine/constants.js';
import {
  buildListSystemPrompt,
  buildTableSystemPrompt,
} from '../../ui/metacell/runtime/ai-prompts.js';
import {
  WorkbookStorageAdapter,
  createEmptyWorkbook,
} from '../../engine/workbook-storage-adapter.js';
import {
  getActiveAIProvider,
  getAIProviderForCapability,
  getEffectiveAIChatConcurrencySync,
  getJobSettingsSync,
  getLMStudioBaseUrl,
  getPublicWebhookBaseUrl,
} from '../settings/index.js';
import { fetchProviderModelCatalog } from '../settings/provider-model-catalog.js';
import {
  Jobs,
  JOB_STATUS,
  deferJobExecution,
  enqueueDurableJob,
  enqueueDurableJobAndWait,
  getJobsBackendKind,
  registerJobHandler,
  waitForJobResult,
} from '../jobs/index.js';
import { recordAIProfileEvent } from './profile-events.js';
import { recordRecomputeTrace } from '../recompute-traces/index.js';
import { publishWorkbookEvent } from '../sheets/events/events-bus.js';
import { decodeWorkbookDocument } from '../sheets/workbook-codec.js';
import { collectAffectedCellKeysFromSignals } from '../sheets/server/compute.js';
import {
  buildWorkbookCellPatchRecordFromCell,
  getWorkbookCellRecord,
} from '../sheets/cell-record-helpers.js';
import { loadInstalledVirtualFormulaDefinitions } from '../virtual-formulas/index.js';
import { debugLog } from '../../lib/debug-log.js';
import { getDefaultTtsServiceBaseUrl } from '../../../lib/service-defaults.js';
import {
  buildAttachmentSourceValue,
  buildArtifactPath,
  createBinaryArtifact,
  createTextArtifact,
  getArtifactBinary,
  parseAttachmentSourceValue,
} from '../artifacts/index.js';

const URL_MARKDOWN_MAX_CHARS = 50000;
const URL_FETCH_TIMEOUT_MS = 60_000;
const AI_PROVIDER_FETCH_TIMEOUT_MS = 120_000;
const AI_QUEUE_CONCURRENCY = 5;
const AI_QUEUE_MAX_RETRIES = 3;
const AI_QUEUE_RETRY_DELAY_MS = 750;
const LOCAL_IMAGE_PROVIDER_WEBHOOK_ROUTE_PREFIX = '/api/providers/image-generator/webhook';
const queueMetaMatch = Match.Maybe(
  Match.Where(
    (value) =>
      value == null ||
      (!!value && typeof value === 'object' && !Array.isArray(value)),
  ),
);
const mediaReferenceImageMatch = Match.Maybe(
  Match.Where(
    (value) =>
      value == null ||
      (!!value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        typeof value.binaryArtifactId === 'string' &&
        typeof value.name === 'string' &&
        typeof value.type === 'string'),
  ),
);
const editLockOwnerMatch = Match.Maybe(String);
const editLockSeqMatch = Match.Maybe(Number);

let cachedModel = null;
let aiQueueActiveCount = 0;
var loadSheetDocumentStorageHook = null;
var loadChannelPayloadsHook = null;
var applyQueuedSheetResultHook = null;
var applyQueuedSheetFailureHook = null;
const aiQueuedTasks = [];
const aiPendingTaskByKey = new Map();
const aiLockedSources = new Set();
const aiLockStateByKey = new Map();
const Sheets = defineModel('sheets');
const AIProviderWebhookDeliveries = defineModel('ai_provider_webhook_deliveries', {
  store: 'runtime',
});

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

function log(event, payload) {
  debugLog('ai', `[ai] ${event}`, payload);
}

function buildLoggedAICallFormula(task) {
  var queueMeta = task && task.queueMeta && typeof task.queueMeta === 'object'
    ? task.queueMeta
    : null;
  var promptTemplate = String(queueMeta && queueMeta.promptTemplate ? queueMeta.promptTemplate : '').trim();
  if (promptTemplate) return promptTemplate;
  var payload = task && task.payload && typeof task.payload === 'object' ? task.payload : null;
  var messages = payload && Array.isArray(payload.messages) ? payload.messages : [];
  for (var i = messages.length - 1; i >= 0; i -= 1) {
    var message = messages[i];
    if (!message || String(message.role || '') !== 'user') continue;
    if (typeof message.content === 'string') {
      var textContent = String(message.content || '').trim();
      if (textContent) return textContent;
      continue;
    }
    if (Array.isArray(message.content)) {
      var joined = message.content
        .map((part) =>
          typeof part === 'string'
            ? part
            : (part && typeof part.text === 'string' ? part.text : ''),
        )
        .join('')
        .trim();
      if (joined) return joined;
    }
  }
  return '';
}

function logAICallPerformed(task, providerType) {
  console.log(
    JSON.stringify({
      scope: 'ai',
      event: 'call',
      sheetDocumentId: String(task?.queueMeta?.sheetDocumentId || ''),
      activeSheetId: String(task?.queueMeta?.activeSheetId || ''),
      sourceCellId: String(task?.queueMeta?.sourceCellId || '').toUpperCase(),
      formulaKind: String(task?.queueMeta?.formulaKind || ''),
      provider: String(providerType || ''),
      formula: buildLoggedAICallFormula(task),
    }),
  );
}

function logAIResultText(task, resultText) {
  console.log(
    JSON.stringify({
      scope: 'ai',
      event: 'result',
      sheetDocumentId: String(task?.queueMeta?.sheetDocumentId || ''),
      activeSheetId: String(task?.queueMeta?.activeSheetId || ''),
      sourceCellId: String(task?.queueMeta?.sourceCellId || '').toUpperCase(),
      formulaKind: String(task?.queueMeta?.formulaKind || ''),
      text: String(resultText || ''),
    }),
  );
}

function buildAITraceId(queueMeta, jobId) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  return [
    'ai',
    String(jobId || '').trim(),
    String(meta && meta.activeSheetId ? meta.activeSheetId : '').trim(),
    String(meta && meta.sourceCellId ? meta.sourceCellId : '')
      .trim()
      .toUpperCase(),
  ]
    .filter(Boolean)
    .join(':');
}

async function loadWorkbookForQueueMeta(queueMeta) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  if (!meta) return null;
  if (meta.workbookSnapshot && typeof meta.workbookSnapshot === 'object') {
    return decodeWorkbookDocument(meta.workbookSnapshot);
  }
  if (!meta.sheetDocumentId || typeof loadSheetDocumentStorageHook !== 'function') {
    return null;
  }
  return loadSheetDocumentStorageHook(meta.sheetDocumentId);
}

async function collectChangedCellIdsForQueueMeta(queueMeta) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  if (!meta || !meta.sheetDocumentId || !meta.activeSheetId || !meta.sourceCellId) {
    return [];
  }
  try {
    const workbook = await loadWorkbookForQueueMeta(meta);
    if (!workbook) return [];
    const affected = collectAffectedCellKeysFromSignals(workbook, [
      {
        kind: 'cell',
        sheetId: String(meta.activeSheetId || ''),
        cellId: String(meta.sourceCellId || '').toUpperCase(),
      },
    ]);
    if (!affected || typeof affected !== 'object') {
      return [String(meta.sourceCellId || '').toUpperCase()].filter(Boolean);
    }
    return Object.keys(affected)
      .map((cellKey) => {
        const separatorIndex = String(cellKey || '').indexOf(':');
        return separatorIndex === -1
          ? ''
          : String(cellKey).slice(separatorIndex + 1).toUpperCase();
      })
      .filter(Boolean);
  } catch (error) {
    return [String(meta.sourceCellId || '').toUpperCase()].filter(Boolean);
  }
}

function pushUniqueCellId(target, cellId) {
  var normalized = String(cellId || '').trim().toUpperCase();
  if (!normalized) return;
  if (target.indexOf(normalized) === -1) target.push(normalized);
}

function buildAICompletionPatch(latestWorkbook, sheetId, sourceCellId) {
  var normalizedSheetId = String(sheetId || '').trim();
  var normalizedSourceCellId = String(sourceCellId || '').trim().toUpperCase();
  if (!latestWorkbook || !normalizedSheetId || !normalizedSourceCellId) {
    return {
      cellIds: normalizedSourceCellId ? [normalizedSourceCellId] : [],
      cellPatchBySheet: null,
    };
  }
  var adapter = new WorkbookStorageAdapter(latestWorkbook);
  var patchCellIds = [];
  pushUniqueCellId(patchCellIds, normalizedSourceCellId);
  var generatedCellIds = adapter.listGeneratedCellsBySource(
    normalizedSheetId,
    normalizedSourceCellId,
  );
  for (var i = 0; i < generatedCellIds.length; i++) {
    pushUniqueCellId(patchCellIds, generatedCellIds[i]);
  }
  var sheetPatch = Object.create(null);
  for (var j = 0; j < patchCellIds.length; j++) {
    var patchCellId = patchCellIds[j];
    var patchCell = getWorkbookCellRecord(
      latestWorkbook,
      normalizedSheetId,
      patchCellId,
    );
    var patchRecord = patchCell
      ? buildWorkbookCellPatchRecordFromCell(patchCell)
      : null;
    if (patchRecord && patchRecord.clear !== true) {
      sheetPatch[patchCellId] = patchRecord;
    }
  }
  return {
    cellIds: patchCellIds,
    cellPatchBySheet: Object.keys(sheetPatch).length
      ? {
          [normalizedSheetId]: sheetPatch,
        }
      : null,
  };
}

function providerSupportsImageInput(provider, model) {
  const providerType = String(provider && provider.type ? provider.type : '')
    .trim()
    .toLowerCase();
  const modelName = String(model || provider?.model || '')
    .trim()
    .toLowerCase();
  if (!providerType || !modelName) return false;
  if (providerType === 'deepseek') {
    return modelName.includes('vl') || modelName.includes('vision');
  }
  if (providerType === 'openai') {
    return modelName.includes('gpt-4o') || modelName.includes('gpt-4.1');
  }
  if (providerType === 'vertex' || providerType === 'bedrock' || providerType === 'corporate') {
    return (
      modelName.includes('vision') ||
      modelName.includes('image') ||
      modelName.includes('gemini') ||
      modelName.includes('claude')
    );
  }
  if (providerType === 'gemini') {
    return modelName.includes('gemini');
  }
  if (providerType === 'lm_studio') {
    return (
      modelName.includes('vision') ||
      modelName.includes('vl') ||
      modelName.includes('llava')
    );
  }
  return false;
}

export async function describeImageWithAI(input, providerOverride) {
  const source = input && typeof input === 'object' ? input : {};
  const mimeType = String(source.mimeType || '').trim() || 'image/png';
  const buffer = Buffer.isBuffer(source.buffer)
    ? source.buffer
    : Buffer.from(source.buffer || []);
  const provider = await getAIProviderForCapability('image2text', providerOverride);
  const model = String(provider?.model || '').trim();
  if (!provider || !model || !providerSupportsImageInput(provider, model)) {
    return {
      ok: false,
      reason: 'select_visual_model',
      message: 'Choose a visual model to describe this image.',
    };
  }

  const requestBaseUrl =
    provider.type === 'lm_studio'
      ? provider.baseUrl
      : String(provider.baseUrl || '');
  let requestUrl =
    provider.type === 'gemini'
      ? `${requestBaseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:generateContent`
      : `${requestBaseUrl.replace(/\/+$/, '')}/chat/completions`;
  if (provider.type === 'gemini' && provider.apiKey) {
    requestUrl = appendApiKeyQuery(requestUrl, provider.apiKey);
  }

  const requestHeaders = { 'Content-Type': 'application/json' };
  if (
    (
      provider.type === 'deepseek' ||
      provider.type === 'openai' ||
      provider.type === 'bedrock' ||
      provider.type === 'vertex' ||
      provider.type === 'corporate'
    ) &&
    provider.apiKey
  ) {
    requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
  }
  if (provider.type === 'gemini' && provider.apiKey) {
    requestHeaders['X-goog-api-key'] = provider.apiKey;
  }

  const prompt =
    'Describe this image in concise plain text for spreadsheet context. Mention the main scene, objects, and any clearly readable text.';
  const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
  const requestBody = JSON.stringify(
    provider.type === 'gemini'
      ? buildGeminiRequestPayload([
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          },
        ])
      : {
          model,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: dataUrl } },
              ],
            },
          ],
        },
  );

  const response = await fetchAIProviderJson(requestUrl, {
    method: 'POST',
    headers: requestHeaders,
    body: requestBody,
    timeoutMs: Math.max(
      AI_PROVIDER_FETCH_TIMEOUT_MS,
      Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
    ),
  });
  if (!response.ok) {
    const body = await response.text();
    let details = body;
    try {
      const parsed = JSON.parse(body);
      details =
        parsed &&
        parsed.error &&
        (parsed.error.message || parsed.error.code || parsed.error.type)
          ? String(parsed.error.message || parsed.error.code || parsed.error.type)
          : body;
    } catch (_error) {}
    throw new Error(String(details || `HTTP ${response.status}`).trim());
  }

  const data = await response.json();
  const content =
    provider.type === 'gemini'
      ? String(extractGeminiResponseText(data) || '').trim()
      : String(
          (() => {
            const message =
              data && data.choices && data.choices[0] && data.choices[0].message;
            let responseContent = message && message.content;
            if (Array.isArray(responseContent)) {
              responseContent = responseContent
                .map((part) =>
                  typeof part === 'string' ? part : (part && part.text) || '',
                )
                .join('');
            }
            return responseContent || '';
          })(),
        ).trim();
  if (!content) {
    throw new Error('Visual model returned no description for the image.');
  }
  return {
    ok: true,
    providerId: String(provider.id || '').trim(),
    modelId: model,
    content,
  };
}

function getProviderImageGenerationConfig(provider) {
  const capabilities =
    provider && provider.capabilities && typeof provider.capabilities === 'object'
      ? provider.capabilities
      : {};
  const imageGeneration =
    capabilities.imageGeneration &&
    typeof capabilities.imageGeneration === 'object'
      ? capabilities.imageGeneration
      : null;
  if (!imageGeneration || imageGeneration.enabled !== true) return null;
  return {
    enabled: true,
    apiStyle: String(imageGeneration.apiStyle || '').trim().toLowerCase(),
    model: String(imageGeneration.model || '').trim(),
    mimeType: String(imageGeneration.mimeType || 'image/png').trim(),
    fileExtension: String(imageGeneration.fileExtension || 'png').trim(),
    size: String(imageGeneration.size || '1024x1024').trim(),
    pollIntervalMs: Math.max(250, Number(imageGeneration.pollIntervalMs) || 1000),
  };
}

function getProviderVideoGenerationConfig(provider) {
  const capabilities =
    provider && provider.capabilities && typeof provider.capabilities === 'object'
      ? provider.capabilities
      : {};
  const videoGeneration =
    capabilities.videoGeneration &&
    typeof capabilities.videoGeneration === 'object'
      ? capabilities.videoGeneration
      : null;
  if (!videoGeneration || videoGeneration.enabled !== true) return null;
  return {
    enabled: true,
    apiStyle: String(videoGeneration.apiStyle || '').trim().toLowerCase(),
    model: String(videoGeneration.model || '').trim(),
    mimeType: String(videoGeneration.mimeType || 'video/mp4').trim(),
    fileExtension: String(videoGeneration.fileExtension || 'mp4').trim(),
    pollIntervalMs: Math.max(1000, Number(videoGeneration.pollIntervalMs) || 10000),
    aspectRatio: String(videoGeneration.aspectRatio || '16:9').trim(),
  };
}

function getProviderAudioGenerationConfig(provider) {
  const capabilities =
    provider && provider.capabilities && typeof provider.capabilities === 'object'
      ? provider.capabilities
      : {};
  const audioGeneration =
    capabilities.audioGeneration &&
    typeof capabilities.audioGeneration === 'object'
      ? capabilities.audioGeneration
      : null;
  if (!audioGeneration || audioGeneration.enabled !== true) return null;
  return {
    enabled: true,
    apiStyle: String(audioGeneration.apiStyle || '').trim().toLowerCase(),
    model: String(audioGeneration.model || '').trim(),
    mimeType: String(audioGeneration.mimeType || 'audio/mpeg').trim(),
    fileExtension: String(audioGeneration.fileExtension || 'mp3').trim(),
  };
}

function getAIProviderOverrideFromQueueMeta(queueMeta) {
  const source = queueMeta && typeof queueMeta === 'object' ? queueMeta : {};
  const override =
    source.aiProviderOverride && typeof source.aiProviderOverride === 'object'
      ? source.aiProviderOverride
      : null;
  if (!override) return null;
  const providerId = String(override.providerId || '').trim();
  const modelId = String(override.modelId || '').trim();
  if (!providerId && !modelId) return null;
  return {
    providerId,
    modelId,
  };
}

async function getAISettingsContextFromQueueMeta(queueMeta) {
  const source = queueMeta && typeof queueMeta === 'object' ? queueMeta : {};
  const explicitUserId = String(
    source.settingsUserId || source.ownerUserId || source.userId || '',
  ).trim();
  if (explicitUserId) {
    return { userId: explicitUserId };
  }
  const sheetDocumentId = String(source.sheetDocumentId || '').trim();
  if (!sheetDocumentId) return null;
  const sheetDoc = await Sheets.findOneAsync(
    { _id: sheetDocumentId },
    { fields: { ownerUserId: 1 } },
  );
  const ownerUserId = String((sheetDoc && sheetDoc.ownerUserId) || '').trim();
  return ownerUserId ? { userId: ownerUserId } : null;
}

function getTTSBaseUrl() {
  return getDefaultTtsServiceBaseUrl();
}

function sanitizeGeneratedImageFileName(fileName, extension) {
  const raw = String(fileName || '').trim();
  const safeExtension = String(extension || 'png')
    .trim()
    .replace(/^\.+/, '')
    .toLowerCase() || 'png';
  const normalizedBase = (raw || 'image')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  const withBase = normalizedBase || 'image';
  if (new RegExp(`\\.${safeExtension}$`, 'i').test(withBase)) return withBase;
  return withBase.replace(/\.[^./\\]+$/, '') + '.' + safeExtension;
}

function parseUrlHostname(value) {
  try {
    return String(new URL(String(value || '')).hostname || '')
      .trim()
      .toLowerCase();
  } catch (_error) {
    return '';
  }
}

function isLoopbackHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]'
  );
}

function isPrivateIpv4Hostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const octets = match.slice(1).map((value) => Number(value));
  if (octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
    return false;
  }
  if (octets[0] === 10) return true;
  if (octets[0] === 127) return true;
  if (octets[0] === 169 && octets[1] === 254) return true;
  if (octets[0] === 192 && octets[1] === 168) return true;
  return octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31;
}

function isPrivateHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  if (!host) return false;
  if (isLoopbackHostname(host) || isPrivateIpv4Hostname(host)) return true;
  if (host.endsWith('.local')) return true;
  return host.startsWith('fc') || host.startsWith('fd');
}

function shouldUseLocalImageProviderWebhook(requestBaseUrl, webhookUrl) {
  const providerHost = parseUrlHostname(requestBaseUrl);
  const webhookHost = parseUrlHostname(webhookUrl);
  if (!providerHost || !webhookHost) return false;
  if (!isPrivateHostname(providerHost)) return true;
  return providerHost === webhookHost || isPrivateHostname(webhookHost);
}

function buildFailedGeneratedImageAttachmentSource(fileName, message) {
  return buildAttachmentSourceValue({
    name: sanitizeGeneratedImageFileName(fileName || 'image', 'png'),
    type: 'image/png',
    content: '',
    generated: true,
    pending: false,
    error: String(message || 'Image generation failed').trim() || 'Image generation failed',
  });
}

function createNonRetryableJobError(message, extras = {}) {
  const error = new Error(String(message || 'Job failed').trim() || 'Job failed');
  error.retryable = false;
  Object.assign(error, extras);
  return error;
}

function toNonRetryableJobError(error, fallbackMessage) {
  if (error && error.retryable === false) return error;
  return createNonRetryableJobError(
    error && error.message ? error.message : fallbackMessage,
  );
}

function isNonRetryableImageGenerationMessage(message) {
  const normalized = String(message || '').trim().toLowerCase();
  if (!normalized) return false;
  return (
    normalized === 'image prompt is required' ||
    normalized === 'active ai provider does not support image generation' ||
    normalized.startsWith('unsupported image generation api style:') ||
    normalized === 'active ai provider image generation model is not configured' ||
    normalized === 'image provider returned no binary image data' ||
    normalized.includes('not available in your country')
  );
}

function parseLocalImageGeneratorDimensions(size) {
  const match = String(size || '')
    .trim()
    .match(/^(\d+)\s*x\s*(\d+)$/i);
  const width = Number(match && match[1]);
  const height = Number(match && match[2]);
  if (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width % 64 === 0 &&
    height % 64 === 0
  ) {
    return { width, height };
  }
  return { width: 1024, height: 1024 };
}

async function readProviderError(response, fallbackLabel) {
  const body = await response.text();
  if (!body) return `${fallbackLabel} ${response.status}`;
  try {
    const parsed = JSON.parse(body);
    const detail =
      String(
        parsed?.error ||
          parsed?.detail ||
          parsed?.message ||
          parsed?.status ||
          '',
      ).trim() || body;
    return `${fallbackLabel} ${response.status}: ${detail.slice(0, 200)}`;
  } catch (_error) {
    return `${fallbackLabel} ${response.status}: ${body.slice(0, 200)}`;
  }
}

function buildLocalImageProviderWebhookPath(token) {
  const normalizedToken = String(token || '').trim();
  return `${LOCAL_IMAGE_PROVIDER_WEBHOOK_ROUTE_PREFIX}/${encodeURIComponent(normalizedToken)}`;
}

async function createLocalImageProviderWebhookRegistration(timeoutMs) {
  const baseUrl = String((await getPublicWebhookBaseUrl()) || '')
    .trim()
    .replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(baseUrl)) return null;
  const token = randomUUID();
  const record = await AIProviderWebhookDeliveries.createAsync({
    token,
    providerId: 'image-generator',
    status: 'pending',
    expectedProviderJobId: '',
    providerJobId: '',
    fileBase64: '',
    mimeType: '',
    fileName: '',
    error: '',
    expiresAt: new Date(Date.now() + timeoutMs),
  });
  return {
    token,
    recordId: String(record?._id || '').trim(),
    webhookUrl: `${baseUrl}${buildLocalImageProviderWebhookPath(token)}`,
  };
}

async function updateLocalImageProviderWebhookExpectedJobId(token, providerJobId) {
  const normalizedToken = String(token || '').trim();
  const normalizedJobId = String(providerJobId || '').trim();
  if (!normalizedToken || !normalizedJobId) return;
  const current = await AIProviderWebhookDeliveries.findOneAsync({ token: normalizedToken });
  if (!current?._id) return;
  await AIProviderWebhookDeliveries.updateAsync(current._id, {
    $set: {
      expectedProviderJobId: normalizedJobId,
    },
  });
}

async function waitForLocalImageProviderWebhookDelivery(token, timeoutMs) {
  const normalizedToken = String(token || '').trim();
  const deadlineAt = Date.now() + timeoutMs;
  while (Date.now() <= deadlineAt) {
    const current = await AIProviderWebhookDeliveries.findOneAsync({ token: normalizedToken });
    if (current && String(current.status || '').trim() === 'delivered') {
      return current;
    }
    if (current && String(current.status || '').trim() === 'failed') {
      throw new Error(String(current.error || 'Image webhook delivery failed').trim());
    }
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 500);
      unrefTimer(timer);
    });
  }
  throw new Error(`Local image generator webhook timed out after ${timeoutMs}ms`);
}

async function removeLocalImageProviderWebhookRegistration(token) {
  const normalizedToken = String(token || '').trim();
  if (!normalizedToken) return;
  await AIProviderWebhookDeliveries.removeAsync({ token: normalizedToken });
}

function parseMultipartContentDisposition(value) {
  const text = String(value || '').trim();
  const matchType = text.match(/^([^\s;]+)/);
  const result = {
    type: matchType ? String(matchType[1] || '').trim().toLowerCase() : '',
    name: '',
    filename: '',
  };
  const paramPattern = /;\s*([a-zA-Z0-9_-]+)="([^"]*)"/g;
  let match = null;
  while ((match = paramPattern.exec(text))) {
    const key = String(match[1] || '').trim().toLowerCase();
    const nextValue = String(match[2] || '');
    if (key === 'name') result.name = nextValue;
    if (key === 'filename') result.filename = nextValue;
  }
  return result;
}

function parseMultipartFormData(rawBody, contentType) {
  const bodyBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(rawBody || '');
  const contentTypeText = String(contentType || '').trim();
  const boundaryMatch = contentTypeText.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  const boundary = String(
    (boundaryMatch && (boundaryMatch[1] || boundaryMatch[2])) || '',
  ).trim();
  if (!boundary) {
    throw new Error('Missing multipart boundary');
  }

  const text = bodyBuffer.toString('latin1');
  const delimiter = `--${boundary}`;
  const parts = text.split(delimiter);
  const fields = {};
  const files = [];

  for (let index = 0; index < parts.length; index += 1) {
    let part = String(parts[index] || '');
    if (!part || part === '--' || part === '--\r\n') continue;
    if (part.startsWith('\r\n')) part = part.slice(2);
    if (part.endsWith('\r\n')) part = part.slice(0, -2);
    if (part.endsWith('--')) part = part.slice(0, -2);
    if (!part) continue;

    const separatorIndex = part.indexOf('\r\n\r\n');
    if (separatorIndex === -1) continue;
    const headerText = part.slice(0, separatorIndex);
    const bodyText = part.slice(separatorIndex + 4);
    const headers = {};
    headerText.split('\r\n').forEach((line) => {
      const colonIndex = line.indexOf(':');
      if (colonIndex === -1) return;
      const key = String(line.slice(0, colonIndex) || '').trim().toLowerCase();
      const value = String(line.slice(colonIndex + 1) || '').trim();
      if (key) headers[key] = value;
    });

    const disposition = parseMultipartContentDisposition(headers['content-disposition']);
    if (disposition.type !== 'form-data' || !disposition.name) continue;
    const partBuffer = Buffer.from(bodyText, 'latin1');
    if (disposition.filename) {
      files.push({
        fieldName: disposition.name,
        fileName: disposition.filename,
        contentType: String(headers['content-type'] || 'application/octet-stream').trim(),
        buffer: partBuffer,
      });
    } else {
      fields[disposition.name] = partBuffer.toString('utf8').trim();
    }
  }

  return { fields, files };
}

export async function acceptLocalImageGeneratorWebhook(token, request = {}) {
  const normalizedToken = String(token || '').trim();
  if (!normalizedToken) {
    return {
      statusCode: 400,
      body: { error: 'Missing webhook token' },
    };
  }

  const delivery = await AIProviderWebhookDeliveries.findOneAsync({ token: normalizedToken });
  if (!delivery?._id) {
    return {
      statusCode: 404,
      body: { error: 'Unknown webhook token' },
    };
  }

  let parsed = null;
  try {
    parsed = parseMultipartFormData(request.rawBody, request.contentType);
  } catch (error) {
    await AIProviderWebhookDeliveries.updateAsync(delivery._id, {
      $set: {
        status: 'failed',
        error: String(error?.message || error || 'Invalid multipart payload').trim(),
      },
    });
    return {
      statusCode: 400,
      body: { error: String(error?.message || error || 'Invalid multipart payload').trim() },
    };
  }

  const providerJobId = String(parsed?.fields?.jobId || '').trim();
  const expectedProviderJobId = String(delivery.expectedProviderJobId || '').trim();
  if (expectedProviderJobId && providerJobId && expectedProviderJobId !== providerJobId) {
    return {
      statusCode: 409,
      body: { error: 'Webhook jobId does not match the pending request' },
    };
  }

  const file = Array.isArray(parsed?.files)
    ? parsed.files.find((item) => String(item?.fieldName || '').trim() === 'file')
    : null;
  if (!file?.buffer?.length) {
    await AIProviderWebhookDeliveries.updateAsync(delivery._id, {
      $set: {
        status: 'failed',
        error: 'Webhook payload is missing file',
      },
    });
    return {
      statusCode: 400,
      body: { error: 'Webhook payload is missing file' },
    };
  }

  await AIProviderWebhookDeliveries.updateAsync(delivery._id, {
    $set: {
      status: 'delivered',
      providerJobId: providerJobId || expectedProviderJobId,
      mimeType: String(file.contentType || 'image/png').trim(),
      fileName: String(file.fileName || '').trim(),
      fileBase64: file.buffer.toString('base64'),
      error: '',
      deliveredAt: new Date(),
    },
  });

  return {
    statusCode: 200,
    body: {
      ok: true,
      token: normalizedToken,
      jobId: providerJobId || expectedProviderJobId,
    },
  };
}

async function fetchLocalImageGeneratorBase64(requestBaseUrl, prompt, imageConfig) {
  const timeoutMs = Math.max(
    AI_PROVIDER_FETCH_TIMEOUT_MS,
    Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
  );
  const { width, height } = parseLocalImageGeneratorDimensions(imageConfig.size);
  const initialWebhookRegistration =
    await createLocalImageProviderWebhookRegistration(timeoutMs);
  const webhookRegistration =
    initialWebhookRegistration &&
    shouldUseLocalImageProviderWebhook(
      requestBaseUrl,
      initialWebhookRegistration.webhookUrl,
    )
      ? initialWebhookRegistration
      : null;
  try {
    const createResponse = await fetchAIProviderJson(`${requestBaseUrl}/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text: prompt,
        webhook: webhookRegistration?.webhookUrl || undefined,
        width,
        height,
      }),
      timeoutMs,
    });
    if (!createResponse.ok) {
      throw new Error(await readProviderError(createResponse, 'Local image generator error'));
    }

    const createPayload = await createResponse.json();
    const jobId = String(createPayload?.jobId || '').trim();
    if (!jobId) {
      throw new Error('Local image generator returned no job id');
    }

    if (webhookRegistration?.token) {
      await updateLocalImageProviderWebhookExpectedJobId(webhookRegistration.token, jobId);
      const delivered = await waitForLocalImageProviderWebhookDelivery(
        webhookRegistration.token,
        timeoutMs,
      );
      const base64Data = String(delivered?.fileBase64 || '').trim();
      if (!base64Data) {
        throw new Error('Local image generator webhook returned no image data');
      }
      return base64Data;
    }

    const deadlineAt = Date.now() + timeoutMs;
    while (Date.now() <= deadlineAt) {
      const pollResponse = await fetchAIProviderJson(
        `${requestBaseUrl}/job/${encodeURIComponent(jobId)}`,
        {
          method: 'GET',
          timeoutMs,
        },
      );
      if (!pollResponse.ok) {
        throw new Error(await readProviderError(pollResponse, 'Local image generator polling error'));
      }

      const statusPayload = await pollResponse.json();
      const status = String(statusPayload?.status || '').trim().toLowerCase();
      if (status === 'done') {
        const fileResponse = await fetchAIProviderJson(
          `${requestBaseUrl}/file/${encodeURIComponent(jobId)}`,
          {
            method: 'GET',
            timeoutMs,
          },
        );
        if (!fileResponse.ok) {
          throw new Error(await readProviderError(fileResponse, 'Local image generator file error'));
        }
        const arrayBuffer = await fileResponse.arrayBuffer();
        return Buffer.from(arrayBuffer).toString('base64');
      }
      if (status === 'failed') {
        throw new Error(String(statusPayload?.error || 'Image generation failed').trim());
      }
      if (status !== 'queued' && status !== 'processing') {
        throw new Error(
          `Local image generator returned unsupported job status: ${String(status || 'unknown')}`,
        );
      }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, imageConfig.pollIntervalMs);
        unrefTimer(timer);
      });
    }

    throw new Error(`Local image generator timed out after ${timeoutMs}ms`);
  } finally {
    if (initialWebhookRegistration?.token) {
      await removeLocalImageProviderWebhookRegistration(initialWebhookRegistration.token);
    }
  }
}

async function fetchRemoteAssetAsBase64(url, options = {}) {
  const sourceUrl = String(url || '').trim();
  const apiKey = String(options && options.apiKey ? options.apiKey : '').trim();
  const headers =
    options && options.headers && typeof options.headers === 'object'
      ? { ...options.headers }
      : {};
  const requestUrl = apiKey ? appendApiKeyQuery(sourceUrl, apiKey) : sourceUrl;
  if (apiKey && !headers['X-goog-api-key']) {
    headers['X-goog-api-key'] = apiKey;
  }
  const response = await fetchAIProviderJson(requestUrl, {
    method: 'GET',
    headers,
    timeoutMs: Math.max(
      AI_PROVIDER_FETCH_TIMEOUT_MS,
      Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
    ),
  });
  if (!response.ok) {
    throw new Error(`Image download failed with HTTP ${response.status}`);
  }
  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer).toString('base64');
}

function normalizeGeminiTextPart(value) {
  const text = String(value == null ? '' : value);
  return text ? { text } : null;
}

function parseGeminiInlineDataUrl(url) {
  const match = /^data:([^;,]+);base64,(.*)$/i.exec(String(url || '').trim());
  if (!match) return null;
  return {
    inlineData: {
      mimeType: String(match[1] || 'application/octet-stream').trim(),
      data: String(match[2] || '').trim(),
    },
  };
}

function buildGeminiParts(content) {
  if (typeof content === 'string') {
    return normalizeGeminiTextPart(content) ? [normalizeGeminiTextPart(content)] : [];
  }
  if (!Array.isArray(content)) return [];
  const parts = [];
  for (let i = 0; i < content.length; i += 1) {
    const part = content[i];
    if (typeof part === 'string') {
      const textPart = normalizeGeminiTextPart(part);
      if (textPart) parts.push(textPart);
      continue;
    }
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' || part.type === 'input_text') {
      const textPart = normalizeGeminiTextPart(part.text);
      if (textPart) parts.push(textPart);
      continue;
    }
    if (part.type === 'image_url') {
      const imageUrl =
        part.image_url && typeof part.image_url === 'object'
          ? String(part.image_url.url || '').trim()
          : '';
      const inlineData = parseGeminiInlineDataUrl(imageUrl);
      if (inlineData) {
        parts.push(inlineData);
      } else if (imageUrl) {
        parts.push({
          text: `[image omitted: ${imageUrl}]`,
        });
      }
    }
  }
  return parts;
}

function buildGeminiRequestPayload(messages) {
  const source = Array.isArray(messages) ? messages : [];
  const systemTexts = [];
  const contents = [];

  for (let i = 0; i < source.length; i += 1) {
    const message = source[i] && typeof source[i] === 'object' ? source[i] : {};
    const role = String(message.role || 'user').trim().toLowerCase();
    const parts = buildGeminiParts(message.content);
    if (!parts.length) continue;
    if (role === 'system') {
      const systemText = parts
        .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
        .filter(Boolean)
        .join('\n\n')
        .trim();
      if (systemText) systemTexts.push(systemText);
      continue;
    }
    contents.push({
      role: role === 'assistant' ? 'model' : 'user',
      parts,
    });
  }

  const payload = {
    contents:
      contents.length > 0
        ? contents
        : [
            {
              role: 'user',
              parts: [normalizeGeminiTextPart(systemTexts.join('\n\n'))].filter(Boolean),
            },
          ],
  };
  const systemInstruction = systemTexts.join('\n\n').trim();
  if (systemInstruction) {
    payload.systemInstruction = {
      parts: [{ text: systemInstruction }],
    };
  }
  return payload;
}

function extractGeminiResponseText(data) {
  const candidates =
    data && Array.isArray(data.candidates) ? data.candidates : [];
  const first = candidates[0] && typeof candidates[0] === 'object' ? candidates[0] : null;
  const content = first && first.content && typeof first.content === 'object'
    ? first.content
    : null;
  const parts = content && Array.isArray(content.parts) ? content.parts : [];
  return parts
    .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('');
}

function extractGeminiInlineDataParts(data) {
  const candidates =
    data && Array.isArray(data.candidates) ? data.candidates : [];
  const first = candidates[0] && typeof candidates[0] === 'object' ? candidates[0] : null;
  const content =
    first && first.content && typeof first.content === 'object' ? first.content : null;
  const parts = content && Array.isArray(content.parts) ? content.parts : [];
  return parts
    .map((part) => {
      if (!part || typeof part !== 'object') return null;
      if (part.inlineData && typeof part.inlineData === 'object') {
        return part.inlineData;
      }
      if (part.inline_data && typeof part.inline_data === 'object') {
        return part.inline_data;
      }
      return null;
    })
    .filter(Boolean);
}

function stripUnsupportedImageParts(messages) {
  return Array.isArray(messages)
    ? messages.map((message) => {
        const source = message && typeof message === 'object' ? message : {};
        const content = source.content;
        if (!Array.isArray(content)) {
          return {
            role: source.role,
            content,
          };
        }
        const text = content
          .map((part) => {
            if (typeof part === 'string') return part;
            if (!part || typeof part !== 'object') return '';
            if (part.type === 'text')
              return String(part.text == null ? '' : part.text);
            return '';
          })
          .join('\n\n')
          .trim();
        return {
          role: source.role,
          content: text,
        };
      })
    : [];
}

function htmlToMarkdown(html) {
  return String(html == null ? '' : html)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchUrlAsMarkdown(url) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, URL_FETCH_TIMEOUT_MS);
  unrefTimer(timeoutId);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text();
      log('method.ai.fetchUrlMarkdown.error', {
        url,
        status: response.status,
        body: body.slice(0, 500),
      });
      throw new Error(`HTTP ${response.status}`);
    }

    const html = await response.text();
    const markdown = htmlToMarkdown(html);
    const finalMarkdown =
      markdown.length > URL_MARKDOWN_MAX_CHARS
        ? markdown.slice(0, URL_MARKDOWN_MAX_CHARS)
        : markdown;
    log('method.ai.fetchUrlMarkdown.success', {
      url,
      htmlLength: html.length,
      markdownLength: finalMarkdown.length,
      preview: finalMarkdown.slice(0, 500),
    });
    return finalMarkdown;
  } catch (error) {
    const message = String(error && error.message ? error.message : error || '').trim();
    if (message === 'This operation was aborted' || error?.name === 'AbortError') {
      throw new Error(`URL fetch timed out after ${URL_FETCH_TIMEOUT_MS} ms`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchAIProviderJson(url, options = {}) {
  const controller = new AbortController();
  const timeoutMs = Math.max(
    1_000,
    Number(options.timeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
  );
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  unrefTimer(timeoutId);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw new Error(`AI provider request timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

function appendApiKeyQuery(url, apiKey) {
  const value = String(apiKey || '').trim();
  if (!value) return String(url || '');
  try {
    const parsed = new URL(String(url || ''));
    if (!parsed.searchParams.get('key')) {
      parsed.searchParams.set('key', value);
    }
    return parsed.toString();
  } catch (_error) {
    return String(url || '');
  }
}

function columnIndexToLabel(index) {
  let n = index;
  let label = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

function columnLabelToIndex(label) {
  let result = 0;
  for (let i = 0; i < label.length; i += 1) {
    result = result * 26 + (label.charCodeAt(i) - 64);
  }
  return result;
}

function buildCellIds(workbookData) {
  const ids = [];
  let maxRow = GRID_ROWS;
  let maxCol = GRID_COLS;
  const workbook =
    workbookData && typeof workbookData === 'object'
      ? workbookData
      : createEmptyWorkbook();
  const sheets =
    workbook.sheets && typeof workbook.sheets === 'object'
      ? workbook.sheets
      : {};

  Object.keys(sheets).forEach((sheetId) => {
    const cells =
      sheets[sheetId] && typeof sheets[sheetId].cells === 'object'
        ? sheets[sheetId].cells
        : {};
    Object.keys(cells).forEach((cellId) => {
      const match = /^([A-Za-z]+)([0-9]+)$/.exec(
        String(cellId || '').toUpperCase(),
      );
      if (!match) return;
      const col = columnLabelToIndex(String(match[1]).toUpperCase());
      const row = parseInt(match[2], 10);
      if (!Number.isNaN(col) && col > maxCol) maxCol = col;
      if (!Number.isNaN(row) && row > maxRow) maxRow = row;
    });
  });

  for (let row = 1; row <= maxRow; row += 1) {
    for (let col = 1; col <= maxCol; col += 1) {
      ids.push(`${columnIndexToLabel(col)}${row}`);
    }
  }

  return ids;
}

function buildListInstruction(count) {
  return buildListSystemPrompt(count);
}

function buildTableInstruction(colsLimit, rowsLimit) {
  return buildTableSystemPrompt(colsLimit, rowsLimit);
}

function normalizeAIOutputFormat(value) {
  return String(value || '')
    .trim()
    .toLowerCase();
}

function normalizeAIOutputText(value) {
  const raw = String(value == null ? '' : value);
  const attachment = parseAttachmentSourceValue(raw);
  if (attachment) return buildAttachmentSourceValue(attachment);
  return raw
    .replace(/^```[\w-]*\s*/i, '')
    .replace(/\s*```$/i, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[ \t]*[-*][ \t]+/gm, '')
    .replace(/^["']+|["']+$/g, '')
    .trim();
}

function extractFirstNumericToken(text) {
  const source = normalizeAIOutputText(text)
    .replace(/\*\*/g, '')
    .replace(/,/g, '');
  const match = source.match(/-?\d+(?:\.\d+)?/);
  return match ? match[0] : '';
}

function normalizeDateOutput(text) {
  const source = normalizeAIOutputText(text).replace(/\*\*/g, '');
  const isoMatch = source.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) return isoMatch[1];
  const parsed = new Date(source);
  if (Number.isNaN(parsed.getTime())) return '';
  const year = parsed.getUTCFullYear();
  const month = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  const day = String(parsed.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function coerceAIOutputForFormat(content, outputFormat) {
  const format = normalizeAIOutputFormat(outputFormat);
  const rawContent = String(content == null ? '' : content);
  const attachment = parseAttachmentSourceValue(rawContent);
  if (attachment) return buildAttachmentSourceValue(attachment);
  const normalizedContent = normalizeAIOutputText(content);
  if (!normalizedContent) return normalizedContent;
  if (!format || format === 'text') return normalizedContent;
  if (
    format === 'number' ||
    format === 'number_0' ||
    format === 'number_2' ||
    format === 'percent' ||
    format === 'percent_2' ||
    format === 'currency_usd' ||
    format === 'currency_eur' ||
    format === 'currency_gbp'
  ) {
    const numeric = extractFirstNumericToken(normalizedContent);
    return numeric || normalizedContent;
  }
  if (format === 'date') {
    const normalizedDate = normalizeDateOutput(normalizedContent);
    return normalizedDate || normalizedContent;
  }
  return normalizedContent;
}

async function fetchModelFromServer(providerOverride, settingsContext = null) {
  const provider = await getAIProviderForCapability(
    'text2text',
    providerOverride,
    settingsContext,
  );
  const providerKey = [provider.type, provider.baseUrl, provider.model].join(
    '|',
  );
  if (cachedModel && cachedModel.providerKey === providerKey) {
    log('model.cache_hit', {
      model: cachedModel.model,
      provider: provider.type,
    });
    return cachedModel.model;
  }

  if (provider.type === 'deepseek') {
    const model = String(provider.model || 'deepseek-chat');
    cachedModel = { providerKey, model };
    log('model.provider_default', { model, provider: provider.type });
    return model;
  }

  if (provider.type === 'openai') {
    const model = String(provider.model || 'gpt-4.1-mini');
    cachedModel = { providerKey, model };
    log('model.provider_default', { model, provider: provider.type });
    return model;
  }

  if (provider.type === 'gemini') {
    const model = String(provider.model || 'gemini-flash-latest');
    cachedModel = { providerKey, model };
    log('model.provider_default', { model, provider: provider.type });
    return model;
  }

  if (provider.model) {
    const model = String(provider.model);
    cachedModel = { providerKey, model };
    log('model.provider_override', { model, provider: provider.type });
    return model;
  }

  const lmStudioBaseUrl =
    provider.type === 'lm_studio'
      ? provider.baseUrl
      : await getLMStudioBaseUrl();
  log('model.fetch.start', {
    provider: provider.type,
    baseUrl: lmStudioBaseUrl,
  });

  try {
    const response = await fetch(`${lmStudioBaseUrl}/models`);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();
    const model = data && data.data && data.data[0] && data.data[0].id;
    cachedModel = { providerKey, model: model || 'local-model' };
    log('model.fetch.success', {
      model: cachedModel.model,
      provider: provider.type,
    });
    return cachedModel.model;
  } catch (error) {
    cachedModel = { providerKey, model: 'local-model' };
    log('model.fetch.fallback', {
      error: error.message,
      model: cachedModel.model,
      provider: provider.type,
    });
    return cachedModel.model;
  }
}

function createTaskKey(type, payload, queueMeta) {
  const payloadText = JSON.stringify(payload || {});
  const payloadHash = createStablePayloadHash(payloadText);
  if (queueMeta && queueMeta.queueIdentity) {
    return `${type}:${queueMeta.queueIdentity}:${payloadHash}`;
  }
  return `${type}:${payloadHash}`;
}

function createStablePayloadHash(text) {
  const source = String(text || '');
  let hash = 2166136261;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function scheduleQueueDrain() {
  const timer = setTimeout(() => {
    drainQueue().catch((error) => {
      log('queue.drain.error', {
        message: error && error.message ? error.message : String(error),
      });
    });
  }, 0);
  unrefTimer(timer);
}

function normalizeTaskDependencies(dependencies) {
  return Array.isArray(dependencies)
    ? dependencies.filter(
        (dependency) => dependency && typeof dependency === 'object',
      )
    : [];
}

function createSourceLockKey(meta) {
  if (
    !meta ||
    !meta.sheetDocumentId ||
    !meta.activeSheetId ||
    !meta.sourceCellId
  )
    return '';
  return [
    String(meta.sheetDocumentId || ''),
    String(meta.activeSheetId || ''),
    String(meta.sourceCellId || '').toUpperCase(),
  ].join(':');
}

function isTaskSourceLocked(task) {
  const key = createSourceLockKey(task && task.queueMeta);
  return !!(key && aiLockedSources.has(key));
}

function createQueueIdentity(queueMeta) {
  if (
    !queueMeta ||
    !queueMeta.sheetDocumentId ||
    !queueMeta.sourceCellId ||
    !queueMeta.formulaKind
  ) {
    return '';
  }
  return [
    queueMeta.sheetDocumentId,
    queueMeta.activeSheetId || '',
    String(queueMeta.sourceCellId || '').toUpperCase(),
    queueMeta.formulaKind,
  ].join(':');
}

function buildQueueMetaJobSelector(queueMeta) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  if (
    !meta ||
    !meta.sheetDocumentId ||
    !meta.activeSheetId ||
    !meta.sourceCellId ||
    !meta.formulaKind
  ) {
    return null;
  }
  return {
    type: 'ai.request_chat',
    'payload.queueMeta.sheetDocumentId': String(meta.sheetDocumentId || '').trim(),
    'payload.queueMeta.activeSheetId': String(meta.activeSheetId || '').trim(),
    'payload.queueMeta.sourceCellId': String(meta.sourceCellId || '')
      .trim()
      .toUpperCase(),
    'payload.queueMeta.formulaKind': String(meta.formulaKind || '').trim(),
  };
}

function shouldRefreshTaskForChanges(task, changes) {
  const dependencies = normalizeTaskDependencies(
    task.queueMeta && task.queueMeta.dependencies,
  );
  if (!dependencies.length) return false;

  return changes.some((change) => {
    if (!change || typeof change !== 'object') return false;
    if (change.kind === 'named-cells') return true;

    return dependencies.some((dependency) => {
      if (!dependency || typeof dependency !== 'object') return false;
      if (dependency.kind === 'cell') {
        return (
          change.kind === 'cell' &&
          String(change.sheetId || '') === String(dependency.sheetId || '') &&
          String(change.cellId || '').toUpperCase() ===
            String(dependency.cellId || '').toUpperCase()
        );
      }

      if (dependency.kind === 'region' && change.kind === 'cell') {
        if (String(change.sheetId || '') !== String(dependency.sheetId || ''))
          return false;
        const start = parseCellId(dependency.startCellId);
        const end = parseCellId(dependency.endCellId);
        const target = parseCellId(change.cellId);
        if (!start || !end || !target) return false;
        const minRow = Math.min(start.row, end.row);
        const maxRow = Math.max(start.row, end.row);
        const minCol = Math.min(start.col, end.col);
        const maxCol = Math.max(start.col, end.col);
        return (
          target.row >= minRow &&
          target.row <= maxRow &&
          target.col >= minCol &&
          target.col <= maxCol
        );
      }

      return false;
    });
  });
}

function parseCellId(cellId) {
  const match = /^([A-Za-z]+)([0-9]+)$/.exec(
    String(cellId || '').toUpperCase(),
  );
  if (!match) return null;
  return {
    col: columnLabelToIndex(match[1]),
    row: parseInt(match[2], 10),
  };
}

async function buildQueuedPayload(queueMeta) {
  if (!queueMeta) return null;
  const workbookData = await loadWorkbookForQueueMeta(queueMeta);
  if (!workbookData) return null;
  const settingsContext = await getAISettingsContextFromQueueMeta(queueMeta);

  const rawStorage = new WorkbookStorageAdapter(workbookData);
  const storageService = new StorageService(rawStorage);
  const channelPayloads =
    typeof loadChannelPayloadsHook === 'function'
      ? (await loadChannelPayloadsHook(queueMeta, settingsContext)) || {}
      : {};
  const aiService = new AIService(storageService, () => {}, {
    sheetDocumentId: queueMeta.sheetDocumentId,
    getActiveSheetId: () => String(queueMeta.activeSheetId || ''),
  });
  const formulaEngine = new FormulaEngine(
    storageService,
    aiService,
    () => storageService.readTabs(),
    buildCellIds(workbookData),
  );
  formulaEngine.installedVirtualFormulaDefinitions =
    await loadInstalledVirtualFormulaDefinitions('local-runtime');
  const sourceSheetId = String(queueMeta.activeSheetId || '');
  const sourceCellId = String(queueMeta.sourceCellId || '').toUpperCase();
  const promptTemplate = String(queueMeta.promptTemplate || '');
  const outputFormat =
    sourceSheetId && sourceCellId
      ? String(storageService.getCellFormat(sourceSheetId, sourceCellId) || 'text')
      : 'text';
  const sourceRawValue =
    sourceSheetId && sourceCellId
      ? String(storageService.getCellValue(sourceSheetId, sourceCellId) || '')
      : '';
  const runtimeOptions = {
    channelPayloads,
    aiPromptSourceCellId: sourceCellId,
    aiOutputFormatMode: queueMeta.formulaKind === 'ask' ? 'value' : '',
  };
  const runtimeInvocation = sourceRawValue
    ? formulaEngine.parseRuntimeFormulaInvocationSource(sourceRawValue)
    : null;

  if (runtimeInvocation && runtimeInvocation.definition) {
    runtimeOptions.virtualFormulaOverrides =
      formulaEngine.buildVirtualFormulaOverrides(
        runtimeInvocation.definition,
        formulaEngine.evaluateRuntimeFormulaInvocationArgs(
          runtimeInvocation,
          sourceSheetId,
          sourceCellId,
          {},
          runtimeOptions,
        ),
      );
  }

  return aiService.withRequestsSuppressed(() => {
    const dependenciesResolved = formulaEngine.arePromptDependenciesResolved(
      sourceSheetId,
      promptTemplate,
      runtimeOptions,
    );
    const dependencyMessage = formulaEngine.getEmptyMentionDependencyMessage(
      sourceSheetId,
      promptTemplate,
      {},
      runtimeOptions,
    );
    const dependencies = formulaEngine.collectAIPromptDependencies(
      sourceSheetId,
      promptTemplate,
      runtimeOptions,
    );
    if (!dependenciesResolved) {
      return {
        blockedByDependencies: true,
        blockedReason: String(dependencyMessage || '').trim(),
        dependencies,
      };
    }
    const prepared = formulaEngine.prepareAIPrompt(
      sourceSheetId,
      promptTemplate,
      {},
      runtimeOptions,
    );
    const buildUserContent = (text) =>
      aiService.buildUserMessageContent(text, prepared.userContent);
    const enrich = (messages) =>
      aiService
        .enrichPromptWithFetchedUrls(prepared.userPrompt)
        .then((finalPrompt) => {
          const nextMessages = messages.slice();
          nextMessages[nextMessages.length - 1] = {
            role: 'user',
            content: buildUserContent(finalPrompt),
          };
          return { messages: nextMessages, dependencies };
        });

    if (queueMeta.formulaKind === 'list') {
      const count = Math.max(
        1,
        Math.min(50, parseInt(queueMeta.count, 10) || 5),
      );
      const messages = [];
      if (prepared.systemPrompt)
        messages.push({ role: 'system', content: prepared.systemPrompt });
      messages.push({ role: 'system', content: buildListInstruction(count) });
      messages.push({
        role: 'user',
        content: buildUserContent(prepared.userPrompt),
      });
      return enrich(messages).then((result) => ({
        ...result,
        cacheKey:
          'AI_LIST_CACHE:' +
          count +
          ':' +
          String(prepared.systemPrompt || '') +
          '\n---\n' +
          String(prepared.userPrompt || ''),
        cacheKind: 'list',
      }));
    }

    if (queueMeta.formulaKind === 'table') {
      const colsLimit = parseInt(queueMeta.colsLimit, 10) || null;
      const rowsLimit = parseInt(queueMeta.rowsLimit, 10) || null;
      const messages = [];
      if (prepared.systemPrompt)
        messages.push({ role: 'system', content: prepared.systemPrompt });
      messages.push({
        role: 'system',
        content: buildTableInstruction(colsLimit, rowsLimit),
      });
      messages.push({
        role: 'user',
        content: buildUserContent(prepared.userPrompt),
      });
      return enrich(messages).then((result) => ({
        ...result,
        cacheKey:
          'AI_TABLE_CACHE:' +
          (colsLimit || 'auto') +
          ':' +
          (rowsLimit || 'auto') +
          ':' +
          String(prepared.systemPrompt || '') +
          '\n---\n' +
          String(prepared.userPrompt || ''),
        cacheKind: 'table',
      }));
    }

    const messages = [];
    if (prepared.systemPrompt)
      messages.push({ role: 'system', content: prepared.systemPrompt });
    messages.push({
      role: 'user',
      content: buildUserContent(prepared.userPrompt),
    });
    return enrich(messages).then((result) => {
      const cacheKey =
        'AI_CACHE:' +
        String(prepared.systemPrompt || '') +
        '\n---\n' +
        String(prepared.userPrompt || '');
      return {
        ...result,
        cacheKey: cacheKey,
        cacheKind: 'ask',
        outputFormat,
        cachedContent: String(storageService.getCacheValue(cacheKey) || ''),
      };
    });
  });
}

async function applyTaskResult(task, rebuiltPayloadMeta, finalContent) {
  const normalizedFinalContent = coerceAIOutputForFormat(
    finalContent,
    rebuiltPayloadMeta && rebuiltPayloadMeta.outputFormat,
  );
  logAIResultText(task, normalizedFinalContent);
  const debugTraceId = [
    'ai',
    String(task && task._id ? task._id : '').trim(),
    String(
      task && task.queueMeta && task.queueMeta.activeSheetId
        ? task.queueMeta.activeSheetId
        : '',
    ).trim(),
    String(
      task && task.queueMeta && task.queueMeta.sourceCellId
        ? task.queueMeta.sourceCellId
        : '',
    )
      .trim()
      .toUpperCase(),
  ]
    .filter(Boolean)
    .join(':');
  const applyStartedAt = Date.now();
  var completedEventPatchBySheet = null;
  if (debugTraceId) {
    debugLog('aiServerApply', '[ai-latency][server]', {
        traceId: debugTraceId,
        step: 'applyTaskResult.start',
        elapsedMs: 0,
      contentLength: String(normalizedFinalContent || '').length,
    });
    await recordAIProfileEvent({
      traceId: debugTraceId,
      source: 'aiServerApply',
      step: 'applyTaskResult.start',
      sheetDocumentId: String(task && task.queueMeta && task.queueMeta.sheetDocumentId ? task.queueMeta.sheetDocumentId : ''),
      activeSheetId: String(task && task.queueMeta && task.queueMeta.activeSheetId ? task.queueMeta.activeSheetId : ''),
      sourceCellId: String(task && task.queueMeta && task.queueMeta.sourceCellId ? task.queueMeta.sourceCellId : ''),
      contentLength: String(normalizedFinalContent || '').length,
    });
  }
  if (
    task.queueMeta &&
    task.queueMeta.sheetDocumentId &&
    typeof applyQueuedSheetResultHook === 'function'
  ) {
    try {
      await applyQueuedSheetResultHook(
        {
          ...task.queueMeta,
          dedupeKey: String(task.key || '').trim(),
        },
        {
          debugTraceId,
          content: normalizedFinalContent,
          cacheKey: rebuiltPayloadMeta && rebuiltPayloadMeta.cacheKey
            ? String(rebuiltPayloadMeta.cacheKey)
            : '',
          cacheKind: rebuiltPayloadMeta && rebuiltPayloadMeta.cacheKind
            ? String(rebuiltPayloadMeta.cacheKind)
            : '',
        },
      );
    } catch (hookError) {
      log('method.ai.requestChat.apply_result.error', {
        message:
          hookError && hookError.message
            ? hookError.message
            : String(hookError),
        sourceCellId: String(task.queueMeta.sourceCellId || '').toUpperCase(),
        debugTraceId,
      });
    }
  }
  if (debugTraceId) {
    debugLog('aiServerApply', '[ai-latency][server]', {
      traceId: debugTraceId,
      step: 'applyTaskResult.hook.done',
      elapsedMs: Date.now() - applyStartedAt,
    });
    await recordAIProfileEvent({
      traceId: debugTraceId,
      source: 'aiServerApply',
      step: 'applyTaskResult.hook.done',
      sheetDocumentId: String(task && task.queueMeta && task.queueMeta.sheetDocumentId ? task.queueMeta.sheetDocumentId : ''),
      activeSheetId: String(task && task.queueMeta && task.queueMeta.activeSheetId ? task.queueMeta.activeSheetId : ''),
      sourceCellId: String(task && task.queueMeta && task.queueMeta.sourceCellId ? task.queueMeta.sourceCellId : ''),
      elapsedMs: Date.now() - applyStartedAt,
    });
  }
  if (task.queueMeta && task.queueMeta.sheetDocumentId) {
    var changedCellIds = await collectChangedCellIdsForQueueMeta(
      task.queueMeta,
    );
    try {
      var latestWorkbook = await loadWorkbookForQueueMeta(task.queueMeta);
      var patchSheetId = String(task.queueMeta.activeSheetId || '');
      var patchCellId = String(task.queueMeta.sourceCellId || '').toUpperCase();
      var completionPatch = buildAICompletionPatch(
        latestWorkbook,
        patchSheetId,
        patchCellId,
      );
      completedEventPatchBySheet = completionPatch.cellPatchBySheet;
      for (var i = 0; i < completionPatch.cellIds.length; i++) {
        pushUniqueCellId(changedCellIds, completionPatch.cellIds[i]);
      }
    } catch (_error) {}
    publishWorkbookEvent({
      type: 'workbook.ai.completed',
      sheetDocumentId: task.queueMeta.sheetDocumentId,
      activeSheetId: task.queueMeta.activeSheetId,
      debugTraceId,
      changedCellIds: changedCellIds,
      sourceCellId: task.queueMeta.sourceCellId,
      formulaKind: task.queueMeta.formulaKind,
      status: 'completed',
      cellPatchBySheet: completedEventPatchBySheet,
    });
  }
  if (debugTraceId) {
    debugLog('aiServerApply', '[ai-latency][server]', {
      traceId: debugTraceId,
      step: 'applyTaskResult.done',
      elapsedMs: Date.now() - applyStartedAt,
    });
    await recordAIProfileEvent({
      traceId: debugTraceId,
      source: 'aiServerApply',
      step: 'applyTaskResult.done',
      sheetDocumentId: String(task && task.queueMeta && task.queueMeta.sheetDocumentId ? task.queueMeta.sheetDocumentId : ''),
      activeSheetId: String(task && task.queueMeta && task.queueMeta.activeSheetId ? task.queueMeta.activeSheetId : ''),
      sourceCellId: String(task && task.queueMeta && task.queueMeta.sourceCellId ? task.queueMeta.sourceCellId : ''),
      elapsedMs: Date.now() - applyStartedAt,
    });
  }
  return normalizedFinalContent;
}

async function getResolvedSourceCellValue(queueMeta) {
  if (
    !queueMeta ||
    !queueMeta.activeSheetId ||
    !queueMeta.sourceCellId ||
    (!queueMeta.workbookSnapshot &&
      (!queueMeta.sheetDocumentId ||
        typeof loadSheetDocumentStorageHook !== 'function'))
  ) {
    return '';
  }

  const workbookData = await loadWorkbookForQueueMeta(queueMeta);
  if (!workbookData) return '';

  const rawStorage = new WorkbookStorageAdapter(workbookData);
  const storageService = new StorageService(rawStorage);
  const state = String(
    storageService.getCellState(
      queueMeta.activeSheetId,
      queueMeta.sourceCellId,
    ) || '',
  );
  if (state !== 'resolved') return '';
  const computedValue = String(
    storageService.getCellComputedValue(
      queueMeta.activeSheetId,
      queueMeta.sourceCellId,
    ) || '',
  );
  if (computedValue) return computedValue;
  return String(
    storageService.getCellDisplayValue(
      queueMeta.activeSheetId,
      queueMeta.sourceCellId,
    ) || '',
  );
}

async function shouldSkipQueuedResolvedTask(queueMeta) {
  if (!queueMeta || queueMeta.forceRefresh === true) return false;
  const currentValue = String(await getResolvedSourceCellValue(queueMeta) || '').trim();
  if (!currentValue) return false;
  const attachment = parseAttachmentSourceValue(currentValue);
  if (attachment) {
    if (attachment.pending === true || attachment.converting === true) {
      return false;
    }
    const hasResolvedAttachmentPayload = !!(
      String(attachment.binaryArtifactId || '').trim() ||
      String(attachment.downloadUrl || '').trim() ||
      String(attachment.previewUrl || '').trim() ||
      String(attachment.contentArtifactId || '').trim()
    );
    if (!hasResolvedAttachmentPayload) {
      return false;
    }
  }
  if (
    currentValue === '...' ||
    currentValue === '(manual: click Update)'
  ) {
    return false;
  }
  return true;
}

async function getQueuedTaskDependencyBlock(queueMeta) {
  if (
    !queueMeta ||
    !queueMeta.activeSheetId ||
    !queueMeta.sourceCellId ||
    !String(queueMeta.promptTemplate || '').trim()
  ) {
    return null;
  }
  const workbookData = await loadWorkbookForQueueMeta(queueMeta);
  if (!workbookData) return null;

  const rawStorage = new WorkbookStorageAdapter(workbookData);
  const storageService = new StorageService(rawStorage);
  const aiService = new AIService(storageService, () => {}, {
    sheetDocumentId: queueMeta.sheetDocumentId,
    getActiveSheetId: () => String(queueMeta.activeSheetId || ''),
  });
  const formulaEngine = new FormulaEngine(
    storageService,
    aiService,
    () => storageService.readTabs(),
    buildCellIds(workbookData),
  );
  formulaEngine.installedVirtualFormulaDefinitions =
    await loadInstalledVirtualFormulaDefinitions('local-runtime');
  const sourceSheetId = String(queueMeta.activeSheetId || '');
  const sourceCellId = String(queueMeta.sourceCellId || '').toUpperCase();
  const runtimeOptions = {
    aiPromptSourceCellId: sourceCellId,
    aiOutputFormatMode: queueMeta.formulaKind === 'ask' ? 'value' : '',
  };
  const promptTemplate = String(queueMeta.promptTemplate || '');
  if (
    formulaEngine.arePromptDependenciesResolved(
      sourceSheetId,
      promptTemplate,
      runtimeOptions,
    )
  ) {
    return null;
  }
  return {
    reason: String(
      formulaEngine.getEmptyMentionDependencyMessage(
        sourceSheetId,
        promptTemplate,
        {},
        runtimeOptions,
      ) || '',
    ).trim(),
    dependencies: formulaEngine.collectAIPromptDependencies(
      sourceSheetId,
      promptTemplate,
      runtimeOptions,
    ),
  };
}

async function refreshTaskFromSheetState(task, reason) {
  if (
    !task ||
    task.state !== 'queued' ||
    !task.queueMeta ||
    typeof loadSheetDocumentStorageHook !== 'function'
  ) {
    return;
  }

  const rebuilt = await buildQueuedPayload(task.queueMeta);
  if (
    !rebuilt ||
    !Array.isArray(rebuilt.messages) ||
    !rebuilt.messages.length
  ) {
    if (rebuilt && rebuilt.blockedByDependencies) {
      task.queueMeta = {
        ...task.queueMeta,
        dependencies: rebuilt.dependencies,
      };
    }
    return;
  }

  task.payload = {
    messages: rebuilt.messages.map((message) => ({
      role: message.role,
      content: message.content,
    })),
  };
  const previousKey = task.key;
  task.queueMeta = {
    ...task.queueMeta,
    dependencies: rebuilt.dependencies,
    queueIdentity: createQueueIdentity(task.queueMeta),
  };
  const nextKey = createTaskKey('chat', task.payload, task.queueMeta);
  if (previousKey !== nextKey) {
    aiPendingTaskByKey.delete(previousKey);
    task.key = nextKey;
    aiPendingTaskByKey.set(nextKey, task);
  }
  log('queue.refresh', {
    taskKey: task.key,
    reason,
    dependencies: normalizeTaskDependencies(rebuilt.dependencies).length,
  });
}

function enqueueTask(type, payload, queueMeta, runner) {
  const normalizedMeta = queueMeta
    ? {
        ...queueMeta,
        queueIdentity: createQueueIdentity(queueMeta),
        dependencies: normalizeTaskDependencies(queueMeta.dependencies),
      }
    : null;
  const taskKey = createTaskKey(type, payload, normalizedMeta);
  const existing = aiPendingTaskByKey.get(taskKey);
  if (existing) {
    if (existing.state === 'queued') {
      existing.payload = payload;
      existing.queueMeta = normalizedMeta;
    }
    log('queue.dedupe', {
      taskKey,
      state: existing.state,
      attempts: existing.attempts,
    });
    return existing.promise;
  }

  let resolveTask;
  let rejectTask;
  const promise = new Promise((resolve, reject) => {
    resolveTask = resolve;
    rejectTask = reject;
  });

  const task = {
    key: taskKey,
    payload,
    queueMeta: normalizedMeta,
    runner,
    attempts: 0,
    state: 'queued',
    waitingForEditLock: false,
    resolve: resolveTask,
    reject: rejectTask,
    promise,
  };

  aiPendingTaskByKey.set(taskKey, task);
  aiQueuedTasks.push(task);
  log('queue.enqueued', {
    taskKey,
    queued: aiQueuedTasks.length,
    active: aiQueueActiveCount,
    dependencies: normalizeTaskDependencies(
      normalizedMeta && normalizedMeta.dependencies,
    ).length,
  });
  scheduleQueueDrain();
  return promise;
}

function normalizeQueueMeta(queueMeta) {
  return queueMeta
    ? {
        ...queueMeta,
        sheetDocumentId: String(queueMeta.sheetDocumentId || '').trim(),
        activeSheetId: String(queueMeta.activeSheetId || '').trim(),
        sourceCellId: String(queueMeta.sourceCellId || '').trim().toUpperCase(),
        formulaKind: String(queueMeta.formulaKind || '').trim(),
        outputFormat: String(queueMeta.outputFormat || '').trim(),
        preparedCacheKey: String(queueMeta.preparedCacheKey || '').trim(),
        preparedCacheKind: String(queueMeta.preparedCacheKind || '').trim(),
        queueIdentity: createQueueIdentity(queueMeta),
        dependencies: normalizeTaskDependencies(queueMeta.dependencies),
      }
    : null;
}

function buildPreparedPayloadMetaFromTask(task) {
  const payload = task && task.payload && typeof task.payload === 'object'
    ? task.payload
    : null;
  const queueMeta = task && task.queueMeta && typeof task.queueMeta === 'object'
    ? task.queueMeta
    : null;
  const messages = payload && Array.isArray(payload.messages)
    ? payload.messages
        .map((message) => ({
          role: String((message && message.role) || 'user'),
          content:
            message && Object.prototype.hasOwnProperty.call(message, 'content')
              ? message.content
              : '',
        }))
        .filter((message) => !!String(message.role || '').trim())
    : [];
  if (!messages.length || !queueMeta) return null;
  const formulaKind = String(queueMeta.formulaKind || '').trim().toLowerCase();
  const cacheKind = String(
    queueMeta.preparedCacheKind ||
      (formulaKind === 'list'
        ? 'list'
        : formulaKind === 'table'
          ? 'table'
          : formulaKind === 'ask'
            ? 'ask'
            : ''),
  ).trim();
  return {
    messages,
    dependencies: normalizeTaskDependencies(queueMeta.dependencies),
    cacheKey: String(queueMeta.preparedCacheKey || '').trim(),
    cacheKind,
    outputFormat: String(queueMeta.outputFormat || 'text').trim() || 'text',
    cachedContent: '',
  };
}

async function findNewerQueuedJobForQueueIdentity(job, queueMeta) {
  if (!job || !job.createdAt) return null;
  const queueIdentity = String(
    queueMeta && queueMeta.queueIdentity ? queueMeta.queueIdentity : '',
  ).trim();
  const stableSelector = buildQueueMetaJobSelector(queueMeta);
  const selector = queueIdentity
    ? {
        $or: [
          { 'payload.queueMeta.queueIdentity': queueIdentity },
          ...(stableSelector ? [stableSelector] : []),
        ],
      }
    : stableSelector;
  if (!selector) return null;
  const rows = await Jobs.find(
    {
      _id: { $ne: String(job._id || '') },
      ...selector,
      status: {
        $in: [
          JOB_STATUS.QUEUED,
          JOB_STATUS.LEASED,
          JOB_STATUS.RUNNING,
          JOB_STATUS.RETRYING,
        ],
      },
      createdAt: { $gt: job.createdAt },
    },
    {
      sort: { createdAt: -1 },
      limit: 1,
      fields: {
        _id: 1,
        createdAt: 1,
        dedupeKey: 1,
        status: 1,
      },
    },
  ).fetchAsync();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function findLatestActiveJobForQueueMeta(queueMeta, excludeJobId = '') {
  const selector = buildQueueMetaJobSelector(queueMeta);
  if (!selector) return null;
  const rows = await Jobs.find(
    {
      ...selector,
      ...(String(excludeJobId || '').trim()
        ? { _id: { $ne: String(excludeJobId || '').trim() } }
        : {}),
      status: {
        $in: [
          JOB_STATUS.QUEUED,
          JOB_STATUS.LEASED,
          JOB_STATUS.RUNNING,
          JOB_STATUS.RETRYING,
        ],
      },
    },
    {
      sort: { createdAt: -1, updatedAt: -1 },
      limit: 1,
      fields: {
        _id: 1,
        dedupeKey: 1,
        status: 1,
        attempts: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    },
  ).fetchAsync();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function cancelSupersededActiveJobs(queueMeta, keepDedupeKey = '') {
  const selector = buildQueueMetaJobSelector(queueMeta);
  if (!selector) return 0;
  const normalizedKeepDedupeKey = String(keepDedupeKey || '').trim();
  const cancelledAt = new Date();
  const activeSelector = {
    ...selector,
    status: {
      $in: [
        JOB_STATUS.QUEUED,
        JOB_STATUS.LEASED,
        JOB_STATUS.RUNNING,
        JOB_STATUS.RETRYING,
      ],
    },
  };
  if (normalizedKeepDedupeKey) {
    activeSelector.dedupeKey = { $ne: normalizedKeepDedupeKey };
  }
  const existing = await Jobs.find(
    activeSelector,
    {
      fields: {
        _id: 1,
        dedupeKey: 1,
        status: 1,
      },
    },
  ).fetchAsync();
  if (!Array.isArray(existing) || !existing.length) return 0;
  await Jobs.updateAsync(
    activeSelector,
    {
      $set: {
        status: JOB_STATUS.CANCELLED,
        updatedAt: cancelledAt,
        completedAt: cancelledAt,
        lastError: 'Superseded by newer AI job for the same source cell',
        lockUntil: null,
      },
      $unset: {
        leaseTimeoutMs: '',
        heartbeatIntervalMs: '',
        lockToken: '',
      },
    },
    { multi: true },
  );
  log('method.ai.requestChat.cancel_superseded', {
    queueIdentity: String(queueMeta?.queueIdentity || ''),
    sourceCellId: String(queueMeta?.sourceCellId || '').toUpperCase(),
    cancelled: existing.length,
    keepDedupeKey: normalizedKeepDedupeKey,
  });
  return existing.length;
}

async function drainQueue() {
  while (aiQueueActiveCount < AI_QUEUE_CONCURRENCY && aiQueuedTasks.length) {
    const task = aiQueuedTasks.shift();
    task.state = 'active';
    task.attempts += 1;
    aiQueueActiveCount += 1;

    log('queue.start', {
      taskKey: task.key,
      attempt: task.attempts,
      queued: aiQueuedTasks.length,
      active: aiQueueActiveCount,
    });

    Promise.resolve()
      .then(() => {
        if (isTaskSourceLocked(task)) {
          task.state = 'queued';
          task.waitingForEditLock = true;
          if (aiQueuedTasks.indexOf(task) === -1) {
            aiQueuedTasks.push(task);
          }
          log('queue.blocked_by_edit_lock', {
            taskKey: task.key,
            queued: aiQueuedTasks.length,
            active: aiQueueActiveCount - 1,
          });
          return { __blockedByEditLock: true };
        }
        task.waitingForEditLock = false;
        return task.runner(task);
      })
      .then((result) => {
        aiQueueActiveCount -= 1;
        if (result && result.__blockedByEditLock) {
          return;
        }
        aiPendingTaskByKey.delete(task.key);
        task.resolve(result);
        log('queue.success', {
          taskKey: task.key,
          attempt: task.attempts,
          queued: aiQueuedTasks.length,
          active: aiQueueActiveCount,
        });
        scheduleQueueDrain();
      })
      .catch((error) => {
        aiQueueActiveCount -= 1;

        if (task.attempts < AI_QUEUE_MAX_RETRIES) {
          task.state = 'queued';
          aiQueuedTasks.push(task);
          log('queue.retry', {
            taskKey: task.key,
            attempt: task.attempts,
            message: error && error.message ? error.message : String(error),
            queued: aiQueuedTasks.length,
            active: aiQueueActiveCount,
          });
          const timer = setTimeout(() => {
            drainQueue().catch((retryError) => {
              log('queue.retry.error', {
                taskKey: task.key,
                message:
                  retryError && retryError.message
                    ? retryError.message
                    : String(retryError),
              });
            });
          }, AI_QUEUE_RETRY_DELAY_MS);
          unrefTimer(timer);
          return;
        }

        aiPendingTaskByKey.delete(task.key);
        task.reject(error);
        log('queue.failed', {
          taskKey: task.key,
          attempts: task.attempts,
          message: error && error.message ? error.message : String(error),
          queued: aiQueuedTasks.length,
          active: aiQueueActiveCount,
        });
        scheduleQueueDrain();
      });
  }
}

async function runAIChatJob(job) {
  const task = {
    _id: String((job && job._id) || ''),
    createdAt: job && job.createdAt ? job.createdAt : null,
    key: String(
      job && job.dedupeKey
        ? job.dedupeKey
        : job && job._id
          ? job._id
          : 'ai-job',
    ),
    payload: job && job.payload ? { ...job.payload } : { messages: [] },
    queueMeta: normalizeQueueMeta(
      job && job.payload ? job.payload.queueMeta : null,
    ),
  };
  const providerTraceId = buildAITraceId(
    job && job.payload ? job.payload.queueMeta : null,
    job && job._id ? job._id : '',
  );
  const jobStartedAt = Date.now();
  let rebuiltPayloadMeta = null;
  const preparedPayloadMeta = buildPreparedPayloadMetaFromTask(task);

  if (isTaskSourceLocked(task)) {
    return deferJobExecution(500, 'blocked by edit lock');
  }

  if (task.queueMeta) {
    const newerJob = await findNewerQueuedJobForQueueIdentity(job, task.queueMeta);
    if (newerJob) {
      log('method.ai.requestChat.skip_superseded', {
        jobId: String(task._id || ''),
        dedupeKey: String(task.key || ''),
        newerJobId: String(newerJob._id || ''),
        newerDedupeKey: String(newerJob.dedupeKey || ''),
        sourceCellId: String(task.queueMeta.sourceCellId || '').toUpperCase(),
      });
      const currentValue = await getResolvedSourceCellValue(task.queueMeta);
      return String(currentValue || '');
    }
    const olderActiveJob = await findLatestActiveJobForQueueMeta(
      task.queueMeta,
      task._id,
    );
    if (
      olderActiveJob &&
      olderActiveJob.createdAt &&
      job &&
      job.createdAt &&
      olderActiveJob.createdAt <= job.createdAt
    ) {
      log('method.ai.requestChat.skip_duplicate_active', {
        jobId: String(task._id || ''),
        activeJobId: String(olderActiveJob._id || ''),
        sourceCellId: String(task.queueMeta.sourceCellId || '').toUpperCase(),
        status: String(olderActiveJob.status || ''),
      });
      return '';
    }
    const dependencyBlock = await getQueuedTaskDependencyBlock(task.queueMeta);
    if (dependencyBlock) {
      task.queueMeta = {
        ...task.queueMeta,
        dependencies: dependencyBlock.dependencies,
      };
      log('method.ai.requestChat.skip_waiting_dependencies', {
        workbook: String(task.queueMeta?.sheetDocumentId || ''),
        sheet: String(task.queueMeta?.activeSheetId || ''),
        cell: String(task.queueMeta?.sourceCellId || '').toUpperCase(),
        reason: String(dependencyBlock.reason || ''),
      });
      return '';
    }
    if (preparedPayloadMeta) {
      rebuiltPayloadMeta = preparedPayloadMeta;
      task.payload = {
        messages: preparedPayloadMeta.messages.map((message) => ({
          role: message.role,
          content: message.content,
        })),
      };
    } else {
      const rebuilt = await buildQueuedPayload(task.queueMeta);
      if (rebuilt && rebuilt.blockedByDependencies) {
        task.queueMeta = {
          ...task.queueMeta,
          dependencies: rebuilt.dependencies,
        };
        return '';
      }
      if (rebuilt && Array.isArray(rebuilt.messages) && rebuilt.messages.length) {
        rebuiltPayloadMeta = rebuilt;
        task.payload = {
          messages: rebuilt.messages.map((message) => ({
            role: message.role,
            content: message.content,
          })),
        };
        task.queueMeta = {
          ...task.queueMeta,
          dependencies: rebuilt.dependencies,
        };
      }
    }
  }

  if (
    rebuiltPayloadMeta &&
    rebuiltPayloadMeta.cacheKind === 'ask' &&
    String(rebuiltPayloadMeta.cachedContent || '').trim() &&
    !(task.queueMeta && task.queueMeta.forceRefresh === true)
  ) {
    const cachedContent = String(rebuiltPayloadMeta.cachedContent || '').trim();
    log('method.ai.requestChat.cache_hit', {
      sourceCellId: String(task.queueMeta?.sourceCellId || '').toUpperCase(),
      cacheKey: String(rebuiltPayloadMeta.cacheKey || ''),
    });
    return applyTaskResult(task, rebuiltPayloadMeta, cachedContent);
  }

  if (await shouldSkipQueuedResolvedTask(task.queueMeta)) {
    const currentValue = await getResolvedSourceCellValue(task.queueMeta);
    log('method.ai.requestChat.skip_resolved', {
      workbook: String(task.queueMeta?.sheetDocumentId || ''),
      sheet: String(task.queueMeta?.activeSheetId || ''),
      cell: String(task.queueMeta?.sourceCellId || '').toUpperCase(),
      why: String(task.queueMeta?.triggerReason || ''),
      who: String(task.queueMeta?.triggeredBy || ''),
    });
    return currentValue;
  }

  try {
    if (providerTraceId) {
      debugLog('aiProviderTiming', '[ai-provider][server]', {
        traceId: providerTraceId,
        step: 'job.start',
        elapsedMs: 0,
      });
      await recordAIProfileEvent({
        traceId: providerTraceId,
        source: 'aiProviderTiming',
        step: 'job.start',
        sheetDocumentId: String(task.queueMeta?.sheetDocumentId || ''),
        activeSheetId: String(task.queueMeta?.activeSheetId || ''),
        sourceCellId: String(task.queueMeta?.sourceCellId || ''),
        formulaKind: String(task.queueMeta?.formulaKind || ''),
        triggeredBy: String(task.queueMeta?.triggeredBy || ''),
      });
    }
    const providerOverride = getAIProviderOverrideFromQueueMeta(task.queueMeta);
    const settingsContext = await getAISettingsContextFromQueueMeta(task.queueMeta);
    const model = await fetchModelFromServer(providerOverride, settingsContext);
    const provider = await getAIProviderForCapability(
      'text2text',
      providerOverride,
      settingsContext,
    );
    const effectiveMessages = providerSupportsImageInput(provider, model)
      ? task.payload.messages || []
      : stripUnsupportedImageParts(task.payload.messages || []);
    logAICallPerformed(task, provider.type);
    log('method.ai.requestChat.start', {
      model,
      workbook: String(task.queueMeta?.sheetDocumentId || ''),
      sheet: String(task.queueMeta?.activeSheetId || ''),
      cell: String(task.queueMeta?.sourceCellId || '').toUpperCase(),
      why: String(task.queueMeta?.triggerReason || ''),
      who: String(task.queueMeta?.triggeredBy || ''),
      messages: effectiveMessages.map((message) => ({
        role: message.role,
        preview: String(
          Array.isArray(message.content)
            ? message.content
                .map((part) =>
                  typeof part === 'string' ? part : (part && part.text) || '',
                )
                .join('')
            : message.content,
        ).slice(0, 200),
      })),
      dependencies: normalizeTaskDependencies(
        task.queueMeta && task.queueMeta.dependencies,
      ).length,
    });
    await recordRecomputeTrace({
      kind: 'ai-start',
      reason: String(task.queueMeta?.triggerReason || ''),
      strategy: 'ai.requestChat',
      sheetDocumentId: String(task.queueMeta?.sheetDocumentId || ''),
      activeSheetId: String(task.queueMeta?.activeSheetId || ''),
      sourceCellId: String(task.queueMeta?.sourceCellId || '').toUpperCase(),
      forceRefreshAI: true,
      manualTriggerAI: String(task.queueMeta?.triggeredBy || '') === 'manual',
      triggeredBy: String(task.queueMeta?.triggeredBy || ''),
      queueIdentity: String(task.queueMeta?.queueIdentity || ''),
      cacheKey: String(task.queueMeta?.cacheKey || ''),
      messagePreview: effectiveMessages
        .map((message) => {
          const content = Array.isArray(message.content)
            ? message.content
                .map((part) =>
                  typeof part === 'string' ? part : (part && part.text) || '',
                )
                .join('')
            : message.content;
          return String(content || '');
        })
        .join('\n')
        .slice(0, 200),
    });

    const requestBaseUrl =
      provider.type === 'lm_studio'
        ? provider.baseUrl
        : String(provider.baseUrl || '');
    let requestUrl =
      provider.type === 'gemini'
        ? `${requestBaseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:generateContent`
        : `${requestBaseUrl.replace(/\/+$/, '')}/chat/completions`;
    if (provider.type === 'gemini' && provider.apiKey) {
      requestUrl = appendApiKeyQuery(requestUrl, provider.apiKey);
    }
    const requestHeaders = { 'Content-Type': 'application/json' };
    if (
      (
        provider.type === 'deepseek' ||
        provider.type === 'openai' ||
        provider.type === 'bedrock' ||
        provider.type === 'vertex' ||
        provider.type === 'corporate'
      ) &&
      provider.apiKey
    ) {
      requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
    }
    if (provider.type === 'gemini' && provider.apiKey) {
      requestHeaders['X-goog-api-key'] = provider.apiKey;
    }
    const requestBody = JSON.stringify(
      provider.type === 'gemini'
        ? buildGeminiRequestPayload(effectiveMessages)
        : {
            model,
            messages: effectiveMessages,
          },
    );
    const fetchStartedAt = Date.now();
    if (providerTraceId) {
      debugLog('aiProviderTiming', '[ai-provider][server]', {
        traceId: providerTraceId,
        step: 'provider.fetch.start',
        elapsedMs: Date.now() - jobStartedAt,
        provider: String(provider.type || ''),
      });
      await recordAIProfileEvent({
        traceId: providerTraceId,
        source: 'aiProviderTiming',
        step: 'provider.fetch.start',
        sheetDocumentId: String(task.queueMeta?.sheetDocumentId || ''),
        activeSheetId: String(task.queueMeta?.activeSheetId || ''),
        sourceCellId: String(task.queueMeta?.sourceCellId || ''),
        formulaKind: String(task.queueMeta?.formulaKind || ''),
        triggeredBy: String(task.queueMeta?.triggeredBy || ''),
        elapsedMs: Date.now() - jobStartedAt,
        provider: String(provider.type || ''),
      });
    }
    log('method.ai.requestChat.fetch', {
      provider: provider.type,
      url: requestUrl,
      body: requestBody,
    });
    const response = await fetchAIProviderJson(requestUrl, {
      method: 'POST',
      headers: requestHeaders,
      body: requestBody,
      timeoutMs: Math.max(
        AI_PROVIDER_FETCH_TIMEOUT_MS,
        Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
      ),
    });

    if (!response.ok) {
      const body = await response.text();
      log('method.ai.requestChat.error', {
        status: response.status,
        body: body.slice(0, 500),
      });
      let details = body;
      try {
        const parsed = JSON.parse(body);
        details =
          parsed &&
          parsed.error &&
          (parsed.error.message || parsed.error.code || parsed.error.type)
            ? String(
                parsed.error.message || parsed.error.code || parsed.error.type,
              )
            : body;
      } catch (e) {}
      const message = String(details || '').trim();
      throw new Error(message || `HTTP ${response.status}`);
    }

    const data = await response.json();
    const finalContent =
      provider.type === 'gemini'
        ? String(extractGeminiResponseText(data) || '')
        : String(
            (() => {
              const message =
                data && data.choices && data.choices[0] && data.choices[0].message;
              let content = message && message.content;
              if (Array.isArray(content)) {
                content = content
                  .map((part) =>
                    typeof part === 'string' ? part : (part && part.text) || '',
                  )
                  .join('');
              }
              return content || '';
            })(),
          );
    log('method.ai.requestChat.success', {
      jobId: String(task && task._id ? task._id : ''),
      preview: finalContent.slice(0, 500),
      length: finalContent.length,
    });
    if (providerTraceId) {
      debugLog('aiProviderTiming', '[ai-provider][server]', {
        traceId: providerTraceId,
        step: 'provider.fetch.success',
        elapsedMs: Date.now() - jobStartedAt,
        fetchMs: Date.now() - fetchStartedAt,
        length: finalContent.length,
      });
      await recordAIProfileEvent({
        traceId: providerTraceId,
        source: 'aiProviderTiming',
        step: 'provider.fetch.success',
        sheetDocumentId: String(task.queueMeta?.sheetDocumentId || ''),
        activeSheetId: String(task.queueMeta?.activeSheetId || ''),
        sourceCellId: String(task.queueMeta?.sourceCellId || ''),
        formulaKind: String(task.queueMeta?.formulaKind || ''),
        triggeredBy: String(task.queueMeta?.triggeredBy || ''),
        elapsedMs: Date.now() - jobStartedAt,
        fetchMs: Date.now() - fetchStartedAt,
        provider: String(provider.type || ''),
        contentLength: finalContent.length,
      });
    }
    let resultPayloadMeta = rebuiltPayloadMeta;
    if (
      (!resultPayloadMeta || !String(resultPayloadMeta.cacheKey || '').trim()) &&
      task.queueMeta &&
      task.queueMeta.sheetDocumentId
    ) {
      try {
        const fallbackPayloadMeta = await buildQueuedPayload(task.queueMeta);
        if (
          fallbackPayloadMeta &&
          String(fallbackPayloadMeta.cacheKey || '').trim()
        ) {
          resultPayloadMeta = fallbackPayloadMeta;
        }
      } catch (fallbackError) {
        log('method.ai.requestChat.rebuild_result_meta.error', {
          message:
            fallbackError && fallbackError.message
              ? fallbackError.message
              : String(fallbackError),
          sourceCellId: String(task.queueMeta.sourceCellId || '').toUpperCase(),
        });
      }
    }
    return applyTaskResult(task, resultPayloadMeta, finalContent);
  } catch (error) {
    if (task.queueMeta && task.queueMeta.sheetDocumentId) {
      if (
        typeof applyQueuedSheetFailureHook === 'function' &&
        task.queueMeta &&
        task.queueMeta.sheetDocumentId
      ) {
        try {
          await applyQueuedSheetFailureHook(
            {
              ...task.queueMeta,
              dedupeKey: String(task.key || '').trim(),
            },
            {
              message:
                error && error.message ? String(error.message) : String(error || ''),
              cacheKey:
                rebuiltPayloadMeta && rebuiltPayloadMeta.cacheKey
                  ? String(rebuiltPayloadMeta.cacheKey)
                  : '',
              cacheKind:
                rebuiltPayloadMeta && rebuiltPayloadMeta.cacheKind
                  ? String(rebuiltPayloadMeta.cacheKind)
                  : '',
            },
          );
        } catch (hookError) {
          log('method.ai.requestChat.apply_failure.error', {
            message:
              hookError && hookError.message
                ? hookError.message
                : String(hookError),
            sourceCellId: String(task.queueMeta.sourceCellId || '').toUpperCase(),
          });
        }
      }
      const changedCellIds = await collectChangedCellIdsForQueueMeta(
        task.queueMeta,
      );
      publishWorkbookEvent({
        type: 'workbook.ai.failed',
        sheetDocumentId: task.queueMeta.sheetDocumentId,
        activeSheetId: task.queueMeta.activeSheetId,
        changedCellIds: changedCellIds,
        sourceCellId: task.queueMeta.sourceCellId,
        formulaKind: task.queueMeta.formulaKind,
        status: 'failed',
      });
    }
    throw error;
  }
}

async function runAIImageJob(job) {
  const task = {
    _id: String((job && job._id) || ''),
    createdAt: job && job.createdAt ? job.createdAt : null,
    key: String(
      job && job.dedupeKey
        ? job.dedupeKey
        : job && job._id
          ? job._id
          : 'ai-image-job',
    ),
    payload: job && job.payload ? { ...job.payload } : {},
    queueMeta: normalizeQueueMeta(
      job && job.payload ? job.payload.queueMeta : null,
    ),
  };
  const prompt = String(task.payload.prompt || '').trim();
  const cacheKey = String(task.payload.cacheKey || '').trim();
  const requestedFileName = String(task.payload.fileName || '').trim();
  try {
    if (!prompt) {
      throw createNonRetryableJobError('Image prompt is required');
    }
    if (await shouldSkipQueuedResolvedTask(task.queueMeta)) {
      const currentValue = await getResolvedSourceCellValue(task.queueMeta);
      return String(currentValue || '');
    }

    const providerOverride = getAIProviderOverrideFromQueueMeta(task.queueMeta);
    const settingsContext = await getAISettingsContextFromQueueMeta(task.queueMeta);
    const provider = await getAIProviderForCapability(
      'imageGeneration',
      providerOverride,
      settingsContext,
    );
    const imageConfig = getProviderImageGenerationConfig(provider);
    if (!imageConfig || imageConfig.enabled !== true) {
      throw createNonRetryableJobError('Active AI provider does not support image generation');
    }
    if (
      imageConfig.apiStyle !== 'openai-images' &&
      imageConfig.apiStyle !== 'local-image-generator' &&
      imageConfig.apiStyle !== 'gemini-images'
    ) {
      throw createNonRetryableJobError(
        `Unsupported image generation API style: ${String(imageConfig.apiStyle || 'unknown')}`,
      );
    }
    const model = String(imageConfig.model || '').trim();
    const requestBaseUrl = String(provider.baseUrl || '').replace(/\/+$/, '');

    log('method.ai.generateImage.start', {
      provider: String(provider.type || ''),
      model,
      sheetDocumentId: String(task.queueMeta?.sheetDocumentId || ''),
      activeSheetId: String(task.queueMeta?.activeSheetId || ''),
      sourceCellId: String(task.queueMeta?.sourceCellId || '').toUpperCase(),
    });

    let base64Data = '';
    if (imageConfig.apiStyle === 'local-image-generator') {
      base64Data = await fetchLocalImageGeneratorBase64(
        requestBaseUrl,
        prompt,
        imageConfig,
      );
    } else if (imageConfig.apiStyle === 'gemini-images') {
      if (!model) {
        throw createNonRetryableJobError(
          'Active AI provider image generation model is not configured',
        );
      }
      let requestUrl = `${requestBaseUrl}/models/${encodeURIComponent(model)}:generateContent`;
      if (provider.apiKey) {
        requestUrl = appendApiKeyQuery(requestUrl, provider.apiKey);
      }
      const requestHeaders = {
        'Content-Type': 'application/json',
      };
      if (provider.apiKey) {
        requestHeaders['X-goog-api-key'] = provider.apiKey;
      }
      const requestBody = JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }],
          },
        ],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
        },
      });

      const response = await fetchAIProviderJson(requestUrl, {
        method: 'POST',
        headers: requestHeaders,
        body: requestBody,
        timeoutMs: Math.max(
          AI_PROVIDER_FETCH_TIMEOUT_MS,
          Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
        ),
      });

      if (!response.ok) {
        const body = await response.text();
        let details = body;
        try {
          const parsed = JSON.parse(body);
          details =
            parsed &&
            parsed.error &&
            (parsed.error.message || parsed.error.code || parsed.error.type)
              ? String(
                  parsed.error.message || parsed.error.code || parsed.error.type,
                )
              : body;
        } catch (_error) {}
        const message = String(details || `HTTP ${response.status}`).trim();
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          throw createNonRetryableJobError(message, { statusCode: response.status });
        }
        throw new Error(message);
      }

      const data = await response.json();
      const inlineData = extractGeminiInlineDataParts(data).find((item) =>
        String(item.mimeType || item.mime_type || '')
          .trim()
          .toLowerCase()
          .startsWith('image/'),
      );
      base64Data = String(
        (inlineData && (inlineData.data || inlineData.bytesBase64Encoded)) || '',
      ).trim();
    } else {
      if (!model) {
        throw createNonRetryableJobError(
          'Active AI provider image generation model is not configured',
        );
      }
      const requestUrl = `${requestBaseUrl}/images/generations`;
      const requestHeaders = {
        'Content-Type': 'application/json',
      };
      if (provider.apiKey) {
        requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
      }

      const requestBody = JSON.stringify({
        model,
        prompt,
        size: String(imageConfig.size || '1024x1024'),
        response_format: 'b64_json',
      });

      const response = await fetchAIProviderJson(requestUrl, {
        method: 'POST',
        headers: requestHeaders,
        body: requestBody,
        timeoutMs: Math.max(
          AI_PROVIDER_FETCH_TIMEOUT_MS,
          Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
        ),
      });

      if (!response.ok) {
        const body = await response.text();
        let details = body;
        try {
          const parsed = JSON.parse(body);
          details =
            parsed &&
            parsed.error &&
            (parsed.error.message || parsed.error.code || parsed.error.type)
              ? String(
                  parsed.error.message || parsed.error.code || parsed.error.type,
                )
              : body;
        } catch (_error) {}
        const message = String(details || `HTTP ${response.status}`).trim();
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          throw createNonRetryableJobError(message, { statusCode: response.status });
        }
        throw new Error(message);
      }

      const data = await response.json();
      const item =
        data && Array.isArray(data.data) && data.data.length ? data.data[0] : null;
      base64Data = String((item && item.b64_json) || '').trim();
      if (!base64Data && item && item.url) {
        base64Data = await fetchRemoteAssetAsBase64(String(item.url || '').trim());
      }
    }
    if (!base64Data) {
      throw createNonRetryableJobError('Image provider returned no binary image data');
    }

    const mimeType = String(imageConfig.mimeType || 'image/png').trim();
    const fileName = sanitizeGeneratedImageFileName(
      requestedFileName || 'image',
      imageConfig.fileExtension || 'png',
    );
    const owner =
      task.queueMeta &&
      task.queueMeta.sheetDocumentId &&
      task.queueMeta.activeSheetId &&
      task.queueMeta.sourceCellId
        ? {
            ownerType: 'workbook-cell',
            ownerId: [
              String(task.queueMeta.sheetDocumentId || ''),
              String(task.queueMeta.activeSheetId || ''),
              String(task.queueMeta.sourceCellId || '').toUpperCase(),
            ].join(':'),
          }
        : null;
    const binaryArtifact = await createBinaryArtifact({
      base64Data,
      mimeType,
      fileName,
      owner,
    });
    const promptArtifact = await createTextArtifact({
      text: prompt,
      mimeType: 'text/plain; charset=utf-8',
      fileName: `${fileName}.prompt.txt`,
      owner,
    });
    const attachmentSource = buildAttachmentSourceValue({
      name: fileName,
      type: mimeType,
      content: prompt,
      contentArtifactId: String((promptArtifact && promptArtifact._id) || ''),
      binaryArtifactId: String((binaryArtifact && binaryArtifact._id) || ''),
      downloadUrl: buildArtifactPath(binaryArtifact && binaryArtifact._id),
      previewUrl: buildArtifactPath(binaryArtifact && binaryArtifact._id),
      generated: true,
    });

    return applyTaskResult(
      task,
      {
        cacheKey,
        cacheKind: 'ask',
      },
      attachmentSource,
    );
  } catch (error) {
    const message = error && error.message ? error.message : String(error || '');
    const effectiveError = isNonRetryableImageGenerationMessage(message)
      ? toNonRetryableJobError(error, message)
      : error;
    if (
      task.queueMeta &&
      task.queueMeta.sheetDocumentId &&
      typeof applyQueuedSheetFailureHook === 'function'
    ) {
      try {
        await applyQueuedSheetFailureHook(
          {
            ...task.queueMeta,
            dedupeKey: String(task.key || '').trim(),
          },
          {
            message: String(message || 'Image generation failed').trim(),
            cacheKey: cacheKey,
            cacheKind: 'ask',
            content: buildFailedGeneratedImageAttachmentSource(
              requestedFileName || 'image',
              message,
            ),
          },
        );
      } catch (hookError) {
        log('method.ai.generateImage.apply_failure.error', {
          message:
            hookError && hookError.message
              ? hookError.message
              : String(hookError),
          sourceCellId: String(task.queueMeta.sourceCellId || '').trim().toUpperCase(),
        });
      }
      const changedCellIds = await collectChangedCellIdsForQueueMeta(
        task.queueMeta,
      );
      publishWorkbookEvent({
        type: 'workbook.ai.failed',
        sheetDocumentId: task.queueMeta.sheetDocumentId,
        activeSheetId: task.queueMeta.activeSheetId,
        changedCellIds: changedCellIds,
        sourceCellId: task.queueMeta.sourceCellId,
        formulaKind: task.queueMeta.formulaKind,
        status: 'failed',
      });
    }
    throw effectiveError;
  }
}

async function runAIVideoJob(job) {
  const task = {
    _id: String((job && job._id) || ''),
    createdAt: job && job.createdAt ? job.createdAt : null,
    key: String(
      job && job.dedupeKey
        ? job.dedupeKey
        : job && job._id
          ? job._id
          : 'ai-video-job',
    ),
    payload: job && job.payload ? { ...job.payload } : {},
    queueMeta: normalizeQueueMeta(
      job && job.payload ? job.payload.queueMeta : null,
    ),
  };
  const prompt = String(task.payload.prompt || '').trim();
  const cacheKey = String(task.payload.cacheKey || '').trim();
  const requestedFileName = String(task.payload.fileName || '').trim();
  const referenceImage =
    task.payload && task.payload.referenceImage && typeof task.payload.referenceImage === 'object'
      ? task.payload.referenceImage
      : null;
  const durationSeconds = Number(task.payload && task.payload.durationSeconds);

  if (!prompt) {
    throw new Error('Video prompt is required');
  }
  if (await shouldSkipQueuedResolvedTask(task.queueMeta)) {
    const currentValue = await getResolvedSourceCellValue(task.queueMeta);
    return String(currentValue || '');
  }

  const providerOverride = getAIProviderOverrideFromQueueMeta(task.queueMeta);
  const settingsContext = await getAISettingsContextFromQueueMeta(task.queueMeta);
  const provider = await getAIProviderForCapability(
    'videoGeneration',
    providerOverride,
    settingsContext,
  );
  const videoConfig = getProviderVideoGenerationConfig(provider);
  if (!videoConfig || videoConfig.enabled !== true) {
    throw new Error('Active AI provider does not support video generation');
  }
  if (videoConfig.apiStyle !== 'gemini-veo') {
    throw new Error(
      `Unsupported video generation API style: ${String(videoConfig.apiStyle || 'unknown')}`,
    );
  }
  if (String(provider.type || '').trim().toLowerCase() !== 'gemini') {
    throw new Error('Gemini Veo video generation requires a Gemini provider');
  }

  const model = String(videoConfig.model || '').trim();
  if (!model) {
    throw new Error('Active AI provider video generation model is not configured');
  }

  let referenceFrameImage = null;
  if (referenceImage && String(referenceImage.binaryArtifactId || '').trim()) {
    const binary = await getArtifactBinary(
      String(referenceImage.binaryArtifactId || '').trim(),
    );
    if (!binary || !binary.buffer) {
      throw new Error('Reference image binary could not be loaded');
    }
    const mimeType = String(binary.mimeType || referenceImage.type || '').trim().toLowerCase();
    if (mimeType !== 'image/png' && mimeType !== 'image/jpeg' && mimeType !== 'image/jpg') {
      throw new Error('Reference image must be PNG or JPEG');
    }
    referenceFrameImage = {
      mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
      bytesBase64Encoded: Buffer.from(binary.buffer).toString('base64'),
    };
  }

  const requestBaseUrl = String(provider.baseUrl || '').replace(/\/+$/, '');
  let requestUrl = `${requestBaseUrl}/models/${encodeURIComponent(model)}:predictLongRunning`;
  if (provider.apiKey) {
    requestUrl = appendApiKeyQuery(requestUrl, provider.apiKey);
  }

  const requestHeaders = {
    'Content-Type': 'application/json',
  };
  if (provider.apiKey) {
    requestHeaders['X-goog-api-key'] = provider.apiKey;
  }

  const requestInstance = { prompt };
  if (referenceFrameImage) {
    requestInstance.image = referenceFrameImage;
  }
  const requestBody = JSON.stringify({
    instances: [requestInstance],
    parameters: {
      aspectRatio: String(videoConfig.aspectRatio || '16:9'),
      ...(Number.isFinite(durationSeconds) && durationSeconds > 0
        ? { durationSeconds: Math.round(durationSeconds) }
        : {}),
    },
  });

  const response = await fetchAIProviderJson(requestUrl, {
    method: 'POST',
    headers: requestHeaders,
    body: requestBody,
    timeoutMs: Math.max(
      AI_PROVIDER_FETCH_TIMEOUT_MS,
      Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
    ),
  });

  if (!response.ok) {
    const body = await response.text();
    let details = body;
    try {
      const parsed = JSON.parse(body);
      details =
        parsed &&
        parsed.error &&
        (parsed.error.message || parsed.error.code || parsed.error.status)
          ? String(
              parsed.error.message || parsed.error.code || parsed.error.status,
            )
          : body;
    } catch (_error) {}
    throw new Error(String(details || `HTTP ${response.status}`).trim());
  }

  const operation = await response.json();
  const operationName = String((operation && operation.name) || '').trim();
  if (!operationName) {
    throw new Error('Video provider returned no operation name');
  }

  let operationUrl = `${requestBaseUrl}/${operationName.replace(/^\/+/, '')}`;
  if (provider.apiKey) {
    operationUrl = appendApiKeyQuery(operationUrl, provider.apiKey);
  }

  let current = operation;
  while (!current.done) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, videoConfig.pollIntervalMs);
      unrefTimer(timer);
    });
    const pollResponse = await fetchAIProviderJson(operationUrl, {
      method: 'GET',
      headers: requestHeaders,
      timeoutMs: Math.max(
        AI_PROVIDER_FETCH_TIMEOUT_MS,
        Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
      ),
    });
    if (!pollResponse.ok) {
      throw new Error(`Video operation polling failed with HTTP ${pollResponse.status}`);
    }
    current = await pollResponse.json();
  }

  if (current.error) {
    throw new Error(
      String(
        current.error.message || current.error.code || current.error.status || 'Video generation failed',
      ).trim(),
    );
  }

  const videoUri = String(
    (((current || {}).response || {}).generateVideoResponse || {}).generatedSamples &&
      (((current || {}).response || {}).generateVideoResponse.generatedSamples[0] || {}).video &&
      ((((current || {}).response || {}).generateVideoResponse.generatedSamples[0] || {}).video.uri || '') ||
      '',
  ).trim();
  if (!videoUri) {
    throw new Error('Video provider returned no downloadable video URI');
  }

  const base64Data = await fetchRemoteAssetAsBase64(videoUri, {
    apiKey: provider.apiKey,
    headers: requestHeaders,
  });
  const mimeType = String(videoConfig.mimeType || 'video/mp4').trim();
  const fileName = sanitizeGeneratedImageFileName(
    requestedFileName || 'video',
    videoConfig.fileExtension || 'mp4',
  );
  const owner =
    task.queueMeta &&
    task.queueMeta.sheetDocumentId &&
    task.queueMeta.activeSheetId &&
    task.queueMeta.sourceCellId
      ? {
          ownerType: 'workbook-cell',
          ownerId: [
            String(task.queueMeta.sheetDocumentId || ''),
            String(task.queueMeta.activeSheetId || ''),
            String(task.queueMeta.sourceCellId || '').toUpperCase(),
          ].join(':'),
        }
      : null;
  const binaryArtifact = await createBinaryArtifact({
    base64Data,
    mimeType,
    fileName,
    owner,
  });
  const promptArtifact = await createTextArtifact({
    text: prompt,
    mimeType: 'text/plain; charset=utf-8',
    fileName: `${fileName}.prompt.txt`,
    owner,
  });
  const attachmentSource = buildAttachmentSourceValue({
    name: fileName,
    type: mimeType,
    content: prompt,
    contentArtifactId: String((promptArtifact && promptArtifact._id) || ''),
    binaryArtifactId: String((binaryArtifact && binaryArtifact._id) || ''),
    downloadUrl: buildArtifactPath(binaryArtifact && binaryArtifact._id),
    previewUrl: buildArtifactPath(binaryArtifact && binaryArtifact._id),
    generated: true,
  });

  return applyTaskResult(
    task,
    {
      cacheKey,
      cacheKind: 'ask',
    },
    attachmentSource,
  );
}

async function runAIAudioJob(job) {
  const task = {
    _id: String((job && job._id) || ''),
    createdAt: job && job.createdAt ? job.createdAt : null,
    key: String(
      job && job.dedupeKey
        ? job.dedupeKey
        : job && job._id
          ? job._id
          : 'ai-audio-job',
    ),
    payload: job && job.payload ? { ...job.payload } : {},
    queueMeta: normalizeQueueMeta(
      job && job.payload ? job.payload.queueMeta : null,
    ),
  };
  const prompt = String(task.payload.prompt || '').trim();
  const cacheKey = String(task.payload.cacheKey || '').trim();
  const requestedFileName = String(task.payload.fileName || '').trim();

  if (!prompt) {
    throw new Error('Audio text is required');
  }
  if (await shouldSkipQueuedResolvedTask(task.queueMeta)) {
    const currentValue = await getResolvedSourceCellValue(task.queueMeta);
    return String(currentValue || '');
  }

  const providerOverride = getAIProviderOverrideFromQueueMeta(task.queueMeta);
  const settingsContext = await getAISettingsContextFromQueueMeta(task.queueMeta);
  const provider = await getAIProviderForCapability(
    'audioGeneration',
    providerOverride,
    settingsContext,
  );
  const audioConfig = getProviderAudioGenerationConfig(provider);
  const ttsBaseUrl =
    audioConfig &&
    audioConfig.enabled === true &&
    audioConfig.apiStyle === 'local-tts'
      ? String(provider.baseUrl || '').trim().replace(/\/+$/, '')
      : getTTSBaseUrl();
  const response = await fetchAIProviderJson(`${ttsBaseUrl}/tts`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      text: prompt,
    }),
    timeoutMs: Math.max(
      AI_PROVIDER_FETCH_TIMEOUT_MS,
      Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
    ),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `TTS service error ${response.status}: ${String(body || '').slice(0, 200)}`,
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  const base64Data = Buffer.from(arrayBuffer).toString('base64');
  if (!base64Data) {
    throw new Error('TTS service returned no audio data');
  }

  const fileName = sanitizeGeneratedImageFileName(
    requestedFileName || 'audio',
    (audioConfig && audioConfig.fileExtension) || 'mp3',
  );
  const owner =
    task.queueMeta &&
    task.queueMeta.sheetDocumentId &&
    task.queueMeta.activeSheetId &&
    task.queueMeta.sourceCellId
      ? {
          ownerType: 'workbook-cell',
          ownerId: [
            String(task.queueMeta.sheetDocumentId || ''),
            String(task.queueMeta.activeSheetId || ''),
            String(task.queueMeta.sourceCellId || '').toUpperCase(),
          ].join(':'),
        }
      : null;
  const binaryArtifact = await createBinaryArtifact({
    base64Data,
    mimeType: (audioConfig && audioConfig.mimeType) || 'audio/mpeg',
    fileName,
    owner,
  });
  const promptArtifact = await createTextArtifact({
    text: prompt,
    mimeType: 'text/plain; charset=utf-8',
    fileName: `${fileName}.prompt.txt`,
    owner,
  });
  const attachmentSource = buildAttachmentSourceValue({
    name: fileName,
    type: (audioConfig && audioConfig.mimeType) || 'audio/mpeg',
    content: prompt,
    contentArtifactId: String((promptArtifact && promptArtifact._id) || ''),
    binaryArtifactId: String((binaryArtifact && binaryArtifact._id) || ''),
    downloadUrl: buildArtifactPath(binaryArtifact && binaryArtifact._id),
    previewUrl: buildArtifactPath(binaryArtifact && binaryArtifact._id),
    generated: true,
  });

  return applyTaskResult(
    task,
    {
      cacheKey,
      cacheValue: attachmentSource,
      cacheKind: 'attachment',
    },
    attachmentSource,
  );
}

export function registerAIQueueSheetRuntimeHooks(hooks) {
  const nextHooks = hooks || {};
  if (typeof nextHooks.loadSheetDocumentStorage === 'function') {
    loadSheetDocumentStorageHook = nextHooks.loadSheetDocumentStorage;
  }
  if (typeof nextHooks.loadChannelPayloads === 'function') {
    loadChannelPayloadsHook = nextHooks.loadChannelPayloads;
  }
  if (typeof nextHooks.applyQueuedSheetResult === 'function') {
    applyQueuedSheetResultHook = nextHooks.applyQueuedSheetResult;
  }
  if (typeof nextHooks.applyQueuedSheetFailure === 'function') {
    applyQueuedSheetFailureHook = nextHooks.applyQueuedSheetFailure;
  }
}

registerJobHandler('ai.request_chat', {
  description: 'Durable outbound AI provider chat/completion request',
  concurrency: () => getEffectiveAIChatConcurrencySync(),
  retryPolicy: {
    maxAttempts: () => getJobSettingsSync().aiChatMaxAttempts,
    retryDelayMs: () => getJobSettingsSync().aiChatRetryDelayMs,
  },
  timeoutMs: () => getJobSettingsSync().aiChatTimeoutMs,
  leaseTimeoutMs: () => getJobSettingsSync().aiChatLeaseTimeoutMs,
  heartbeatIntervalMs: () => getJobSettingsSync().aiChatHeartbeatIntervalMs,
  payloadSchema: {
    messages: [Object],
    queueMeta: Match.Maybe(Object),
  },
  payloadSchemaDescription: 'Object with messages array and optional queueMeta',
  idempotencyStrategy:
    'dedupeKey derived from queue identity or serialized message payload',
  run: runAIChatJob,
});

registerJobHandler('ai.fetch_url_markdown', {
  description: 'Durable fetch of remote URL content converted to markdown',
  concurrency: () => getEffectiveAIChatConcurrencySync(),
  retryPolicy: {
    maxAttempts: () => getJobSettingsSync().aiChatMaxAttempts,
    retryDelayMs: () => getJobSettingsSync().aiChatRetryDelayMs,
  },
  timeoutMs: () => Math.max(URL_FETCH_TIMEOUT_MS, getJobSettingsSync().aiChatTimeoutMs),
  leaseTimeoutMs: () => getJobSettingsSync().aiChatLeaseTimeoutMs,
  heartbeatIntervalMs: () => getJobSettingsSync().aiChatHeartbeatIntervalMs,
  payloadSchema: {
    url: String,
  },
  payloadSchemaDescription: 'Object with url string',
  idempotencyStrategy: 'dedupeKey is the normalized URL',
  run: async (job) => {
    const payload = job && job.payload ? job.payload : {};
    return fetchUrlAsMarkdown(String(payload.url || ''));
  },
});

registerJobHandler('ai.generate_image', {
  description: 'Durable outbound AI provider image generation request',
  concurrency: () => getEffectiveAIChatConcurrencySync(),
  retryPolicy: {
    maxAttempts: () => getJobSettingsSync().aiChatMaxAttempts,
    retryDelayMs: () => getJobSettingsSync().aiChatRetryDelayMs,
  },
  timeoutMs: () => getJobSettingsSync().aiChatTimeoutMs,
  leaseTimeoutMs: () => getJobSettingsSync().aiChatLeaseTimeoutMs,
  heartbeatIntervalMs: () => getJobSettingsSync().aiChatHeartbeatIntervalMs,
  payloadSchema: {
    prompt: String,
    cacheKey: String,
    fileName: String,
    queueMeta: Match.Maybe(Object),
  },
  payloadSchemaDescription:
    'Object with prompt, cacheKey, fileName, and optional queueMeta',
  idempotencyStrategy:
    'dedupeKey derived from queue identity or prompt/file payload',
  run: runAIImageJob,
});

registerJobHandler('ai.generate_video', {
  description: 'Durable outbound AI provider video generation request',
  concurrency: () => getEffectiveAIChatConcurrencySync(),
  retryPolicy: {
    maxAttempts: () => getJobSettingsSync().aiChatMaxAttempts,
    retryDelayMs: () => getJobSettingsSync().aiChatRetryDelayMs,
  },
  timeoutMs: () => Math.max(600_000, getJobSettingsSync().aiChatTimeoutMs),
  leaseTimeoutMs: () => Math.max(120_000, getJobSettingsSync().aiChatLeaseTimeoutMs),
  heartbeatIntervalMs: () => getJobSettingsSync().aiChatHeartbeatIntervalMs,
  payloadSchema: {
    prompt: String,
    cacheKey: String,
    fileName: String,
    queueMeta: Match.Maybe(Object),
    referenceImage: mediaReferenceImageMatch,
    durationSeconds: Match.Maybe(Number),
  },
  payloadSchemaDescription:
    'Object with prompt, cacheKey, fileName, and optional queueMeta',
  idempotencyStrategy:
    'dedupeKey derived from queue identity or prompt/file payload',
  run: runAIVideoJob,
});

registerJobHandler('ai.generate_audio', {
  description: 'Durable local TTS audio generation request',
  concurrency: () => getEffectiveAIChatConcurrencySync(),
  retryPolicy: {
    maxAttempts: () => getJobSettingsSync().aiChatMaxAttempts,
    retryDelayMs: () => getJobSettingsSync().aiChatRetryDelayMs,
  },
  timeoutMs: () => Math.max(180_000, getJobSettingsSync().aiChatTimeoutMs),
  leaseTimeoutMs: () => getJobSettingsSync().aiChatLeaseTimeoutMs,
  heartbeatIntervalMs: () => getJobSettingsSync().aiChatHeartbeatIntervalMs,
  payloadSchema: {
    prompt: String,
    cacheKey: String,
    fileName: String,
    queueMeta: Match.Maybe(Object),
  },
  payloadSchemaDescription:
    'Object with prompt, cacheKey, fileName, and optional queueMeta',
  idempotencyStrategy:
    'dedupeKey derived from queue identity or prompt/file payload',
  run: runAIAudioJob,
});

async function enqueueAIChatRequestJob(messages, queueMeta, options = {}) {
  const normalizedMeta = normalizeQueueMeta(queueMeta || null);
  const stalePolicy = String(
    options && options.stalePolicy ? options.stalePolicy : '',
  ).trim();
  const payload = {
    messages: Array.isArray(messages)
      ? messages.map((message) => ({
          role: String((message && message.role) || 'user'),
          content:
            message && Object.prototype.hasOwnProperty.call(message, 'content')
              ? message.content
              : '',
        }))
      : [],
    queueMeta: normalizedMeta,
  };
  const dedupeKey = createTaskKey('chat', payload, normalizedMeta);
  const formulaKind = String(normalizedMeta?.formulaKind || '');
  const canReuseActiveJob =
    normalizedMeta &&
    normalizedMeta.forceRefresh !== true &&
    formulaKind !== 'channel-batch';
  if (canReuseActiveJob) {
    const activeJob = await findLatestActiveJobForQueueMeta(normalizedMeta);
    if (
      activeJob &&
      activeJob._id &&
      String(activeJob.dedupeKey || '').trim() === dedupeKey &&
      String(activeJob.status || '').trim().toLowerCase() !== JOB_STATUS.RETRYING
    ) {
      log('method.ai.requestChat.reuse_active', {
        jobId: String(activeJob._id || ''),
        dedupeKey: String(activeJob.dedupeKey || ''),
        status: String(activeJob.status || ''),
        attempts: Number(activeJob.attempts) || 0,
        sourceCellId: String(normalizedMeta.sourceCellId || '').toUpperCase(),
      });
      return activeJob;
    }
  }
  const existingExact = await Jobs.findOneAsync({
    type: 'ai.request_chat',
    dedupeKey,
    status: {
      $in: [
        JOB_STATUS.QUEUED,
        JOB_STATUS.LEASED,
        JOB_STATUS.RUNNING,
      ],
    },
  });
  await cancelSupersededActiveJobs(normalizedMeta, dedupeKey);
  if (existingExact && existingExact._id) {
    return existingExact;
  }
  const job = await enqueueDurableJob({
    type: 'ai.request_chat',
    payload,
    dedupeKey,
    stalePolicy,
    maxAttempts: AI_QUEUE_MAX_RETRIES,
    retryDelayMs: AI_QUEUE_RETRY_DELAY_MS,
  });
  const providerTraceId = buildAITraceId(
    normalizedMeta,
    job && job._id ? job._id : '',
  );
  log('method.ai.requestChat.enqueued', {
    jobId: String(job && job._id ? job._id : ''),
    dedupeKey,
    formulaKind: String(normalizedMeta?.formulaKind || ''),
    sheetDocumentId: String(normalizedMeta?.sheetDocumentId || ''),
    activeSheetId: String(normalizedMeta?.activeSheetId || ''),
    sourceCellId: String(normalizedMeta?.sourceCellId || '').toUpperCase(),
  });
  if (providerTraceId) {
    debugLog('aiProviderTiming', '[ai-provider][server]', {
      traceId: providerTraceId,
      step: 'enqueue.done',
      elapsedMs: 0,
      formulaKind: String(normalizedMeta?.formulaKind || ''),
      triggeredBy: String(normalizedMeta?.triggeredBy || ''),
    });
    await recordAIProfileEvent({
      traceId: providerTraceId,
      source: 'aiProviderTiming',
      step: 'enqueue.done',
      sheetDocumentId: String(normalizedMeta?.sheetDocumentId || ''),
      activeSheetId: String(normalizedMeta?.activeSheetId || ''),
      sourceCellId: String(normalizedMeta?.sourceCellId || ''),
      formulaKind: String(normalizedMeta?.formulaKind || ''),
      triggeredBy: String(normalizedMeta?.triggeredBy || ''),
    });
  }
  return job;
}

function buildAcceptedEnqueueResponse(job) {
  return {
    accepted: true,
    jobId: String(job && job._id ? job._id : ''),
  };
}

function isJetStreamEnqueueFallbackError(error) {
  if (String(getJobsBackendKind() || '').trim().toLowerCase() !== 'jetstream') {
    return false;
  }
  const message = String(
    error && error.message ? error.message : error || '',
  ).toLowerCase();
  if (!message) return false;
  return (
    message.includes('connection refused') ||
    message.includes('econnrefused') ||
    message.includes('jetstream connect') ||
    message.includes('jetstream publish') ||
    message.includes('backend enqueue failed')
  );
}

function buildInlineAcceptedFallbackJob(messages, queueMeta) {
  const normalizedMeta = normalizeQueueMeta(queueMeta || null);
  const payload = {
    messages: Array.isArray(messages)
      ? messages.map((message) => ({
          role: String((message && message.role) || 'user'),
          content:
            message && Object.prototype.hasOwnProperty.call(message, 'content')
              ? message.content
              : '',
        }))
      : [],
    queueMeta: normalizedMeta,
  };
  const dedupeKey = createTaskKey('chat', payload, normalizedMeta);
  return {
    _id:
      'accepted-fallback-' +
      Date.now() +
      '-' +
      Math.random().toString(36).slice(2),
    createdAt: new Date(),
    dedupeKey,
    payload,
  };
}

function runAcceptedChatFallback(messages, queueMeta) {
  const fallbackJob = buildInlineAcceptedFallbackJob(messages, queueMeta);
  Promise.resolve()
    .then(() => runAIChatJob(fallbackJob))
    .catch((error) => {
      log('method.ai.requestChatAccepted.inline_fallback.error', {
        jobId: String(fallbackJob && fallbackJob._id ? fallbackJob._id : ''),
        sourceCellId: String(queueMeta && queueMeta.sourceCellId ? queueMeta.sourceCellId : '')
          .trim()
          .toUpperCase(),
        message: error && error.message ? error.message : String(error),
      });
    });
  return fallbackJob;
}

async function enqueueAIMediaRequestJob(
  jobType,
  taskType,
  prompt,
  cacheKey,
  fileName,
  queueMeta,
  referenceImage = null,
  durationSeconds = null,
  options = {},
) {
  const normalizedMeta = normalizeQueueMeta(queueMeta || null);
  const stalePolicy = String(
    options && options.stalePolicy ? options.stalePolicy : '',
  ).trim();
  const payload = {
    prompt: String(prompt || '').trim(),
    cacheKey: String(cacheKey || '').trim(),
    fileName: String(fileName || '').trim(),
    queueMeta: normalizedMeta,
    referenceImage:
      referenceImage &&
      typeof referenceImage === 'object' &&
      String(referenceImage.binaryArtifactId || '').trim()
        ? {
            binaryArtifactId: String(referenceImage.binaryArtifactId || '').trim(),
            name: String(referenceImage.name || '').trim(),
            type: String(referenceImage.type || '').trim(),
          }
        : null,
    durationSeconds:
      Number.isFinite(Number(durationSeconds)) && Number(durationSeconds) > 0
        ? Math.round(Number(durationSeconds))
        : null,
  };
  const dedupeKey = createTaskKey(taskType, payload, normalizedMeta);

  const existingExact = await Jobs.findOneAsync({
    type: jobType,
    dedupeKey,
    status: {
      $in: [
        JOB_STATUS.QUEUED,
        JOB_STATUS.LEASED,
        JOB_STATUS.RUNNING,
        JOB_STATUS.RETRYING,
      ],
    },
  });
  if (existingExact && existingExact._id) {
    return existingExact;
  }

  return enqueueDurableJob({
    type: jobType,
    payload,
    dedupeKey,
    stalePolicy,
    maxAttempts: AI_QUEUE_MAX_RETRIES,
    retryDelayMs: AI_QUEUE_RETRY_DELAY_MS,
  });
}

export async function enqueueAIChatRequestAccepted(messages, queueMeta) {
  let job = null;
  try {
    job = await enqueueAIChatRequestJob(messages, queueMeta, {
      stalePolicy: 'cell-latest',
    });
  } catch (error) {
    if (!isJetStreamEnqueueFallbackError(error)) {
      throw error;
    }
    log('method.ai.requestChatAccepted.inline_fallback', {
      sourceCellId: String(queueMeta && queueMeta.sourceCellId ? queueMeta.sourceCellId : '')
        .trim()
        .toUpperCase(),
      message: error && error.message ? error.message : String(error),
    });
    job = runAcceptedChatFallback(messages, queueMeta);
  }
  return buildAcceptedEnqueueResponse(job);
}

export async function enqueueAIChatRequest(messages, queueMeta, options = {}) {
  const job = await enqueueAIChatRequestJob(messages, queueMeta);
  const waitOptions = {
    timeoutMs:
      Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 180_000,
  };
  return waitForJobResult(job && job._id, waitOptions);
}

export async function enqueueAIImageRequestAccepted(
  prompt,
  cacheKey,
  fileName,
  queueMeta,
) {
  const job = await enqueueAIMediaRequestJob(
    'ai.generate_image',
    'image',
    prompt,
    cacheKey,
    fileName,
    queueMeta,
    null,
    null,
    { stalePolicy: 'cell-latest' },
  );
  return buildAcceptedEnqueueResponse(job);
}

export async function enqueueAIImageRequest(
  prompt,
  cacheKey,
  fileName,
  queueMeta,
  options = {},
) {
  if (getJobsBackendKind() === 'sqlite') {
    const inlineTask = {
      _id: `inline-image:${Date.now()}`,
      createdAt: new Date(),
      dedupeKey: cacheKey || '',
      payload: {
        prompt,
        cacheKey,
        fileName,
        queueMeta,
      },
    };
    try {
      return await runAIImageJob(inlineTask);
    } catch (error) {
      const failureSource = buildFailedGeneratedImageAttachmentSource(
        fileName,
        error && error.message ? error.message : String(error),
      );
      const normalizedMeta = normalizeQueueMeta(queueMeta || null);
      if (
        normalizedMeta &&
        normalizedMeta.sheetDocumentId &&
        typeof applyQueuedSheetResultHook === 'function'
      ) {
        try {
          await applyQueuedSheetResultHook(
            {
              ...normalizedMeta,
              dedupeKey: String(cacheKey || '').trim(),
            },
            {
              content: failureSource,
              cacheKey: String(cacheKey || '').trim(),
              cacheKind: 'ask',
            },
          );
        } catch (hookError) {
          log('method.ai.generateImage.inline_failure_apply.error', {
            message:
              hookError && hookError.message
                ? hookError.message
                : String(hookError),
            sourceCellId: String(normalizedMeta.sourceCellId || '').trim().toUpperCase(),
          });
        }
      }
      return failureSource;
    }
  }
  const job = await enqueueAIMediaRequestJob(
    'ai.generate_image',
    'image',
    prompt,
    cacheKey,
    fileName,
    queueMeta,
    null,
    null,
  );
  const waitOptions = {
    timeoutMs:
      Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 180_000,
  };
  return waitForJobResult(job && job._id, waitOptions);
}

export async function enqueueAIVideoRequestAccepted(
  prompt,
  cacheKey,
  fileName,
  queueMeta,
  referenceImage = null,
  durationSeconds = null,
) {
  const job = await enqueueAIMediaRequestJob(
    'ai.generate_video',
    'video',
    prompt,
    cacheKey,
    fileName,
    queueMeta,
    referenceImage,
    durationSeconds,
    { stalePolicy: 'cell-latest' },
  );
  return buildAcceptedEnqueueResponse(job);
}

export async function enqueueAIVideoRequest(
  prompt,
  cacheKey,
  fileName,
  queueMeta,
  referenceImage = null,
  durationSeconds = null,
  options = {},
) {
  const job = await enqueueAIMediaRequestJob(
    'ai.generate_video',
    'video',
    prompt,
    cacheKey,
    fileName,
    queueMeta,
    referenceImage,
    durationSeconds,
  );
  const waitOptions = {
    timeoutMs:
      Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 600_000,
  };
  return waitForJobResult(job && job._id, waitOptions);
}

export async function enqueueAIAudioRequestAccepted(
  prompt,
  cacheKey,
  fileName,
  queueMeta,
) {
  const job = await enqueueAIMediaRequestJob(
    'ai.generate_audio',
    'audio',
    prompt,
    cacheKey,
    fileName,
    queueMeta,
    { stalePolicy: 'cell-latest' },
  );
  return buildAcceptedEnqueueResponse(job);
}

export async function enqueueAIAudioRequest(
  prompt,
  cacheKey,
  fileName,
  queueMeta,
  options = {},
) {
  const job = await enqueueAIMediaRequestJob(
    'ai.generate_audio',
    'audio',
    prompt,
    cacheKey,
    fileName,
    queueMeta,
  );
  const waitOptions = {
    timeoutMs:
      Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 180_000,
  };
  return waitForJobResult(job && job._id, waitOptions);
}

export async function notifyQueuedSheetDependenciesChanged(
  sheetDocumentId,
  changes,
) {
  const normalizedSheetId = String(sheetDocumentId || '');
  const normalizedChanges = Array.isArray(changes) ? changes : [];
  if (!normalizedSheetId || !normalizedChanges.length) return;

  for (let i = 0; i < aiQueuedTasks.length; i += 1) {
    const task = aiQueuedTasks[i];
    if (!task || task.state !== 'queued' || !task.queueMeta) continue;
    if (String(task.queueMeta.sheetDocumentId || '') !== normalizedSheetId)
      continue;
    if (!shouldRefreshTaskForChanges(task, normalizedChanges)) continue;
    await refreshTaskFromSheetState(task, 'dependency-change');
  }
}

registerMethods({
  'ai.setSourceEditLock'(
    sheetDocumentId,
    activeSheetId,
    sourceCellId,
    locked,
    ownerId,
    sequence,
  ) {
    let normalizedOwnerId = ownerId;
    let normalizedSequence = sequence;
    if (
      typeof normalizedOwnerId === 'number' &&
      typeof normalizedSequence === 'undefined'
    ) {
      normalizedSequence = normalizedOwnerId;
      normalizedOwnerId = undefined;
    }

    check(sheetDocumentId, String);
    check(activeSheetId, String);
    check(sourceCellId, String);
    check(locked, Boolean);
    check(normalizedOwnerId, editLockOwnerMatch);
    check(normalizedSequence, editLockSeqMatch);

    const key = createSourceLockKey({
      sheetDocumentId,
      activeSheetId,
      sourceCellId,
    });
    if (!key) return false;

    const owner = String(normalizedOwnerId || '');
    const seq = Number.isFinite(normalizedSequence) ? normalizedSequence : 0;
    const current = aiLockStateByKey.get(key);
    if (current && current.owner === owner && seq < current.sequence) {
      return false;
    }

    if (locked) {
      aiLockStateByKey.set(key, { owner, sequence: seq, locked: true });
      aiLockedSources.add(key);
      log('source.locked', { key });
    } else {
      aiLockStateByKey.set(key, { owner, sequence: seq, locked: false });
      aiLockedSources.delete(key);
      log('source.unlocked', { key });
      scheduleQueueDrain();
    }
    return true;
  },

  async 'ai.getModel'() {
    log('method.ai.getModel', {});
    return fetchModelFromServer();
  },

  async 'ai.requestChat'(messages, queueMeta) {
    check(messages, [
      {
        role: String,
        content: Match.OneOf(String, [Match.Any]),
      },
    ]);
    check(queueMeta, queueMetaMatch);

    return enqueueAIChatRequest(messages, queueMeta, { timeoutMs: 180_000 });
  },

  async 'ai.requestChatAccepted'(messages, queueMeta) {
    check(messages, [
      {
        role: String,
        content: Match.OneOf(String, [Match.Any]),
      },
    ]);
    check(queueMeta, queueMetaMatch);

    return enqueueAIChatRequestAccepted(messages, queueMeta);
  },

  async 'ai.generateImageAttachment'(prompt, options) {
    check(prompt, String);
    check(options, {
      cacheKey: String,
      fileName: String,
      queueMeta: queueMetaMatch,
    });

    return enqueueAIImageRequest(
      String(prompt || '').trim(),
      String(options && options.cacheKey ? options.cacheKey : ''),
      String(options && options.fileName ? options.fileName : ''),
      options && options.queueMeta ? options.queueMeta : null,
      { timeoutMs: 180_000 },
    );
  },

  async 'ai.generateImageAttachmentAccepted'(prompt, options) {
    check(prompt, String);
    check(options, {
      cacheKey: String,
      fileName: String,
      queueMeta: queueMetaMatch,
    });

    return enqueueAIImageRequestAccepted(
      String(prompt || '').trim(),
      String(options && options.cacheKey ? options.cacheKey : ''),
      String(options && options.fileName ? options.fileName : ''),
      options && options.queueMeta ? options.queueMeta : null,
    );
  },

  async 'ai.generateVideoAttachment'(prompt, options) {
    check(prompt, String);
    check(options, {
      cacheKey: String,
      fileName: String,
      queueMeta: queueMetaMatch,
      referenceImage: mediaReferenceImageMatch,
      durationSeconds: Match.Maybe(Number),
    });

    return enqueueAIVideoRequest(
      String(prompt || '').trim(),
      String(options && options.cacheKey ? options.cacheKey : ''),
      String(options && options.fileName ? options.fileName : ''),
      options && options.queueMeta ? options.queueMeta : null,
      options && options.referenceImage ? options.referenceImage : null,
      options && typeof options.durationSeconds !== 'undefined'
        ? options.durationSeconds
        : null,
      { timeoutMs: 600_000 },
    );
  },

  async 'ai.generateVideoAttachmentAccepted'(prompt, options) {
    check(prompt, String);
    check(options, {
      cacheKey: String,
      fileName: String,
      queueMeta: queueMetaMatch,
      referenceImage: mediaReferenceImageMatch,
      durationSeconds: Match.Maybe(Number),
    });

    return enqueueAIVideoRequestAccepted(
      String(prompt || '').trim(),
      String(options && options.cacheKey ? options.cacheKey : ''),
      String(options && options.fileName ? options.fileName : ''),
      options && options.queueMeta ? options.queueMeta : null,
      options && options.referenceImage ? options.referenceImage : null,
      options && typeof options.durationSeconds !== 'undefined'
        ? options.durationSeconds
        : null,
    );
  },

  async 'ai.generateAudioAttachment'(prompt, options) {
    check(prompt, String);
    check(options, {
      cacheKey: String,
      fileName: String,
      queueMeta: queueMetaMatch,
    });

    return enqueueAIAudioRequest(
      String(prompt || '').trim(),
      String(options && options.cacheKey ? options.cacheKey : ''),
      String(options && options.fileName ? options.fileName : ''),
      options && options.queueMeta ? options.queueMeta : null,
      { timeoutMs: 180_000 },
    );
  },

  async 'ai.generateAudioAttachmentAccepted'(prompt, options) {
    check(prompt, String);
    check(options, {
      cacheKey: String,
      fileName: String,
      queueMeta: queueMetaMatch,
    });

    return enqueueAIAudioRequestAccepted(
      String(prompt || '').trim(),
      String(options && options.cacheKey ? options.cacheKey : ''),
      String(options && options.fileName ? options.fileName : ''),
      options && options.queueMeta ? options.queueMeta : null,
    );
  },

  async 'ai.fetchUrlMarkdown'(url) {
    check(url, String);

    log('method.ai.fetchUrlMarkdown.start', { url });
    return enqueueDurableJobAndWait(
      {
        type: 'ai.fetch_url_markdown',
        payload: {
          url: String(url || '').trim(),
        },
        dedupeKey: `ai.fetch_url_markdown:${String(url || '').trim()}`,
        maxAttempts: Math.max(1, AI_QUEUE_MAX_RETRIES),
        retryDelayMs: AI_QUEUE_RETRY_DELAY_MS,
      },
      {
        timeoutMs: Math.max(URL_FETCH_TIMEOUT_MS, 180_000),
      },
    );
  },

  async 'ai.fetchProviderModels'(providerType, baseUrl, apiKey) {
    check(providerType, String);
    check(baseUrl, String);
    check(apiKey, Match.Maybe(String));

    const normalizedType = String(providerType || '').trim().toLowerCase();

    log('method.ai.fetchProviderModels.start', {
      provider: normalizedType,
      url: String(baseUrl || '').trim(),
    });
    const catalog = await fetchProviderModelCatalog(providerType, baseUrl, apiKey);
    const models = (Array.isArray(catalog.models) ? catalog.models : []).map((item) => ({
      id: String(item.id || '').trim(),
      name: String(item.name || item.id || '').trim(),
      owned_by: String(item.ownedBy || '').trim(),
    }));

    log('method.ai.fetchProviderModels.success', {
      provider: normalizedType,
      count: models.length,
      preview: models.slice(0, 5).map((m) => m.id),
    });

    return models;
  },

  async 'ai.testProviderConnection'(providerType, baseUrl, apiKey, model) {
    check(providerType, String);
    check(baseUrl, String);
    check(apiKey, Match.Maybe(String));
    check(model, Match.Maybe(String));

    let effectiveUrl = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!effectiveUrl) {
      throw new AppError('invalid-url', 'Base URL is required');
    }

    const alias = String(
      process.env.METACELLS_CONTAINER_HOST_ALIAS || '',
    ).trim();
    if (alias) {
      try {
        const parsed = new URL(effectiveUrl);
        const host = String(parsed.hostname || '').trim().toLowerCase();
        if (
          host === 'localhost' ||
          host === '127.0.0.1' ||
          host === '[::1]'
        ) {
          parsed.hostname = alias;
          effectiveUrl = parsed.toString().replace(/\/$/, '');
        }
      } catch (_error) {}
    }

    const normalizedType = String(providerType || '').trim().toLowerCase();
    const normalizedModel = String(model || '').trim();
    const headers = { 'Content-Type': 'application/json' };
    if (
      (
        normalizedType === 'openai' ||
        normalizedType === 'deepseek' ||
        normalizedType === 'bedrock' ||
        normalizedType === 'vertex' ||
        normalizedType === 'corporate'
      ) &&
      apiKey
    ) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    if (normalizedType === 'gemini' && apiKey) {
      headers['X-goog-api-key'] = apiKey;
    }

    if (
      (normalizedType === 'openai' ||
        normalizedType === 'deepseek' ||
        normalizedType === 'bedrock' ||
        normalizedType === 'vertex' ||
        normalizedType === 'corporate' ||
        normalizedType === 'gemini' ||
        normalizedType === 'lm_studio') &&
      !normalizedModel
    ) {
      throw new AppError('invalid-model', 'Model is required');
    }

    if (normalizedType === 'image_generator') {
      const testUrl = `${effectiveUrl}/health`;
      log('method.ai.testProviderConnection.start', {
        provider: normalizedType,
        url: testUrl,
        model: normalizedModel,
      });
      const response = await fetch(testUrl, {
        method: 'GET',
      });
      if (!response.ok) {
        const body = await response.text();
        log('method.ai.testProviderConnection.error', {
          provider: normalizedType,
          status: response.status,
          body: body.slice(0, 500),
        });
        throw new AppError(
          'provider-test-error',
          `HTTP ${response.status}: ${body.slice(0, 200)}`,
        );
      }
      log('method.ai.testProviderConnection.success', {
        provider: normalizedType,
        url: testUrl,
        model: normalizedModel,
      });
      return { ok: true };
    }

    let testUrl =
      normalizedType === 'gemini'
        ? `${effectiveUrl}/models/${encodeURIComponent(normalizedModel)}:generateContent`
        : `${effectiveUrl}/chat/completions`;
    if (normalizedType === 'gemini' && apiKey) {
      testUrl = appendApiKeyQuery(testUrl, apiKey);
    }
    const body = JSON.stringify(
      normalizedType === 'gemini'
        ? {
            contents: [
              {
                role: 'user',
                parts: [{ text: 'Reply with OK.' }],
              },
            ],
          }
        : {
            model: normalizedModel,
            messages: [{ role: 'user', content: 'Reply with OK.' }],
            max_tokens: 8,
          },
    );
    log('method.ai.testProviderConnection.start', {
      provider: normalizedType,
      url: testUrl,
      model: normalizedModel,
    });

    const response = await fetch(testUrl, {
      method: 'POST',
      headers,
      body,
    });

    if (!response.ok) {
      const body = await response.text();
      log('method.ai.testProviderConnection.error', {
        provider: normalizedType,
        status: response.status,
        body: body.slice(0, 500),
      });
      throw new AppError(
        'provider-test-error',
        `HTTP ${response.status}: ${body.slice(0, 200)}`,
      );
    }

    log('method.ai.testProviderConnection.success', {
      provider: normalizedType,
      url: testUrl,
      model: normalizedModel,
    });
    return { ok: true };
  },
});
