import { randomUUID } from 'node:crypto';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import { defineModel } from '../../../lib/orm.js';
import { FormulaEngine } from '../../engine/formula-engine.js';
import {
  isAttachmentSourceValue,
  resolveImageAttachmentSourceToken,
} from '../../engine/attachment-source.js';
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
} from '../../engine/server-workbook-storage-adapter.js';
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
  hydrateJobPayloadValue,
  registerJobHandler,
  requeueDurableJob,
  waitForJobResult,
} from '../jobs/index.js';
import {
  assertBalanceAllowsAICall,
  recordAIUsageAndDebit,
} from '../billing/index.js';
import { recordAIProfileEvent } from './profile-events.js';
import { recordRecomputeTrace } from '../recompute-traces/index.js';
import { publishWorkbookEvent } from '../sheets/events/events-bus.js';
import {
  ARTIFACT_LIFECYCLES,
  AI_PROVIDER_JOB_STATUSES,
  AI_PROVIDER_TYPES,
  AI_PROVIDER_WEBHOOK_STATUSES,
  AI_QUEUE_TASK_STATES,
  AI_MESSAGE_PART_TYPES,
  CELL_STATUSES,
  CONTENT_KINDS,
  FORMULA_RESULT_KINDS,
  WORKBOOK_OBJECT_KINDS,
  getAttachmentLifecycle,
  isRuntimePendingPlaceholder,
  normalizeCellStatusCode,
} from '../../lib/cell-state.js';
import { decodeWorkbookDocument } from '../sheets/workbook-codec.js';
import { collectAffectedCellKeysFromSignals } from '../sheets/server/compute.js';
import {
  buildWorkbookCellPatchRecordFromCell,
  getWorkbookCellRecord,
} from '../sheets/cell-record-helpers.js';
import { setWorkbookCellRecord } from '../sheets/cell-snapshot-facade.js';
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
import { createImageAttachmentThumbnails } from '../files/image-thumbnail-pipeline.js';
import {
  buildBrainstormTranscriptMarkdown,
  runBrainstormSession,
} from './brainstorm-orchestrator.js';
import { normalizeBrainstormSessionJob } from './brainstorm-session-view.js';
import { getPersonProfileSystemPrompt } from './person-profile.js';
import {
  buildBedrockInvokeRequest,
  extractNovaResponseText,
  getBedrockModelId,
  isNativeBedrockProvider,
} from './bedrock-runtime.js';

const URL_MARKDOWN_MAX_CHARS = 50000;
const URL_FETCH_TIMEOUT_MS = 60_000;
const AI_PROVIDER_FETCH_TIMEOUT_MS = 120_000;
const AI_QUEUE_CONCURRENCY = 5;
const AI_VIDEO_QUEUE_CONCURRENCY = 1;
const AI_QUEUE_MAX_RETRIES = 3;
const AI_QUEUE_RETRY_DELAY_MS = 750;
const AI_CHAT_FAILED_DEDUPE_COOLDOWN_MS = 60_000;
const LTX_VIDEO_DATA_URI_MAX_ENCODED_BYTES = 7 * 1024 * 1024;
const LOCAL_IMAGE_PROVIDER_WEBHOOK_ROUTE_PREFIX = '/api/providers/image-generator/webhook';
const METACELLS_MEDIA_SERVER_WEBHOOK_ROUTE_PREFIX = '/api/providers/metacells-media-server/webhook';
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
const VIDEO_REFERENCE_IMAGE_CACHE_MARKER = '\nreference-image:';
const IMAGE_REFERENCE_IMAGE_CACHE_MARKER = '\nreference-image:';
const VIDEO_REFERENCE_IMAGE_MENTION_PATTERN =
  /^@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+[0-9]+)$|^@([A-Za-z_][A-Za-z0-9_]*)$/i;

let cachedModel = null;
const aiChatEnqueueQueues = new Map();
let aiQueueActiveCount = 0;
var loadSheetDocumentStorageHook = null;
var loadSheetDocumentOwnerUserIdHook = null;
var loadChannelPayloadsHook = null;
var applyQueuedSheetResultHook = null;
var applyQueuedSheetFailureHook = null;
var loadInstalledVirtualFormulaDefinitionsForAI =
  loadInstalledVirtualFormulaDefinitions;
const aiQueuedTasks = [];
const aiPendingTaskByKey = new Map();
const aiLockedSources = new Set();
const aiLockStateByKey = new Map();
const AIProviderWebhookDeliveries = defineModel('ai_provider_webhook_deliveries', {
  store: 'runtime',
});

function getAIQueueConcurrency() {
  return Math.max(
    1,
    Number(getJobSettingsSync().aiChatConcurrency) || AI_QUEUE_CONCURRENCY,
  );
}

function getAIQueueMaxRetries() {
  return Math.max(
    1,
    Number(getJobSettingsSync().aiChatMaxAttempts) || AI_QUEUE_MAX_RETRIES,
  );
}

function getAIQueueRetryDelayMs() {
  return Math.max(
    250,
    Number(getJobSettingsSync().aiChatRetryDelayMs) || AI_QUEUE_RETRY_DELAY_MS,
  );
}

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

function log(event, payload) {
  debugLog('ai', `[ai] ${event}`, payload);
}

function isOpenAICompatibleProviderType(providerType) {
  return [
    AI_PROVIDER_TYPES.DEEPSEEK,
    AI_PROVIDER_TYPES.OPENAI,
    AI_PROVIDER_TYPES.GROK,
    AI_PROVIDER_TYPES.NVIDIA,
    AI_PROVIDER_TYPES.BEDROCK,
    AI_PROVIDER_TYPES.VERTEX,
    AI_PROVIDER_TYPES.CORPORATE,
  ].includes(String(providerType || '').trim().toLowerCase());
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
  const text = String(resultText || '');
  console.log(
    JSON.stringify({
      scope: 'ai',
      event: 'result',
      sheetDocumentId: String(task?.queueMeta?.sheetDocumentId || ''),
      activeSheetId: String(task?.queueMeta?.activeSheetId || ''),
      sourceCellId: String(task?.queueMeta?.sourceCellId || '').toUpperCase(),
      formulaKind: String(task?.queueMeta?.formulaKind || ''),
      textLength: text.length,
      textHash: createStablePayloadHash(text),
      attachmentResult: isAttachmentSourceValue(text),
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

async function loadWorkbookForQueueMeta(queueMeta, options = {}) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  if (!meta) return null;
  const preferLive =
    options && options.preferLive === true && meta.sheetDocumentId;
  if (preferLive && typeof loadSheetDocumentStorageHook === 'function') {
    const liveWorkbook = await loadSheetDocumentStorageHook(meta.sheetDocumentId);
    if (liveWorkbook) return liveWorkbook;
  }
  if (meta.workbookSnapshot && typeof meta.workbookSnapshot === 'object') {
    return decodeWorkbookDocument(meta.workbookSnapshot);
  }
  if (!meta.sheetDocumentId || typeof loadSheetDocumentStorageHook !== 'function') {
    return null;
  }
  return loadSheetDocumentStorageHook(meta.sheetDocumentId);
}

function buildQueuedWorkbookFromPortableSnapshot(snapshotValue) {
  const snapshot = snapshotValue && typeof snapshotValue === 'object' ? snapshotValue : {};
  const tabs = Array.isArray(snapshot.tabs)
    ? snapshot.tabs.map((tab, index) => ({
        id: String(tab && tab.id ? tab.id : `sheet-${index + 1}`).trim(),
        name: String(tab && tab.name ? tab.name : `Sheet ${index + 1}`).trim(),
        type: String(tab && tab.type ? tab.type : 'sheet').trim(),
      }))
    : [];
  const workbook = {
    ...createEmptyWorkbook(),
    activeTabId: tabs[0] && tabs[0].id ? tabs[0].id : 'sheet-1',
    tabs: tabs.length ? tabs : [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    sheets: {},
    namedCells:
      snapshot.namedRefs && typeof snapshot.namedRefs === 'object'
        ? { ...snapshot.namedRefs }
        : {},
  };
  const ensureSheet = (sheetId) => {
    const normalizedSheetId = String(sheetId || '').trim() || 'sheet-1';
    if (!workbook.sheets[normalizedSheetId]) {
      workbook.sheets[normalizedSheetId] = {
        cells: {},
        columnWidths: {},
        rowHeights: {},
        reportContent: '',
      };
    }
    if (!workbook.tabs.some((tab) => tab && tab.id === normalizedSheetId)) {
      workbook.tabs.push({
        id: normalizedSheetId,
        name: normalizedSheetId,
        type: 'sheet',
      });
    }
    return workbook.sheets[normalizedSheetId];
  };

  (Array.isArray(snapshot.cells) ? snapshot.cells : []).forEach((entry) => {
    const snapshotCell = entry && typeof entry === 'object' ? entry : {};
    const sheetId = String(snapshotCell.sheetId || '').trim();
    const cellId = String(snapshotCell.cellId || '').trim().toUpperCase();
    if (!sheetId || !cellId) return;
    const versionInfo =
      snapshotCell.versionInfo && typeof snapshotCell.versionInfo === 'object'
        ? snapshotCell.versionInfo
        : {};
    ensureSheet(sheetId);
    setWorkbookCellRecord(workbook, sheetId, cellId, {
      source: String(snapshotCell.source || ''),
      value: '',
      displayValue: String(snapshotCell.displayPreview || ''),
      state: '',
      meta:
        snapshotCell.meta && typeof snapshotCell.meta === 'object'
          ? { ...snapshotCell.meta }
          : null,
      format: String(snapshotCell.format || 'text').trim() || 'text',
      sourceVersion: Number(versionInfo.sourceVersion) || 1,
      version: Number(versionInfo.sourceVersion) || 1,
      computedVersion: 0,
      dependencyVersion: Number(versionInfo.dependencyVersion) || 0,
      dependencySignature: String(versionInfo.dependencySignature || ''),
    });
  });

  return workbook;
}

async function collectChangedCellIdsForQueueMeta(queueMeta, workbookOverride = null) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  if (!meta || !meta.sheetDocumentId || !meta.activeSheetId || !meta.sourceCellId) {
    return [];
  }
  try {
    const workbook =
      workbookOverride && typeof workbookOverride === 'object'
        ? workbookOverride
        : await loadWorkbookForQueueMeta(meta);
    if (!workbook) return [];
    const affected = collectAffectedCellKeysFromSignals(workbook, [
      {
        kind: WORKBOOK_OBJECT_KINDS.CELL,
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
  if (providerType === AI_PROVIDER_TYPES.DEEPSEEK) {
    return modelName.includes('vl') || modelName.includes('vision');
  }
  if (providerType === AI_PROVIDER_TYPES.OPENAI) {
    return modelName.includes('gpt-4o') || modelName.includes('gpt-4.1');
  }
  if (
    providerType === AI_PROVIDER_TYPES.VERTEX ||
    providerType === AI_PROVIDER_TYPES.BEDROCK ||
    providerType === AI_PROVIDER_TYPES.CORPORATE
  ) {
    return (
      modelName.includes('vision') ||
      modelName.includes('image') ||
      modelName.includes('gemini') ||
      modelName.includes('claude')
    );
  }
  if (providerType === AI_PROVIDER_TYPES.GEMINI) {
    return modelName.includes('gemini');
  }
  if (providerType === AI_PROVIDER_TYPES.LM_STUDIO) {
    return (
      modelName.includes('vision') ||
      modelName.includes('vl') ||
      modelName.includes('vlm') ||
      modelName.includes('llava') ||
      /glm.*\d+v/.test(modelName)
    );
  }
  return false;
}

export async function describeImageWithAI(input, providerOverride, settingsContext = null) {
  const source = input && typeof input === 'object' ? input : {};
  const mimeType = String(source.mimeType || '').trim() || 'image/png';
  const buffer = Buffer.isBuffer(source.buffer)
    ? source.buffer
    : Buffer.from(source.buffer || []);
  const provider = await getAIProviderForCapability(
    'image2text',
    providerOverride,
    settingsContext,
  );
  const model = String(provider?.model || '').trim();
  if (!provider || !model || !providerSupportsImageInput(provider, model)) {
    return {
      ok: false,
      reason: 'select_visual_model',
      message: 'Choose a visual model to describe this image.',
    };
  }
  if (providerRequiresApiKey(provider)) {
    return {
      ok: false,
      reason: 'provider_not_configured',
      message: getProviderMissingApiKeyMessage(provider, 'image description'),
    };
  }

  const requestBaseUrl =
    provider.type === AI_PROVIDER_TYPES.LM_STUDIO
      ? provider.baseUrl
      : String(provider.baseUrl || '');
  let requestUrl =
    provider.type === AI_PROVIDER_TYPES.GEMINI
      ? `${requestBaseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:generateContent`
      : `${requestBaseUrl.replace(/\/+$/, '')}/chat/completions`;
  if (provider.type === AI_PROVIDER_TYPES.GEMINI && provider.apiKey) {
    requestUrl = appendApiKeyQuery(requestUrl, provider.apiKey);
  }

  const requestHeaders = { 'Content-Type': 'application/json' };
  if (isOpenAICompatibleProviderType(provider.type) && provider.apiKey) {
    requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
  }
  if (provider.type === AI_PROVIDER_TYPES.GEMINI && provider.apiKey) {
    requestHeaders['X-goog-api-key'] = provider.apiKey;
  }

  const prompt =
    'Describe this image in concise plain text for spreadsheet context. Mention the main scene, objects, and any clearly readable text.';
  const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
  const requestBody = JSON.stringify(
    provider.type === AI_PROVIDER_TYPES.GEMINI
      ? buildGeminiRequestPayload([
          {
            role: 'user',
            content: [
              { type: AI_MESSAGE_PART_TYPES.TEXT, text: prompt },
              { type: AI_MESSAGE_PART_TYPES.IMAGE_URL, image_url: { url: dataUrl } },
            ],
          },
        ])
      : {
          model,
          messages: [
            {
              role: 'user',
              content: [
                { type: AI_MESSAGE_PART_TYPES.TEXT, text: prompt },
                { type: AI_MESSAGE_PART_TYPES.IMAGE_URL, image_url: { url: dataUrl } },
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
    provider.type === AI_PROVIDER_TYPES.GEMINI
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
    supportsReferenceImage: imageGeneration.supportsReferenceImage === true,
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
  const apiStyle = String(videoGeneration.apiStyle || '').trim().toLowerCase();
  return {
    enabled: true,
    apiStyle,
    model: String(
      apiStyle === 'ltx-video' && provider?.model
        ? provider.model
        : videoGeneration.model || '',
    ).trim(),
    mimeType: String(videoGeneration.mimeType || 'video/mp4').trim(),
    fileExtension: String(videoGeneration.fileExtension || 'mp4').trim(),
    pollIntervalMs: Math.max(1000, Number(videoGeneration.pollIntervalMs) || 10000),
    aspectRatio: String(videoGeneration.aspectRatio || '16:9').trim(),
    width: Math.max(64, Number(videoGeneration.width) || 768),
    height: Math.max(64, Number(videoGeneration.height) || 512),
    fps: Math.max(1, Number(videoGeneration.fps) || 24),
    numFrames: Math.max(1, Number(videoGeneration.numFrames) || 121),
    numInferenceSteps: Math.max(1, Number(videoGeneration.numInferenceSteps) || 30),
    guidanceScale: Number.isFinite(Number(videoGeneration.guidanceScale))
      ? Number(videoGeneration.guidanceScale)
      : 3.0,
    imageStrength: Number.isFinite(Number(videoGeneration.imageStrength))
      ? Number(videoGeneration.imageStrength)
      : 1.0,
    duration: Math.max(1, Number(videoGeneration.duration) || 8),
    resolution: String(videoGeneration.resolution || '').trim(),
    generateAudio: videoGeneration.generateAudio !== false,
    cameraMotion: String(videoGeneration.cameraMotion || '').trim(),
    inferVideoParamsFromPrompt:
      videoGeneration.apiStyle === 'metacells-media-server-video' ||
      videoGeneration.apiStyle === 'gemini-veo' ||
      provider?.inferVideoParamsFromPrompt === true ||
      videoGeneration.inferVideoParamsFromPrompt === true,
  };
}

function extractGeminiVeoVideoUri(operation) {
  const response = operation && typeof operation === 'object' ? operation.response : null;
  const generateVideoResponse =
    response && typeof response === 'object' ? response.generateVideoResponse : null;
  const generatedSamples = Array.isArray(generateVideoResponse?.generatedSamples)
    ? generateVideoResponse.generatedSamples
    : [];
  const sampleUri = String(generatedSamples[0]?.video?.uri || '').trim();
  if (sampleUri) return sampleUri;

  const generatedVideos = Array.isArray(response?.generatedVideos)
    ? response.generatedVideos
    : Array.isArray(response?.generated_videos)
      ? response.generated_videos
      : [];
  return String(generatedVideos[0]?.video?.uri || generatedVideos[0]?.video?.fileUri || '').trim();
}

const GEMINI_VEO_DURATION_SECONDS = [4, 6, 8];

export function normalizeGeminiVeoDurationSeconds(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  const rounded = Math.round(numeric);
  return GEMINI_VEO_DURATION_SECONDS.reduce((best, candidate) => (
    Math.abs(candidate - rounded) < Math.abs(best - rounded) ? candidate : best
  ), GEMINI_VEO_DURATION_SECONDS[0]);
}

export function buildGeminiVeoGenerationParameters({
  videoConfig,
  durationSeconds,
  inferredDurationSeconds,
  hasReferenceFrame = false,
} = {}) {
  const config = videoConfig && typeof videoConfig === 'object' ? videoConfig : {};
  const parameters = {
    aspectRatio: String(config.aspectRatio || '16:9').trim() || '16:9',
  };
  const requestedDurationSeconds =
    Number.isFinite(Number(durationSeconds)) && Number(durationSeconds) > 0
      ? Number(durationSeconds)
      : Number.isFinite(Number(inferredDurationSeconds)) && Number(inferredDurationSeconds) > 0
        ? Number(inferredDurationSeconds)
        : Number.isFinite(Number(config.durationSeconds)) && Number(config.durationSeconds) > 0
          ? Number(config.durationSeconds)
          : Number.isFinite(Number(config.duration)) && Number(config.duration) > 0
            ? Number(config.duration)
            : null;
  const normalizedDurationSeconds = normalizeGeminiVeoDurationSeconds(
    hasReferenceFrame && !requestedDurationSeconds ? 8 : requestedDurationSeconds,
  );
  if (normalizedDurationSeconds) {
    parameters.durationSeconds = normalizedDurationSeconds;
  }
  const configuredPersonGeneration = String(config.personGeneration || '').trim();
  if (configuredPersonGeneration) {
    parameters.personGeneration = configuredPersonGeneration;
  } else if (hasReferenceFrame) {
    parameters.personGeneration = 'allow_adult';
  }
  const resolution = String(config.resolution || '').trim();
  if (resolution) {
    parameters.resolution = resolution;
  }
  return parameters;
}

function summarizeGeminiVeoFilterDetails(response, generateVideoResponse) {
  const details = [];
  [
    response,
    generateVideoResponse,
  ].forEach((source) => {
    if (!source || typeof source !== 'object') return;
    [
      'raiMediaFilteredReasons',
      'raiMediaFilteredReason',
      'filteredReason',
      'filterReason',
      'finishReason',
      'safetyFeedback',
      'safetyRatings',
    ].forEach((key) => {
      if (!Object.prototype.hasOwnProperty.call(source, key)) return;
      const value = source[key];
      if (value === null || typeof value === 'undefined') return;
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      if (String(text || '').trim()) {
        details.push(`${key}=${String(text).slice(0, 220)}`);
      }
    });
  });
  return details;
}

function summarizeGeminiVeoTerminalResponse(operation) {
  const response = operation && typeof operation === 'object' ? operation.response : null;
  const responseKeys = response && typeof response === 'object' ? Object.keys(response) : [];
  const generateVideoResponse =
    response && typeof response === 'object' ? response.generateVideoResponse : null;
  const sampleCount = Array.isArray(generateVideoResponse?.generatedSamples)
    ? generateVideoResponse.generatedSamples.length
    : 0;
  const generatedVideos = Array.isArray(response?.generatedVideos)
    ? response.generatedVideos
    : Array.isArray(response?.generated_videos)
      ? response.generated_videos
      : [];
  return [
    `responseKeys=${responseKeys.join(',') || 'none'}`,
    `generatedSamples=${sampleCount}`,
    `generatedVideos=${generatedVideos.length}`,
    ...summarizeGeminiVeoFilterDetails(response, generateVideoResponse),
  ].join(' ');
}

function buildGeminiVeoProviderPolicyErrorMessage(operation) {
  const response = operation && typeof operation === 'object' ? operation.response : null;
  const generateVideoResponse =
    response && typeof response === 'object' ? response.generateVideoResponse : null;
  return buildProviderPolicyErrorMessage(
    'Video',
    collectProviderRestrictionMessages(operation, response, generateVideoResponse),
  );
}

export function buildGeminiImageGenerationPrompt(prompt, hasReferenceFrame = false) {
  const sourcePrompt = String(prompt || '').trim();
  const task = hasReferenceFrame
    ? 'Edit or transform the reference image according to this user prompt.'
    : 'Create an image from this user prompt.';
  return [
    task,
    'If the prompt is a short word, phrase, greeting, or abstract text, create a visually meaningful image or poster that represents it.',
    'Return image output only.',
    '',
    'User prompt:',
    sourcePrompt,
  ].join('\n');
}

function summarizeGeminiImageNoBinaryResponse(data) {
  const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
  const finishReasons = candidates
    .map((candidate) => String(candidate?.finishReason || '').trim())
    .filter(Boolean);
  const partCounts = candidates.map((candidate) => (
    Array.isArray(candidate?.content?.parts) ? candidate.content.parts.length : 0
  ));
  const promptFeedback = data && data.promptFeedback && typeof data.promptFeedback === 'object'
    ? JSON.stringify(data.promptFeedback).slice(0, 220)
    : '';
  return [
    finishReasons.length ? `finishReasons=${finishReasons.join(',')}` : '',
    partCounts.length ? `partCounts=${partCounts.join(',')}` : '',
    promptFeedback ? `promptFeedback=${promptFeedback}` : '',
  ].filter(Boolean).join(' ');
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

function getProviderMusicGenerationConfig(provider) {
  const capabilities =
    provider && provider.capabilities && typeof provider.capabilities === 'object'
      ? provider.capabilities
      : {};
  const musicGeneration =
    capabilities.musicGeneration &&
    typeof capabilities.musicGeneration === 'object'
      ? capabilities.musicGeneration
      : null;
  if (!musicGeneration || musicGeneration.enabled !== true) return null;
  return {
    enabled: true,
    apiStyle: String(musicGeneration.apiStyle || '').trim().toLowerCase(),
    model: String(musicGeneration.model || '').trim(),
    mimeType: String(musicGeneration.mimeType || 'audio/wav').trim(),
    fileExtension: String(musicGeneration.fileExtension || 'wav').trim(),
    pollIntervalMs: Math.max(1000, Number(musicGeneration.pollIntervalMs) || 2500),
  };
}

function getProviderContentCreationConfig(provider) {
  const capabilities =
    provider && provider.capabilities && typeof provider.capabilities === 'object'
      ? provider.capabilities
      : {};
  const contentCreation =
    capabilities.contentCreation &&
    typeof capabilities.contentCreation === 'object'
      ? capabilities.contentCreation
      : null;
  if (!contentCreation || contentCreation.enabled !== true) return null;
  return {
    enabled: true,
    apiStyle: String(contentCreation.apiStyle || '').trim().toLowerCase(),
    model: String(contentCreation.model || '').trim(),
    pollIntervalMs: Math.max(1000, Number(contentCreation.pollIntervalMs) || 2500),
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

export async function getAISettingsContextFromQueueMeta(queueMeta) {
  const source = queueMeta && typeof queueMeta === 'object' ? queueMeta : {};
  const explicitUserId = String(
    source.settingsUserId || source.ownerUserId || source.userId || '',
  ).trim();
  if (explicitUserId) {
    return { userId: explicitUserId };
  }
  const sheetDocumentId = String(source.sheetDocumentId || '').trim();
  if (!sheetDocumentId) return null;
  if (typeof loadSheetDocumentOwnerUserIdHook !== 'function') return null;
  const ownerUserId = String(
    await loadSheetDocumentOwnerUserIdHook(sheetDocumentId),
  ).trim();
  return ownerUserId ? { userId: ownerUserId } : null;
}

async function assertBalanceAllowsProviderTask(settingsContext, provider) {
  await assertBalanceAllowsAICall({
    userId: String(settingsContext && settingsContext.userId ? settingsContext.userId : '').trim(),
    provider,
  });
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
  const normalizedBase = (raw || CONTENT_KINDS.IMAGE)
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  const withBase = normalizedBase || CONTENT_KINDS.IMAGE;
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
    name: sanitizeGeneratedImageFileName(fileName || CONTENT_KINDS.IMAGE, 'png'),
    type: 'image/png',
    content: '',
    generated: true,
    pending: false,
    error: String(message || 'Image generation failed').trim() || 'Image generation failed',
  });
}

function buildFailedGeneratedVideoAttachmentSource(fileName, message) {
  return buildAttachmentSourceValue({
    name: sanitizeGeneratedImageFileName(fileName || CONTENT_KINDS.VIDEO, 'mp4'),
    type: 'video/mp4',
    content: '',
    generated: true,
    pending: false,
    error: String(message || 'Video generation failed').trim() || 'Video generation failed',
  });
}

function createNonRetryableJobError(message, extras = {}) {
  const error = new Error(String(message || 'Job failed').trim() || 'Job failed');
  error.retryable = false;
  Object.assign(error, extras);
  return error;
}

function getProviderMissingApiKeyMessage(provider, capabilityLabel = 'AI requests') {
  return `Configure an API key for ${String(provider && (provider.name || provider.id) || 'this provider')} before using ${capabilityLabel}.`;
}

function providerRequiresApiKey(provider) {
  if (isNativeBedrockProvider(provider)) return false;
  return !!(
    provider &&
    provider.auth &&
    provider.auth.apiKeyMode === 'required' &&
    !String(provider.apiKey || '').trim()
  );
}

function assertProviderConfiguredForRequest(provider, capabilityLabel) {
  if (!providerRequiresApiKey(provider)) return;
  throw createNonRetryableJobError(
    getProviderMissingApiKeyMessage(provider, capabilityLabel),
    { reason: 'provider_not_configured' },
  );
}

function toNonRetryableJobError(error, fallbackMessage) {
  if (error && error.retryable === false) return error;
  return createNonRetryableJobError(
    error && error.message ? error.message : fallbackMessage,
  );
}

function normalizeProviderRestrictionText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((entry) => normalizeProviderRestrictionText(entry))
      .filter(Boolean)
      .join('; ');
  }
  if (typeof value === 'object') {
    const preferred = [
      value.message,
      value.reason,
      value.description,
      value.blockReason,
      value.blockedReason,
    ]
      .map((entry) => normalizeProviderRestrictionText(entry))
      .find(Boolean);
    if (preferred) return preferred;
    try {
      return JSON.stringify(value);
    } catch (_error) {
      return '';
    }
  }
  return String(value).trim();
}

function compactProviderRestrictionMessage(message) {
  const normalized = String(message || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  return normalized.length > 360 ? `${normalized.slice(0, 357)}...` : normalized;
}

function collectProviderRestrictionMessages(...sources) {
  const restrictionKeys = [
    'raiMediaFilteredReasons',
    'raiMediaFilteredReason',
    'filteredReason',
    'filterReason',
    'finishReason',
    'blockReason',
    'blockedReason',
    'promptFeedback',
    'safetyFeedback',
    'safetyRatings',
  ];
  const seen = new Set();
  const messages = [];
  const visit = (value, depth = 0) => {
    if (!value || depth > 4) return;
    if (Array.isArray(value)) {
      value.forEach((entry) => visit(entry, depth + 1));
      return;
    }
    if (typeof value !== 'object') return;
    restrictionKeys.forEach((key) => {
      if (!Object.prototype.hasOwnProperty.call(value, key)) return;
      const text = compactProviderRestrictionMessage(
        normalizeProviderRestrictionText(value[key]),
      );
      if (!text || seen.has(text)) return;
      seen.add(text);
      messages.push(text);
    });
    Object.values(value).forEach((entry) => {
      if (entry && typeof entry === 'object') visit(entry, depth + 1);
    });
  };
  sources.forEach((source) => visit(source));
  return messages;
}

function buildProviderPolicyErrorMessage(kind, messages) {
  const reasonText = (Array.isArray(messages) ? messages : [])
    .map((entry) => compactProviderRestrictionMessage(entry))
    .filter(Boolean)
    .join('; ');
  if (!reasonText) return '';
  return `${kind} generation was blocked by provider policy: ${reasonText}`;
}

function isProviderPolicyRestrictionMessage(message) {
  const normalized = String(message || '').trim().toLowerCase();
  if (!normalized) return false;
  return (
    normalized.includes('blocked by provider policy') ||
    normalized.includes('content policy') ||
    normalized.includes('safety policy') ||
    normalized.includes('safety system') ||
    normalized.includes('raiMediaFilteredReasons'.toLowerCase()) ||
    normalized.includes('filteredreason') ||
    normalized.includes('filter reason') ||
    normalized.includes('photorealistic children') ||
    normalized.includes("can't create videos from input images") ||
    normalized.includes('cannot create videos from input images')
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
    normalized === 'active ai provider does not support image reference editing' ||
    normalized === 'reference image binary could not be loaded' ||
    normalized === 'reference image must be png, jpeg, or webp' ||
    isProviderPolicyRestrictionMessage(normalized) ||
    normalized.includes('safety system') ||
    normalized.includes('not available in your country')
  );
}

function isNonRetryableAIProviderMessage(message) {
  const normalized = String(message || '').trim().toLowerCase();
  if (!normalized) return false;
  return (
    normalized.includes('image url is invalid') ||
    normalized.includes('attached image artifact was not found') ||
    normalized.includes('attached artifact is not an image') ||
    isProviderPolicyRestrictionMessage(normalized) ||
    normalized.includes('safety system') ||
    normalized.includes('not available in your country')
  );
}

export function buildOpenAIImageGenerationRequestPayload(model, prompt, imageConfig = {}) {
  const normalizedModel = String(model || '').trim();
  const requestPayload = {
    model: normalizedModel,
    prompt: String(prompt || ''),
    size: String((imageConfig && imageConfig.size) || '1024x1024'),
  };
  if (!/^gpt-image(?:-|$)/i.test(normalizedModel)) {
    requestPayload.response_format = 'b64_json';
  }
  return requestPayload;
}

export function buildOpenAIImageEditRequestBody(
  model,
  prompt,
  imageConfig,
  referenceFrameImage,
) {
  const formData = new FormData();
  formData.append('model', String(model || '').trim());
  formData.append('prompt', String(prompt || ''));
  formData.append('size', String((imageConfig && imageConfig.size) || '1024x1024'));
  formData.append(
    'image',
    new Blob(
      [Buffer.from(String(referenceFrameImage && referenceFrameImage.bytesBase64Encoded || ''), 'base64')],
      { type: String(referenceFrameImage && referenceFrameImage.mimeType || 'image/png') },
    ),
    String(referenceFrameImage && referenceFrameImage.name || 'reference.png'),
  );
  return formData;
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

function normalizeLocalVideoDimension(value, fallback) {
  const numeric = Math.floor(Number(value) || 0);
  const safeValue = Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
  return Math.max(64, safeValue - (safeValue % 64));
}

function buildLocalVideoGenerationParameters(videoConfig, durationSeconds) {
  const fps = Math.max(1, Math.round(Number(videoConfig?.fps) || 24));
  const width = normalizeLocalVideoDimension(videoConfig?.width, 768);
  const height = normalizeLocalVideoDimension(videoConfig?.height, 512);
  const hasDuration =
    Number.isFinite(Number(durationSeconds)) && Number(durationSeconds) > 0;
  const roundedDuration = hasDuration ? Math.round(Number(durationSeconds)) : null;
  const numFrames = hasDuration
    ? Math.max(1, roundedDuration * fps + 1)
    : Math.max(1, Math.round(Number(videoConfig?.numFrames) || 121));
  return {
    width,
    height,
    num_frames: numFrames,
    fps,
    num_inference_steps: Math.max(
      1,
      Math.round(Number(videoConfig?.numInferenceSteps) || 30),
    ),
    guidance_scale: Number.isFinite(Number(videoConfig?.guidanceScale))
      ? Number(videoConfig.guidanceScale)
      : 3.0,
  };
}

function extractChatCompletionText(data) {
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
  return String(content || '');
}

function extractJsonObjectFromText(text) {
  const source = String(text || '').trim();
  if (!source) return null;
  const fencedMatch = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [];
  if (fencedMatch && fencedMatch[1]) {
    candidates.push(String(fencedMatch[1] || '').trim());
  }
  candidates.push(source);
  const firstBrace = source.indexOf('{');
  const lastBrace = source.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(source.slice(firstBrace, lastBrace + 1));
  }
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = String(candidates[i] || '').trim();
    if (!candidate) continue;
    try {
      return JSON.parse(candidate);
    } catch (_error) {}
  }
  return null;
}

export async function fetchTextProviderCompletion(messages, settingsContext, timeoutMs) {
  const provider = await getAIProviderForCapability(
    'text2text',
    null,
    settingsContext,
  );
  assertProviderConfiguredForRequest(provider, 'text generation');
  const model = await fetchModelFromServer(null, settingsContext);
  const request = buildTextProviderRequest(provider, model, messages);
  const response = await fetchAIProviderJson(request.requestUrl, {
    method: 'POST',
    headers: request.requestHeaders,
    body: request.requestBody,
    timeoutMs,
  });
  if (!response.ok) {
    throw new Error(await readProviderError(response, 'Video params inference failed'));
  }
  const data = await response.json();
  const text =
    isNativeBedrockProvider(provider)
      ? extractNovaResponseText(data)
      : provider.type === AI_PROVIDER_TYPES.GEMINI
      ? String(extractGeminiResponseText(data) || '').trim()
      : String(extractChatCompletionText(data) || '').trim();
  return {
    provider,
    model,
    text,
  };
}

export async function executeRuntimeV2TextProviderOperation(input = {}) {
  const messages = Array.isArray(input.messages) ? input.messages : [];
  if (!messages.length) {
    throw createNonRetryableJobError('Runtime V2 AI messages are required');
  }
  const settingsUserId = String(input.settingsUserId || '').trim();
  const settingsContext = settingsUserId ? { userId: settingsUserId } : null;
  const requestedOverride =
    input.providerOverride && typeof input.providerOverride === 'object'
      ? input.providerOverride
      : null;
  const providerOverride = requestedOverride
    ? {
        providerId: String(requestedOverride.providerId || '').trim(),
        modelId: String(requestedOverride.modelId || '').trim(),
      }
    : null;
  const provider = await getAIProviderForCapability(
    'text2text',
    providerOverride,
    settingsContext,
  );
  assertProviderConfiguredForRequest(provider, 'text generation');
  await assertBalanceAllowsProviderTask(settingsContext, provider);
  const model = await fetchModelFromServer(providerOverride, settingsContext);
  const supportsImageInput = providerSupportsImageInput(provider, model);
  const effectiveMessages = supportsImageInput
    ? await materializeMetaCellsArtifactImagesForProvider(messages)
    : stripUnsupportedImageParts(messages);
  const request = buildTextProviderRequest(provider, model, effectiveMessages);
  if (typeof input.beforeProviderRequest !== 'function' || typeof input.recordProviderResponse !== 'function') {
    throw createNonRetryableJobError('Runtime V2 AI invocation journal callbacks are required');
  }
  await input.beforeProviderRequest();
  const response = await fetchAIProviderJson(request.requestUrl, {
    method: 'POST',
    headers: request.requestHeaders,
    body: request.requestBody,
    timeoutMs: Math.max(
      1_000,
      Number(input.timeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
    ),
  });
  if (!response.ok) {
    const message = await readProviderError(
      response,
      `Runtime V2 AI provider request failed with HTTP ${response.status}`,
    );
    const rejected = response.status >= 400 && response.status < 500 && response.status !== 408;
    const error = rejected && response.status !== 429
      ? createNonRetryableJobError(message, { statusCode: response.status })
      : new Error(message);
    error.providerRequestRejected = rejected;
    throw error;
  }
  const data = await response.json();
  const text =
    isNativeBedrockProvider(provider)
      ? extractNovaResponseText(data)
      : provider.type === AI_PROVIDER_TYPES.GEMINI
        ? String(extractGeminiResponseText(data) || '').trim()
        : String(extractChatCompletionText(data) || '').trim();
  const result = {
    content: text,
    providerId: String(provider && provider.type ? provider.type : ''),
    modelId: String(model || ''),
  };
  if (!text) {
    await input.recordProviderResponse(result);
    return result;
  }
  try {
    await recordAIUsageAndDebit({
      userId: settingsUserId,
      provider,
      modelId: model,
      capabilityKey: 'text2text',
      responseData: data,
      jobId: String(input.jobId || '').trim(),
      dedupeKey: String(input.idempotencyKey || '').trim(),
      queueMeta: {
        runtimeV2: true,
        operationId: String(input.operationId || '').trim(),
        tenantId: String(input.tenantId || '').trim(),
        workspaceId: String(input.workspaceId || '').trim(),
      },
    });
  } catch (billingError) {
    log('runtime_v2.ai.billing_record.error', {
      operationId: String(input.operationId || '').trim(),
      provider: String(provider && provider.type ? provider.type : ''),
      model,
      message:
        billingError && billingError.message
          ? billingError.message
          : String(billingError),
    });
  }
  // Preserve usage accounting order, then journal before workbook application.
  await input.recordProviderResponse(result);
  return result;
}

async function fetchLocalVideoGeneratorTemplates(requestBaseUrl, requestHeaders, timeoutMs) {
  const response = await fetchAIProviderJson(`${requestBaseUrl}/templates`, {
    method: 'GET',
    headers: requestHeaders,
    timeoutMs,
  });
  if (!response.ok) {
    throw new Error(await readProviderError(response, 'Local video template fetch failed'));
  }
  const contentType = String(response.headers?.get?.('content-type') || '')
    .trim()
    .toLowerCase();
  if (contentType.includes('application/json')) {
    return JSON.stringify(await response.json(), null, 2);
  }
  return String(await response.text() || '').trim();
}

function sanitizeLocalVideoGenerationParameters(
  baseParameters,
  inferredParameters,
  { durationSeconds, hasReferenceFrame } = {},
) {
  const base =
    baseParameters && typeof baseParameters === 'object' ? { ...baseParameters } : {};
  const source =
    inferredParameters && typeof inferredParameters === 'object'
      ? inferredParameters
      : {};
  const next = { ...base };
  const inferredDurationSeconds = Number(source.duration_seconds);
  const hasInferredDuration =
    Number.isFinite(inferredDurationSeconds) && inferredDurationSeconds > 0;
  const normalizedInferredDurationSeconds = hasInferredDuration
    ? Math.max(1, Math.round(inferredDurationSeconds))
    : null;
  const audioRequired =
    source.audio_required === true ||
    String(source.audio_required || '').trim().toLowerCase() === 'true';
  if (Object.prototype.hasOwnProperty.call(source, 'width')) {
    next.width = normalizeLocalVideoDimension(source.width, next.width || 768);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'height')) {
    next.height = normalizeLocalVideoDimension(source.height, next.height || 512);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'fps')) {
    const fps = Math.round(Number(source.fps) || 0);
    if (Number.isFinite(fps) && fps > 0) {
      next.fps = fps;
    }
  }
  if (audioRequired) {
    next.fps = 24;
  }
  if (Object.prototype.hasOwnProperty.call(source, 'num_inference_steps')) {
    const numInferenceSteps = Math.round(Number(source.num_inference_steps) || 0);
    if (Number.isFinite(numInferenceSteps) && numInferenceSteps > 0) {
      next.num_inference_steps = numInferenceSteps;
    }
  }
  if (Object.prototype.hasOwnProperty.call(source, 'guidance_scale')) {
    const guidanceScale = Number(source.guidance_scale);
    if (Number.isFinite(guidanceScale)) {
      next.guidance_scale = guidanceScale;
    }
  }
  if (Object.prototype.hasOwnProperty.call(source, 'seed')) {
    const seed = Math.trunc(Number(source.seed));
    if (Number.isFinite(seed)) {
      next.seed = seed;
    }
  }
  if (Object.prototype.hasOwnProperty.call(source, 'vae_tiling_mode')) {
    const tilingMode = String(source.vae_tiling_mode || '').trim();
    if (tilingMode) {
      next.vae_tiling_mode = tilingMode;
    }
  }
  if (hasReferenceFrame && Object.prototype.hasOwnProperty.call(source, 'image_strength')) {
    const imageStrength = Number(source.image_strength);
    if (Number.isFinite(imageStrength) && imageStrength >= 0) {
      next.image_strength = imageStrength;
    }
  }
  const hasDuration =
    Number.isFinite(Number(durationSeconds)) && Number(durationSeconds) > 0;
  const roundedDuration = hasDuration ? Math.round(Number(durationSeconds)) : null;
  if (hasDuration) {
    next.num_frames = Math.max(1, roundedDuration * Math.max(1, next.fps || 24) + 1);
  } else if (hasInferredDuration) {
    next.num_frames = Math.max(
      1,
      normalizedInferredDurationSeconds * Math.max(1, next.fps || 24) + 1,
    );
  } else if (Object.prototype.hasOwnProperty.call(source, 'num_frames')) {
    const numFrames = Math.round(Number(source.num_frames) || 0);
    if (Number.isFinite(numFrames) && numFrames > 0) {
      next.num_frames = numFrames;
    }
  }
  if (!hasReferenceFrame && Object.prototype.hasOwnProperty.call(next, 'image_strength')) {
    delete next.image_strength;
  }
  return next;
}

async function inferLocalVideoGenerationParameters({
  prompt,
  requestBaseUrl,
  requestHeaders,
  referenceFrameImage,
  settingsContext,
  videoConfig,
  baseParameters,
  durationSeconds,
  timeoutMs,
}) {
  const defaultParameters =
    baseParameters && typeof baseParameters === 'object' ? baseParameters : {};
  let templatesText = 'Unavailable';
  try {
    const fetchedTemplates = await fetchLocalVideoGeneratorTemplates(
      requestBaseUrl,
      requestHeaders,
      timeoutMs,
    );
    if (fetchedTemplates) {
      templatesText = fetchedTemplates;
    }
  } catch (error) {
    log('method.ai.video.localLtx.templates.warning', {
      message: String(error?.message || error || '').slice(0, 500),
    });
  }

  const schemaDescription = JSON.stringify(
    {
      parameters: {
        width: 'number; multiple of 64',
        height: 'number; multiple of 64',
        duration_seconds: 'number; preferred way to control clip length when no explicit formula duration is given',
        num_frames: 'number',
        fps: 'number',
        num_inference_steps: 'number',
        guidance_scale: 'number',
        seed: 'number',
        vae_tiling_mode: 'string',
        audio_required: 'boolean; set true when the prompt implies generated audio, voice, dialogue, music, lyrics, or soundtrack timing',
        image_strength: referenceFrameImage ? 'number' : 'omit unless first-frame image is present',
      },
    },
    null,
    2,
  );
  const messages = [
    {
      role: 'system',
      content:
        [
          'You map a video generation prompt to JSON parameters for LTX Video Generator.',
          'Return JSON only. Use this shape: {"parameters": {...}}.',
          'Only include supported fields. Prefer template-compatible values when /templates provides a useful match.',
          'When no explicit formula duration is enforced, infer duration_seconds only when the prompt describes the total intended clip length.',
          'Do not use scene timings, shot timings, beat timings, timestamps, or per-action seconds as the total duration unless the prompt clearly says they are the whole video length.',
          'A title or opening directive before a colon has high priority for total duration, including when there are spaces around the colon.',
          'When the prompt says forms like "10 sec video: ...", "10 sec video : ...", "15-second video", "15 sec ad", "15 seconds total", or "duration: 15 seconds", set duration_seconds to that total clip length.',
          'For example, for "10 sec video : a girl dancing..." return {"parameters":{"duration_seconds":10}} plus any other useful parameters.',
          'When the prompt implies generated audio, dialogue, music, lyrics, singing, narration, voice-over, soundtrack sync, or lip sync, set audio_required to true and use fps 24.',
        ].join(' '),
    },
    {
      role: 'user',
      content: [
        `Prompt:\n${String(prompt || '').trim() || '(empty)'}`,
        `Current default parameters:\n${JSON.stringify(defaultParameters, null, 2)}`,
        `Supported /generate parameters format:\n${schemaDescription}`,
        `Duration handling:\n${
          Number.isFinite(Number(durationSeconds)) && Number(durationSeconds) > 0
            ? `A fixed duration of ${Math.round(Number(durationSeconds))} seconds is enforced separately. You may choose fps, but num_frames will be derived from duration and fps. Do not try to override duration_seconds.`
            : 'No fixed duration is enforced. Prefer returning duration_seconds so the system can derive num_frames from duration and fps. Use num_frames only when duration_seconds is genuinely not appropriate.'
        }`,
        `Reference frame present:\n${referenceFrameImage ? 'yes' : 'no'}`,
        `/templates list:\n${templatesText}`,
      ].join('\n\n'),
    },
  ];
  const completion = await fetchTextProviderCompletion(
    messages,
    settingsContext,
    timeoutMs,
  );
  const parsed = extractJsonObjectFromText(completion.text);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Video params inference returned invalid JSON');
  }
  const parameters =
    parsed.parameters && typeof parsed.parameters === 'object'
      ? parsed.parameters
      : parsed;
  return sanitizeLocalVideoGenerationParameters(defaultParameters, parameters, {
    durationSeconds,
    hasReferenceFrame: !!referenceFrameImage,
  });
}

async function inferVideoGenerationDurationSecondsFromPrompt({
  prompt,
  settingsContext,
  timeoutMs,
}) {
  const messages = [
    {
      role: 'system',
      content:
        [
          'You map a video generation prompt to JSON.',
          'Return JSON only. Use this shape: {"duration_seconds": number|null}.',
          'Set duration_seconds only when the prompt describes the total intended clip length.',
          'Do not use scene timings, shot timings, beat timings, timestamps, or per-action seconds as the total duration unless the prompt clearly says they are the whole video length.',
          'A title or opening directive before a colon has high priority for total duration, including when there are spaces around the colon.',
          'For prompts like "10 sec video: ...", "10 sec video : ...", "15-second video", "15 sec ad", "15 seconds total", or "duration: 15 seconds", return that number.',
          'For example, for "10 sec video : a girl dancing..." return {"duration_seconds":10}.',
          'If there is no clear total clip duration, return {"duration_seconds":null}.',
        ].join(' '),
    },
    {
      role: 'user',
      content: `Prompt:\n${String(prompt || '').trim() || '(empty)'}`,
    },
  ];
  const completion = await fetchTextProviderCompletion(
    messages,
    settingsContext,
    timeoutMs,
  );
  const parsed = extractJsonObjectFromText(completion.text);
  const source =
    parsed && parsed.parameters && typeof parsed.parameters === 'object'
      ? parsed.parameters
      : parsed;
  const durationSeconds = Number(source && source.duration_seconds);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
  return Math.max(1, Math.round(durationSeconds));
}

export function buildLtxVideoGenerationRequestPayload({
  prompt,
  model,
  videoConfig,
  durationSeconds,
  inferredDurationSeconds,
  referenceFrameImage,
}) {
  const config = videoConfig && typeof videoConfig === 'object' ? videoConfig : {};
  const effectiveDurationSeconds =
    Number.isFinite(durationSeconds) && durationSeconds > 0
      ? Math.round(durationSeconds)
      : Number.isFinite(inferredDurationSeconds) && inferredDurationSeconds > 0
        ? Math.round(inferredDurationSeconds)
        : Math.round(Number(config.duration) || 8);
  const requestPayload = {
    prompt: String(prompt || ''),
    model: String(model || '').trim(),
    duration: Math.max(1, effectiveDurationSeconds),
    resolution:
      String(config.resolution || '').trim() ||
      `${Math.round(Number(config.width) || 768)}x${Math.round(Number(config.height) || 512)}`,
    fps: Math.round(Number(config.fps) || 24),
    generate_audio: config.generateAudio !== false,
    ...(config.cameraMotion ? { camera_motion: String(config.cameraMotion) } : {}),
  };
  if (referenceFrameImage) {
    const encodedData = String(referenceFrameImage.bytesBase64Encoded || '');
    const encodedSize = Buffer.byteLength(encodedData, 'utf8');
    if (encodedSize > LTX_VIDEO_DATA_URI_MAX_ENCODED_BYTES) {
      throw new Error(
        'LTX reference image is too large for inline image-to-video input',
      );
    }
    requestPayload.image_uri =
      `data:${String(referenceFrameImage.mimeType || 'image/png')};base64,${encodedData}`;
  }
  return requestPayload;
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
    status: AI_PROVIDER_WEBHOOK_STATUSES.PENDING,
    expectedProviderJobId: '',
    providerJobId: '',
    binaryArtifactId: '',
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
    if (
      current &&
      String(current.status || '').trim() === AI_PROVIDER_WEBHOOK_STATUSES.DELIVERED
    ) {
      return current;
    }
    if (
      current &&
      String(current.status || '').trim() === AI_PROVIDER_WEBHOOK_STATUSES.FAILED
    ) {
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

async function removeLocalMetacellsMediaServerProviderWebhookRegistration(token) {
  const normalizedToken = String(token || '').trim();
  if (!normalizedToken) return;
  await AIProviderWebhookDeliveries.removeAsync({ token: normalizedToken });
}

function buildLocalMetacellsMediaServerProviderWebhookPath(token) {
  const normalizedToken = String(token || '').trim();
  return `${METACELLS_MEDIA_SERVER_WEBHOOK_ROUTE_PREFIX}/${encodeURIComponent(normalizedToken)}`;
}

async function createLocalMetacellsMediaServerProviderWebhookRegistration(timeoutMs) {
  const baseUrl = String((await getPublicWebhookBaseUrl()) || '')
    .trim()
    .replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(baseUrl)) return null;
  const token = randomUUID();
  const record = await AIProviderWebhookDeliveries.createAsync({
    token,
    providerId: 'metacells-media-server',
    status: AI_PROVIDER_WEBHOOK_STATUSES.PENDING,
    expectedProviderJobId: '',
    providerJobId: '',
    providerStatus: '',
    downloadUrl: '',
    error: '',
    expiresAt: new Date(Date.now() + timeoutMs),
  });
  return {
    token,
    recordId: String(record?._id || '').trim(),
    webhookUrl: `${baseUrl}${buildLocalMetacellsMediaServerProviderWebhookPath(token)}`,
  };
}

async function updateLocalMetacellsMediaServerProviderWebhookExpectedJobId(token, providerJobId) {
  const normalizedToken = String(token || '').trim();
  const normalizedJobId = String(providerJobId || '').trim();
  if (!normalizedToken || !normalizedJobId) return;
  const current = await AIProviderWebhookDeliveries.findOneAsync({
    token: normalizedToken,
  });
  if (!current?._id) return;
  await AIProviderWebhookDeliveries.updateAsync(current._id, {
    $set: {
      expectedProviderJobId: normalizedJobId,
    },
  });
}

async function waitForLocalMetacellsMediaServerProviderWebhookDelivery(token, timeoutMs) {
  const normalizedToken = String(token || '').trim();
  const deadlineAt = Date.now() + timeoutMs;
  while (Date.now() <= deadlineAt) {
    const current = await AIProviderWebhookDeliveries.findOneAsync({
      token: normalizedToken,
    });
    if (
      current &&
      String(current.status || '').trim() === AI_PROVIDER_WEBHOOK_STATUSES.DELIVERED
    ) {
      return current;
    }
    if (
      current &&
      String(current.status || '').trim() === AI_PROVIDER_WEBHOOK_STATUSES.FAILED
    ) {
      throw new Error(
        String(current.error || 'Video webhook delivery failed').trim(),
      );
    }
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 500);
      unrefTimer(timer);
    });
  }
  throw new Error(`Local video generator webhook timed out after ${timeoutMs}ms`);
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
        status: AI_PROVIDER_WEBHOOK_STATUSES.FAILED,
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
        status: AI_PROVIDER_WEBHOOK_STATUSES.FAILED,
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
      status: AI_PROVIDER_WEBHOOK_STATUSES.DELIVERED,
      providerJobId: providerJobId || expectedProviderJobId,
      binaryArtifactId: String(
        (
          await createBinaryArtifact({
            base64Data: file.buffer.toString('base64'),
            mimeType: String(file.contentType || 'image/png').trim(),
            fileName: String(file.fileName || '').trim(),
            owner: {
              ownerType: 'ai-provider-webhook',
              ownerId: normalizedToken,
            },
          })
        )?._id || '',
      ).trim(),
      mimeType: String(file.contentType || 'image/png').trim(),
      fileName: String(file.fileName || '').trim(),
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

export async function acceptLocalMetacellsMediaServerWebhook(token, request = {}) {
  const normalizedToken = String(token || '').trim();
  if (!normalizedToken) {
    return {
      statusCode: 400,
      body: { error: 'Missing webhook token' },
    };
  }

  const delivery = await AIProviderWebhookDeliveries.findOneAsync({
    token: normalizedToken,
  });
  if (!delivery?._id) {
    return {
      statusCode: 404,
      body: { error: 'Unknown webhook token' },
    };
  }

  let payload = {};
  try {
    payload =
      request && request.body && typeof request.body === 'object'
        ? request.body
        : request && request.rawBody
          ? JSON.parse(Buffer.from(request.rawBody).toString('utf8') || '{}')
          : {};
  } catch (_error) {
    return {
      statusCode: 400,
      body: { error: 'Invalid JSON webhook payload' },
    };
  }
  const providerJobId = String(payload.job_id || payload.jobId || '').trim();
  const providerStatus = String(payload.status || '').trim().toLowerCase();
  const expectedProviderJobId = String(delivery.expectedProviderJobId || '').trim();

  if (!providerJobId) {
    return {
      statusCode: 400,
      body: { error: 'Webhook payload is missing job_id' },
    };
  }
  if (!providerStatus) {
    return {
      statusCode: 400,
      body: { error: 'Webhook payload is missing status' },
    };
  }
  if (expectedProviderJobId && expectedProviderJobId !== providerJobId) {
    return {
      statusCode: 409,
      body: { error: 'Webhook job_id does not match the pending request' },
    };
  }

  const errorMessage = String(
    payload?.error?.message ||
      payload?.error?.detail ||
      payload?.message ||
      '',
  ).trim();
  const downloadUrl = String(payload.download_url || '').trim();

  await AIProviderWebhookDeliveries.updateAsync(delivery._id, {
    $set: {
      status: AI_PROVIDER_WEBHOOK_STATUSES.DELIVERED,
      providerJobId,
      providerStatus,
      downloadUrl,
      error: errorMessage,
      deliveredAt: new Date(),
    },
  });

  return {
    statusCode: 200,
    body: {
      ok: true,
      token: normalizedToken,
      jobId: providerJobId,
      status: providerStatus,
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
      const deliveredBinary = String(delivered?.binaryArtifactId || '').trim()
        ? await getArtifactBinary(String(delivered?.binaryArtifactId || '').trim())
        : null;
      const base64Data = deliveredBinary?.buffer
        ? Buffer.from(deliveredBinary.buffer).toString('base64')
        : '';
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
      if (status === AI_PROVIDER_JOB_STATUSES.DONE) {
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
      if (status === AI_PROVIDER_JOB_STATUSES.FAILED) {
        throw new Error(String(statusPayload?.error || 'Image generation failed').trim());
      }
      if (
        status !== AI_PROVIDER_JOB_STATUSES.QUEUED &&
        status !== AI_PROVIDER_JOB_STATUSES.PROCESSING
      ) {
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

function extractInlineBase64Media(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const direct = String(
    payload.data ||
      payload.base64 ||
      payload.b64_json ||
      payload.bytesBase64Encoded ||
      '',
  ).trim();
  if (direct) return direct.replace(/^data:[^;]+;base64,/i, '');
  const item =
    Array.isArray(payload.data) && payload.data.length
      ? payload.data[0]
      : Array.isArray(payload.media) && payload.media.length
        ? payload.media[0]
        : null;
  return item && typeof item === 'object' ? extractInlineBase64Media(item) : '';
}

async function fetchLocalMediaServerBinaryBase64(
  requestBaseUrl,
  endpointPath,
  requestPayload,
  {
    requestHeaders = { 'Content-Type': 'application/json' },
    pollIntervalMs = 2500,
    timeoutMs = AI_PROVIDER_FETCH_TIMEOUT_MS,
    defaultDownloadPath = '',
    errorLabel = 'Local media server error',
  } = {},
) {
  const response = await fetchAIProviderJson(`${requestBaseUrl}${endpointPath}`, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(requestPayload || {}),
    timeoutMs,
  });
  if (!response.ok) {
    throw new Error(await readProviderError(response, errorLabel));
  }

  const contentType = String(response.headers?.get?.('content-type') || '')
    .trim()
    .toLowerCase();
  if (!contentType.includes('application/json')) {
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer).toString('base64');
  }

  const payload = await response.json();
  const inlineBase64 = extractInlineBase64Media(payload);
  if (inlineBase64) return inlineBase64;

  const jobId = String(
    payload?.id ||
      payload?.job_id ||
      payload?.jobId ||
      payload?.task_id ||
      payload?.taskId ||
      '',
  ).trim();
  const downloadUrl = String(payload?.download_url || payload?.downloadUrl || '').trim();
  const finalDownloadUrl =
    downloadUrl ||
    (jobId && defaultDownloadPath
      ? `${requestBaseUrl}${defaultDownloadPath.replace(':id', encodeURIComponent(jobId))}`
      : '');
  if (!finalDownloadUrl) {
    throw new Error(`${errorLabel}: provider returned no downloadable media`);
  }

  const deadlineAt = Date.now() + timeoutMs;
  while (Date.now() <= deadlineAt) {
    const fileResponse = await fetchAIProviderJson(finalDownloadUrl, {
      method: 'GET',
      headers: requestHeaders,
      timeoutMs,
    });
    if (fileResponse.status === 202) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, pollIntervalMs);
        unrefTimer(timer);
      });
      continue;
    }
    if (!fileResponse.ok) {
      throw new Error(await readProviderError(fileResponse, errorLabel));
    }
    const fileContentType = String(fileResponse.headers?.get?.('content-type') || '')
      .trim()
      .toLowerCase();
    if (fileContentType.includes('application/json')) {
      const pollPayload = await fileResponse.json();
      const pollInlineBase64 = extractInlineBase64Media(pollPayload);
      if (pollInlineBase64) return pollInlineBase64;
      const status = String(pollPayload?.status || '').trim().toLowerCase();
      if (
        status === AI_PROVIDER_JOB_STATUSES.QUEUED ||
        status === AI_PROVIDER_JOB_STATUSES.PROCESSING
      ) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, pollIntervalMs);
          unrefTimer(timer);
        });
        continue;
      }
      throw new Error(
        String(pollPayload?.error || pollPayload?.message || `${errorLabel}: no media`).trim(),
      );
    }
    const arrayBuffer = await fileResponse.arrayBuffer();
    return Buffer.from(arrayBuffer).toString('base64');
  }
  throw new Error(`${errorLabel}: timed out after ${timeoutMs}ms`);
}

function inferMediaKindFromMimeType(mimeType) {
  const normalized = String(mimeType || '').trim().toLowerCase();
  if (normalized.startsWith('image/')) return 'image';
  if (normalized.startsWith('video/')) return 'video';
  if (normalized.startsWith('audio/')) return 'audio';
  return 'file';
}

function extensionFromMimeType(mimeType, fallback = 'bin') {
  const normalized = String(mimeType || '').trim().toLowerCase();
  if (normalized.includes('png')) return 'png';
  if (normalized.includes('jpeg') || normalized.includes('jpg')) return 'jpg';
  if (normalized.includes('webp')) return 'webp';
  if (normalized.includes('mp4')) return 'mp4';
  if (normalized.includes('mpeg')) return 'mp3';
  if (normalized.includes('wav')) return 'wav';
  if (normalized.includes('json')) return 'json';
  if (normalized.includes('text')) return 'txt';
  return fallback;
}

function extractAssistantMediaItems(payload) {
  if (!payload || typeof payload !== 'object') return [];
  const candidates = [];
  if (Array.isArray(payload.media)) candidates.push(...payload.media);
  if (Array.isArray(payload.tasks)) {
    payload.tasks.forEach((task) => {
      if (task && typeof task === 'object') candidates.push(task);
    });
  }
  if (Array.isArray(payload.executed_actions)) {
    payload.executed_actions.forEach((action) => {
      if (action && typeof action === 'object') candidates.push(action);
    });
  }
  if (payload.download_url || payload.downloadUrl) candidates.push(payload);
  return candidates.filter((item) => item && typeof item === 'object');
}

async function loadContentCreationMediaPayload(mediaRefs) {
  const refs = Array.isArray(mediaRefs) ? mediaRefs : [];
  const media = [];
  for (let i = 0; i < refs.length; i += 1) {
    const ref = refs[i] && typeof refs[i] === 'object' ? refs[i] : null;
    const binaryArtifactId = String(ref && ref.binaryArtifactId || '').trim();
    if (!binaryArtifactId) continue;
    const binary = await getArtifactBinary(binaryArtifactId);
    if (!binary || !binary.buffer) continue;
    const mimeType = String(binary.mimeType || ref.type || '').trim();
    media.push({
      kind: inferMediaKindFromMimeType(mimeType),
      filename: String(ref.name || `media-${i + 1}.${extensionFromMimeType(mimeType)}`).trim(),
      data: Buffer.from(binary.buffer).toString('base64'),
    });
  }
  return media;
}

async function fetchLocalAssistantContentResult({
  requestBaseUrl,
  requestHeaders,
  prompt,
  media,
  contentConfig,
  timeoutMs,
}) {
  const requestPayload = {
    text: prompt,
    async: true,
    auto_confirm: true,
    ...(Array.isArray(media) && media.length ? { media } : {}),
  };
  const response = await fetchAIProviderJson(`${requestBaseUrl}/assistant/request`, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(requestPayload),
    timeoutMs,
  });
  if (!response.ok) {
    throw new Error(await readProviderError(response, 'Local media assistant error'));
  }
  const initial = await response.json();
  const runId = String(initial?.run_id || initial?.id || initial?.task_id || '').trim();
  const initialMedia = extractAssistantMediaItems(initial);
  const initialDownload = initialMedia.find((item) =>
    String(item.download_url || item.downloadUrl || '').trim(),
  );
  if (initialDownload) {
    const downloadUrl = String(initialDownload.download_url || initialDownload.downloadUrl).trim();
    const fileResponse = await fetchAIProviderJson(
      downloadUrl.startsWith('http') ? downloadUrl : `${requestBaseUrl}${downloadUrl}`,
      { method: 'GET', headers: requestHeaders, timeoutMs },
    );
    if (!fileResponse.ok) {
      throw new Error(await readProviderError(fileResponse, 'Local media assistant download error'));
    }
    const mimeType = String(fileResponse.headers?.get?.('content-type') || '').trim();
    const arrayBuffer = await fileResponse.arrayBuffer();
    return {
      base64Data: Buffer.from(arrayBuffer).toString('base64'),
      mimeType: mimeType || String(initialDownload.mime_type || initialDownload.type || 'application/octet-stream'),
      fileName: String(initialDownload.filename || initialDownload.name || '').trim(),
      text: '',
    };
  }
  if (!runId) {
    return {
      base64Data: '',
      mimeType: '',
      fileName: '',
      text: String(initial?.reply || initial?.text || initial?.content || '').trim(),
    };
  }

  const deadlineAt = Date.now() + timeoutMs;
  while (Date.now() <= deadlineAt) {
    const resultResponse = await fetchAIProviderJson(
      `${requestBaseUrl}/assistant/result/${encodeURIComponent(runId)}`,
      {
        method: 'GET',
        headers: requestHeaders,
        timeoutMs,
      },
    );
    if (!resultResponse.ok) {
      throw new Error(await readProviderError(resultResponse, 'Local media assistant result error'));
    }
    const result = await resultResponse.json();
    const status = String(result?.status || '').trim().toLowerCase();
    const mediaItems = extractAssistantMediaItems(result);
    const mediaItem = mediaItems.find((item) =>
      String(item.download_url || item.downloadUrl || '').trim(),
    );
    if (mediaItem) {
      const rawDownloadUrl = String(mediaItem.download_url || mediaItem.downloadUrl || '').trim();
      const downloadUrl = rawDownloadUrl.startsWith('http')
        ? rawDownloadUrl
        : `${requestBaseUrl}${rawDownloadUrl}`;
      const fileResponse = await fetchAIProviderJson(downloadUrl, {
        method: 'GET',
        headers: requestHeaders,
        timeoutMs,
      });
      if (!fileResponse.ok) {
        throw new Error(await readProviderError(fileResponse, 'Local media assistant download error'));
      }
      const mimeType = String(fileResponse.headers?.get?.('content-type') || '').trim();
      const arrayBuffer = await fileResponse.arrayBuffer();
      return {
        base64Data: Buffer.from(arrayBuffer).toString('base64'),
        mimeType: mimeType || String(mediaItem.mime_type || mediaItem.type || 'application/octet-stream'),
        fileName: String(mediaItem.filename || mediaItem.name || '').trim(),
        text: '',
      };
    }
    if (
      status === AI_PROVIDER_JOB_STATUSES.FAILED ||
      status === AI_PROVIDER_JOB_STATUSES.CANCELLED
    ) {
      throw new Error(String(result?.error || result?.message || 'Content creation failed').trim());
    }
    if (
      status === AI_PROVIDER_JOB_STATUSES.DONE ||
      status === AI_PROVIDER_JOB_STATUSES.COMPLETED ||
      status === AI_PROVIDER_JOB_STATUSES.READY
    ) {
      return {
        base64Data: '',
        mimeType: '',
        fileName: '',
        text: String(result?.reply || result?.text || result?.content || '').trim(),
      };
    }
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, contentConfig.pollIntervalMs);
      unrefTimer(timer);
    });
  }
  throw new Error(`Local media assistant timed out after ${timeoutMs}ms`);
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
    if (
      part.type === AI_MESSAGE_PART_TYPES.TEXT ||
      part.type === AI_MESSAGE_PART_TYPES.INPUT_TEXT
    ) {
      const textPart = normalizeGeminiTextPart(part.text);
      if (textPart) parts.push(textPart);
      continue;
    }
    if (part.type === AI_MESSAGE_PART_TYPES.IMAGE_URL) {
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
            if (part.type === AI_MESSAGE_PART_TYPES.TEXT)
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

export function extractLocalArtifactIdFromImageUrl(url) {
  const source = String(url || '').trim();
  if (!source || /^data:/i.test(source)) return '';
  let pathname = source;
  try {
    const parsed = new URL(source);
    pathname = parsed.pathname;
  } catch (_error) {
    pathname = source.split(/[?#]/)[0];
  }
  const match = /^\/(?:api\/)?artifacts\/([^/?#]+)/.exec(pathname);
  if (!match) return '';
  try {
    return decodeURIComponent(match[1] || '').trim();
  } catch (_error) {
    return String(match[1] || '').trim();
  }
}

async function materializeMetaCellsArtifactImageUrl(url, resolveArtifactBinary) {
  const source = String(url || '').trim();
  const artifactId = extractLocalArtifactIdFromImageUrl(source);
  if (!artifactId) return source;
  const binary = await resolveArtifactBinary(artifactId);
  if (!binary || !Buffer.isBuffer(binary.buffer)) {
    throw createNonRetryableJobError('Attached image artifact was not found.', {
      reason: 'artifact_image_not_found',
      artifactId,
    });
  }
  const mimeType =
    String(binary.mimeType || '').trim() || 'application/octet-stream';
  if (mimeType.toLowerCase().indexOf('image/') !== 0) {
    throw createNonRetryableJobError('Attached artifact is not an image.', {
      reason: 'artifact_not_image',
      artifactId,
      mimeType,
    });
  }
  return `data:${mimeType};base64,${binary.buffer.toString('base64')}`;
}

export async function materializeMetaCellsArtifactImagesForProvider(
  messages,
  options = {},
) {
  const source = Array.isArray(messages) ? messages : [];
  const resolveArtifactBinary =
    typeof options.resolveArtifactBinary === 'function'
      ? options.resolveArtifactBinary
      : getArtifactBinary;
  const result = [];
  for (let i = 0; i < source.length; i += 1) {
    const message = source[i] && typeof source[i] === 'object' ? source[i] : {};
    const content = message.content;
    if (!Array.isArray(content)) {
      result.push(message);
      continue;
    }
    const nextContent = [];
    for (let j = 0; j < content.length; j += 1) {
      const part = content[j];
      if (
        part &&
        typeof part === 'object' &&
        part.type === AI_MESSAGE_PART_TYPES.IMAGE_URL &&
        part.image_url &&
        typeof part.image_url === 'object'
      ) {
        nextContent.push({
          ...part,
          image_url: {
            ...part.image_url,
            url: await materializeMetaCellsArtifactImageUrl(
              part.image_url.url,
              resolveArtifactBinary,
            ),
          },
        });
        continue;
      }
      nextContent.push(part);
    }
    result.push({
      ...message,
      content: nextContent,
    });
  }
  return result;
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
      throw new Error(
        `AI provider request to ${formatProviderRequestTarget(url)} timed out after ${timeoutMs}ms`,
      );
    }
    throw new Error(
      `AI provider request to ${formatProviderRequestTarget(url)} failed: ${formatProviderFetchError(error)}`,
    );
  } finally {
    clearTimeout(timeoutId);
  }
}

function formatProviderRequestTarget(url) {
  const source = String(url || '').trim();
  try {
    const parsed = new URL(source);
    return `${parsed.origin}${parsed.pathname}`;
  } catch (_error) {
    return source.replace(/\?.*$/, '') || 'provider endpoint';
  }
}

function formatProviderFetchError(error) {
  const source = error && typeof error === 'object' ? error : {};
  const cause = source.cause && typeof source.cause === 'object' ? source.cause : {};
  const code = String(cause.code || source.code || '').trim();
  const address = String(cause.address || source.address || '').trim();
  const port = String(cause.port || source.port || '').trim();
  const message = String(source.message || error || 'fetch failed').trim();
  const details = [code, address, port].filter(Boolean).join(' ');
  return details ? `${message} (${details})` : message;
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
  const raw = extractAIOutputText(value);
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

function unwrapAIOutputContent(value) {
  if (!value || typeof value !== 'object') return value;
  if (value.__jobResultEnvelope === true) {
    return unwrapAIOutputContent(value.result);
  }
  if (Object.prototype.hasOwnProperty.call(value, 'result')) {
    return unwrapAIOutputContent(value.result);
  }
  if (Object.prototype.hasOwnProperty.call(value, 'content')) {
    return unwrapAIOutputContent(value.content);
  }
  if (value.accepted === true) return '';
  return value;
}

function extractAIOutputText(value, seen = new Set()) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value !== 'object') return '';
  if (seen.has(value)) return '';
  seen.add(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => extractAIOutputText(item, seen))
      .filter(Boolean)
      .join('\n');
  }

  const directKeys = [
    'text',
    'output_text',
    'outputText',
    'response',
    'answer',
    'html',
    'markdown',
  ];
  for (let index = 0; index < directKeys.length; index += 1) {
    const key = directKeys[index];
    if (typeof value[key] === 'string' && value[key].trim()) return value[key];
  }

  if (value.__jobResultEnvelope === true && Object.prototype.hasOwnProperty.call(value, 'result')) {
    return extractAIOutputText(value.result, seen);
  }
  if (value.accepted === true) return '';
  if (Object.prototype.hasOwnProperty.call(value, 'result')) {
    const extracted = extractAIOutputText(value.result, seen);
    if (extracted) return extracted;
  }
  if (Object.prototype.hasOwnProperty.call(value, 'content')) {
    const extracted = extractAIOutputText(value.content, seen);
    if (extracted) return extracted;
  }
  if (value.message && typeof value.message === 'object') {
    const extracted = extractAIOutputText(value.message.content || value.message, seen);
    if (extracted) return extracted;
  }
  if (value.output && typeof value.output === 'object') {
    const extracted = extractAIOutputText(value.output, seen);
    if (extracted) return extracted;
  }
  if (Array.isArray(value.choices)) {
    const extracted = extractAIOutputText(value.choices[0], seen);
    if (extracted) return extracted;
  }
  if (Array.isArray(value.candidates)) {
    const extracted = extractAIOutputText(value.candidates[0], seen);
    if (extracted) return extracted;
  }
  if (Array.isArray(value.parts)) {
    const extracted = extractAIOutputText(value.parts, seen);
    if (extracted) return extracted;
  }

  try {
    return JSON.stringify(value);
  } catch (_error) {
    return '';
  }
}

function normalizeWebsiteContextArtifacts(value) {
  return (Array.isArray(value) ? value : [])
    .map((item) => {
      const source = item && typeof item === 'object' ? item : {};
      const artifactId = String(source.artifactId || '').trim();
      if (!artifactId) return null;
      return {
        artifactId,
        name: String(source.name || '').trim(),
        type: String(source.type || '').trim(),
        kind: String(source.kind || '').trim(),
        cellRef: String(source.cellRef || '').trim(),
        placeholder:
          String(source.placeholder || '').trim() ||
          `{{WEBSITE_ASSET:${artifactId}}}`,
      };
    })
    .filter(Boolean);
}

function buildPublicWebsiteAssetPath(queueMeta, artifactId) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : {};
  const sheetDocumentId = String(meta.sheetDocumentId || '').trim();
  const activeSheetId = String(meta.activeSheetId || '').trim();
  const sourceCellId = String(meta.sourceCellId || '').trim().toUpperCase();
  const id = String(artifactId || '').trim();
  if (!sheetDocumentId || !activeSheetId || !sourceCellId || !id) return '';
  return (
    '/public/website-asset/' +
    encodeURIComponent(sheetDocumentId) +
    '/' +
    encodeURIComponent(activeSheetId) +
    '/' +
    encodeURIComponent(sourceCellId) +
    '/' +
    encodeURIComponent(id)
  );
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildWebsiteAssetPathPattern(fileNamePattern) {
  return `(?:\\.?\\/)?WEBSITE_ASSET\\/${fileNamePattern}`;
}

function replaceWebsiteAssetPathReferences(html, fileNamePattern, replacement) {
  const assetPathPattern = buildWebsiteAssetPathPattern(fileNamePattern);
  let next = html.replace(
    new RegExp(`((?:src|href)\\s*=\\s*["'])${assetPathPattern}(["'])`, 'gi'),
    `$1${replacement}$2`,
  );
  next = next.replace(
    new RegExp(`url\\(\\s*(["']?)${assetPathPattern}\\1\\s*\\)`, 'gi'),
    `url(${replacement})`,
  );
  return next;
}

function stripUnresolvedWebsiteAssetReferences(html) {
  return html
    .replace(
      /<img\b[^>]*(?:src|srcset)\s*=\s*["'][^"']*(?:\.?\/)?WEBSITE_ASSET\/[^"']*["'][^>]*>/gi,
      '',
    )
    .replace(
      /((?:src|href)\s*=\s*["'])(?:\.?\/)?WEBSITE_ASSET\/[^"']+(["'])/gi,
      '$1#$2',
    )
    .replace(
      /url\(\s*(["']?)(?:\.?\/)?WEBSITE_ASSET\/[^)'"]+\1\s*\)/gi,
      'none',
    );
}

function replaceWebsiteAssetPlaceholders(content, artifacts, queueMeta) {
  let html = String(content == null ? '' : content);
  const replacements = [];
  normalizeWebsiteContextArtifacts(artifacts).forEach((artifact) => {
    const replacement = buildPublicWebsiteAssetPath(queueMeta, artifact.artifactId);
    if (!replacement) return;
    replacements.push(replacement);
    [
      artifact.placeholder,
      `{{WEBSITE_ASSET:${artifact.artifactId}}}`,
    ]
      .filter(Boolean)
      .forEach((placeholder) => {
        html = html.split(placeholder).join(replacement);
      });
    const name = String(artifact.name || '').trim();
    if (!name) return;
    html = html.replace(
      new RegExp(`((?:src|href)\\s*=\\s*["'])${escapeRegExp(name)}(["'])`, 'gi'),
      `$1${replacement}$2`,
    );
    html = replaceWebsiteAssetPathReferences(html, escapeRegExp(name), replacement);
  });
  if (replacements.length === 1) {
    html = replaceWebsiteAssetPathReferences(
      html,
      `[^"'\\s>)]+`,
      replacements[0],
    );
  }
  return stripUnresolvedWebsiteAssetReferences(html);
}

function normalizeGeneratedWebsiteHtml(content, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const unwrapped = unwrapAIOutputContent(content);
  let source = extractAIOutputText(unwrapped).trim();
  const attachment = parseAttachmentSourceValue(source);
  if (attachment && typeof attachment.content === 'string') {
    source = attachment.content;
  }
  source = source
    .replace(/^```(?:html)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  source = replaceWebsiteAssetPlaceholders(
    source,
    opts.websiteContextArtifacts,
    opts.queueMeta,
  );
  const lower = source.toLowerCase();
  const doctypeIndex = lower.indexOf('<!doctype');
  const htmlIndex = lower.indexOf('<html');
  let startIndex = -1;
  if (doctypeIndex >= 0 && htmlIndex >= 0) {
    startIndex = Math.min(doctypeIndex, htmlIndex);
  } else {
    startIndex = doctypeIndex >= 0 ? doctypeIndex : htmlIndex;
  }
  if (startIndex > 0) source = source.slice(startIndex).trim();
  const endIndex = source.toLowerCase().lastIndexOf('</html>');
  if (endIndex >= 0) source = source.slice(0, endIndex + 7).trim();
  if (!/^<!doctype/i.test(source) && !/^<html[\s>]/i.test(source)) {
    source =
      '<!doctype html><html lang="en"><head><meta charset="utf-8" />' +
      '<meta name="viewport" content="width=device-width, initial-scale=1" />' +
      '<title>Generated website</title></head><body>' +
      source +
      '</body></html>';
  }
  return source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*'[^']*'/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*[^\s>]+/gi, '');
}

function buildWebsiteAttachmentSource(content, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const websiteContextArtifacts = normalizeWebsiteContextArtifacts(
    opts.websiteContextArtifacts,
  );
  return buildAttachmentSourceValue({
    name: 'website.html',
    type: 'text/html; charset=utf-8',
    content: normalizeGeneratedWebsiteHtml(content, opts),
    encoding: 'utf8',
    generated: true,
    generatedAs: 'WEBSITE',
    ...(websiteContextArtifacts.length ? { websiteContextArtifacts } : {}),
  });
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

function coerceAIOutputForFormat(content, outputFormat, options) {
  const format = normalizeAIOutputFormat(outputFormat);
  const unwrappedContent = unwrapAIOutputContent(content);
  const rawContent = extractAIOutputText(unwrappedContent);
  const attachment = parseAttachmentSourceValue(rawContent);
  if (attachment) return buildAttachmentSourceValue(attachment);
  if (format === 'html_attachment') {
    return buildWebsiteAttachmentSource(rawContent, options);
  }
  const normalizedContent = normalizeAIOutputText(unwrappedContent);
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

  if (provider.type === AI_PROVIDER_TYPES.DEEPSEEK) {
    const model = String(provider.model || 'deepseek-chat');
    cachedModel = { providerKey, model };
    log('model.provider_default', { model, provider: provider.type });
    return model;
  }

  if (provider.type === AI_PROVIDER_TYPES.OPENAI) {
    const model = String(provider.model || 'gpt-4.1-mini');
    cachedModel = { providerKey, model };
    log('model.provider_default', { model, provider: provider.type });
    return model;
  }

  if (provider.type === AI_PROVIDER_TYPES.GROK) {
    const model = String(provider.model || 'grok-3-mini');
    cachedModel = { providerKey, model };
    log('model.provider_default', { model, provider: provider.type });
    return model;
  }

  if (provider.type === AI_PROVIDER_TYPES.NVIDIA) {
    const model = String(provider.model || 'meta/llama-3.1-70b-instruct');
    cachedModel = { providerKey, model };
    log('model.provider_default', { model, provider: provider.type });
    return model;
  }

  if (provider.type === AI_PROVIDER_TYPES.GEMINI) {
    const model = String(provider.model || 'gemini-flash-latest');
    cachedModel = { providerKey, model };
    log('model.provider_default', { model, provider: provider.type });
    return model;
  }

  if (provider.type === AI_PROVIDER_TYPES.BEDROCK && isNativeBedrockProvider(provider)) {
    const model = getBedrockModelId(provider);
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
    provider.type === AI_PROVIDER_TYPES.LM_STUDIO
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

function buildTaskKeyPayload(payload, queueMeta) {
  const sourcePayload = payload && typeof payload === 'object' ? payload : {};
  if (!queueMeta || !queueMeta.queueIdentity) return sourcePayload;
  const sourceQueueMeta =
    sourcePayload.queueMeta && typeof sourcePayload.queueMeta === 'object'
      ? sourcePayload.queueMeta
      : queueMeta;
  return {
    messages: Array.isArray(sourcePayload.messages)
      ? sourcePayload.messages.map((message) => ({
          role: String((message && message.role) || 'user'),
          content:
            message && Object.prototype.hasOwnProperty.call(message, 'content')
              ? message.content
              : '',
        }))
      : [],
    prompt: Object.prototype.hasOwnProperty.call(sourcePayload, 'prompt')
      ? String(sourcePayload.prompt || '')
      : '',
    cacheKey: Object.prototype.hasOwnProperty.call(sourcePayload, 'cacheKey')
      ? String(sourcePayload.cacheKey || '')
      : '',
    fileName: Object.prototype.hasOwnProperty.call(sourcePayload, 'fileName')
      ? String(sourcePayload.fileName || '')
      : '',
    referenceImage: normalizeVideoReferenceImage(sourcePayload.referenceImage),
    durationSeconds:
      Number.isFinite(Number(sourcePayload.durationSeconds)) &&
      Number(sourcePayload.durationSeconds) > 0
        ? Math.round(Number(sourcePayload.durationSeconds))
        : null,
    queueMeta: {
      queueIdentity: String(queueMeta.queueIdentity || ''),
      formulaKind: String(sourceQueueMeta.formulaKind || ''),
      outputFormat: String(sourceQueueMeta.outputFormat || ''),
      preparedCacheKey: String(sourceQueueMeta.preparedCacheKey || ''),
      preparedCacheKind: String(sourceQueueMeta.preparedCacheKind || ''),
      aiProviderOverride:
        sourceQueueMeta.aiProviderOverride &&
        typeof sourceQueueMeta.aiProviderOverride === 'object'
          ? sourceQueueMeta.aiProviderOverride
          : null,
      virtualFormula:
        sourceQueueMeta.virtualFormula &&
        typeof sourceQueueMeta.virtualFormula === 'object'
          ? sourceQueueMeta.virtualFormula
          : null,
      forceRefresh: sourceQueueMeta.forceRefresh === true,
      refreshNonce:
        sourceQueueMeta.forceRefresh === true
          ? String(sourceQueueMeta.refreshNonce || '')
          : '',
    },
  };
}

function collectPromptDependencyCellIds(dependencies, formulaEngine) {
  const items = Array.isArray(dependencies) ? dependencies : [];
  const cellIds = new Set();
  items.forEach((dependency) => {
    if (!dependency || typeof dependency !== 'object') return;
    const kind = String(dependency.kind || '').trim().toLowerCase();
    if (kind === 'cell') {
      const cellId = String(dependency.cellId || '').trim().toUpperCase();
      if (cellId) cellIds.add(cellId);
      return;
    }
    if (kind !== 'region') return;
    if (
      !formulaEngine ||
      typeof formulaEngine.enumerateRegionCellIds !== 'function'
    ) {
      return;
    }
    formulaEngine
      .enumerateRegionCellIds(dependency.startCellId, dependency.endCellId)
      .forEach((cellId) => {
        const normalized = String(cellId || '').trim().toUpperCase();
        if (normalized) cellIds.add(normalized);
      });
  });
  return Array.from(cellIds);
}

async function findActiveAIJobForPromptDependencies(
  queueMeta,
  dependencies,
  formulaEngine,
) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  if (!meta || !meta.sheetDocumentId || !meta.activeSheetId) return null;
  const sourceCellId = String(meta.sourceCellId || '').trim().toUpperCase();
  const dependencyCellIds = collectPromptDependencyCellIds(
    dependencies,
    formulaEngine,
  ).filter((cellId) => cellId && cellId !== sourceCellId);
  if (!dependencyCellIds.length) return null;
  const since = new Date(Date.now() - 60 * 60 * 1000);
  try {
    return await Jobs.findOneAsync(
      {
        type: 'ai.request_chat',
        status: {
          $in: [
            JOB_STATUS.QUEUED,
            JOB_STATUS.LEASED,
            JOB_STATUS.RUNNING,
            JOB_STATUS.RETRYING,
          ],
        },
        'payload.queueMeta.sheetDocumentId': String(meta.sheetDocumentId || ''),
        'payload.queueMeta.activeSheetId': String(meta.activeSheetId || ''),
        'payload.queueMeta.sourceCellId': { $in: dependencyCellIds },
        createdAt: { $gte: since },
      },
      { sort: { createdAt: -1 } },
    );
  } catch (error) {
    if (
      String(error && error.message).includes(
        'Postgres database not connected',
      )
    ) {
      return null;
    }
    throw error;
  }
}

function createTaskKey(type, payload, queueMeta) {
  const payloadText = JSON.stringify(buildTaskKeyPayload(payload, queueMeta));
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
    getVirtualFormulaQueueIdentitySuffix(meta),
  ].join(':');
}

function isTaskSourceLocked(task) {
  const key = createSourceLockKey(task && task.queueMeta);
  if (!key || !aiLockedSources.has(key)) return false;
  const state = aiLockStateByKey.get(key);
  const taskOwner = String(
    task && task.queueMeta && task.queueMeta.editLockOwnerId
      ? task.queueMeta.editLockOwnerId
      : '',
  );
  if (
    taskOwner &&
    state &&
    state.locked === true &&
    String(state.owner || '') === taskOwner
  ) {
    return false;
  }
  return true;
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
    getVirtualFormulaQueueIdentitySuffix(queueMeta),
  ].join(':');
}

function getVirtualFormulaQueueIdentitySuffix(queueMeta) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  const virtualFormula =
    meta && meta.virtualFormula && typeof meta.virtualFormula === 'object'
      ? meta.virtualFormula
      : null;
  if (!virtualFormula) return '';
  const runId = String(virtualFormula.runId || '').trim();
  const rootIdentity = [
    String(virtualFormula.sheetDocumentId || meta.sheetDocumentId || '').trim(),
    String(virtualFormula.activeSheetId || meta.activeSheetId || '').trim(),
    String(virtualFormula.rootCellId || virtualFormula.sourceCellId || '').trim().toUpperCase(),
  ]
    .filter(Boolean)
    .join(':');
  const definitionId = String(
    virtualFormula.definitionId || virtualFormula.definitionName || '',
  ).trim();
  return ['vf', runId || rootIdentity, definitionId].filter(Boolean).join(':');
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
  const queueIdentity =
    String(meta.queueIdentity || '').trim() || createQueueIdentity(meta);
  if (queueIdentity) {
    return {
      type: 'ai.request_chat',
      'payload.queueMeta.queueIdentity': queueIdentity,
    };
  }
  const selector = {
    type: 'ai.request_chat',
    'payload.queueMeta.sheetDocumentId': String(meta.sheetDocumentId || '').trim(),
    'payload.queueMeta.activeSheetId': String(meta.activeSheetId || '').trim(),
    'payload.queueMeta.sourceCellId': String(meta.sourceCellId || '')
      .trim()
      .toUpperCase(),
    'payload.queueMeta.formulaKind': String(meta.formulaKind || '').trim(),
  };
  const virtualFormula =
    meta.virtualFormula && typeof meta.virtualFormula === 'object'
      ? meta.virtualFormula
      : null;
  if (virtualFormula) {
    selector['payload.queueMeta.virtualFormula.runId'] = String(
      virtualFormula.runId || '',
    ).trim();
    selector['payload.queueMeta.virtualFormula.rootCellId'] = String(
      virtualFormula.rootCellId || virtualFormula.sourceCellId || '',
    )
      .trim()
      .toUpperCase();
    selector['payload.queueMeta.virtualFormula.definitionId'] = String(
      virtualFormula.definitionId || '',
    ).trim();
  } else {
    selector['payload.queueMeta.virtualFormula'] = { $exists: false };
  }
  return selector;
}

function buildAIChatEnqueueLockKey(queueMeta) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : {};
  return (
    String(meta.queueIdentity || '').trim() ||
    [
      String(meta.sheetDocumentId || '').trim(),
      String(meta.activeSheetId || '').trim(),
      String(meta.sourceCellId || '').trim().toUpperCase(),
      String(meta.formulaKind || '').trim(),
    ]
      .filter(Boolean)
      .join(':')
  );
}

async function withAIChatEnqueueLock(queueMeta, fn) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  if (
    !meta ||
    !meta.sheetDocumentId ||
    !meta.activeSheetId ||
    !meta.sourceCellId ||
    !meta.formulaKind
  ) {
    return typeof fn === 'function' ? fn() : null;
  }
  const key = buildAIChatEnqueueLockKey(meta);
  if (!key) return typeof fn === 'function' ? fn() : null;
  const previous = aiChatEnqueueQueues.get(key) || Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(() => (typeof fn === 'function' ? fn() : null));
  aiChatEnqueueQueues.set(
    key,
    next.finally(() => {
      if (aiChatEnqueueQueues.get(key) === next) {
        aiChatEnqueueQueues.delete(key);
      }
    }),
  );
  return next;
}

function getJobQueueMetaSourceVersion(job) {
  const payload = job && job.payload && typeof job.payload === 'object'
    ? job.payload
    : {};
  const queueMeta = payload.queueMeta && typeof payload.queueMeta === 'object'
    ? payload.queueMeta
    : {};
  return Number(queueMeta.sourceVersion) || 0;
}

function getJobQueueMeta(job) {
  const payload = job && job.payload && typeof job.payload === 'object'
    ? job.payload
    : {};
  return payload.queueMeta && typeof payload.queueMeta === 'object'
    ? payload.queueMeta
    : {};
}

export function shouldSupersedeAIJobForSameCell(currentJob, newerJob) {
  if (!currentJob || !newerJob) return false;
  const currentJobId = String(currentJob._id || '').trim();
  const newerJobId = String(newerJob._id || '').trim();
  if (currentJobId && newerJobId && currentJobId === newerJobId) return false;

  const currentDedupeKey = String(currentJob.dedupeKey || '').trim();
  const newerDedupeKey = String(newerJob.dedupeKey || '').trim();
  if (currentDedupeKey && newerDedupeKey && currentDedupeKey === newerDedupeKey) {
    return false;
  }

  const currentSourceVersion = getJobQueueMetaSourceVersion(currentJob);
  const newerSourceVersion = getJobQueueMetaSourceVersion(newerJob);
  if (currentSourceVersion && newerSourceVersion) {
    if (newerSourceVersion > currentSourceVersion) return true;
    if (newerSourceVersion < currentSourceVersion) return false;
  }
  return true;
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
      if (dependency.kind === WORKBOOK_OBJECT_KINDS.CELL) {
        return (
          change.kind === WORKBOOK_OBJECT_KINDS.CELL &&
          String(change.sheetId || '') === String(dependency.sheetId || '') &&
          String(change.cellId || '').toUpperCase() ===
            String(dependency.cellId || '').toUpperCase()
        );
      }

      if (
        dependency.kind === WORKBOOK_OBJECT_KINDS.REGION &&
        change.kind === WORKBOOK_OBJECT_KINDS.CELL
      ) {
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

function buildRuntimeVirtualFormulaOverridesFromQueueMeta(
  formulaEngine,
  queueMeta,
) {
  const engine =
    formulaEngine && typeof formulaEngine === 'object' ? formulaEngine : null;
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  const virtualFormula =
    meta && meta.virtualFormula && typeof meta.virtualFormula === 'object'
      ? meta.virtualFormula
      : null;
  if (
    virtualFormula &&
    virtualFormula.inputOverrides &&
    typeof virtualFormula.inputOverrides === 'object'
  ) {
    return virtualFormula.inputOverrides;
  }
  if (
    !engine ||
    !virtualFormula ||
    typeof engine.getAvailableVirtualFormulaDefinitions !== 'function' ||
    typeof engine.buildVirtualFormulaOverrides !== 'function'
  ) {
    return null;
  }

  const definitions = engine.getAvailableVirtualFormulaDefinitions();
  const definitionName = String(
    virtualFormula.definitionName || virtualFormula.definitionId || '',
  )
    .trim()
    .toUpperCase();
  const definitionSheetId = String(virtualFormula.definitionSheetId || '').trim();
  const definitionCellId = String(virtualFormula.definitionCellId || '')
    .trim()
    .toUpperCase();
  let definition =
    definitionName &&
    definitions &&
    Object.prototype.hasOwnProperty.call(definitions, definitionName)
      ? definitions[definitionName]
      : null;

  if (!definition && definitions && definitionSheetId && definitionCellId) {
    definition = Object.values(definitions).find((item) => {
      const source = item && typeof item === 'object' ? item : {};
      return (
        String(source.sheetId || '').trim() === definitionSheetId &&
        String(source.cellId || '').trim().toUpperCase() === definitionCellId
      );
    });
  }

  if (!definition) return null;
  return engine.buildVirtualFormulaOverrides(
    definition,
    Array.isArray(virtualFormula.args) ? virtualFormula.args : [],
  );
}

async function buildQueuedPayload(queueMeta) {
  if (!queueMeta) return null;
  const virtualFormula =
    queueMeta && queueMeta.virtualFormula && typeof queueMeta.virtualFormula === 'object'
      ? queueMeta.virtualFormula
      : null;
  const portableWorkbookSnapshot =
    virtualFormula &&
    virtualFormula.portableWorkbookSnapshot &&
    typeof virtualFormula.portableWorkbookSnapshot === 'object'
      ? virtualFormula.portableWorkbookSnapshot
      : null;
  if (virtualFormula && virtualFormula.selfContained === true && !portableWorkbookSnapshot) {
    throw new AppError(
      'virtual-formula-snapshot-missing',
      'Cannot build AI payload for a self-contained virtual formula without a portable workbook snapshot',
    );
  }
  const workbookData = portableWorkbookSnapshot
    ? buildQueuedWorkbookFromPortableSnapshot(portableWorkbookSnapshot)
    : await loadWorkbookForQueueMeta(queueMeta);
  if (!workbookData) return null;
  const settingsContext = await getAISettingsContextFromQueueMeta(queueMeta);

  const rawStorage = new WorkbookStorageAdapter(workbookData, {
    sheetDocumentId: String(queueMeta.sheetDocumentId || ''),
  });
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
    await loadInstalledVirtualFormulaDefinitionsForAI('local-runtime');
  const sourceSheetId = String(queueMeta.activeSheetId || '');
  const sourceCellId = String(queueMeta.sourceCellId || '').toUpperCase();
  const promptTemplate = String(queueMeta.promptTemplate || '');
  const outputFormat =
    sourceSheetId && sourceCellId
      ? String(storageService.getCellFormat(sourceSheetId, sourceCellId) || CONTENT_KINDS.TEXT)
      : CONTENT_KINDS.TEXT;
  const sourceRawValue =
    sourceSheetId && sourceCellId
      ? String(storageService.getCellValue(sourceSheetId, sourceCellId) || '')
      : '';
  const runtimeOptions = {
    channelPayloads,
    aiPromptSourceCellId: sourceCellId,
    aiOutputFormatMode:
      queueMeta.formulaKind === FORMULA_RESULT_KINDS.ASK ? CONTENT_KINDS.VALUE : '',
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
  } else {
    const queuedVirtualFormulaOverrides =
      buildRuntimeVirtualFormulaOverridesFromQueueMeta(formulaEngine, queueMeta);
    if (queuedVirtualFormulaOverrides) {
      runtimeOptions.virtualFormulaOverrides = queuedVirtualFormulaOverrides;
    }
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
    const activeDependencyJobPromise = findActiveAIJobForPromptDependencies(
      queueMeta,
      dependencies,
      formulaEngine,
    );
    return Promise.resolve(activeDependencyJobPromise).then((activeDependencyJob) => {
    if (activeDependencyJob) {
      return {
        blockedByDependencies: true,
        blockedReason: 'Waiting for AI dependencies',
        dependencies,
      };
    }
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
    if (
      typeof formulaEngine.preparedAIPromptHasPendingDependency === 'function' &&
      formulaEngine.preparedAIPromptHasPendingDependency(prepared)
    ) {
      return {
        blockedByDependencies: true,
        blockedReason: String(dependencyMessage || 'Waiting for dependencies').trim(),
        dependencies,
      };
    }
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

    if (queueMeta.formulaKind === FORMULA_RESULT_KINDS.LIST) {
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
        cacheKind: FORMULA_RESULT_KINDS.LIST,
      }));
    }

    if (queueMeta.formulaKind === FORMULA_RESULT_KINDS.TABLE) {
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
        cacheKind: FORMULA_RESULT_KINDS.TABLE,
      }));
    }

    if (queueMeta.formulaKind === 'person') {
      const messages = [];
      if (prepared.systemPrompt)
        messages.push({ role: 'system', content: prepared.systemPrompt });
      messages.push({
        role: 'system',
        content: getPersonProfileSystemPrompt(),
      });
      messages.push({
        role: 'user',
        content: buildUserContent(prepared.userPrompt),
      });
      return enrich(messages).then((result) => {
        const cacheKey =
          'AI_PERSON_CACHE:' +
          String(prepared.systemPrompt || '') +
          '\n---\n' +
          getPersonProfileSystemPrompt() +
          '\n---\n' +
          String(prepared.userPrompt || '');
        return {
          ...result,
          cacheKey,
          cacheKind: FORMULA_RESULT_KINDS.ASK,
          outputFormat,
          cachedContent: String(storageService.getCacheValue(cacheKey) || ''),
        };
      });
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
        cacheKind: FORMULA_RESULT_KINDS.ASK,
        outputFormat,
        cachedContent: String(storageService.getCacheValue(cacheKey) || ''),
      };
    });
    });
  });
}

function buildJobResultEnvelope(result, resultMeta) {
  return {
    __jobResultEnvelope: true,
    result,
    resultMeta: {
      ...(resultMeta && typeof resultMeta === 'object' ? resultMeta : {}),
    },
  };
}

async function applyTaskResult(task, rebuiltPayloadMeta, finalContent, options = {}) {
  const resultReason = String(options && options.resultReason ? options.resultReason : 'provider_fetch');
  const hydratedFinalContent = await hydrateJobPayloadValue(finalContent);
  const normalizedFinalContent = coerceAIOutputForFormat(
    hydratedFinalContent,
    rebuiltPayloadMeta && rebuiltPayloadMeta.outputFormat,
    {
      websiteContextArtifacts:
        (rebuiltPayloadMeta && rebuiltPayloadMeta.websiteContextArtifacts) ||
        (task && task.queueMeta && task.queueMeta.websiteContextArtifacts),
      queueMeta: task && task.queueMeta,
    },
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
  var sheetResultApplied = true;
  if (task.queueMeta && task.queueMeta.sheetDocumentId) {
    const newerJob = await findNewerJobForQueueMeta(
      {
        _id: String(task && task._id ? task._id : ''),
        dedupeKey: String(task && task.key ? task.key : ''),
        payload: {
          queueMeta: task.queueMeta,
        },
        createdAt: task && task.createdAt ? task.createdAt : null,
      },
      task.queueMeta,
    );
    if (newerJob) {
      log('method.ai.requestChat.skip_stale_apply', {
        jobId: String(task && task._id ? task._id : ''),
        dedupeKey: String(task && task.key ? task.key : ''),
        newerJobId: String(newerJob._id || ''),
        newerDedupeKey: String(newerJob.dedupeKey || ''),
        newerStatus: String(newerJob.status || ''),
        sourceCellId: String(task.queueMeta.sourceCellId || '').toUpperCase(),
      });
      return buildJobResultEnvelope(normalizedFinalContent, {
        reason: 'skip_stale_newer_job',
        providerFetch: resultReason === 'provider_fetch',
        appliedToSheet: false,
        anomaly: true,
      });
    }
  }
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
      const hookResult = await applyQueuedSheetResultHook(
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
          resultMeta:
            options && options.resultMeta && typeof options.resultMeta === 'object'
              ? {
                  ...options.resultMeta,
                  reason: resultReason,
                  providerFetch: resultReason === 'provider_fetch',
                }
              : {
                  reason: resultReason,
                  providerFetch: resultReason === 'provider_fetch',
                },
        },
      );
      if (hookResult === null || hookResult === false) {
        sheetResultApplied = false;
      }
    } catch (hookError) {
      log('method.ai.requestChat.apply_result.error', {
        message:
          hookError && hookError.message
            ? hookError.message
            : String(hookError),
        sourceCellId: String(task.queueMeta.sourceCellId || '').toUpperCase(),
        debugTraceId,
      });
      throw hookError;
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
    if (!sheetResultApplied) {
      log('method.ai.requestChat.skip_stale_completed_event', {
        jobId: String(task && task._id ? task._id : ''),
        dedupeKey: String(task && task.key ? task.key : ''),
        sourceCellId: String(task.queueMeta.sourceCellId || '').toUpperCase(),
        sourceVersion: Number(task.queueMeta.sourceVersion) || 0,
      });
      return buildJobResultEnvelope(normalizedFinalContent, {
        reason: 'sheet_result_not_applied',
        providerFetch: resultReason === 'provider_fetch',
        appliedToSheet: false,
        anomaly: true,
      });
    }
    var latestWorkbook = null;
    try {
      latestWorkbook = await loadWorkbookForQueueMeta(task.queueMeta);
      var changedCellIds = await collectChangedCellIdsForQueueMeta(
        task.queueMeta,
        latestWorkbook,
      );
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
    } catch (_error) {
      changedCellIds = await collectChangedCellIdsForQueueMeta(task.queueMeta);
    }
    publishWorkbookEvent({
      type: 'workbook.ai.completed',
      sheetDocumentId: task.queueMeta.sheetDocumentId,
      activeSheetId: task.queueMeta.activeSheetId,
      debugTraceId,
      changedCellIds: changedCellIds,
      sourceCellId: task.queueMeta.sourceCellId,
      formulaKind: task.queueMeta.formulaKind,
      status: JOB_STATUS.COMPLETED,
      resultReason,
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
  return buildJobResultEnvelope(normalizedFinalContent, {
    reason: resultReason,
    cacheKind:
      rebuiltPayloadMeta && rebuiltPayloadMeta.cacheKind
        ? String(rebuiltPayloadMeta.cacheKind)
        : '',
    providerFetch: resultReason === 'provider_fetch',
    appliedToSheet: sheetResultApplied,
    ...(options && options.resultMeta && typeof options.resultMeta === 'object'
      ? options.resultMeta
      : {}),
  });
}

async function getResolvedSourceCellValue(queueMeta, options = {}) {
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

  const workbookData = await loadWorkbookForQueueMeta(queueMeta, options);
  if (!workbookData) return '';

  const rawStorage = new WorkbookStorageAdapter(workbookData, {
    sheetDocumentId: String(queueMeta.sheetDocumentId || ''),
  });
  const storageService = new StorageService(rawStorage);
  const state = normalizeCellStatusCode(
    storageService.getCellState(
      queueMeta.activeSheetId,
      queueMeta.sourceCellId,
    ),
    CELL_STATUSES.EMPTY,
  );
  if (state !== CELL_STATUSES.RESOLVED) return '';
  const rawValue = String(
    storageService.getCellValue(
      queueMeta.activeSheetId,
      queueMeta.sourceCellId,
    ) || '',
  );
  if (parseAttachmentSourceValue(rawValue)) return rawValue;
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

function extractPreparedPromptText(payloadMeta) {
  const messages = Array.isArray(payloadMeta && payloadMeta.messages)
    ? payloadMeta.messages
    : [];
  if (!messages.length) return '';
  const message = messages[messages.length - 1] || {};
  const content = Object.prototype.hasOwnProperty.call(message, 'content')
    ? message.content
    : '';
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') return String(part.text || '');
        return '';
      })
      .join('')
      .trim();
  }
  return '';
}

export function isInvalidResolvedCellText(value) {
  const normalized = String(value == null ? '' : value).trim();
  return (
    normalized === '[object Object]' ||
    normalized === '[object Promise]' ||
    normalized === '[object AsyncFunction]' ||
    normalized === '[object Function]' ||
    /^[\$€£]?\s*1[0-9]{12}$/.test(normalized)
  );
}

function isScalarOnlyResolvedCellText(value) {
  const normalized = String(value == null ? '' : value)
    .trim()
    .replace(/\s+/g, ' ');
  if (!normalized) return false;
  return /^[\$€£]?\s*-?\d[\d,\s]*(?:\.\d+)?\s*(?:%|percent)?$/i.test(normalized);
}

function isQueueMetaExpectingScalarResult(queueMeta) {
  const promptText = String(
    (queueMeta && (queueMeta.promptTemplate || queueMeta.sourceText)) || '',
  ).toLowerCase();
  return /\b(percentage|percent|market size|total market|how many|how much|count|number|amount|price|budget|revenue|cost|salary|score|rate|ratio|estimate|assess|asses)\b/.test(promptText);
}

function isQueueMetaExpectingDescriptiveResult(queueMeta) {
  const promptText = String(
    (queueMeta && (queueMeta.promptTemplate || queueMeta.sourceText)) || '',
  ).toLowerCase();
  if (!promptText || isQueueMetaExpectingScalarResult(queueMeta)) return false;
  return /\b(describe|list|suggest|analy[sz]e|prepare|what are|top\s+\d|icps?|competitors?|benefits?|partnerships?|business plan|landing page|gtm|usecase|solution|industry)\b/.test(promptText);
}

function hasQueueMetaResultShapeContext(queueMeta) {
  return !!String(
    (queueMeta && (queueMeta.promptTemplate || queueMeta.sourceText)) || '',
  ).trim();
}

export function isInvalidResolvedCellTextForQueueMeta(value, queueMeta) {
  if (isInvalidResolvedCellText(value)) return true;
  return (
    isScalarOnlyResolvedCellText(value) &&
    isQueueMetaExpectingDescriptiveResult(queueMeta)
  );
}

export function isResolvedValueOnlyPreparedPrompt(currentValue, payloadMeta) {
  const normalizedCurrentValue = String(currentValue || '').trim();
  if (!normalizedCurrentValue) return false;
  const preparedPromptText = extractPreparedPromptText(payloadMeta);
  return !!preparedPromptText && normalizedCurrentValue === preparedPromptText;
}

async function shouldSkipQueuedResolvedTask(queueMeta, payloadMeta = null, options = {}) {
  if (!queueMeta || queueMeta.forceRefresh === true) return false;
  if (await isQueuedResolvedTaskDependencySignatureStale(queueMeta, options)) {
    return false;
  }
  const currentValue = String(
    await getResolvedSourceCellValue(queueMeta, options) || '',
  ).trim();
  if (!currentValue) return false;
  if (isInvalidResolvedCellTextForQueueMeta(currentValue, queueMeta)) return false;
  if (isResolvedValueOnlyPreparedPrompt(currentValue, payloadMeta)) return false;
  const attachment = parseAttachmentSourceValue(currentValue);
  if (attachment) {
    if (getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.PENDING) {
      return false;
    }
    if (getAttachmentLifecycle(attachment) !== ARTIFACT_LIFECYCLES.MATERIALIZED) {
      return false;
    }
  }
  if (isRuntimePendingPlaceholder(currentValue)) {
    return false;
  }
  return true;
}

async function isQueuedResolvedTaskDependencySignatureStale(queueMeta, options = {}) {
  if (!queueMeta || !queueMeta.activeSheetId || !queueMeta.sourceCellId) {
    return false;
  }
  const workbookData = await loadWorkbookForQueueMeta(queueMeta, options);
  if (!workbookData) return false;
  const sourceCell = getWorkbookCellRecord(
    workbookData,
    String(queueMeta.activeSheetId || ''),
    String(queueMeta.sourceCellId || '').toUpperCase(),
  );
  const signatureText = String(
    sourceCell && sourceCell.dependencySignature
      ? sourceCell.dependencySignature
      : '',
  ).trim();
  if (!signatureText) return false;
  let signature = null;
  try {
    signature = JSON.parse(signatureText);
  } catch (_error) {
    return false;
  }
  const cells = Array.isArray(signature && signature.cells)
    ? signature.cells
    : [];
  for (let index = 0; index < cells.length; index += 1) {
    const dep = cells[index] || {};
    const depSheetId = String(dep.sheetId || '').trim();
    const depCellId = String(dep.cellId || '').trim().toUpperCase();
    if (!depSheetId || !depCellId) continue;
    const current = getWorkbookCellRecord(workbookData, depSheetId, depCellId);
    if (!current) return true;
    if (
      Number(dep.sourceVersion) &&
      Number(dep.sourceVersion) !==
        (Number(current.sourceVersion) || Number(current.version) || 0)
    ) {
      return true;
    }
    if (
      Number(dep.computedVersion) &&
      Number(dep.computedVersion) !== (Number(current.computedVersion) || 0)
    ) {
      return true;
    }
    if (
      Number(dep.dependencyVersion) &&
      Number(dep.dependencyVersion) !== (Number(current.dependencyVersion) || 0)
    ) {
      return true;
    }
  }
  return false;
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

  const rawStorage = new WorkbookStorageAdapter(workbookData, {
    sheetDocumentId: String(queueMeta.sheetDocumentId || ''),
  });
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
    aiOutputFormatMode:
      queueMeta.formulaKind === FORMULA_RESULT_KINDS.ASK ? CONTENT_KINDS.VALUE : '',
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
    task.state !== AI_QUEUE_TASK_STATES.QUEUED ||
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
    if (existing.state === AI_QUEUE_TASK_STATES.QUEUED) {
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
    state: AI_QUEUE_TASK_STATES.QUEUED,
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
  if (!queueMeta) return null;
  const normalizedSheetDocumentId = String(queueMeta.sheetDocumentId || '').trim();
  return {
    ...queueMeta,
    sheetDocumentId: normalizedSheetDocumentId,
    activeSheetId: String(queueMeta.activeSheetId || '').trim(),
    sourceCellId: String(queueMeta.sourceCellId || '').trim().toUpperCase(),
    formulaKind: String(queueMeta.formulaKind || '').trim(),
    outputFormat: String(queueMeta.outputFormat || '').trim(),
    preparedCacheKey: String(queueMeta.preparedCacheKey || '').trim(),
    preparedCacheKind: String(queueMeta.preparedCacheKind || '').trim(),
    queueIdentity: createQueueIdentity(queueMeta),
    dependencies: normalizeTaskDependencies(queueMeta.dependencies),
    workbookSnapshot: normalizedSheetDocumentId ? null : queueMeta.workbookSnapshot,
  };
}

function isSheetAIFormulaQueueMeta(queueMeta) {
  const kind = String(queueMeta && queueMeta.formulaKind || '').trim().toLowerCase();
  return [
    FORMULA_RESULT_KINDS.ASK,
    FORMULA_RESULT_KINDS.LIST,
    FORMULA_RESULT_KINDS.TABLE,
    'person',
  ].includes(kind);
}

function mergePreparedPayloadMetaIntoQueueMeta(queueMeta, preparedPayloadMeta) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  const prepared =
    preparedPayloadMeta && typeof preparedPayloadMeta === 'object'
      ? preparedPayloadMeta
      : null;
  if (!meta || !prepared) return meta;
  return normalizeQueueMeta({
    ...meta,
    dependencies: normalizeTaskDependencies(prepared.dependencies),
    preparedCacheKey: String(prepared.cacheKey || meta.preparedCacheKey || '').trim(),
    preparedCacheKind: String(prepared.cacheKind || meta.preparedCacheKind || '').trim(),
    outputFormat: String(prepared.outputFormat || meta.outputFormat || '').trim(),
    websiteContextArtifacts:
      prepared.websiteContextArtifacts || meta.websiteContextArtifacts,
  });
}

async function persistTaskPreparedPayload(task) {
  if (!task || !task._id) return;
  try {
    await Jobs.updateAsync(String(task._id), {
      $set: {
        payload: {
          ...(task.payload && typeof task.payload === 'object' ? task.payload : {}),
          queueMeta: task.queueMeta || null,
        },
        updatedAt: new Date(),
      },
    });
  } catch (error) {
    log('method.ai.requestChat.persist_prepared_payload.error', {
      jobId: String(task._id || ''),
      message: error && error.message ? error.message : String(error),
    });
  }
}

function normalizeVideoReferenceImage(referenceImage) {
  const source =
    referenceImage && typeof referenceImage === 'object' ? referenceImage : null;
  if (!source) return null;
  const binaryArtifactId = String(source.binaryArtifactId || '').trim();
  if (!binaryArtifactId) return null;
  return {
    binaryArtifactId,
    name: String(source.name || '').trim(),
    type: String(source.type || '').trim(),
  };
}

function appendVideoReferenceImageCacheSuffix(cacheKey, referenceImage) {
  const normalized = normalizeVideoReferenceImage(referenceImage);
  const rawCacheKey = String(cacheKey || '').trim();
  if (!rawCacheKey || !normalized) return rawCacheKey;
  if (rawCacheKey.indexOf(VIDEO_REFERENCE_IMAGE_CACHE_MARKER) !== -1) {
    return rawCacheKey;
  }
  return rawCacheKey + VIDEO_REFERENCE_IMAGE_CACHE_MARKER + normalized.binaryArtifactId;
}

function normalizeImageReferenceImage(referenceImage) {
  return normalizeVideoReferenceImage(referenceImage);
}

function appendImageReferenceImageCacheSuffix(cacheKey, referenceImage) {
  const normalized = normalizeImageReferenceImage(referenceImage);
  const rawCacheKey = String(cacheKey || '').trim();
  if (!rawCacheKey || !normalized) return rawCacheKey;
  if (rawCacheKey.indexOf(IMAGE_REFERENCE_IMAGE_CACHE_MARKER) !== -1) {
    return rawCacheKey;
  }
  return rawCacheKey + IMAGE_REFERENCE_IMAGE_CACHE_MARKER + normalized.binaryArtifactId;
}

function extractVideoReferenceImageTokenFromSource(sourceText) {
  const formulaSource = String(sourceText || '').trim();
  const match = /^=\s*VIDEO\s*\(([\s\S]*)\)\s*$/i.exec(formulaSource);
  if (!match) return '';
  const helperEngine = new FormulaEngine(
    { getCellValue: () => '' },
    null,
    () => [],
    [],
  );
  const args = helperEngine.splitFormulaArgumentList(String(match[1] || ''));
  const secondArg = String(args[1] || '').trim();
  if (!secondArg || !VIDEO_REFERENCE_IMAGE_MENTION_PATTERN.test(secondArg)) {
    return '';
  }
  return secondArg.slice(1);
}

async function recoverVideoReferenceImageFromQueueMeta(queueMeta) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  if (!meta || !meta.activeSheetId || !meta.sourceCellId) return null;
  const workbook = await loadWorkbookForQueueMeta(meta, { preferLive: true });
  if (!workbook) return null;

  const rawStorage = new WorkbookStorageAdapter(workbook, {
    sheetDocumentId: String(meta.sheetDocumentId || ''),
  });
  const storageService = new StorageService(rawStorage);
  const formulaSource =
    String(meta.sourceText || '').trim() ||
    String(
      storageService.getCellValue(
        String(meta.activeSheetId || ''),
        String(meta.sourceCellId || '').toUpperCase(),
      ) || '',
    ).trim();
  const token = extractVideoReferenceImageTokenFromSource(formulaSource);
  if (!token) return null;

  const attachment = resolveImageAttachmentSourceToken(
    storageService,
    String(meta.activeSheetId || ''),
    token,
  );
  const normalized = normalizeVideoReferenceImage(attachment);
  if (!normalized) {
    throw new Error('VIDEO: second argument must reference an image attachment');
  }
  return normalized;
}

async function resolveVideoReferenceImageForEnqueue(referenceImage, queueMeta) {
  const normalized = normalizeVideoReferenceImage(referenceImage);
  if (normalized) return normalized;
  return recoverVideoReferenceImageFromQueueMeta(queueMeta);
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
      (formulaKind === FORMULA_RESULT_KINDS.LIST
        ? FORMULA_RESULT_KINDS.LIST
        : formulaKind === FORMULA_RESULT_KINDS.TABLE
          ? FORMULA_RESULT_KINDS.TABLE
          : formulaKind === FORMULA_RESULT_KINDS.ASK
            ? FORMULA_RESULT_KINDS.ASK
            : ''),
  ).trim();
  return {
    messages,
    dependencies: normalizeTaskDependencies(queueMeta.dependencies),
    cacheKey: String(queueMeta.preparedCacheKey || '').trim(),
    cacheKind,
    outputFormat:
      String(queueMeta.outputFormat || CONTENT_KINDS.TEXT).trim() || CONTENT_KINDS.TEXT,
    websiteContextArtifacts: normalizeWebsiteContextArtifacts(
      queueMeta.websiteContextArtifacts,
    ),
    cachedContent: '',
  };
}

function isFastPreparedSheetAITask(task, preparedPayloadMeta) {
  if (!preparedPayloadMeta) return false;
  const queueMeta = task && task.queueMeta && typeof task.queueMeta === 'object'
    ? task.queueMeta
    : {};
  const formulaKind = String(queueMeta.formulaKind || '').trim().toLowerCase();
  if (
    ![
      FORMULA_RESULT_KINDS.ASK,
      FORMULA_RESULT_KINDS.LIST,
      FORMULA_RESULT_KINDS.TABLE,
    ].includes(formulaKind)
  ) {
    return false;
  }
  if (!queueMeta.sheetDocumentId || !queueMeta.activeSheetId || !queueMeta.sourceCellId) {
    return false;
  }
  if (!preparedPayloadMeta.messages || !preparedPayloadMeta.messages.length) {
    return false;
  }
  if (!String(preparedPayloadMeta.cacheKey || '').trim()) return false;
  if (String(getJobsBackendKind() || '').trim().toLowerCase() !== 'jetstream') {
    return false;
  }
  return true;
}

function recordAIJobPreflightStep(traceId, task, step, jobStartedAt, extra = {}) {
  if (!traceId || !step) return;
  const queueMeta = task && task.queueMeta && typeof task.queueMeta === 'object'
    ? task.queueMeta
    : {};
  const elapsedMs = Object.prototype.hasOwnProperty.call(extra, 'elapsedMs')
    ? extra.elapsedMs
    : Date.now() - jobStartedAt;
  debugLog('aiProviderTiming', '[ai-provider][server]', {
    traceId,
    step,
    elapsedMs,
    ...extra,
  });
  Promise.resolve()
    .then(() =>
      recordAIProfileEvent({
        traceId,
        source: 'aiProviderTiming',
        step,
        sheetDocumentId: String(queueMeta.sheetDocumentId || ''),
        activeSheetId: String(queueMeta.activeSheetId || ''),
        sourceCellId: String(queueMeta.sourceCellId || ''),
        formulaKind: String(queueMeta.formulaKind || ''),
        triggeredBy: String(queueMeta.triggeredBy || ''),
        elapsedMs,
        createdAt: new Date(),
      }),
    )
    .catch(() => {});
}

async function findNewerQueuedJobForQueueIdentity(job, queueMeta) {
  if (!job || !job.createdAt) return null;
  const queueIdentity = String(
    queueMeta && queueMeta.queueIdentity ? queueMeta.queueIdentity : '',
  ).trim();
  const stableSelector = buildQueueMetaJobSelector(queueMeta);
  const selector = queueIdentity
    ? {
        type: 'ai.request_chat',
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
        payload: 1,
      },
    },
  ).fetchAsync();
  if (!Array.isArray(rows) || !rows.length) return null;
  return rows.find((row) => shouldSupersedeAIJobForSameCell(job, row)) || null;
}

async function findNewerJobForQueueMeta(job, queueMeta) {
  if (!job || !job.createdAt) return null;
  const selector = buildQueueMetaJobSelector(queueMeta);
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
          JOB_STATUS.COMPLETED,
          JOB_STATUS.FAILED,
        ],
      },
      createdAt: { $gt: job.createdAt },
    },
    {
      sort: { createdAt: -1, updatedAt: -1 },
      limit: 10,
      fields: {
        _id: 1,
        createdAt: 1,
        dedupeKey: 1,
        status: 1,
        resultMeta: 1,
        payload: 1,
      },
    },
  ).fetchAsync();
  if (!Array.isArray(rows) || !rows.length) return null;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (isInvalidCompletedSheetAIJob(row)) continue;
    if (!shouldSupersedeAIJobForSameCell(job, row)) continue;
    return row;
  }
  return null;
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
        type: 1,
        dedupeKey: 1,
        status: 1,
        attempts: 1,
        payload: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    },
  ).fetchAsync();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

function getJobDateMs(value) {
  if (!value) return 0;
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : 0;
  }
  if (value && typeof value === 'object') {
    const metacellsDate = String(value.__metacellsDate || '').trim();
    if (metacellsDate) {
      const time = Date.parse(metacellsDate);
      return Number.isFinite(time) ? time : 0;
    }
  }
  const time = Date.parse(String(value || ''));
  return Number.isFinite(time) ? time : 0;
}

export function isStaleQueuedAIChatJob(activeJob, nowMs = Date.now()) {
  if (!activeJob || !activeJob._id) return false;
  const status = String(activeJob.status || '').trim().toLowerCase();
  if (status !== JOB_STATUS.QUEUED) return false;
  if (Number(activeJob.attempts) > 0) return false;
  const updatedMs =
    getJobDateMs(activeJob.updatedAt) || getJobDateMs(activeJob.createdAt);
  if (!updatedMs) return false;
  const staleQueuedMs = Math.max(
    60_000,
    parseInt(process.env.METACELLS_AI_STALE_QUEUED_REPUBLISH_MS, 10) ||
      2 * 60_000,
  );
  return Number(nowMs) - updatedMs >= staleQueuedMs;
}

export function shouldReuseActiveAIChatJobForSameCell(
  activeJob,
  nextDedupeKey,
  queueMeta,
) {
  if (!activeJob || !activeJob._id) return false;
  const status = String(activeJob.status || '').trim().toLowerCase();
  if (status === JOB_STATUS.RETRYING) return false;
  if (isStaleQueuedAIChatJob(activeJob)) return false;

  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  const requiresPreparedCacheMatch = isSheetAIFormulaQueueMeta(meta);
  if (requiresPreparedCacheMatch) {
    const nextPreparedCacheKey = String(meta.preparedCacheKey || '').trim();
    if (!nextPreparedCacheKey) return false;
    const activePreparedCacheKey = String(
      getJobQueueMeta(activeJob).preparedCacheKey || '',
    ).trim();
    if (!activePreparedCacheKey || activePreparedCacheKey !== nextPreparedCacheKey) {
      return false;
    }
  }

  const activeDedupeKey = String(activeJob.dedupeKey || '').trim();
  const normalizedNextDedupeKey = String(nextDedupeKey || '').trim();
  if (
    activeDedupeKey &&
    normalizedNextDedupeKey &&
    activeDedupeKey === normalizedNextDedupeKey
  ) {
    return true;
  }

  const activeSourceVersion = getJobQueueMetaSourceVersion(activeJob);
  const nextSourceVersion = Number(meta.sourceVersion) || 0;
  if (activeSourceVersion && nextSourceVersion) {
    return activeSourceVersion >= nextSourceVersion;
  }
  return true;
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
        lockUntil: null,
        cancellationReason: 'superseded_by_newer_ai_job',
      },
      $unset: {
        lastError: '',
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

async function findReusableCompletedAIChatJobByDedupeKey(dedupeKey) {
  const normalizedDedupeKey = String(dedupeKey || '').trim();
  if (!normalizedDedupeKey) return null;
  const job = await Jobs.findOneAsync(
    {
      type: 'ai.request_chat',
      dedupeKey: normalizedDedupeKey,
      status: JOB_STATUS.COMPLETED,
    },
    {
      sort: { completedAt: -1, updatedAt: -1, createdAt: -1 },
      fields: {
        _id: 1,
        type: 1,
        status: 1,
        payload: 1,
        dedupeKey: 1,
        result: 1,
        resultMeta: 1,
        createdAt: 1,
        updatedAt: 1,
        completedAt: 1,
      },
    },
  );
  if (!job || isInvalidCompletedSheetAIJob(job)) return null;
  return job;
}

export function isCompletedAIChatJobReusableForQueueMeta(job, queueMeta) {
  if (!job || typeof job !== 'object') return false;
  if (String(job.type || '') !== 'ai.request_chat') return false;
  if (String(job.status || '').trim() !== JOB_STATUS.COMPLETED) return false;
  if (isInvalidCompletedSheetAIJob(job)) return false;
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  if (!meta || meta.forceRefresh === true || meta.manualTriggerAI === true) {
    return false;
  }
  if (String(meta.triggeredBy || '').trim().toLowerCase() === 'user') {
    return false;
  }
  if (isSheetAIFormulaQueueMeta(meta)) {
    const nextPreparedCacheKey = String(meta.preparedCacheKey || '').trim();
    if (!nextPreparedCacheKey) return false;
    const jobPreparedCacheKey = String(
      getJobQueueMeta(job).preparedCacheKey || '',
    ).trim();
    if (!jobPreparedCacheKey || jobPreparedCacheKey !== nextPreparedCacheKey) {
      return false;
    }
  }
  const jobSourceVersion = getJobQueueMetaSourceVersion(job);
  const nextSourceVersion = Number(meta.sourceVersion) || 0;
  if (jobSourceVersion && nextSourceVersion) {
    return jobSourceVersion >= nextSourceVersion;
  }
  return false;
}

async function findReusableCompletedAIChatJobByQueueMeta(queueMeta) {
  const selector = buildQueueMetaJobSelector(queueMeta);
  if (!selector) return null;
  const rows = await Jobs.find(
    {
      ...selector,
      status: JOB_STATUS.COMPLETED,
    },
    {
      sort: { completedAt: -1, updatedAt: -1, createdAt: -1 },
      limit: 20,
      fields: {
        _id: 1,
        type: 1,
        status: 1,
        payload: 1,
        dedupeKey: 1,
        result: 1,
        resultMeta: 1,
        createdAt: 1,
        updatedAt: 1,
        completedAt: 1,
      },
    },
  ).fetchAsync();
  if (!Array.isArray(rows) || !rows.length) return null;
  return rows.find((row) =>
    isCompletedAIChatJobReusableForQueueMeta(row, queueMeta),
  ) || null;
}

export function isRecentFailedAIChatJobReusable(
  job,
  dedupeKey,
  now = new Date(),
  cooldownMs = AI_CHAT_FAILED_DEDUPE_COOLDOWN_MS,
) {
  if (!job || typeof job !== 'object') return false;
  const normalizedDedupeKey = String(dedupeKey || '').trim();
  if (!normalizedDedupeKey) return false;
  if (String(job.type || '') !== 'ai.request_chat') return false;
  if (String(job.dedupeKey || '').trim() !== normalizedDedupeKey) return false;
  if (String(job.status || '').trim() !== JOB_STATUS.FAILED) return false;
  const reference =
    job.updatedAt instanceof Date
      ? job.updatedAt
      : job.completedAt instanceof Date
        ? job.completedAt
        : job.createdAt instanceof Date
          ? job.createdAt
          : null;
  if (!reference) return false;
  const nowMs = now instanceof Date ? now.getTime() : Date.now();
  const ageMs = nowMs - reference.getTime();
  return ageMs >= 0 && ageMs < Math.max(0, Number(cooldownMs) || 0);
}

async function findRecentFailedAIChatJobByDedupeKey(dedupeKey) {
  const normalizedDedupeKey = String(dedupeKey || '').trim();
  if (!normalizedDedupeKey) return null;
  const cutoff = new Date(Date.now() - AI_CHAT_FAILED_DEDUPE_COOLDOWN_MS);
  const job = await Jobs.findOneAsync(
    {
      type: 'ai.request_chat',
      dedupeKey: normalizedDedupeKey,
      status: JOB_STATUS.FAILED,
      updatedAt: { $gte: cutoff },
    },
    {
      sort: { updatedAt: -1, completedAt: -1, createdAt: -1 },
      fields: {
        _id: 1,
        type: 1,
        status: 1,
        payload: 1,
        dedupeKey: 1,
        result: 1,
        resultMeta: 1,
        createdAt: 1,
        updatedAt: 1,
        completedAt: 1,
        lastError: 1,
      },
    },
  );
  return isRecentFailedAIChatJobReusable(job, normalizedDedupeKey)
    ? job
    : null;
}

export function isRecentAIChatRetryJobReusable(
  job,
  baseDedupeKey,
  now = new Date(),
  cooldownMs = AI_CHAT_FAILED_DEDUPE_COOLDOWN_MS,
) {
  if (!job || typeof job !== 'object') return false;
  const normalizedBaseDedupeKey = String(baseDedupeKey || '').trim();
  if (!normalizedBaseDedupeKey) return false;
  if (String(job.type || '') !== 'ai.request_chat') return false;
  const retryPrefix = `${normalizedBaseDedupeKey}:retry:`;
  if (!String(job.dedupeKey || '').trim().startsWith(retryPrefix)) return false;
  if (
    ![
      JOB_STATUS.QUEUED,
      JOB_STATUS.LEASED,
      JOB_STATUS.RUNNING,
      JOB_STATUS.RETRYING,
      JOB_STATUS.FAILED,
    ].includes(String(job.status || '').trim())
  ) {
    return false;
  }
  const reference =
    job.updatedAt instanceof Date
      ? job.updatedAt
      : job.completedAt instanceof Date
        ? job.completedAt
        : job.createdAt instanceof Date
          ? job.createdAt
          : null;
  if (!reference) return false;
  const nowMs = now instanceof Date ? now.getTime() : Date.now();
  const ageMs = nowMs - reference.getTime();
  return ageMs >= 0 && ageMs < Math.max(0, Number(cooldownMs) || 0);
}

export function isRecentWaitingDependenciesAIChatRetryJobReusable(
  job,
  baseDedupeKey,
  now = new Date(),
  cooldownMs = AI_CHAT_FAILED_DEDUPE_COOLDOWN_MS,
) {
  if (!isWaitingDependenciesCompletedSheetAIJob(job)) return false;
  const normalizedBaseDedupeKey = String(baseDedupeKey || '').trim();
  if (!normalizedBaseDedupeKey) return false;
  if (String(job.type || '') !== 'ai.request_chat') return false;
  const retryPrefix = `${normalizedBaseDedupeKey}:retry:`;
  if (!String(job.dedupeKey || '').trim().startsWith(retryPrefix)) return false;
  const reference =
    job.updatedAt instanceof Date
      ? job.updatedAt
      : job.completedAt instanceof Date
        ? job.completedAt
        : job.createdAt instanceof Date
          ? job.createdAt
          : null;
  if (!reference) return false;
  const nowMs = now instanceof Date ? now.getTime() : Date.now();
  const ageMs = nowMs - reference.getTime();
  return ageMs >= 0 && ageMs < Math.max(0, Number(cooldownMs) || 0);
}

async function findRecentAIChatRetryJobByBaseDedupeKey(baseDedupeKey) {
  const normalizedBaseDedupeKey = String(baseDedupeKey || '').trim();
  if (!normalizedBaseDedupeKey) return null;
  const cutoff = new Date(Date.now() - AI_CHAT_FAILED_DEDUPE_COOLDOWN_MS);
  const rows = await Jobs.find(
    {
      type: 'ai.request_chat',
      status: {
        $in: [
          JOB_STATUS.QUEUED,
          JOB_STATUS.LEASED,
          JOB_STATUS.RUNNING,
          JOB_STATUS.RETRYING,
          JOB_STATUS.FAILED,
        ],
      },
      updatedAt: { $gte: cutoff },
    },
    {
      sort: { updatedAt: -1, completedAt: -1, createdAt: -1 },
      limit: 100,
      fields: {
        _id: 1,
        type: 1,
        status: 1,
        payload: 1,
        dedupeKey: 1,
        result: 1,
        resultMeta: 1,
        createdAt: 1,
        updatedAt: 1,
        completedAt: 1,
        lastError: 1,
      },
    },
  ).fetchAsync();
  for (let i = 0; i < rows.length; i += 1) {
    if (isRecentAIChatRetryJobReusable(rows[i], normalizedBaseDedupeKey)) {
      return rows[i];
    }
  }
  return null;
}

async function findRecentWaitingDependenciesAIChatRetryJobByBaseDedupeKey(baseDedupeKey) {
  const normalizedBaseDedupeKey = String(baseDedupeKey || '').trim();
  if (!normalizedBaseDedupeKey) return null;
  const cutoff = new Date(Date.now() - AI_CHAT_FAILED_DEDUPE_COOLDOWN_MS);
  const rows = await Jobs.find(
    {
      type: 'ai.request_chat',
      status: JOB_STATUS.COMPLETED,
      updatedAt: { $gte: cutoff },
    },
    {
      sort: { updatedAt: -1, completedAt: -1, createdAt: -1 },
      limit: 100,
      fields: {
        _id: 1,
        type: 1,
        status: 1,
        payload: 1,
        dedupeKey: 1,
        result: 1,
        resultMeta: 1,
        createdAt: 1,
        updatedAt: 1,
        completedAt: 1,
      },
    },
  ).fetchAsync();
  for (let i = 0; i < rows.length; i += 1) {
    if (
      isRecentWaitingDependenciesAIChatRetryJobReusable(
        rows[i],
        normalizedBaseDedupeKey,
      )
    ) {
      return rows[i];
    }
  }
  return null;
}

async function findRecentWaitingDependenciesAIChatJobByQueueMeta(queueMeta) {
  const selector = buildQueueMetaJobSelector(queueMeta);
  if (!selector) return null;
  const cutoff = new Date(Date.now() - AI_CHAT_FAILED_DEDUPE_COOLDOWN_MS);
  const rows = await Jobs.find(
    {
      ...selector,
      status: JOB_STATUS.COMPLETED,
      updatedAt: { $gte: cutoff },
    },
    {
      sort: { updatedAt: -1, completedAt: -1, createdAt: -1 },
      limit: 20,
      fields: {
        _id: 1,
        type: 1,
        status: 1,
        payload: 1,
        dedupeKey: 1,
        result: 1,
        resultMeta: 1,
        createdAt: 1,
        updatedAt: 1,
        completedAt: 1,
      },
    },
  ).fetchAsync();
  for (let i = 0; i < rows.length; i += 1) {
    if (isWaitingDependenciesCompletedSheetAIJob(rows[i])) return rows[i];
  }
  return null;
}

async function drainQueue() {
  while (aiQueueActiveCount < getAIQueueConcurrency() && aiQueuedTasks.length) {
    const task = aiQueuedTasks.shift();
    task.state = AI_QUEUE_TASK_STATES.ACTIVE;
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
          task.state = AI_QUEUE_TASK_STATES.QUEUED;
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

        if (task.attempts < getAIQueueMaxRetries()) {
          task.state = AI_QUEUE_TASK_STATES.QUEUED;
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
          }, getAIQueueRetryDelayMs());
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

function buildTextProviderRequest(provider, model, messages) {
  if (isNativeBedrockProvider(provider)) {
    return buildBedrockInvokeRequest(provider, model, messages, {
      maxTokens: Number(process.env.BEDROCK_MAX_TOKENS) || 1000,
      temperature: Number(process.env.BEDROCK_TEMPERATURE),
    });
  }
  const requestBaseUrl =
    provider.type === AI_PROVIDER_TYPES.LM_STUDIO
      ? provider.baseUrl
      : String(provider.baseUrl || '');
  let requestUrl =
    provider.type === AI_PROVIDER_TYPES.GEMINI
      ? `${requestBaseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:generateContent`
      : `${requestBaseUrl.replace(/\/+$/, '')}/chat/completions`;
  if (provider.type === AI_PROVIDER_TYPES.GEMINI && provider.apiKey) {
    requestUrl = appendApiKeyQuery(requestUrl, provider.apiKey);
  }
  const requestHeaders = { 'Content-Type': 'application/json' };
  if (
    isOpenAICompatibleProviderType(provider.type) && provider.apiKey
  ) {
    requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
  }
  if (provider.type === AI_PROVIDER_TYPES.GEMINI && provider.apiKey) {
    requestHeaders['X-goog-api-key'] = provider.apiKey;
  }
  const requestBody = JSON.stringify(
    provider.type === AI_PROVIDER_TYPES.GEMINI
      ? buildGeminiRequestPayload(messages)
      : {
          model,
          messages,
        },
  );
  return { requestUrl, requestHeaders, requestBody };
}

async function fetchTextProviderCompletionForTask({
  task,
  provider,
  model,
  messages,
  billingUserId,
  jobStartedAt,
  providerTraceId,
  callId,
}) {
  const supportsImageInput = providerSupportsImageInput(provider, model);
  const effectiveMessages = supportsImageInput
    ? await materializeMetaCellsArtifactImagesForProvider(messages || [])
    : stripUnsupportedImageParts(messages || []);
  const request = buildTextProviderRequest(provider, model, effectiveMessages);
  const fetchStartedAt = Date.now();
  const normalizedCallId = String(callId || 'text').trim();

  await assertBalanceAllowsAICall({
    userId: billingUserId,
    provider,
  });
  log('method.ai.requestChat.fetch', {
    provider: provider.type,
    url: request.requestUrl,
    body: request.requestBody,
    callId: normalizedCallId,
  });
  if (providerTraceId) {
    debugLog('aiProviderTiming', '[ai-provider][server]', {
      traceId: providerTraceId,
      step: 'provider.fetch.start',
      elapsedMs: Date.now() - jobStartedAt,
      provider: String(provider.type || ''),
      callId: normalizedCallId,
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
      callId: normalizedCallId,
    });
  }

  const response = await fetchAIProviderJson(request.requestUrl, {
    method: 'POST',
    headers: request.requestHeaders,
    body: request.requestBody,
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
      callId: normalizedCallId,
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
    isNativeBedrockProvider(provider)
      ? extractNovaResponseText(data)
      : provider.type === AI_PROVIDER_TYPES.GEMINI
      ? String(extractGeminiResponseText(data) || '')
      : extractChatCompletionText(data);
  log('method.ai.requestChat.success', {
    jobId: String(task && task._id ? task._id : ''),
    preview: finalContent.slice(0, 500),
    length: finalContent.length,
    callId: normalizedCallId,
  });
  if (providerTraceId) {
    debugLog('aiProviderTiming', '[ai-provider][server]', {
      traceId: providerTraceId,
      step: 'provider.fetch.success',
      elapsedMs: Date.now() - jobStartedAt,
      fetchMs: Date.now() - fetchStartedAt,
      length: finalContent.length,
      callId: normalizedCallId,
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
      callId: normalizedCallId,
    });
  }
  Promise.resolve()
    .then(() =>
      recordAIUsageAndDebit({
        userId: billingUserId,
        provider,
        modelId: model,
        capabilityKey: 'text2text',
        responseData: data,
        jobId:
          String(task && task._id ? task._id : '') +
          (normalizedCallId ? `:${normalizedCallId}` : ''),
        dedupeKey:
          String(task && task.key ? task.key : '') +
          (normalizedCallId ? `:${normalizedCallId}` : ''),
        queueMeta: task.queueMeta,
      }),
    )
    .catch((billingError) => {
      log('method.ai.requestChat.billing_record.error', {
        jobId: String(task && task._id ? task._id : ''),
        provider: String(provider && provider.type ? provider.type : ''),
        model,
        callId: normalizedCallId,
        message:
          billingError && billingError.message
            ? billingError.message
            : String(billingError),
      });
    });
  return {
    finalContent,
    effectiveMessages,
  };
}

async function runBrainstormAIJob({
  task,
  rebuiltPayloadMeta,
  provider,
  model,
  billingUserId,
  jobStartedAt,
  providerTraceId,
}) {
  const brainstormMeta =
    task && task.queueMeta && task.queueMeta.brainstorm &&
    typeof task.queueMeta.brainstorm === 'object'
      ? task.queueMeta.brainstorm
      : null;
  if (!brainstormMeta) return null;

  function publishBrainstormProgress(progress) {
    if (
      !task.queueMeta ||
      !task.queueMeta.sheetDocumentId ||
      !task.queueMeta.activeSheetId ||
      !task.queueMeta.sourceCellId
    ) {
      return;
    }
    const source = progress && typeof progress === 'object' ? progress : {};
    publishWorkbookEvent({
      type: 'workbook.ai.progress',
      sheetDocumentId: task.queueMeta.sheetDocumentId,
      activeSheetId: task.queueMeta.activeSheetId,
      sourceCellId: task.queueMeta.sourceCellId,
      formulaKind: 'brainstorm',
      status: JOB_STATUS.RUNNING,
      progress: {
        id: String(source.id || ''),
        kind: 'brainstorm',
        phase: String(source.phase || ''),
        role: String(source.role || ''),
        speaker: String(source.speaker || ''),
        round: Number(source.round || 0),
        text: String(source.text || ''),
        transcriptLength: Number(source.transcriptLength || 0),
      },
    });
  }

  let callIndex = 0;
  publishBrainstormProgress({
    id: 'started',
    phase: 'started',
    role: 'system',
    speaker: 'BRAINSTORM',
    round: 0,
    text: 'Brainstorm session started.',
    transcriptLength: 0,
  });
  const result = await runBrainstormSession(
    brainstormMeta,
    async (messages, meta) => {
      callIndex += 1;
      const callId = [
        'brainstorm',
        meta && meta.phase ? String(meta.phase) : 'call',
        meta && meta.round ? `r${meta.round}` : '',
        meta && meta.participantId ? String(meta.participantId) : '',
        String(callIndex),
      ]
        .filter(Boolean)
        .join(':');
      const response = await fetchTextProviderCompletionForTask({
        task,
        provider,
        model,
        messages,
        billingUserId,
        jobStartedAt,
        providerTraceId,
        callId,
      });
      return response.finalContent;
    },
    {
      onProgress(progress) {
        const entry =
          progress && progress.entry && typeof progress.entry === 'object'
            ? progress.entry
            : {};
        publishBrainstormProgress({
          id: [
            'entry',
            String(progress && progress.transcriptLength ? progress.transcriptLength : 0),
            String(entry.phase || ''),
            String(entry.round || ''),
            String(entry.participantId || entry.speaker || ''),
          ].join(':'),
          phase: String(entry.phase || ''),
          role: String(entry.role || ''),
          speaker: String(entry.speaker || ''),
          round: Number(entry.round || 0),
          text: String(entry.text || ''),
          transcriptLength: Number(progress && progress.transcriptLength || 0),
        });
      },
    },
  );
  let transcriptArtifact = null;
  try {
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
    transcriptArtifact = await createTextArtifact({
      text: buildBrainstormTranscriptMarkdown(brainstormMeta, result),
      mimeType: 'text/markdown; charset=utf-8',
      fileName:
        'brainstorm-' +
        String(task.queueMeta && task.queueMeta.sourceCellId ? task.queueMeta.sourceCellId : 'session')
          .trim()
          .toLowerCase() +
        '.md',
      owner,
    });
  } catch (artifactError) {
    log('method.ai.requestChat.brainstorm_transcript_artifact.error', {
      jobId: String(task && task._id ? task._id : ''),
      sourceCellId: String(task.queueMeta && task.queueMeta.sourceCellId ? task.queueMeta.sourceCellId : '').toUpperCase(),
      message:
        artifactError && artifactError.message
          ? artifactError.message
          : String(artifactError),
    });
  }

  return applyTaskResult(
    task,
    {
      ...(rebuiltPayloadMeta && typeof rebuiltPayloadMeta === 'object'
        ? rebuiltPayloadMeta
        : {}),
      cacheKind: 'brainstorm',
      outputFormat: 'text',
    },
    result.finalText,
    {
      resultReason: 'brainstorm_session',
      resultMeta: {
        providerFetch: true,
        brainstorm: {
          rounds: result.rounds,
          guidanceScale: result.guidanceScale,
          participantCount: result.participantCount,
          materialCount: result.materialCount,
          prepByParticipantId: result.prepByParticipantId,
          transcript: result.transcript,
          meetingMinutesSummary: result.meetingMinutesSummary,
          transcriptArtifactId: String(
            transcriptArtifact && transcriptArtifact._id
              ? transcriptArtifact._id
              : '',
          ),
          transcriptArtifactPath:
            transcriptArtifact && transcriptArtifact._id
              ? buildArtifactPath(transcriptArtifact._id)
              : '',
        },
      },
    },
  );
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
  const fastPreparedSheetAI = isFastPreparedSheetAITask(
    task,
    preparedPayloadMeta,
  );
  recordAIJobPreflightStep(
    providerTraceId,
    task,
    'preflight.start',
    jobStartedAt,
    {
      prepared: preparedPayloadMeta ? 1 : 0,
      fastPreparedSheetAI: fastPreparedSheetAI ? 1 : 0,
    },
  );

  if (isTaskSourceLocked(task)) {
    recordAIJobPreflightStep(
      providerTraceId,
      task,
      'preflight.edit_lock.defer',
      jobStartedAt,
    );
    return deferJobExecution(500, 'blocked by edit lock');
  }

  if (task.queueMeta) {
    let newerJob = null;
    const supersededStartedAt = Date.now();
    newerJob = await findNewerQueuedJobForQueueIdentity(job, task.queueMeta);
    recordAIJobPreflightStep(
      providerTraceId,
      task,
      'preflight.superseded_check.done',
      jobStartedAt,
      {
        elapsedMs: Date.now() - jobStartedAt,
        phaseMs: Date.now() - supersededStartedAt,
        prepared: fastPreparedSheetAI ? 1 : 0,
      },
    );
    if (newerJob) {
      log('method.ai.requestChat.skip_superseded', {
        jobId: String(task._id || ''),
        dedupeKey: String(task.key || ''),
        newerJobId: String(newerJob._id || ''),
        newerDedupeKey: String(newerJob.dedupeKey || ''),
        sourceCellId: String(task.queueMeta.sourceCellId || '').toUpperCase(),
      });
      const currentValue = await getResolvedSourceCellValue(task.queueMeta);
      return buildJobResultEnvelope(String(currentValue || ''), {
        reason: 'skip_superseded',
        providerFetch: false,
        skipped: true,
      });
    }
    let olderActiveJob = null;
    const olderActiveStartedAt = Date.now();
    olderActiveJob = await findLatestActiveJobForQueueMeta(
      task.queueMeta,
      task._id,
    );
    recordAIJobPreflightStep(
      providerTraceId,
      task,
      'preflight.older_active_check.done',
      jobStartedAt,
      {
        elapsedMs: Date.now() - jobStartedAt,
        phaseMs: Date.now() - olderActiveStartedAt,
        found: olderActiveJob ? 1 : 0,
        prepared: fastPreparedSheetAI ? 1 : 0,
      },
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
      return deferJobExecution(5000, 'waiting for active duplicate AI job');
    }
    let dependencyBlock = null;
    const dependencyStartedAt = Date.now();
    recordAIJobPreflightStep(
      providerTraceId,
      task,
      'preflight.dependency_check.start',
      jobStartedAt,
      {
        prepared: fastPreparedSheetAI ? 1 : 0,
      },
    );
    dependencyBlock = await getQueuedTaskDependencyBlock(task.queueMeta);
    recordAIJobPreflightStep(
      providerTraceId,
      task,
      'preflight.dependency_check.done',
      jobStartedAt,
      {
        elapsedMs: Date.now() - jobStartedAt,
        phaseMs: Date.now() - dependencyStartedAt,
        blocked: dependencyBlock ? 1 : 0,
        prepared: fastPreparedSheetAI ? 1 : 0,
      },
    );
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
      return buildJobResultEnvelope('', {
        reason: 'waiting_dependencies',
        providerFetch: false,
        skipped: true,
        dependencies: dependencyBlock.dependencies,
        message: String(dependencyBlock.reason || 'Waiting for dependencies'),
      });
    }
    if (preparedPayloadMeta) {
      recordAIJobPreflightStep(
        providerTraceId,
        task,
        'preflight.prepared_payload.used',
        jobStartedAt,
      );
      rebuiltPayloadMeta = preparedPayloadMeta;
      task.payload = {
        messages: preparedPayloadMeta.messages.map((message) => ({
          role: message.role,
          content: message.content,
        })),
      };
    } else {
      const buildPayloadStartedAt = Date.now();
      recordAIJobPreflightStep(
        providerTraceId,
        task,
        'preflight.build_payload.start',
        jobStartedAt,
      );
      const rebuilt = await buildQueuedPayload(task.queueMeta);
      recordAIJobPreflightStep(
        providerTraceId,
        task,
        'preflight.build_payload.done',
        jobStartedAt,
        {
          elapsedMs: Date.now() - jobStartedAt,
          phaseMs: Date.now() - buildPayloadStartedAt,
          hasMessages:
            rebuilt && Array.isArray(rebuilt.messages) && rebuilt.messages.length
              ? 1
              : 0,
          blocked: rebuilt && rebuilt.blockedByDependencies ? 1 : 0,
        },
      );
      if (rebuilt && rebuilt.blockedByDependencies) {
        task.queueMeta = {
          ...task.queueMeta,
          dependencies: rebuilt.dependencies,
        };
        return buildJobResultEnvelope('', {
          reason: 'waiting_dependencies',
          providerFetch: false,
          skipped: true,
          dependencies: rebuilt.dependencies,
          message: String(rebuilt.blockedReason || 'Waiting for dependencies'),
        });
      }
      if (rebuilt && Array.isArray(rebuilt.messages) && rebuilt.messages.length) {
        rebuiltPayloadMeta = rebuilt;
        task.payload = {
          messages: rebuilt.messages.map((message) => ({
            role: message.role,
            content: message.content,
          })),
        };
        task.queueMeta = mergePreparedPayloadMetaIntoQueueMeta(task.queueMeta, rebuilt);
        await persistTaskPreparedPayload(task);
      }
    }
  }

  if (
    rebuiltPayloadMeta &&
    rebuiltPayloadMeta.cacheKind === FORMULA_RESULT_KINDS.ASK &&
    String(rebuiltPayloadMeta.cachedContent || '').trim() &&
    !(task.queueMeta && task.queueMeta.forceRefresh === true) &&
    String(task.queueMeta && task.queueMeta.formulaKind || '') !== 'brainstorm'
  ) {
    const cachedContent = String(rebuiltPayloadMeta.cachedContent || '').trim();
    log('method.ai.requestChat.cache_hit', {
      sourceCellId: String(task.queueMeta?.sourceCellId || '').toUpperCase(),
      cacheKey: String(rebuiltPayloadMeta.cacheKey || ''),
    });
    return applyTaskResult(task, rebuiltPayloadMeta, cachedContent, {
      resultReason: 'cache_hit',
    });
  }

  const skipResolvedStartedAt = Date.now();
  recordAIJobPreflightStep(
    providerTraceId,
    task,
    'preflight.skip_resolved.start',
    jobStartedAt,
    {
      prepared: fastPreparedSheetAI ? 1 : 0,
    },
  );
  const skipResolved = await shouldSkipQueuedResolvedTask(
    task.queueMeta,
    rebuiltPayloadMeta,
  );
  recordAIJobPreflightStep(
    providerTraceId,
    task,
    'preflight.skip_resolved.done',
    jobStartedAt,
    {
      elapsedMs: Date.now() - jobStartedAt,
      phaseMs: Date.now() - skipResolvedStartedAt,
      skipped: skipResolved ? 1 : 0,
      prepared: fastPreparedSheetAI ? 1 : 0,
    },
  );
  if (skipResolved) {
    const currentValue = await getResolvedSourceCellValue(task.queueMeta);
    log('method.ai.requestChat.skip_resolved', {
      workbook: String(task.queueMeta?.sheetDocumentId || ''),
      sheet: String(task.queueMeta?.activeSheetId || ''),
      cell: String(task.queueMeta?.sourceCellId || '').toUpperCase(),
      why: String(task.queueMeta?.triggerReason || ''),
      who: String(task.queueMeta?.triggeredBy || ''),
    });
    return buildJobResultEnvelope(currentValue, {
      reason: 'skip_resolved',
      providerFetch: false,
    });
  }

  try {
    recordAIJobPreflightStep(
      providerTraceId,
      task,
      'preflight.done',
      jobStartedAt,
    );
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
    assertProviderConfiguredForRequest(provider, 'text generation');
    const billingUserId = String(settingsContext && settingsContext.userId ? settingsContext.userId : '').trim();
    if (String(task.queueMeta && task.queueMeta.formulaKind || '') === 'brainstorm') {
      const brainstormResult = await runBrainstormAIJob({
        task,
        rebuiltPayloadMeta,
        provider,
        model,
        billingUserId,
        jobStartedAt,
        providerTraceId,
      });
      if (brainstormResult) return brainstormResult;
    }
    await assertBalanceAllowsProviderTask(settingsContext, provider);
    const supportsImageInput = providerSupportsImageInput(provider, model);
    const effectiveMessages = supportsImageInput
      ? await materializeMetaCellsArtifactImagesForProvider(
          task.payload.messages || [],
        )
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
    Promise.resolve()
      .then(() =>
        recordRecomputeTrace({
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
        }),
      )
      .catch(() => {});

    const request = buildTextProviderRequest(provider, model, effectiveMessages);
    const requestUrl = request.requestUrl;
    const requestHeaders = request.requestHeaders;
    const requestBody = request.requestBody;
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
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        throw createNonRetryableJobError(message || `HTTP ${response.status}`, {
          statusCode: response.status,
        });
      }
      if (isNonRetryableAIProviderMessage(message)) {
        throw createNonRetryableJobError(message || `HTTP ${response.status}`, {
          statusCode: response.status,
        });
      }
      throw new Error(message || `HTTP ${response.status}`);
    }

    const data = await response.json();
    const finalContent =
      isNativeBedrockProvider(provider)
        ? extractNovaResponseText(data)
        : provider.type === AI_PROVIDER_TYPES.GEMINI
        ? String(extractGeminiResponseText(data) || '')
        : extractChatCompletionText(data);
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
    Promise.resolve()
      .then(() =>
        recordAIUsageAndDebit({
          userId: billingUserId,
          provider,
          modelId: model,
          capabilityKey: 'text2text',
          responseData: data,
          jobId: String(task && task._id ? task._id : ''),
          dedupeKey: String(task && task.key ? task.key : ''),
          queueMeta: task.queueMeta,
        }),
      )
      .catch((billingError) => {
        log('method.ai.requestChat.billing_record.error', {
          jobId: String(task && task._id ? task._id : ''),
          provider: String(provider && provider.type ? provider.type : ''),
          model,
          message:
            billingError && billingError.message
              ? billingError.message
              : String(billingError),
        });
      });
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
    return applyTaskResult(task, resultPayloadMeta, finalContent, {
      resultReason: 'provider_fetch',
    });
  } catch (error) {
    if (task.queueMeta && task.queueMeta.sheetDocumentId) {
      let sheetFailureApplied = true;
      if (
        typeof applyQueuedSheetFailureHook === 'function' &&
        task.queueMeta &&
        task.queueMeta.sheetDocumentId
      ) {
        try {
          const hookResult = await applyQueuedSheetFailureHook(
            {
              ...task.queueMeta,
              dedupeKey: String(task.key || '').trim(),
            },
            {
              message:
                error && error.message ? String(error.message) : String(error || ''),
              errorType: error && error.error ? String(error.error) : '',
              details:
                error && error.details && typeof error.details === 'object'
                  ? error.details
                  : null,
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
          if (hookResult === null || hookResult === false) {
            sheetFailureApplied = false;
          }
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
      if (!sheetFailureApplied) {
        log('method.ai.requestChat.skip_stale_failed_event', {
          jobId: String(task && task._id ? task._id : ''),
          dedupeKey: String(task && task.key ? task.key : ''),
          sourceCellId: String(task.queueMeta.sourceCellId || '').toUpperCase(),
          sourceVersion: Number(task.queueMeta.sourceVersion) || 0,
        });
        throw error;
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
        status: JOB_STATUS.FAILED,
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
  const referenceImage =
    task.payload && task.payload.referenceImage && typeof task.payload.referenceImage === 'object'
      ? task.payload.referenceImage
      : null;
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
    assertProviderConfiguredForRequest(provider, 'image generation');
    await assertBalanceAllowsProviderTask(settingsContext, provider);
    const imageConfig = getProviderImageGenerationConfig(provider);
    if (!imageConfig || imageConfig.enabled !== true) {
      throw createNonRetryableJobError('Active AI provider does not support image generation');
    }
    if (
      imageConfig.apiStyle !== 'openai-images' &&
      imageConfig.apiStyle !== 'local-image-generator' &&
      imageConfig.apiStyle !== 'local-ai-media-server-images' &&
      imageConfig.apiStyle !== 'gemini-images'
    ) {
      throw createNonRetryableJobError(
        `Unsupported image generation API style: ${String(imageConfig.apiStyle || 'unknown')}`,
      );
    }
    const model = String(imageConfig.model || '').trim();
    const requestBaseUrl = String(provider.baseUrl || '').replace(/\/+$/, '');
    let referenceFrameImage = null;
    if (referenceImage && String(referenceImage.binaryArtifactId || '').trim()) {
      if (!imageConfig.supportsReferenceImage) {
        throw createNonRetryableJobError(
          'Active AI provider does not support image reference editing',
        );
      }
      const binary = await getArtifactBinary(
        String(referenceImage.binaryArtifactId || '').trim(),
      );
      if (!binary || !binary.buffer) {
        throw createNonRetryableJobError('Reference image binary could not be loaded');
      }
      const mimeType = String(binary.mimeType || referenceImage.type || '').trim().toLowerCase();
      if (
        mimeType !== 'image/png' &&
        mimeType !== 'image/jpeg' &&
        mimeType !== 'image/jpg' &&
        mimeType !== 'image/webp'
      ) {
        throw createNonRetryableJobError('Reference image must be PNG, JPEG, or WEBP');
      }
      referenceFrameImage = {
        mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
        bytesBase64Encoded: Buffer.from(binary.buffer).toString('base64'),
        name: String(referenceImage.name || '').trim() || 'reference.png',
      };
    }

    log('method.ai.generateImage.start', {
      provider: String(provider.type || ''),
      model,
      sheetDocumentId: String(task.queueMeta?.sheetDocumentId || ''),
      activeSheetId: String(task.queueMeta?.activeSheetId || ''),
      sourceCellId: String(task.queueMeta?.sourceCellId || '').toUpperCase(),
      hasReferenceImagePayload: !!normalizeImageReferenceImage(referenceImage),
    });

    let base64Data = '';
    if (imageConfig.apiStyle === 'local-image-generator') {
      base64Data = await fetchLocalImageGeneratorBase64(
        requestBaseUrl,
        prompt,
        imageConfig,
      );
    } else if (imageConfig.apiStyle === 'local-ai-media-server-images') {
      const requestHeaders = { 'Content-Type': 'application/json' };
      if (provider.apiKey) requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
      const { width, height } = parseLocalImageGeneratorDimensions(imageConfig.size);
      base64Data = await fetchLocalMediaServerBinaryBase64(
        requestBaseUrl,
        '/images/generate',
        {
          prompt,
          width,
          height,
          ...(imageConfig.model ? { model_id: imageConfig.model } : {}),
        },
        {
          requestHeaders,
          pollIntervalMs: imageConfig.pollIntervalMs,
          timeoutMs: Math.max(
            AI_PROVIDER_FETCH_TIMEOUT_MS,
            Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
          ),
          defaultDownloadPath: '/images/:id/download',
          errorLabel: 'Local media image generator error',
        },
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
            parts: [
              ...(referenceFrameImage
                ? [
                    {
                      inlineData: {
                        mimeType: referenceFrameImage.mimeType,
                        data: referenceFrameImage.bytesBase64Encoded,
                      },
                    },
                  ]
                : []),
              { text: buildGeminiImageGenerationPrompt(prompt, !!referenceFrameImage) },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ['IMAGE'],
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
      if (!base64Data) {
        const summary = summarizeGeminiImageNoBinaryResponse(data);
        throw createNonRetryableJobError(
          `Image provider returned no binary image data${summary ? ` (${summary})` : ''}`,
        );
      }
    } else {
      if (!model) {
        throw createNonRetryableJobError(
          'Active AI provider image generation model is not configured',
        );
      }
      const requestUrl = referenceFrameImage
        ? `${requestBaseUrl}/images/edits`
        : `${requestBaseUrl}/images/generations`;
      const requestHeaders = referenceFrameImage
        ? {}
        : {
            'Content-Type': 'application/json',
          };
      if (provider.apiKey) {
        requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
      }

      const requestBody = referenceFrameImage
        ? buildOpenAIImageEditRequestBody(model, prompt, imageConfig, referenceFrameImage)
        : JSON.stringify(
            buildOpenAIImageGenerationRequestPayload(
              model,
              prompt,
              imageConfig,
            ),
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
      requestedFileName || CONTENT_KINDS.IMAGE,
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
    const thumbnails = await createImageAttachmentThumbnails({
      buffer: Buffer.from(base64Data, 'base64'),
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
      ...(thumbnails ? { thumbnails } : {}),
      generated: true,
    });

    return applyTaskResult(
      task,
      {
        cacheKey,
        cacheKind: FORMULA_RESULT_KINDS.ASK,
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
            cacheKind: FORMULA_RESULT_KINDS.ASK,
            content: buildFailedGeneratedImageAttachmentSource(
              requestedFileName || CONTENT_KINDS.IMAGE,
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
        status: JOB_STATUS.FAILED,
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

  try {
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
  assertProviderConfiguredForRequest(provider, 'video generation');
  await assertBalanceAllowsProviderTask(settingsContext, provider);
  const videoConfig = getProviderVideoGenerationConfig(provider);
  if (!videoConfig || videoConfig.enabled !== true) {
    throw new Error('Active AI provider does not support video generation');
  }

  const model = String(videoConfig.model || '').trim();
  let referenceFrameImage = null;
  if (referenceImage && String(referenceImage.binaryArtifactId || '').trim()) {
    const binary = await getArtifactBinary(
      String(referenceImage.binaryArtifactId || '').trim(),
    );
    if (!binary || !binary.buffer) {
      throw new Error('Reference image binary could not be loaded');
    }
    const mimeType = String(binary.mimeType || referenceImage.type || '').trim().toLowerCase();
    if (
      mimeType !== 'image/png' &&
      mimeType !== 'image/jpeg' &&
      mimeType !== 'image/jpg' &&
      mimeType !== 'image/webp'
    ) {
      throw new Error('Reference image must be PNG, JPEG, or WEBP');
    }
    referenceFrameImage = {
      mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
      bytesBase64Encoded: Buffer.from(binary.buffer).toString('base64'),
    };
  }

  const timeoutMs = Math.max(
    600_000,
    Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
  );
  const requestBaseUrl = String(provider.baseUrl || '').replace(/\/+$/, '');
  let base64Data = '';
  let inferredDurationSeconds = null;
  if (
    !(Number.isFinite(durationSeconds) && durationSeconds > 0) &&
    videoConfig.inferVideoParamsFromPrompt === true &&
    videoConfig.apiStyle !== 'metacells-media-server-video'
  ) {
    inferredDurationSeconds = await inferVideoGenerationDurationSecondsFromPrompt({
      prompt,
      settingsContext,
      timeoutMs,
    });
  }

  if (videoConfig.apiStyle === 'gemini-veo') {
    if (String(provider.type || '').trim().toLowerCase() !== AI_PROVIDER_TYPES.GEMINI) {
      throw new Error('Gemini Veo video generation requires a Gemini provider');
    }
    if (!model) {
      throw new Error('Active AI provider video generation model is not configured');
    }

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
    log('method.ai.generateVideo.provider_request', {
      apiStyle: 'gemini-veo',
      model,
      sheetDocumentId: String(task.queueMeta && task.queueMeta.sheetDocumentId ? task.queueMeta.sheetDocumentId : ''),
      activeSheetId: String(task.queueMeta && task.queueMeta.activeSheetId ? task.queueMeta.activeSheetId : ''),
      sourceCellId: String(task.queueMeta && task.queueMeta.sourceCellId ? task.queueMeta.sourceCellId : ''),
      hasReferenceImagePayload: !!normalizeVideoReferenceImage(referenceImage),
      referenceImageBinaryArtifactId: String(
        referenceImage && referenceImage.binaryArtifactId
          ? referenceImage.binaryArtifactId
          : '',
      ),
      referenceFramePresent: !!referenceFrameImage,
      referenceFrameMimeType: String(
        referenceFrameImage && referenceFrameImage.mimeType
          ? referenceFrameImage.mimeType
          : '',
      ),
    });
    const requestBody = JSON.stringify({
      instances: [requestInstance],
      parameters: buildGeminiVeoGenerationParameters({
        videoConfig,
        durationSeconds,
        inferredDurationSeconds,
        hasReferenceFrame: !!referenceFrameImage,
      }),
    });

    const response = await fetchAIProviderJson(requestUrl, {
      method: 'POST',
      headers: requestHeaders,
      body: requestBody,
      timeoutMs,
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
        timeoutMs,
      });
      if (!pollResponse.ok) {
        throw new Error(`Video operation polling failed with HTTP ${pollResponse.status}`);
      }
      current = await pollResponse.json();
    }

    if (current.error) {
      const message = String(
        current.error.message || current.error.code || current.error.status || 'Video generation failed',
      ).trim();
      if (isProviderPolicyRestrictionMessage(message)) {
        throw createNonRetryableJobError(message, {
          reason: 'provider_policy_restriction',
        });
      }
      throw new Error(message);
    }

    const videoUri = extractGeminiVeoVideoUri(current);
    if (!videoUri) {
      const policyMessage = buildGeminiVeoProviderPolicyErrorMessage(current);
      if (policyMessage) {
        throw createNonRetryableJobError(policyMessage, {
          reason: 'provider_policy_restriction',
        });
      }
      throw new Error(
        `Video provider returned no downloadable video URI (${summarizeGeminiVeoTerminalResponse(current)})`,
      );
    }

    base64Data = await fetchRemoteAssetAsBase64(videoUri, {
      apiKey: provider.apiKey,
      headers: requestHeaders,
    });
  } else if (videoConfig.apiStyle === 'ltx-video') {
    if (String(provider.type || '').trim().toLowerCase() !== 'ltx_video') {
      throw new Error('LTX video generation requires an LTX Video provider');
    }
    if (!model) {
      throw new Error('Active AI provider video generation model is not configured');
    }

    const requestHeaders = {
      Authorization: `Bearer ${provider.apiKey}`,
      'Content-Type': 'application/json',
    };
    const requestPayload = buildLtxVideoGenerationRequestPayload({
      prompt,
      model,
      videoConfig,
      durationSeconds,
      inferredDurationSeconds,
      referenceFrameImage,
    });
    const endpointPath = referenceFrameImage ? 'image-to-video' : 'text-to-video';

    const response = await fetchAIProviderJson(
      `${requestBaseUrl}/${endpointPath}`,
      {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(requestPayload),
        timeoutMs,
      },
    );
    if (!response.ok) {
      throw new Error(await readProviderError(response, 'LTX video error'));
    }

    const contentType = String(
      response.headers?.get?.('content-type') || '',
    ).trim().toLowerCase();
    if (contentType.includes('application/json')) {
      throw new Error(await readProviderError(response, 'LTX video error'));
    }
    const arrayBuffer = await response.arrayBuffer();
    base64Data = Buffer.from(arrayBuffer).toString('base64');
  } else if (videoConfig.apiStyle === 'metacells-media-server-video') {
    const requestHeaders = {
      'Content-Type': 'application/json',
    };
    if (provider.apiKey) {
      requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
    }

    const webhookRegistration =
      await createLocalMetacellsMediaServerProviderWebhookRegistration(timeoutMs);
    const useWebhook = !!(
      webhookRegistration &&
      shouldUseLocalImageProviderWebhook(
        requestBaseUrl,
        webhookRegistration.webhookUrl,
      )
    );

    try {
      let parameters = buildLocalVideoGenerationParameters(
        videoConfig,
        durationSeconds,
      );
      if (videoConfig.inferVideoParamsFromPrompt) {
        try {
          const settingsContext = await getAISettingsContextFromQueueMeta(
            task.queueMeta,
          );
          parameters = await inferLocalVideoGenerationParameters({
            prompt,
            requestBaseUrl,
            requestHeaders,
            referenceFrameImage,
            settingsContext,
            videoConfig,
            baseParameters: parameters,
            durationSeconds,
            timeoutMs: Math.min(
              timeoutMs,
              Math.max(
                15_000,
                Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
              ),
            ),
          });
        } catch (error) {
          log('method.ai.video.localLtx.inferParams.warning', {
            message: String(error?.message || error || '').slice(0, 500),
          });
        }
      }
      if (referenceFrameImage) {
        const imageStrength = Number(parameters.image_strength);
        if (!Number.isFinite(imageStrength)) {
          parameters.image_strength = Number.isFinite(
            Number(videoConfig.imageStrength),
          )
            ? Number(videoConfig.imageStrength)
            : 1.0;
        }
      }

      const requestPayload = {
        prompt,
        ...(model ? { model_id: model } : {}),
        ...(useWebhook
          ? { webhook_url: webhookRegistration.webhookUrl }
          : {}),
        ...(referenceFrameImage
          ? {
              first_frame_image: {
                data: referenceFrameImage.bytesBase64Encoded,
                mime_type: referenceFrameImage.mimeType,
                filename:
                  String(referenceImage?.name || '').trim() || 'first-frame.png',
              },
            }
          : {}),
        parameters,
      };

      const createResponse = await fetchAIProviderJson(
        `${requestBaseUrl}/generate`,
        {
          method: 'POST',
          headers: requestHeaders,
          body: JSON.stringify(requestPayload),
          timeoutMs,
        },
      );
      if (!createResponse.ok) {
        throw new Error(
          await readProviderError(createResponse, 'Local video generator error'),
        );
      }

      const createPayload = await createResponse.json();
      const jobId = String(createPayload?.id || createPayload?.job_id || '').trim();
      if (!jobId) {
        throw new Error('Local video generator returned no job id');
      }

      if (useWebhook) {
        await updateLocalMetacellsMediaServerProviderWebhookExpectedJobId(
          webhookRegistration.token,
          jobId,
        );
        const delivered = await waitForLocalMetacellsMediaServerProviderWebhookDelivery(
          webhookRegistration.token,
          timeoutMs,
        );
        const providerStatus = String(delivered?.providerStatus || '')
          .trim()
          .toLowerCase();
        if (
          providerStatus === AI_PROVIDER_JOB_STATUSES.FAILED ||
          providerStatus === AI_PROVIDER_JOB_STATUSES.CANCELLED
        ) {
          throw new Error(
            String(
              delivered?.error ||
                (providerStatus === AI_PROVIDER_JOB_STATUSES.CANCELLED
                  ? 'Generation was cancelled'
                  : 'Video generation failed'),
            ).trim(),
          );
        }
      }

      const downloadUrl = useWebhook
        ? String(
            (
              await AIProviderWebhookDeliveries.findOneAsync({
                token: webhookRegistration.token,
              })
            )?.downloadUrl || '',
          ).trim()
        : '';
      const finalDownloadUrl =
        downloadUrl || `${requestBaseUrl}/jobs/${encodeURIComponent(jobId)}/download`;

      const deadlineAt = Date.now() + timeoutMs;
      while (Date.now() <= deadlineAt) {
        const fileResponse = await fetchAIProviderJson(finalDownloadUrl, {
          method: 'GET',
          headers: requestHeaders,
          timeoutMs,
        });
        if (fileResponse.status === 202) {
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, videoConfig.pollIntervalMs);
            unrefTimer(timer);
          });
          continue;
        }
        if (fileResponse.ok) {
          const contentType = String(
            fileResponse.headers?.get?.('content-type') || '',
          ).trim().toLowerCase();
          if (contentType.includes('application/json')) {
            throw new Error(
              await readProviderError(
                fileResponse,
                'Local video generator download error',
              ),
            );
          }
          const arrayBuffer = await fileResponse.arrayBuffer();
          base64Data = Buffer.from(arrayBuffer).toString('base64');
          break;
        }
        throw new Error(
          await readProviderError(
            fileResponse,
            'Local video generator download error',
          ),
        );
      }
    } finally {
      if (webhookRegistration?.token) {
        await removeLocalMetacellsMediaServerProviderWebhookRegistration(
          webhookRegistration.token,
        );
      }
    }
  } else {
    throw new Error(
      `Unsupported video generation API style: ${String(videoConfig.apiStyle || 'unknown')}`,
    );
  }
  if (!base64Data) {
    throw new Error('Video provider returned no binary video data');
  }

  const mimeType = String(videoConfig.mimeType || 'video/mp4').trim();
  const fileName = sanitizeGeneratedImageFileName(
    requestedFileName || CONTENT_KINDS.VIDEO,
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
  const thumbnails = await createImageAttachmentThumbnails({
    buffer: Buffer.from(base64Data, 'base64'),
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
    ...(thumbnails ? { thumbnails } : {}),
    generated: true,
  });

  return applyTaskResult(
    task,
    {
      cacheKey,
      cacheKind: FORMULA_RESULT_KINDS.ASK,
    },
    attachmentSource,
  );
  } catch (error) {
    const message = error && error.message ? error.message : String(error || '');
    const effectiveError = isProviderPolicyRestrictionMessage(message)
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
            message: String(message || 'Video generation failed').trim(),
            cacheKey: cacheKey,
            cacheKind: FORMULA_RESULT_KINDS.ASK,
            content: buildFailedGeneratedVideoAttachmentSource(
              requestedFileName || CONTENT_KINDS.VIDEO,
              message,
            ),
          },
        );
      } catch (hookError) {
        log('method.ai.generateVideo.apply_failure.error', {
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
        status: JOB_STATUS.FAILED,
      });
    }
    throw effectiveError;
  }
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
  const isMusic = mediaKind === 'music';
  const provider = await getAIProviderForCapability(
    isMusic ? 'musicGeneration' : 'audioGeneration',
    providerOverride,
    settingsContext,
  );
  assertProviderConfiguredForRequest(provider, isMusic ? 'music generation' : 'audio generation');
  await assertBalanceAllowsProviderTask(settingsContext, provider);
  const audioConfig = isMusic
    ? getProviderMusicGenerationConfig(provider)
    : getProviderAudioGenerationConfig(provider);
  const timeoutMs = Math.max(
    AI_PROVIDER_FETCH_TIMEOUT_MS,
    Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
  );
  let base64Data = '';
  if (isMusic) {
    if (!audioConfig || audioConfig.enabled !== true) {
      throw new Error('Active AI provider does not support music generation');
    }
    if (audioConfig.apiStyle !== 'local-ai-media-server-music') {
      throw new Error(
        `Unsupported music generation API style: ${String(audioConfig.apiStyle || 'unknown')}`,
      );
    }
    const requestBaseUrl = String(provider.baseUrl || '').replace(/\/+$/, '');
    const requestHeaders = { 'Content-Type': 'application/json' };
    if (provider.apiKey) requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
    base64Data = await fetchLocalMediaServerBinaryBase64(
      requestBaseUrl,
      '/music/generate',
      {
        prompt,
        ...(audioConfig.model ? { model_id: audioConfig.model } : {}),
      },
      {
        requestHeaders,
        pollIntervalMs: audioConfig.pollIntervalMs,
        timeoutMs,
        defaultDownloadPath: '/music/:id/download',
        errorLabel: 'Local media music generator error',
      },
    );
  } else if (
    audioConfig &&
    audioConfig.enabled === true &&
    audioConfig.apiStyle === 'local-ai-media-server-tts'
  ) {
    const requestBaseUrl = String(provider.baseUrl || '').trim().replace(/\/+$/, '');
    const requestHeaders = { 'Content-Type': 'application/json' };
    if (provider.apiKey) requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
    base64Data = await fetchLocalMediaServerBinaryBase64(
      requestBaseUrl,
      '/audio/generate',
      {
        text: prompt,
        prompt,
        ...(audioConfig.model ? { model_id: audioConfig.model } : {}),
      },
      {
        requestHeaders,
        timeoutMs,
        defaultDownloadPath: '/audio/:id/download',
        errorLabel: 'Local media audio generator error',
      },
    );
  } else {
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
      timeoutMs,
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(
        `TTS service error ${response.status}: ${String(body || '').slice(0, 200)}`,
      );
    }

    const arrayBuffer = await response.arrayBuffer();
    base64Data = Buffer.from(arrayBuffer).toString('base64');
  }
  if (!base64Data) {
    throw new Error('TTS service returned no audio data');
  }

  const fileName = sanitizeGeneratedImageFileName(
    requestedFileName || CONTENT_KINDS.AUDIO,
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

async function runAICreateContentJob(job) {
  const task = {
    _id: String((job && job._id) || ''),
    createdAt: job && job.createdAt ? job.createdAt : null,
    key: String(
      job && job.dedupeKey
        ? job.dedupeKey
        : job && job._id
          ? job._id
          : 'ai-create-content-job',
    ),
    payload: job && job.payload ? { ...job.payload } : {},
    queueMeta: normalizeQueueMeta(
      job && job.payload ? job.payload.queueMeta : null,
    ),
  };
  const prompt = String(task.payload.prompt || '').trim();
  const cacheKey = String(task.payload.cacheKey || '').trim();
  const requestedFileName = String(task.payload.fileName || '').trim();
  const mediaRefs = Array.isArray(task.payload.media) ? task.payload.media : [];

  if (!prompt) {
    throw new Error('Content task is required');
  }
  if (await shouldSkipQueuedResolvedTask(task.queueMeta)) {
    const currentValue = await getResolvedSourceCellValue(task.queueMeta);
    return String(currentValue || '');
  }

  const providerOverride = getAIProviderOverrideFromQueueMeta(task.queueMeta);
  const settingsContext = await getAISettingsContextFromQueueMeta(task.queueMeta);
  const provider = await getAIProviderForCapability(
    'contentCreation',
    providerOverride,
    settingsContext,
  );
  assertProviderConfiguredForRequest(provider, 'content creation');
  await assertBalanceAllowsProviderTask(settingsContext, provider);
  const contentConfig = getProviderContentCreationConfig(provider);
  if (!contentConfig || contentConfig.enabled !== true) {
    throw new Error('Active AI provider does not support content creation');
  }
  if (contentConfig.apiStyle !== 'local-ai-media-server-assistant') {
    throw new Error(
      `Unsupported content creation API style: ${String(contentConfig.apiStyle || 'unknown')}`,
    );
  }

  const requestBaseUrl = String(provider.baseUrl || '').trim().replace(/\/+$/, '');
  const requestHeaders = { 'Content-Type': 'application/json' };
  if (provider.apiKey) requestHeaders.Authorization = `Bearer ${provider.apiKey}`;
  const timeoutMs = Math.max(
    600_000,
    Number(getJobSettingsSync().aiChatTimeoutMs) || AI_PROVIDER_FETCH_TIMEOUT_MS,
  );
  const media = await loadContentCreationMediaPayload(mediaRefs);
  const result = await fetchLocalAssistantContentResult({
    requestBaseUrl,
    requestHeaders,
    prompt,
    media,
    contentConfig,
    timeoutMs,
  });

  if (!result.base64Data) {
    const text = String(result.text || '').trim();
    if (!text) throw new Error('Content provider returned no result');
    return applyTaskResult(
      task,
      {
        cacheKey,
        cacheKind: FORMULA_RESULT_KINDS.ASK,
      },
      text,
    );
  }

  const mimeType = String(result.mimeType || 'application/octet-stream').trim();
  const fileName = sanitizeGeneratedImageFileName(
    requestedFileName || CONTENT_KINDS.ATTACHMENT,
    extensionFromMimeType(mimeType),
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
    base64Data: result.base64Data,
    mimeType,
    fileName,
    owner,
  });
  const thumbnails = mimeType.toLowerCase().startsWith('image/')
    ? await createImageAttachmentThumbnails({
        buffer: Buffer.from(result.base64Data, 'base64'),
        mimeType,
        fileName,
        owner,
      })
    : null;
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
    ...(thumbnails ? { thumbnails } : {}),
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
  if (typeof nextHooks.loadSheetDocumentOwnerUserId === 'function') {
    loadSheetDocumentOwnerUserIdHook = nextHooks.loadSheetDocumentOwnerUserId;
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
  concurrency: () =>
    Math.max(
      1,
      Math.min(
        AI_VIDEO_QUEUE_CONCURRENCY,
        Number(getEffectiveAIChatConcurrencySync()) || AI_VIDEO_QUEUE_CONCURRENCY,
      ),
    ),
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
    mediaKind: Match.Maybe(String),
  },
  payloadSchemaDescription:
    'Object with prompt, cacheKey, fileName, and optional queueMeta',
  idempotencyStrategy:
    'dedupeKey derived from queue identity or prompt/file payload',
  run: runAIAudioJob,
});

registerJobHandler('ai.create_content', {
  description: 'Durable local AI media assistant content creation request',
  concurrency: () =>
    Math.max(1, Math.min(AI_VIDEO_QUEUE_CONCURRENCY, getEffectiveAIChatConcurrencySync())),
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
    media: Match.Maybe([Object]),
  },
  payloadSchemaDescription:
    'Object with prompt, cacheKey, fileName, optional queueMeta, and optional media references',
  idempotencyStrategy:
    'dedupeKey derived from queue identity or prompt/file/media payload',
  run: runAICreateContentJob,
});

async function enqueueAIChatRequestJob(messages, queueMeta, options = {}) {
  let normalizedMeta = normalizeQueueMeta(queueMeta || null);
  if (
    normalizedMeta &&
    isSheetAIFormulaQueueMeta(normalizedMeta) &&
    normalizedMeta.sheetDocumentId &&
    normalizedMeta.activeSheetId &&
    normalizedMeta.sourceCellId &&
    !String(normalizedMeta.preparedCacheKey || '').trim()
  ) {
    try {
      const preparedForReuse = await buildQueuedPayload(normalizedMeta);
      if (
        preparedForReuse &&
        !preparedForReuse.blockedByDependencies &&
        Array.isArray(preparedForReuse.messages) &&
        preparedForReuse.messages.length
      ) {
        normalizedMeta = mergePreparedPayloadMetaIntoQueueMeta(
          normalizedMeta,
          preparedForReuse,
        );
      }
    } catch (error) {
      log('method.ai.requestChat.prepare_reuse_context.error', {
        sourceCellId: String(normalizedMeta.sourceCellId || '').toUpperCase(),
        message: error && error.message ? error.message : String(error),
      });
    }
  }
  if (
    !(options && options._skipEnqueueLock) &&
    normalizedMeta &&
    normalizedMeta.sheetDocumentId &&
    normalizedMeta.activeSheetId &&
    normalizedMeta.sourceCellId &&
    normalizedMeta.formulaKind
  ) {
    return withAIChatEnqueueLock(normalizedMeta, () =>
      enqueueAIChatRequestJob(messages, normalizedMeta, {
        ...(options && typeof options === 'object' ? options : {}),
        _skipEnqueueLock: true,
      }),
    );
  }
  const requestedStalePolicy = String(
    options && options.stalePolicy ? options.stalePolicy : '',
  ).trim();
  const stalePolicy =
    requestedStalePolicy ||
    (normalizedMeta &&
    normalizedMeta.sheetDocumentId &&
    normalizedMeta.activeSheetId &&
    normalizedMeta.sourceCellId
      ? 'cell-latest'
      : '');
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
    formulaKind !== 'channel-batch';
  if (canReuseActiveJob) {
    const activeJob = await findLatestActiveJobForQueueMeta(normalizedMeta);
    if (isStaleQueuedAIChatJob(activeJob)) {
      const republishedJob = await requeueDurableJob(
        activeJob,
        'Republished stale queued AI job',
      );
      log('method.ai.requestChat.republish_stale_queued', {
        jobId: String(activeJob._id || ''),
        dedupeKey: String(activeJob.dedupeKey || ''),
        nextDedupeKey: String(dedupeKey || ''),
        status: String(activeJob.status || ''),
        sourceCellId: String(normalizedMeta.sourceCellId || '').toUpperCase(),
        sourceVersion: Number(normalizedMeta.sourceVersion) || 0,
      });
      return republishedJob || activeJob;
    }
    if (shouldReuseActiveAIChatJobForSameCell(activeJob, dedupeKey, normalizedMeta)) {
      log('method.ai.requestChat.reuse_active', {
        jobId: String(activeJob._id || ''),
        dedupeKey: String(activeJob.dedupeKey || ''),
        nextDedupeKey: String(dedupeKey || ''),
        status: String(activeJob.status || ''),
        attempts: Number(activeJob.attempts) || 0,
        sourceCellId: String(normalizedMeta.sourceCellId || '').toUpperCase(),
        sourceVersion: Number(normalizedMeta.sourceVersion) || 0,
      });
      return activeJob;
    }
  }
  if (
    normalizedMeta &&
    normalizedMeta.forceRefresh !== true &&
    normalizedMeta.manualTriggerAI !== true &&
    String(normalizedMeta.triggeredBy || '').trim().toLowerCase() !== 'user'
  ) {
    const dependencyBlock = await getQueuedTaskDependencyBlock(normalizedMeta);
    if (dependencyBlock) {
      const recentWaitingDependenciesJob =
        await findRecentWaitingDependenciesAIChatJobByQueueMeta(normalizedMeta);
      if (recentWaitingDependenciesJob && recentWaitingDependenciesJob._id) {
        log('method.ai.requestChat.reuse_same_cell_waiting_dependencies', {
          jobId: String(recentWaitingDependenciesJob._id || ''),
          dedupeKey: String(recentWaitingDependenciesJob.dedupeKey || ''),
          nextDedupeKey: dedupeKey,
          sourceCellId: String(normalizedMeta.sourceCellId || '').toUpperCase(),
        });
        return recentWaitingDependenciesJob;
      }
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
        JOB_STATUS.RETRYING,
      ],
    },
  });
  if (existingExact && existingExact._id) {
    if (
      shouldReuseActiveAIChatJobForSameCell(
        existingExact,
        dedupeKey,
        normalizedMeta,
      )
    ) {
      return existingExact;
    }
    await cancelSupersededActiveJobs(normalizedMeta, '');
  }
  if (!normalizedMeta?.forceRefresh) {
    const completedExact = await findReusableCompletedAIChatJobByDedupeKey(dedupeKey);
    if (completedExact && completedExact._id) {
      return completedExact;
    }
    const completedSameCell =
      await findReusableCompletedAIChatJobByQueueMeta(normalizedMeta);
    if (completedSameCell && completedSameCell._id) {
      log('method.ai.requestChat.reuse_completed_same_cell', {
        jobId: String(completedSameCell._id || ''),
        dedupeKey: String(completedSameCell.dedupeKey || ''),
        nextDedupeKey: dedupeKey,
        sourceCellId: String(normalizedMeta?.sourceCellId || '').toUpperCase(),
        sourceVersion: Number(normalizedMeta?.sourceVersion) || 0,
      });
      return completedSameCell;
    }
    const recentFailedExact = await findRecentFailedAIChatJobByDedupeKey(dedupeKey);
    if (recentFailedExact && recentFailedExact._id) {
      log('method.ai.requestChat.reuse_recent_failed', {
        jobId: String(recentFailedExact._id || ''),
        dedupeKey,
        sourceCellId: String(normalizedMeta?.sourceCellId || '').toUpperCase(),
      });
      return recentFailedExact;
    }
  }
  await cancelSupersededActiveJobs(normalizedMeta, dedupeKey);
  let job = await enqueueDurableJob({
    type: 'ai.request_chat',
    payload,
    dedupeKey,
    stalePolicy,
    maxAttempts: getAIQueueMaxRetries(),
    retryDelayMs: getAIQueueRetryDelayMs(),
  });
  if (normalizedMeta && isInvalidCompletedSheetAIJob(job)) {
    if (isWaitingDependenciesCompletedSheetAIJob(job)) {
      const dependencyBlock = await getQueuedTaskDependencyBlock(normalizedMeta);
      if (!dependencyBlock) {
        log('method.ai.requestChat.waiting_dependencies_resolved_retry', {
          jobId: String(job && job._id ? job._id : ''),
          dedupeKey,
          sourceCellId: String(normalizedMeta?.sourceCellId || '').toUpperCase(),
        });
      } else {
        log('method.ai.requestChat.reuse_waiting_dependencies', {
          jobId: String(job && job._id ? job._id : ''),
          dedupeKey,
          sourceCellId: String(normalizedMeta?.sourceCellId || '').toUpperCase(),
        });
        return job;
      }
    }
    const recentWaitingDependenciesRetry =
      await findRecentWaitingDependenciesAIChatRetryJobByBaseDedupeKey(dedupeKey);
    if (recentWaitingDependenciesRetry && recentWaitingDependenciesRetry._id) {
      const dependencyBlock = await getQueuedTaskDependencyBlock(normalizedMeta);
      if (!dependencyBlock) {
        log('method.ai.requestChat.waiting_dependencies_retry_resolved', {
          jobId: String(recentWaitingDependenciesRetry._id || ''),
          dedupeKey: String(recentWaitingDependenciesRetry.dedupeKey || ''),
          baseDedupeKey: dedupeKey,
          sourceCellId: String(normalizedMeta?.sourceCellId || '').toUpperCase(),
        });
      } else {
        log('method.ai.requestChat.reuse_recent_waiting_dependencies_retry', {
          jobId: String(recentWaitingDependenciesRetry._id || ''),
          dedupeKey: String(recentWaitingDependenciesRetry.dedupeKey || ''),
          baseDedupeKey: dedupeKey,
          sourceCellId: String(normalizedMeta?.sourceCellId || '').toUpperCase(),
        });
        return recentWaitingDependenciesRetry;
      }
    }
    const recentRetry = await findRecentAIChatRetryJobByBaseDedupeKey(dedupeKey);
    if (recentRetry && recentRetry._id) {
      log('method.ai.requestChat.reuse_recent_retry', {
        jobId: String(recentRetry._id || ''),
        dedupeKey: String(recentRetry.dedupeKey || ''),
        baseDedupeKey: dedupeKey,
        sourceCellId: String(normalizedMeta?.sourceCellId || '').toUpperCase(),
      });
      return recentRetry;
    }
    job = await requeueDurableJob(
      job,
      'Requeued invalid completed AI result for same cell/source',
    );
  }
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
  if (
    normalizedMeta &&
    shouldReapplyCompletedSheetAIJob(job, normalizedMeta)
  ) {
    const reapplyStartedAt = Date.now();
    await reapplyCompletedSheetAIJobResult(job, normalizedMeta);
    if (providerTraceId) {
      debugLog('aiProviderTiming', '[ai-provider][server]', {
        traceId: providerTraceId,
        step: 'completed_dedupe.apply.done',
        elapsedMs: Date.now() - reapplyStartedAt,
        formulaKind: String(normalizedMeta?.formulaKind || ''),
        triggeredBy: String(normalizedMeta?.triggeredBy || ''),
      });
      await recordAIProfileEvent({
        traceId: providerTraceId,
        source: 'aiProviderTiming',
        step: 'completed_dedupe.apply.done',
        sheetDocumentId: String(normalizedMeta?.sheetDocumentId || ''),
        activeSheetId: String(normalizedMeta?.activeSheetId || ''),
        sourceCellId: String(normalizedMeta?.sourceCellId || ''),
        formulaKind: String(normalizedMeta?.formulaKind || ''),
        triggeredBy: String(normalizedMeta?.triggeredBy || ''),
        elapsedMs: Date.now() - reapplyStartedAt,
      });
    }
  }
  return job;
}

function buildAcceptedEnqueueResponse(job) {
  return {
    accepted: true,
    jobId: String(job && job._id ? job._id : ''),
  };
}

function buildAcceptedCompletedJobResponse(job) {
  const resultMeta = job && job.resultMeta && typeof job.resultMeta === 'object'
    ? job.resultMeta
    : {};
  return buildJobResultEnvelope(job && Object.prototype.hasOwnProperty.call(job, 'result') ? job.result : '', {
    ...resultMeta,
    providerFetch: resultMeta.providerFetch === true,
  });
}

function shouldReapplyCompletedSheetAIJob(job, queueMeta) {
  if (!job || String(job.status || '').trim().toLowerCase() !== JOB_STATUS.COMPLETED) {
    return false;
  }
  if (!queueMeta || !queueMeta.sheetDocumentId || !queueMeta.activeSheetId) {
    return false;
  }
  if (!queueMeta.sourceCellId || !queueMeta.formulaKind) return false;
  const resultMeta = job.resultMeta && typeof job.resultMeta === 'object'
    ? job.resultMeta
    : {};
  if (resultMeta.skipped === true) return false;
  const formulaKind = String(queueMeta.formulaKind || '').trim().toLowerCase();
  if (
    formulaKind === FORMULA_RESULT_KINDS.ASK &&
    Object.prototype.hasOwnProperty.call(job, 'result') &&
    !String(job.result == null ? '' : job.result).trim()
  ) {
    return false;
  }
  if (Object.prototype.hasOwnProperty.call(job, 'result') && job.result != null) {
    return true;
  }
  return false;
}

function isReusableMediaConfigurationFailure(job) {
  if (!job || String(job.status || '').trim().toLowerCase() !== JOB_STATUS.FAILED) {
    return false;
  }
  const message = String(job.lastError || job.error || '').trim().toLowerCase();
  if (!message) return false;
  return (
    message.startsWith('configure an api key for ') ||
    message.includes(' before using video generation.') ||
    message.includes(' before using image generation.') ||
    message.includes(' before using audio generation.')
  );
}

function buildFailedGeneratedAudioAttachmentSource(fileName, message) {
  return buildAttachmentSourceValue({
    name: sanitizeGeneratedImageFileName(fileName || CONTENT_KINDS.AUDIO, 'mp3'),
    type: 'audio/mpeg',
    content: '',
    generated: true,
    pending: false,
    error: String(message || 'Audio generation failed').trim() || 'Audio generation failed',
  });
}

function buildFailedGeneratedMediaAttachmentSource(taskType, fileName, message) {
  const normalizedTaskType = String(taskType || '').trim().toLowerCase();
  if (normalizedTaskType === CONTENT_KINDS.VIDEO) {
    return buildFailedGeneratedVideoAttachmentSource(fileName || CONTENT_KINDS.VIDEO, message);
  }
  if (normalizedTaskType === CONTENT_KINDS.AUDIO) {
    return buildFailedGeneratedAudioAttachmentSource(fileName || CONTENT_KINDS.AUDIO, message);
  }
  return buildFailedGeneratedImageAttachmentSource(fileName || CONTENT_KINDS.IMAGE, message);
}

async function reapplyFailedSheetAIMediaJobResult(job, queueMeta, taskType, fileName) {
  if (
    !job ||
    !queueMeta ||
    !queueMeta.sheetDocumentId ||
    !queueMeta.activeSheetId ||
    !queueMeta.sourceCellId ||
    typeof applyQueuedSheetFailureHook !== 'function'
  ) {
    return false;
  }
  const message = String(job.lastError || job.error || 'AI generation failed').trim();
  try {
    await applyQueuedSheetFailureHook(
      {
        ...queueMeta,
        dedupeKey: String(job.dedupeKey || '').trim(),
      },
      {
        message,
        cacheKey:
          job.payload && typeof job.payload === 'object'
            ? String(job.payload.cacheKey || '')
            : '',
        cacheKind: FORMULA_RESULT_KINDS.ASK,
        content: buildFailedGeneratedMediaAttachmentSource(
          taskType,
          fileName,
          message,
        ),
      },
    );
    return true;
  } catch (error) {
    log('method.ai.media.reapply_failed.error', {
      jobId: String(job._id || ''),
      message: error && error.message ? error.message : String(error),
    });
    return false;
  }
}

async function shouldSkipResolvedAutoMediaEnqueue(queueMeta) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  if (!meta || !meta.sheetDocumentId || !meta.activeSheetId || !meta.sourceCellId) {
    return false;
  }
  if (String(meta.triggeredBy || '').trim().toLowerCase() === 'user') {
    return false;
  }
  if (meta.manualTriggerAI === true) return false;
  return shouldSkipQueuedResolvedTask({
    ...meta,
    forceRefresh: false,
  }, null, {
    preferLive: true,
  });
}

export function isInvalidCompletedSheetAIJob(job) {
  if (!job || String(job.status || '').trim().toLowerCase() !== JOB_STATUS.COMPLETED) {
    return false;
  }
  const resultMeta = job.resultMeta && typeof job.resultMeta === 'object'
    ? job.resultMeta
    : {};
  const reason = String(resultMeta.reason || '').trim();
  const queueMeta =
    job.payload &&
    typeof job.payload === 'object' &&
    job.payload.queueMeta &&
    typeof job.payload.queueMeta === 'object'
      ? job.payload.queueMeta
      : {};
  const formulaKind = String(queueMeta.formulaKind || '').trim().toLowerCase();
  const resultText = String(job.result == null ? '' : job.result).trim();
  const hasExternalizedResult =
    job.result && typeof job.result === 'object' && !Array.isArray(job.result);
  const shouldApplyGenericTextGuards =
    !(formulaKind === 'person' && hasExternalizedResult);
  return (
    resultMeta.skipped === true ||
    resultMeta.anomaly === true ||
    reason === 'skip_superseded' ||
    reason === 'waiting_dependencies' ||
    (
      shouldApplyGenericTextGuards &&
      isInvalidResolvedCellTextForQueueMeta(resultText, queueMeta)
    ) ||
    (
      formulaKind === FORMULA_RESULT_KINDS.ASK &&
      isScalarOnlyResolvedCellText(resultText) &&
      !hasQueueMetaResultShapeContext(queueMeta)
    ) ||
    (
      formulaKind === FORMULA_RESULT_KINDS.ASK &&
      (!resultText || resultText === '(empty response)')
    )
  );
}

export function isWaitingDependenciesCompletedSheetAIJob(job) {
  if (!job || String(job.status || '').trim().toLowerCase() !== JOB_STATUS.COMPLETED) {
    return false;
  }
  const resultMeta = job.resultMeta && typeof job.resultMeta === 'object'
    ? job.resultMeta
    : {};
  return (
    resultMeta.skipped === true &&
    String(resultMeta.reason || '').trim() === 'waiting_dependencies'
  );
}

async function reapplyCompletedSheetAIJobResult(job, queueMeta) {
  if (!shouldReapplyCompletedSheetAIJob(job, queueMeta)) return false;
  const resultMeta = job.resultMeta && typeof job.resultMeta === 'object'
    ? job.resultMeta
    : {};
  const task = {
    _id: String(job._id || ''),
    createdAt: job.createdAt || null,
    key: String(job.dedupeKey || job._id || 'ai-job'),
    payload: job.payload && typeof job.payload === 'object'
      ? { ...job.payload }
      : { messages: [] },
    queueMeta,
  };
  await applyTaskResult(
    task,
    {
      cacheKind:
        String(resultMeta.cacheKind || '').trim() ||
        String(queueMeta.preparedCacheKind || '').trim() ||
        String(queueMeta.formulaKind || '').trim(),
      cacheKey: String(queueMeta.preparedCacheKey || '').trim(),
      outputFormat:
        String(queueMeta.outputFormat || CONTENT_KINDS.TEXT).trim() || CONTENT_KINDS.TEXT,
      websiteContextArtifacts: normalizeWebsiteContextArtifacts(
        queueMeta.websiteContextArtifacts,
      ),
    },
    job.result,
    {
      resultReason: 'completed_dedupe_cache',
      resultMeta: {
        ...resultMeta,
        providerFetch: false,
        completedDedupeHit: true,
      },
    },
  );
  return true;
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
  if (
    options &&
    options.skipResolvedAuto === true &&
    await shouldSkipResolvedAutoMediaEnqueue(normalizedMeta)
  ) {
    return {
      _id: '',
      status: JOB_STATUS.COMPLETED,
      resultMeta: {
        skipped: true,
        reason: 'resolved_auto_media',
      },
    };
  }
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
    ...(options && options.extraPayload && typeof options.extraPayload === 'object'
      ? options.extraPayload
      : {}),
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

  const completedExact = await Jobs.findOneAsync(
    {
      type: jobType,
      dedupeKey,
      status: JOB_STATUS.COMPLETED,
    },
    {
      sort: { completedAt: -1, updatedAt: -1, createdAt: -1 },
    },
  );
  if (completedExact && completedExact._id) {
    if (
      normalizedMeta &&
      !(await shouldSkipResolvedAutoMediaEnqueue(normalizedMeta)) &&
      shouldReapplyCompletedSheetAIJob(completedExact, normalizedMeta)
    ) {
      await reapplyCompletedSheetAIJobResult(completedExact, normalizedMeta);
    }
    return completedExact;
  }

  const failedConfigurationExact = await Jobs.findOneAsync(
    {
      type: jobType,
      dedupeKey,
      status: JOB_STATUS.FAILED,
    },
    {
      sort: { updatedAt: -1, createdAt: -1 },
    },
  );
  if (
    failedConfigurationExact &&
    failedConfigurationExact._id &&
    isReusableMediaConfigurationFailure(failedConfigurationExact)
  ) {
    await reapplyFailedSheetAIMediaJobResult(
      failedConfigurationExact,
      normalizedMeta,
      taskType,
      fileName,
    );
    return failedConfigurationExact;
  }

  const job = await enqueueDurableJob({
    type: jobType,
    payload,
    dedupeKey,
    stalePolicy,
    maxAttempts: getAIQueueMaxRetries(),
    retryDelayMs: getAIQueueRetryDelayMs(),
  });
  if (
    normalizedMeta &&
    shouldReapplyCompletedSheetAIJob(job, normalizedMeta)
  ) {
    await reapplyCompletedSheetAIJobResult(job, normalizedMeta);
  }
  return job;
}

export async function enqueueAIChatRequestAccepted(messages, queueMeta) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  const selfContainedRunWorkbook =
    meta && String(meta.sheetDocumentId || '').trim().startsWith('virtual-formula-run:');
  const hasVirtualFormulaMeta = !!(
    meta &&
    meta.virtualFormula &&
    typeof meta.virtualFormula === 'object' &&
    String(meta.virtualFormula.runId || '').trim()
  );
  if (selfContainedRunWorkbook && !hasVirtualFormulaMeta) {
    log('method.ai.requestChatAccepted.skip_self_contained_without_run_meta', {
      sheetDocumentId: String(meta.sheetDocumentId || '').trim(),
      activeSheetId: String(meta.activeSheetId || '').trim(),
      sourceCellId: String(meta.sourceCellId || '').trim().toUpperCase(),
      formulaKind: String(meta.formulaKind || '').trim(),
    });
    return {
      accepted: false,
      skipped: true,
      reason: 'self-contained virtual formula AI requests require run metadata',
      jobId: '',
    };
  }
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
  if (job && String(job.status || '').trim() === JOB_STATUS.COMPLETED) {
    return buildAcceptedCompletedJobResponse(job);
  }
  return buildAcceptedEnqueueResponse(job);
}

export async function enqueueAIChatRequest(messages, queueMeta, options = {}) {
  const job = await enqueueAIChatRequestJob(messages, queueMeta, options);
  const waitOptions = {
    timeoutMs:
      Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 180_000,
    includeResultMeta: true,
  };
  return waitForJobResult(job && job._id, waitOptions);
}

export async function enqueueAIImageRequestAccepted(
  prompt,
  cacheKey,
  fileName,
  queueMeta,
  referenceImage = null,
) {
  const normalizedReferenceImage = normalizeImageReferenceImage(referenceImage);
  const job = await enqueueAIMediaRequestJob(
    'ai.generate_image',
    CONTENT_KINDS.IMAGE,
    prompt,
    appendImageReferenceImageCacheSuffix(cacheKey, normalizedReferenceImage),
    fileName,
    queueMeta,
    normalizedReferenceImage,
    null,
    { stalePolicy: 'cell-latest', skipResolvedAuto: true },
  );
  return buildAcceptedEnqueueResponse(job);
}

export async function enqueueAIImageRequest(
  prompt,
  cacheKey,
  fileName,
  queueMeta,
  referenceImage = null,
  options = {},
) {
  const normalizedMeta = normalizeQueueMeta(queueMeta || null);
  if (await shouldSkipResolvedAutoMediaEnqueue(normalizedMeta)) {
    return getResolvedSourceCellValue(normalizedMeta);
  }
  const normalizedReferenceImage = normalizeImageReferenceImage(referenceImage);
  const job = await enqueueAIMediaRequestJob(
    'ai.generate_image',
    CONTENT_KINDS.IMAGE,
    prompt,
    appendImageReferenceImageCacheSuffix(cacheKey, normalizedReferenceImage),
    fileName,
    normalizedMeta,
    normalizedReferenceImage,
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
  const normalizedMeta = normalizeQueueMeta(queueMeta || null);
  const resolvedReferenceImage = await resolveVideoReferenceImageForEnqueue(
    referenceImage,
    normalizedMeta,
  );
  const job = await enqueueAIMediaRequestJob(
    'ai.generate_video',
    CONTENT_KINDS.VIDEO,
    prompt,
    appendVideoReferenceImageCacheSuffix(cacheKey, resolvedReferenceImage),
    fileName,
    normalizedMeta,
    resolvedReferenceImage,
    durationSeconds,
    { stalePolicy: 'cell-latest', skipResolvedAuto: true },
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
  const normalizedMeta = normalizeQueueMeta(queueMeta || null);
  if (await shouldSkipResolvedAutoMediaEnqueue(normalizedMeta)) {
    return getResolvedSourceCellValue(normalizedMeta);
  }
  const resolvedReferenceImage = await resolveVideoReferenceImageForEnqueue(
    referenceImage,
    normalizedMeta,
  );
  const job = await enqueueAIMediaRequestJob(
    'ai.generate_video',
    CONTENT_KINDS.VIDEO,
    prompt,
    appendVideoReferenceImageCacheSuffix(cacheKey, resolvedReferenceImage),
    fileName,
    normalizedMeta,
    resolvedReferenceImage,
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
  mediaKind = '',
) {
  const job = await enqueueAIMediaRequestJob(
    'ai.generate_audio',
    CONTENT_KINDS.AUDIO,
    prompt,
    cacheKey,
    fileName,
    queueMeta,
    null,
    null,
    { stalePolicy: 'cell-latest', extraPayload: { mediaKind } },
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
    CONTENT_KINDS.AUDIO,
    prompt,
    cacheKey,
    fileName,
    queueMeta,
    null,
    null,
    { extraPayload: { mediaKind: String(options.mediaKind || '') } },
  );
  const waitOptions = {
    timeoutMs:
      Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 180_000,
  };
  return waitForJobResult(job && job._id, waitOptions);
}

export async function enqueueAICreateContentRequest(
  prompt,
  cacheKey,
  fileName,
  queueMeta,
  media = [],
  options = {},
) {
  const normalizedMeta = normalizeQueueMeta(queueMeta || null);
  if (await shouldSkipResolvedAutoMediaEnqueue(normalizedMeta)) {
    return getResolvedSourceCellValue(normalizedMeta);
  }
  const payload = {
    prompt: String(prompt || '').trim(),
    cacheKey: String(cacheKey || '').trim(),
    fileName: String(fileName || '').trim(),
    queueMeta: normalizedMeta,
    media: Array.isArray(media)
      ? media
          .map((item) => ({
            binaryArtifactId: String(item && item.binaryArtifactId || '').trim(),
            name: String(item && item.name || '').trim(),
            type: String(item && item.type || '').trim(),
          }))
          .filter((item) => item.binaryArtifactId)
      : [],
  };
  const dedupeKey = createTaskKey(CONTENT_KINDS.ATTACHMENT, payload, normalizedMeta);
  const job = await enqueueDurableJob({
    type: 'ai.create_content',
    payload,
    dedupeKey,
    maxAttempts: getAIQueueMaxRetries(),
    retryDelayMs: getAIQueueRetryDelayMs(),
    stalePolicy: 'cell-latest',
  });
  const waitOptions = {
    timeoutMs:
      Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 600_000,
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
    if (!task || task.state !== AI_QUEUE_TASK_STATES.QUEUED || !task.queueMeta) continue;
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

  async 'ai.recordClientProfileEvent'(event) {
    check(event, Match.ObjectIncluding({
      traceId: String,
      step: String,
    }));
    await recordAIProfileEvent({
      traceId: String(event.traceId || ''),
      source: 'aiClient',
      step: String(event.step || '').slice(0, 120),
      sheetDocumentId: String(event.sheetDocumentId || ''),
      activeSheetId: String(event.activeSheetId || ''),
      sourceCellId: String(event.sourceCellId || ''),
      formulaKind: String(event.formulaKind || ''),
      eventType: String(event.eventType || ''),
      sequence: Number(event.sequence) || 0,
      receiveLagMs: Number.isFinite(Number(event.receiveLagMs))
        ? Number(event.receiveLagMs)
        : null,
      clientTimestamp: Number.isFinite(Number(event.clientTimestamp))
        ? Number(event.clientTimestamp)
        : null,
      applyMs: Number.isFinite(Number(event.applyMs)) ? Number(event.applyMs) : null,
      totalClientMs: Number.isFinite(Number(event.totalClientMs))
        ? Number(event.totalClientMs)
        : null,
      changedCellCount: Number.isFinite(Number(event.changedCellCount))
        ? Number(event.changedCellCount)
        : null,
      visibleSheetId: String(event.visibleSheetId || ''),
      appliedPatch: event.appliedPatch === true,
      eventRevision: String(event.eventRevision || ''),
      previousKnownRevision: String(event.previousKnownRevision || ''),
      reason: String(event.reason || ''),
    });
    return { ok: true };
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

  async 'ai.getBrainstormSession'(sheetDocumentId, activeSheetId, sourceCellId) {
    check(sheetDocumentId, String);
    check(activeSheetId, String);
    check(sourceCellId, String);

    const selector = buildQueueMetaJobSelector({
      sheetDocumentId,
      activeSheetId,
      sourceCellId,
      formulaKind: 'brainstorm',
    });
    if (!selector) return null;

    const rows = await Jobs.find(
      selector,
      {
        sort: { createdAt: -1, updatedAt: -1 },
        limit: 1,
        fields: {
          _id: 1,
          status: 1,
          payload: 1,
          resultMeta: 1,
          lastError: 1,
          error: 1,
          createdAt: 1,
          updatedAt: 1,
          completedAt: 1,
        },
      },
    ).fetchAsync();
    const job = Array.isArray(rows) && rows.length ? rows[0] : null;
    return normalizeBrainstormSessionJob(job);
  },

  async 'ai.generateImageAttachment'(prompt, options) {
    check(prompt, String);
    check(options, {
      cacheKey: String,
      fileName: String,
      queueMeta: queueMetaMatch,
      referenceImage: mediaReferenceImageMatch,
    });

    return enqueueAIImageRequest(
      String(prompt || '').trim(),
      String(options && options.cacheKey ? options.cacheKey : ''),
      String(options && options.fileName ? options.fileName : ''),
      options && options.queueMeta ? options.queueMeta : null,
      options && options.referenceImage ? options.referenceImage : null,
      { timeoutMs: 180_000 },
    );
  },

  async 'ai.generateImageAttachmentAccepted'(prompt, options) {
    check(prompt, String);
    check(options, {
      cacheKey: String,
      fileName: String,
      queueMeta: queueMetaMatch,
      referenceImage: mediaReferenceImageMatch,
    });

    return enqueueAIImageRequestAccepted(
      String(prompt || '').trim(),
      String(options && options.cacheKey ? options.cacheKey : ''),
      String(options && options.fileName ? options.fileName : ''),
      options && options.queueMeta ? options.queueMeta : null,
      options && options.referenceImage ? options.referenceImage : null,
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
      mediaKind: Match.Maybe(String),
    });

    return enqueueAIAudioRequest(
      String(prompt || '').trim(),
      String(options && options.cacheKey ? options.cacheKey : ''),
      String(options && options.fileName ? options.fileName : ''),
      options && options.queueMeta ? options.queueMeta : null,
      {
        timeoutMs: 180_000,
        mediaKind: String(options && options.mediaKind ? options.mediaKind : ''),
      },
    );
  },

  async 'ai.generateAudioAttachmentAccepted'(prompt, options) {
    check(prompt, String);
    check(options, {
      cacheKey: String,
      fileName: String,
      queueMeta: queueMetaMatch,
      mediaKind: Match.Maybe(String),
    });

    return enqueueAIAudioRequestAccepted(
      String(prompt || '').trim(),
      String(options && options.cacheKey ? options.cacheKey : ''),
      String(options && options.fileName ? options.fileName : ''),
      options && options.queueMeta ? options.queueMeta : null,
      String(options && options.mediaKind ? options.mediaKind : ''),
    );
  },

  async 'ai.createContentAttachment'(prompt, options) {
    check(prompt, String);
    check(options, {
      cacheKey: String,
      fileName: String,
      queueMeta: queueMetaMatch,
      media: Match.Maybe([Object]),
    });

    return enqueueAICreateContentRequest(
      String(prompt || '').trim(),
      String(options && options.cacheKey ? options.cacheKey : ''),
      String(options && options.fileName ? options.fileName : ''),
      options && options.queueMeta ? options.queueMeta : null,
      Array.isArray(options && options.media) ? options.media : [],
      { timeoutMs: 600_000 },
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
        maxAttempts: getAIQueueMaxRetries(),
        retryDelayMs: getAIQueueRetryDelayMs(),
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
    if (isOpenAICompatibleProviderType(normalizedType) && apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    if (normalizedType === AI_PROVIDER_TYPES.GEMINI && apiKey) {
      headers['X-goog-api-key'] = apiKey;
    }
    if (normalizedType === AI_PROVIDER_TYPES.METACELLS_MEDIA_SERVER && apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    if (
      (isOpenAICompatibleProviderType(normalizedType) ||
        normalizedType === AI_PROVIDER_TYPES.GEMINI ||
        normalizedType === AI_PROVIDER_TYPES.LM_STUDIO) &&
      !normalizedModel
    ) {
      throw new AppError('invalid-model', 'Model is required');
    }

    if (normalizedType === AI_PROVIDER_TYPES.IMAGE_GENERATOR) {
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

    if (normalizedType === AI_PROVIDER_TYPES.METACELLS_MEDIA_SERVER) {
      const testUrl = `${effectiveUrl}/description`;
      log('method.ai.testProviderConnection.start', {
        provider: normalizedType,
        url: testUrl,
        model: normalizedModel,
      });
      const response = await fetch(testUrl, {
        method: 'GET',
        headers,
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
      normalizedType === AI_PROVIDER_TYPES.GEMINI
        ? `${effectiveUrl}/models/${encodeURIComponent(normalizedModel)}:generateContent`
        : `${effectiveUrl}/chat/completions`;
    if (normalizedType === AI_PROVIDER_TYPES.GEMINI && apiKey) {
      testUrl = appendApiKeyQuery(testUrl, apiKey);
    }
    const body = JSON.stringify(
      normalizedType === AI_PROVIDER_TYPES.GEMINI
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

export const __testing = {
  buildQueuedPayload,
  buildQueuedWorkbookFromPortableSnapshot,
  setInstalledVirtualFormulaDefinitionsLoader(loader) {
    loadInstalledVirtualFormulaDefinitionsForAI =
      typeof loader === 'function'
        ? loader
        : loadInstalledVirtualFormulaDefinitions;
  },
};
