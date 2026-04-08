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
  getEffectiveAIChatConcurrencySync,
  getJobSettingsSync,
  getLMStudioBaseUrl,
} from '../settings/index.js';
import {
  Jobs,
  JOB_STATUS,
  deferJobExecution,
  enqueueDurableJob,
  enqueueDurableJobAndWait,
  registerJobHandler,
  waitForJobResult,
} from '../jobs/index.js';
import { recordRecomputeTrace } from '../recompute-traces/index.js';
import { publishWorkbookEvent } from '../sheets/events/events-bus.js';
import { decodeWorkbookDocument } from '../sheets/workbook-codec.js';
import { collectAffectedCellKeysFromSignals } from '../sheets/server/compute.js';
import {
  buildWorkbookCellPatchRecordFromCell,
  getWorkbookCellRecord,
} from '../sheets/cell-record-helpers.js';
import { loadInstalledVirtualFormulaDefinitions } from '../virtual-formulas/index.js';

const URL_MARKDOWN_MAX_CHARS = 50000;
const URL_FETCH_TIMEOUT_MS = 60_000;
const AI_PROVIDER_FETCH_TIMEOUT_MS = 120_000;
const AI_QUEUE_CONCURRENCY = 5;
const AI_QUEUE_MAX_RETRIES = 3;
const AI_QUEUE_RETRY_DELAY_MS = 750;
const queueMetaMatch = Match.Maybe(
  Match.Where(
    (value) =>
      value == null ||
      (!!value && typeof value === 'object' && !Array.isArray(value)),
  ),
);
const editLockOwnerMatch = Match.Maybe(String);
const editLockSeqMatch = Match.Maybe(Number);

let cachedModel = null;
let aiQueueActiveCount = 0;
let loadSheetDocumentStorageHook = null;
let loadChannelPayloadsHook = null;
let applyQueuedSheetResultHook = null;
let applyQueuedSheetFailureHook = null;
const aiQueuedTasks = [];
const aiPendingTaskByKey = new Map();
const aiLockedSources = new Set();
const aiLockStateByKey = new Map();
const Sheets = defineModel('sheets');

function log(event, payload) {
  console.log(`[ai] ${event}`, payload);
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

async function fetchModelFromServer() {
  const provider = await getActiveAIProvider();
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
  setTimeout(() => {
    drainQueue().catch((error) => {
      log('queue.drain.error', {
        message: error && error.message ? error.message : String(error),
      });
    });
  }, 0);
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

  const rawStorage = new WorkbookStorageAdapter(workbookData);
  const storageService = new StorageService(rawStorage);
  const channelPayloads =
    typeof loadChannelPayloadsHook === 'function'
      ? (await loadChannelPayloadsHook()) || {}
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
  const sourceRawValue =
    sourceSheetId && sourceCellId
      ? String(storageService.getCellValue(sourceSheetId, sourceCellId) || '')
      : '';
  const runtimeOptions = { channelPayloads };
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
    const prepared = formulaEngine.prepareAIPrompt(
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
        cachedContent: String(storageService.getCacheValue(cacheKey) || ''),
      };
    });
  });
}

async function applyTaskResult(task, rebuiltPayloadMeta, finalContent) {
  var completedEventPatchBySheet = null;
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
          content: finalContent,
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
      });
    }
  }
  if (task.queueMeta && task.queueMeta.sheetDocumentId) {
    try {
      var latestWorkbook = await loadWorkbookForQueueMeta(task.queueMeta);
      var patchSheetId = String(task.queueMeta.activeSheetId || '');
      var patchCellId = String(task.queueMeta.sourceCellId || '').toUpperCase();
      var patchCell =
        latestWorkbook && patchSheetId && patchCellId
          ? getWorkbookCellRecord(latestWorkbook, patchSheetId, patchCellId)
          : null;
      var patchRecord = patchCell
        ? buildWorkbookCellPatchRecordFromCell(patchCell)
        : null;
      if (patchRecord && patchRecord.clear !== true) {
        completedEventPatchBySheet = {
          [patchSheetId]: {
            [patchCellId]: patchRecord,
          },
        };
      }
    } catch (_error) {}
    const changedCellIds = await collectChangedCellIdsForQueueMeta(
      task.queueMeta,
    );
    publishWorkbookEvent({
      type: 'workbook.ai.completed',
      sheetDocumentId: task.queueMeta.sheetDocumentId,
      activeSheetId: task.queueMeta.activeSheetId,
      changedCellIds: changedCellIds,
      sourceCellId: task.queueMeta.sourceCellId,
      formulaKind: task.queueMeta.formulaKind,
      status: 'completed',
      cellPatchBySheet: completedEventPatchBySheet,
    });
  }
  return finalContent;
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
  if (
    currentValue === '...' ||
    currentValue === '(manual: click Update)'
  ) {
    return false;
  }
  return true;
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

  if (String(task.queueMeta.formulaKind || '') === 'channel-feed') {
    return;
  }

  const rebuilt = await buildQueuedPayload(task.queueMeta);
  if (
    !rebuilt ||
    !Array.isArray(rebuilt.messages) ||
    !rebuilt.messages.length
  ) {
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
        queueIdentity: createQueueIdentity(queueMeta),
        dependencies: normalizeTaskDependencies(queueMeta.dependencies),
      }
    : null;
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
          setTimeout(() => {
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
  let rebuiltPayloadMeta = null;

  if (isTaskSourceLocked(task)) {
    return deferJobExecution(500, 'blocked by edit lock');
  }

  if (
    task.queueMeta &&
    String(task.queueMeta.formulaKind || '') !== 'channel-feed'
  ) {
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
    const rebuilt = await buildQueuedPayload(task.queueMeta);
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
    const model = await fetchModelFromServer();
    const provider = await getActiveAIProvider();
    const effectiveMessages = providerSupportsImageInput(provider, model)
      ? task.payload.messages || []
      : stripUnsupportedImageParts(task.payload.messages || []);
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
    return applyTaskResult(task, rebuiltPayloadMeta, finalContent);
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

export async function enqueueAIChatRequest(messages, queueMeta, options = {}) {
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
  const waitOptions = {
    timeoutMs:
      Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 180_000,
  };
  const formulaKind = String(normalizedMeta?.formulaKind || '');
  const canReuseActiveJob =
    normalizedMeta &&
    normalizedMeta.forceRefresh !== true &&
    formulaKind !== 'channel-feed' &&
    formulaKind !== 'channel-batch';
  if (canReuseActiveJob) {
    const activeJob = await findLatestActiveJobForQueueMeta(normalizedMeta);
    if (activeJob && activeJob._id) {
      log('method.ai.requestChat.reuse_active', {
        jobId: String(activeJob._id || ''),
        dedupeKey: String(activeJob.dedupeKey || ''),
        status: String(activeJob.status || ''),
        attempts: Number(activeJob.attempts) || 0,
        sourceCellId: String(normalizedMeta.sourceCellId || '').toUpperCase(),
      });
      return waitForJobResult(activeJob._id, waitOptions);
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
  await cancelSupersededActiveJobs(normalizedMeta, dedupeKey);
  if (existingExact && existingExact._id) {
    return waitForJobResult(existingExact._id, waitOptions);
  }
  const job = await enqueueDurableJob({
    type: 'ai.request_chat',
    payload,
    dedupeKey,
    maxAttempts: AI_QUEUE_MAX_RETRIES,
    retryDelayMs: AI_QUEUE_RETRY_DELAY_MS,
  });
  log('method.ai.requestChat.enqueued', {
    jobId: String(job && job._id ? job._id : ''),
    dedupeKey,
    formulaKind: String(normalizedMeta?.formulaKind || ''),
    sheetDocumentId: String(normalizedMeta?.sheetDocumentId || ''),
    activeSheetId: String(normalizedMeta?.activeSheetId || ''),
    sourceCellId: String(normalizedMeta?.sourceCellId || '').toUpperCase(),
  });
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
      } catch (e) {}
    }

    const normalizedType = String(providerType || '').trim().toLowerCase();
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

    log('method.ai.fetchProviderModels.start', {
      provider: normalizedType,
      url: effectiveUrl,
    });

    const modelsUrl =
      normalizedType === 'gemini' && apiKey
        ? appendApiKeyQuery(`${effectiveUrl}/models`, apiKey)
        : `${effectiveUrl}/models`;
    const response = await fetch(modelsUrl, {
      method: 'GET',
      headers,
    });

    if (!response.ok) {
      const body = await response.text();
      log('method.ai.fetchProviderModels.error', {
        provider: normalizedType,
        status: response.status,
        body: body.slice(0, 500),
      });
      throw new AppError(
        'fetch-models-error',
        `HTTP ${response.status}: ${body.slice(0, 200)}`,
      );
    }

    const data = await response.json();
    const rawModels =
      normalizedType === 'gemini'
        ? data && Array.isArray(data.models)
          ? data.models
          : []
        : data && Array.isArray(data.data)
          ? data.data
          : [];
    const models = rawModels
      .map((m) => {
        if (normalizedType === 'gemini') {
          const rawName = String((m && m.name) || '').trim();
          const modelId = rawName.replace(/^models\//, '');
          return {
            id: modelId,
            name: String((m && m.displayName) || modelId || rawName),
            owned_by: 'google',
          };
        }
        return {
          id: String((m && m.id) || ''),
          name: String((m && (m.name || m.id)) || ''),
          owned_by: String((m && m.owned_by) || ''),
        };
      })
      .filter((m) => m.id)
      .sort((a, b) => a.id.localeCompare(b.id));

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
