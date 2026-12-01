// Description: LM Studio integration with auto/manual refresh control for askAI and listAI formulas.
import { AI_MODE } from './constants.js';
import { rpc } from '../../../../lib/rpc-client.js';
import {
  AI_LIST_DELIMITER,
  buildListSystemPrompt,
  buildTableSystemPrompt,
} from './ai-prompts.js';
import { buildAttachmentLinksMarkdown } from '../../../api/channels/mentioning.js';
import {
  ARTIFACT_STATUSES,
  CELL_STATUSES,
  RUNTIME_STATUS_CODES,
  normalizeCellStatusCode,
  runtimeStatusText,
} from '../../../lib/cell-state.js';
import {
  buildAttachmentSourceValue,
  parseAttachmentSourceValue,
} from '../../../engine/attachment-source.js';

var SHARED_AI_PENDING = {}; // cacheKey → Promise shared between concurrent AI requests
var SHARED_AI_RESULT_CACHE = {}; // cacheKey → answer, shared between concurrent server-side requests

const WEBSITE_SYSTEM_PROMPT = [
  'You are generating a complete static HTML page for a MetaCells WEBSITE formula.',
  'Use the user prompt as a website brief, not as literal page body copy.',
  'Return only one complete HTML document, starting with <!doctype html> or <html>.',
  'Include responsive CSS in a <style> tag.',
  'Do not include JavaScript, script tags, event handler attributes, external scripts, forms that submit, tracking pixels, or explanations.',
  'Do not invent links to pages that do not exist. Use only same-page internal anchors such as #about or #pricing for navigation.',
  'Use external URLs only when they are explicitly provided by the prompt/context, including WEBSITE_ASSET placeholders for referenced files.',
  'When the prompt/context provides image WEBSITE_ASSET placeholders, include those images in the page unless the user explicitly says not to use them.',
  'Use semantic HTML and polished copy that expands the brief into a useful page.',
].join('\n');

function shouldForceRefreshDurableJob(forceRefresh, queueMeta) {
  var meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : {};
  var triggeredBy = String(meta.triggeredBy || '').trim().toLowerCase();
  if (
    meta.manualTriggerAI === true ||
    triggeredBy === 'user' ||
    triggeredBy === 'manual' ||
    triggeredBy === 'refresh'
  ) {
    return true;
  }
  if (!forceRefresh) return false;
  if (triggeredBy === 'auto' && meta.forceRefresh !== true) return false;
  return (
    meta.forceRefresh === true ||
    forceRefresh === true
  );
}

function buildRefreshNonce(enabled) {
  return enabled ? String(Date.now()) + '-' + Math.random().toString(36).slice(2) : '';
}

function shouldDebounceAutoRequest(queueMeta) {
  var meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : {};
  var reason = String(meta.triggerReason || meta.computeReasonAI || '')
    .trim()
    .toLowerCase();
  if (reason === 'edit-commit' || reason === 'raw-edit') return false;
  if (
    reason === 'ai-result-apply' ||
    reason === 'ai-result-downstream-compute' ||
    reason === 'async-completion' ||
    reason === 'runtime-continuation' ||
    reason.indexOf('ai-result') === 0
  ) {
    return false;
  }
  return true;
}

function resolvePendingGeneratedArtifactStatus(mode, shouldRequest) {
  if (shouldRequest) return ARTIFACT_STATUSES.GENERATING;
  return mode === AI_MODE.manual
    ? ARTIFACT_STATUSES.MANUAL_WAIT
    : ARTIFACT_STATUSES.GENERATING;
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

export function isSkippedAIJobResultEnvelope(value) {
  if (!value || typeof value !== 'object') return false;
  if (value.__jobResultEnvelope !== true) return false;
  var meta = value.resultMeta && typeof value.resultMeta === 'object'
    ? value.resultMeta
    : {};
  var reason = String(meta.reason || '').trim();
  return !!(
    meta.skipped === true ||
    meta.anomaly === true ||
    reason === 'cancelled' ||
    reason === 'skip_superseded' ||
    reason === 'waiting_dependencies'
  );
}

function isAcceptedAIJobResponse(value) {
  return !!(
    value &&
    typeof value === 'object' &&
    value.accepted === true
  );
}

export function isInvalidAIResultCacheValue(value) {
  if (isSkippedAIJobResultEnvelope(value)) return true;
  if (value == null) return false;
  if (typeof value === 'string') {
    var normalized = value.trim();
    if (!normalized) return false;
    if (
      normalized === runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC) ||
      normalized === '(empty response)' ||
      normalized.indexOf('#AI_ERROR:') === 0 ||
      normalized === '[object Object]' ||
      normalized === '[object Promise]' ||
      normalized === '[object AsyncFunction]' ||
      normalized === '[object Function]' ||
      /^[\$€£]?\s*1[0-9]{12}$/.test(normalized)
    ) {
      return true;
    }
    if (/^Waiting for .+ to recompute$/.test(normalized)) return true;
    if (/^Params:\s+.+\s+are empty$/.test(normalized)) return true;
    return false;
  }
  if (Array.isArray(value)) {
    if (!value.length) return false;
    return value.some((entry) => isInvalidAIResultCacheValue(entry));
  }
  return false;
}

function extractAIOutputText(value, seen) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value !== 'object') return '';
  seen = seen || [];
  if (seen.indexOf(value) >= 0) return '';
  seen.push(value);
  if (Array.isArray(value)) {
    return value
      .map(function (item) {
        return extractAIOutputText(item, seen);
      })
      .filter(Boolean)
      .join('\n');
  }

  var directKeys = [
    'text',
    'output_text',
    'outputText',
    'response',
    'answer',
    'html',
    'markdown',
  ];
  for (var index = 0; index < directKeys.length; index += 1) {
    var key = directKeys[index];
    if (typeof value[key] === 'string' && value[key].trim()) return value[key];
  }

  if (value.__jobResultEnvelope === true && Object.prototype.hasOwnProperty.call(value, 'result')) {
    return extractAIOutputText(value.result, seen);
  }
  if (value.accepted === true) return '';
  if (Object.prototype.hasOwnProperty.call(value, 'result')) {
    var resultText = extractAIOutputText(value.result, seen);
    if (resultText) return resultText;
  }
  if (Object.prototype.hasOwnProperty.call(value, 'content')) {
    var contentText = extractAIOutputText(value.content, seen);
    if (contentText) return contentText;
  }
  if (value.message && typeof value.message === 'object') {
    var messageText = extractAIOutputText(value.message.content || value.message, seen);
    if (messageText) return messageText;
  }
  if (value.output && typeof value.output === 'object') {
    var outputText = extractAIOutputText(value.output, seen);
    if (outputText) return outputText;
  }
  if (Array.isArray(value.choices)) {
    var choiceText = extractAIOutputText(value.choices[0], seen);
    if (choiceText) return choiceText;
  }
  if (Array.isArray(value.candidates)) {
    var candidateText = extractAIOutputText(value.candidates[0], seen);
    if (candidateText) return candidateText;
  }
  if (Array.isArray(value.parts)) {
    var partsText = extractAIOutputText(value.parts, seen);
    if (partsText) return partsText;
  }

  try {
    return JSON.stringify(value);
  } catch (_error) {
    return '';
  }
}

function normalizeWebsiteContextArtifacts(value) {
  return (Array.isArray(value) ? value : [])
    .map(function (item) {
      var source = item && typeof item === 'object' ? item : {};
      var artifactId = String(source.artifactId || '').trim();
      if (!artifactId) return null;
      return {
        artifactId: artifactId,
        name: String(source.name || '').trim(),
        type: String(source.type || '').trim(),
        kind: String(source.kind || '').trim(),
        cellRef: String(source.cellRef || '').trim(),
        placeholder:
          String(source.placeholder || '').trim() ||
          '{{WEBSITE_ASSET:' + artifactId + '}}',
      };
    })
    .filter(Boolean);
}

function buildPublicWebsiteAssetPath(queueMeta, artifactId) {
  var meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : {};
  var sheetDocumentId = String(meta.sheetDocumentId || '').trim();
  var activeSheetId = String(meta.activeSheetId || '').trim();
  var sourceCellId = String(meta.sourceCellId || '').trim().toUpperCase();
  var id = String(artifactId || '').trim();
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
  return '(?:\\.?\\/)?WEBSITE_ASSET\\/' + fileNamePattern;
}

function replaceWebsiteAssetPathReferences(html, fileNamePattern, replacement) {
  var assetPathPattern = buildWebsiteAssetPathPattern(fileNamePattern);
  var next = html.replace(
    new RegExp("((?:src|href)\\s*=\\s*[\"'])" + assetPathPattern + "([\"'])", 'gi'),
    '$1' + replacement + '$2',
  );
  next = next.replace(
    new RegExp("url\\(\\s*([\"']?)" + assetPathPattern + "\\1\\s*\\)", 'gi'),
    'url(' + replacement + ')',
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
  var html = String(content == null ? '' : content);
  var replacements = [];
  normalizeWebsiteContextArtifacts(artifacts).forEach(function (artifact) {
    var replacement = buildPublicWebsiteAssetPath(queueMeta, artifact.artifactId);
    if (!replacement) return;
    replacements.push(replacement);
    var placeholders = [
      artifact.placeholder,
      '{{WEBSITE_ASSET:' + artifact.artifactId + '}}',
    ].filter(Boolean);
    placeholders.forEach(function (placeholder) {
      html = html.split(placeholder).join(replacement);
    });
    var name = String(artifact.name || '').trim();
    if (!name) return;
    var escapedName = escapeRegExp(name);
    html = html.replace(
      new RegExp("((?:src|href)\\s*=\\s*[\"'])" + escapedName + "([\"'])", 'gi'),
      '$1' + replacement + '$2',
    );
    html = replaceWebsiteAssetPathReferences(html, escapedName, replacement);
  });
  if (replacements.length === 1) {
    html = replaceWebsiteAssetPathReferences(
      html,
      '[^"\'\\s>)]+',
      replacements[0],
    );
  }
  return stripUnresolvedWebsiteAssetReferences(html);
}

export class AIService {
  constructor(storageService, onInvalidate, queueContext) {
    this.storageService = storageService;
    if (!this.storageService) {
      throw new Error('AIService requires a storage-backed StorageService');
    }
    var context = queueContext || {};
    this.onInvalidate = onInvalidate;
    this.sheetDocumentId = String(context.sheetDocumentId || '');
    this.getQueueActiveSheetId =
      typeof context.getActiveSheetId === 'function'
        ? context.getActiveSheetId
        : function () {
            return '';
          };
    this.getEditLockOwnerId =
      typeof context.getEditLockOwnerId === 'function'
        ? context.getEditLockOwnerId
        : function () {
            return '';
          };
    this.onAccepted =
      typeof context.onAccepted === 'function'
        ? context.onAccepted
        : function () {};
    this.cache = {};
    this.pending = {};
    this.model = null;
    this.manualTrigger = false;
    this.forceRefresh = false;
    this.suppressRequests = false;
    this.editDraftLocked = false;
    this.autoDebounceMs = 1000;
    this.autoDebounceTimer = null;
    this.autoDebounceActive = false;
    this.queuedAutoRequests = {};
    this.urlContentCacheTTLms = 3 * 24 * 60 * 60 * 1000;
    this._pendingPromises = [];
    this.acceptedOnlyTransport = !!context.acceptedOnlyTransport;
  }

  hasPendingRequests() {
    return this._pendingPromises.length > 0;
  }

  waitForPendingRequests() {
    if (
      this.autoDebounceActive ||
      Object.keys(this.queuedAutoRequests || {}).length
    ) {
      if (this.autoDebounceTimer) clearTimeout(this.autoDebounceTimer);
      this.autoDebounceTimer = null;
      this.autoDebounceActive = false;
      this.flushQueuedAutoRequests();
    }
    if (!this._pendingPromises.length) return Promise.resolve();
    // Use .catch to swallow rejections — we only need to wait for all
    // requests to settle (succeed or fail), not propagate errors.
    return Promise.all(
      this._pendingPromises.slice().map(function (p) {
        return p.catch(function () {});
      }),
    ).then(function () {});
  }

  _trackPromise(promise) {
    var self = this;
    self._pendingPromises.push(promise);
    promise.finally(function () {
      var idx = self._pendingPromises.indexOf(promise);
      if (idx >= 0) self._pendingPromises.splice(idx, 1);
    });
  }

  handleAcceptedJob(cacheKey, queueMeta, pendingValue) {
    delete this.pending[cacheKey];
    delete SHARED_AI_PENDING[cacheKey];
    return Promise.resolve(this.onAccepted(queueMeta || null)).then(
      function () {
        return pendingValue;
      },
    );
  }

  buildQueueMeta(meta) {
    var source = meta || {};
    var activeSheetId = '';
    var workbookSnapshot = null;
    var inferredTriggeredBy = '';
    var sourceCellId = String(source.sourceCellId || '').trim().toUpperCase();
    var sourceVersion = Number(source.sourceVersion) || 0;
    var editLockOwnerId = '';
    try {
      activeSheetId = String(this.getQueueActiveSheetId() || '');
    } catch (e) {}
    try {
      editLockOwnerId = String(this.getEditLockOwnerId() || '');
    } catch (e) {}
    if (!this.sheetDocumentId && source.workbookSnapshot) {
      workbookSnapshot = source.workbookSnapshot;
    } else if (!this.sheetDocumentId) {
      try {
        workbookSnapshot =
          this.storageService &&
          this.storageService.storage &&
          typeof this.storageService.storage.snapshot === 'function'
            ? this.storageService.storage.snapshot()
            : null;
      } catch (e) {
        workbookSnapshot = null;
      }
    }
    if (String(source.triggeredBy || '').trim()) {
      inferredTriggeredBy = String(source.triggeredBy || '').trim();
    } else if (source.manualTriggerAI === true || this.manualTrigger) {
      inferredTriggeredBy = 'user';
    } else if (source.forceRefresh === true || this.forceRefresh) {
      inferredTriggeredBy = 'refresh';
    } else {
      inferredTriggeredBy = 'auto';
    }
    if (
      !sourceVersion &&
      activeSheetId &&
      sourceCellId &&
      this.storageService &&
      typeof this.storageService.getCellVersionInfo === 'function'
    ) {
      try {
        var versionInfo = this.storageService.getCellVersionInfo(
          activeSheetId,
          sourceCellId,
        );
        sourceVersion =
          Number(versionInfo && versionInfo.sourceVersion) ||
          Number(versionInfo && versionInfo.version) ||
          0;
      } catch (e) {
        sourceVersion = 0;
      }
    }
    var aiProviderOverride = this.getSourceCellAIProviderOverride(sourceCellId);
    return {
      ...source,
      sheetDocumentId: this.sheetDocumentId,
      activeSheetId: activeSheetId,
      sourceCellId: sourceCellId,
      sourceVersion: sourceVersion,
      formulaKind: String(source.formulaKind || ''),
      triggerReason: String(
        source.triggerReason || source.computeReasonAI || source.reason || '',
      ).trim(),
      triggeredBy: inferredTriggeredBy,
      editLockOwnerId: editLockOwnerId,
      aiProviderOverride: aiProviderOverride,
      workbookSnapshot:
        workbookSnapshot && typeof workbookSnapshot === 'object'
          ? workbookSnapshot
          : null,
    };
  }

  getSourceCellAIProviderOverride(sourceCellId) {
    var cellId = String(sourceCellId || '').trim().toUpperCase();
    var activeSheetId = '';
    if (!cellId) return null;
    try {
      activeSheetId = String(this.getQueueActiveSheetId() || '');
    } catch (e) {}
    if (!activeSheetId) return null;
    if (
      !this.storageService ||
      typeof this.storageService.getCellMeta !== 'function'
    ) {
      return null;
    }
    var meta = this.storageService.getCellMeta(activeSheetId, cellId);
    var aiMeta =
      meta && meta.ai && typeof meta.ai === 'object' ? meta.ai : null;
    if (!aiMeta) return null;
    var providerId = String(aiMeta.providerId || '').trim();
    var modelId = String(aiMeta.modelId || '').trim();
    if (!providerId && !modelId) return null;
    return {
      providerId: providerId,
      modelId: modelId,
    };
  }

  buildAttachmentProviderCacheSuffix(override) {
    var source = override && typeof override === 'object' ? override : {};
    var providerId = String(source.providerId || '').trim();
    var modelId = String(source.modelId || '').trim();
    if (!providerId && !modelId) return '';
    return '\nprovider=' + providerId + '\nmodel=' + modelId;
  }

  getMode() {
    return this.storageService.getAIMode();
  }

  setMode(mode) {
    this.storageService.setAIMode(mode);
    if (mode !== AI_MODE.auto) {
      this.autoDebounceActive = false;
      this.queuedAutoRequests = {};
      if (this.autoDebounceTimer) clearTimeout(this.autoDebounceTimer);
      this.autoDebounceTimer = null;
    }
  }

  notifyActiveCellChanged() {
    if (this.getMode() !== AI_MODE.auto) return;
    this.autoDebounceActive = true;
    if (this.autoDebounceTimer) clearTimeout(this.autoDebounceTimer);

    this.autoDebounceTimer = setTimeout(() => {
      this.autoDebounceTimer = null;
      this.autoDebounceActive = false;
      this.flushQueuedAutoRequests();
    }, this.autoDebounceMs);
  }

  withManualTrigger(fn) {
    this.manualTrigger = true;
    try {
      var result = fn();
      if (result && typeof result.then === 'function') {
        return result.finally(() => {
          this.manualTrigger = false;
        });
      }
      return result;
    } finally {
      if (this.manualTrigger !== true) return;
      this.manualTrigger = false;
    }
  }

  withForcedRefresh(fn) {
    var previous = this.forceRefresh;
    this.forceRefresh = true;
    try {
      var result = fn();
      if (result && typeof result.then === 'function') {
        return result.finally(() => {
          this.forceRefresh = previous;
        });
      }
      return result;
    } finally {
      if (this.forceRefresh !== true) return;
      this.forceRefresh = previous;
    }
  }

  withRequestsSuppressed(fn) {
    var previous = this.suppressRequests;
    this.suppressRequests = true;
    try {
      return fn();
    } finally {
      this.suppressRequests = previous;
    }
  }

  setEditDraftLock(locked) {
    this.editDraftLocked = !!locked;
    if (!this.editDraftLocked) return;
    this.autoDebounceActive = false;
    this.queuedAutoRequests = {};
    if (this.autoDebounceTimer) clearTimeout(this.autoDebounceTimer);
    this.autoDebounceTimer = null;
  }

  getResolvedSourceCellValue(queueMeta) {
    var meta = queueMeta || {};
    var sheetId = String(meta.activeSheetId || '');
    var cellId = String(meta.sourceCellId || '').toUpperCase();
    if (!sheetId || !cellId) return '';
    var state = CELL_STATUSES.EMPTY;
    if (
      this.storageService &&
      typeof this.storageService.getCellState === 'function'
    ) {
      state = normalizeCellStatusCode(
        this.storageService.getCellState(sheetId, cellId),
        CELL_STATUSES.EMPTY,
      );
    }
    if (state !== CELL_STATUSES.RESOLVED) return '';
    if (
      this.storageService &&
      typeof this.storageService.getCellDisplayValue === 'function'
    ) {
      return String(
        this.storageService.getCellDisplayValue(sheetId, cellId) || '',
      );
    }
    return '';
  }

  ask(text, options) {
    var prompt = String(text == null ? '' : text);
    var opts = options || {};
    var systemPrompt = String(
      opts.systemPrompt == null ? '' : opts.systemPrompt,
    );
    var cacheKey = 'AI_CACHE:' + systemPrompt + '\n---\n' + prompt;
    var cached = this.syncPendingWithResolvedCache(
      cacheKey,
      this.loadCache(cacheKey),
    );
    var mode = this.getMode();
    var queueMeta = this.buildQueueMeta(opts.queueMeta);
    var requestForced = !!opts.forceRefresh;
    var suppressionBlocked =
      (this.suppressRequests || this.editDraftLocked) && !requestForced;
    var shouldRequest =
      (mode === AI_MODE.auto || this.manualTrigger || requestForced) &&
      !suppressionBlocked;
    var forceRefresh = requestForced || this.forceRefresh;
    var durableForceRefresh = shouldForceRefreshDurableJob(
      forceRefresh,
      queueMeta,
    );
    if (String(queueMeta && queueMeta.sourceCellId || '').toUpperCase() === 'H1') {
      console.info('[ai-service] ask-decision', {
        sourceCellId: 'H1',
        mode,
        hasCached: typeof cached !== 'undefined',
        requestForced,
        suppressionBlocked,
        shouldRequest,
        forceRefresh,
        durableForceRefresh,
        autoDebounceActive: !!this.autoDebounceActive,
        triggerReason: String(queueMeta && (queueMeta.triggerReason || queueMeta.computeReasonAI) || ''),
      });
    }

    if (
      typeof cached !== 'undefined' &&
      !durableForceRefresh &&
      !this.manualTrigger
    ) {
      return cached;
    }

    if (shouldRequest) {
      if (
        mode === AI_MODE.auto &&
        this.autoDebounceActive &&
        !durableForceRefresh &&
        shouldDebounceAutoRequest(queueMeta)
      ) {
        this.queuedAutoRequests[cacheKey] = {
          kind: 'ask',
          prompt: prompt,
          cacheKey: cacheKey,
          systemPrompt: systemPrompt,
          userContent: opts.userContent,
          queueMeta: queueMeta,
        };
      } else {
        this.requestAsk(
          prompt,
          cacheKey,
          durableForceRefresh,
          systemPrompt,
          opts.userContent,
          queueMeta,
        );
      }
    }

    if (typeof cached !== 'undefined' && !forceRefresh && !this.manualTrigger)
      return cached;
    return mode === AI_MODE.manual
      ? runtimeStatusText(RUNTIME_STATUS_CODES.MANUAL_RUN_REQUIRED)
      : runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
  }

  list(text, count, onResult, options) {
    var prompt = String(text == null ? '' : text);
    var total = parseInt(count, 10);
    if (isNaN(total) || total < 1) total = 5;
    if (total > 50) total = 50;
    var opts = options || {};
    var systemPrompt = String(
      opts.systemPrompt == null ? '' : opts.systemPrompt,
    );

    var cacheKey =
      'AI_LIST_CACHE:' + total + ':' + systemPrompt + '\n---\n' + prompt;
    var cached = this.syncPendingWithResolvedCache(
      cacheKey,
      this.loadListCache(cacheKey),
    );
    if (
      cached &&
      cached.length &&
      !this.manualTrigger &&
      typeof onResult === 'function'
    ) {
      onResult(cached);
    }
    var mode = this.getMode();
    var queueMeta = this.buildQueueMeta(opts.queueMeta);
    var requestForced = !!opts.forceRefresh;
    var suppressionBlocked =
      (this.suppressRequests || this.editDraftLocked) && !requestForced;
    var shouldRequest =
      (mode === AI_MODE.auto || this.manualTrigger || requestForced) &&
      !suppressionBlocked;
    var forceRefresh = requestForced || this.forceRefresh;
    var durableForceRefresh = shouldForceRefreshDurableJob(
      forceRefresh,
      queueMeta,
    );

    if (cached && cached.length && !durableForceRefresh && !this.manualTrigger) {
      return cached[0];
    }

    if (shouldRequest) {
      if (
        mode === AI_MODE.auto &&
        this.autoDebounceActive &&
        !durableForceRefresh &&
        shouldDebounceAutoRequest(queueMeta)
      ) {
        this.queuedAutoRequests[cacheKey] = {
          kind: 'list',
          prompt: prompt,
          count: total,
          cacheKey: cacheKey,
          onResult: onResult,
          systemPrompt: systemPrompt,
          userContent: opts.userContent,
          queueMeta: queueMeta,
        };
      } else {
        this.requestList(
          prompt,
          total,
          cacheKey,
          durableForceRefresh,
          onResult,
          systemPrompt,
          opts.userContent,
          queueMeta,
        );
      }
    }

    if (cached && cached.length && !this.manualTrigger) return cached[0];
    return mode === AI_MODE.manual
      ? runtimeStatusText(RUNTIME_STATUS_CODES.MANUAL_RUN_REQUIRED)
      : runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
  }

  askDirect(text) {
    var prompt = String(text == null ? '' : text).trim();
    if (!prompt) return Promise.resolve('');
    return this.requestChat([{ role: 'user', content: prompt }]).then(
      (content) => {
        return String(content || '').trim() || '(empty response)';
      },
    );
  }

  askTable(text, colsLimit, rowsLimit, options) {
    var prompt = String(text == null ? '' : text).trim();
    if (!prompt) return Promise.resolve([]);
    var opts = options || {};

    var cols = parseInt(colsLimit, 10);
    var rows = parseInt(rowsLimit, 10);
    if (isNaN(cols) || cols < 1) cols = null;
    if (isNaN(rows) || rows < 1) rows = null;
    var systemPrompt = String(
      opts.systemPrompt == null ? '' : opts.systemPrompt,
    );
    var cacheKey =
      'AI_TABLE_CACHE:' +
      (cols || 'auto') +
      ':' +
      (rows || 'auto') +
      ':' +
      systemPrompt +
      '\n---\n' +
      prompt;
    var cached = this.syncPendingWithResolvedCache(
      cacheKey,
      this.loadTableCache(cacheKey),
    );
    if (cached && cached.length && !this.manualTrigger) {
      if (typeof opts.onResult === 'function') opts.onResult(cached);
      return Promise.resolve(cached);
    }

    var mode = this.getMode();
    var requestForced = !!opts.forceRefresh;
    var suppressionBlocked =
      (this.suppressRequests || this.editDraftLocked) && !requestForced;
    var shouldRequest =
      (mode === AI_MODE.auto || this.manualTrigger || requestForced) &&
      !suppressionBlocked;
    var forceRefresh = requestForced || this.forceRefresh;
    var queueMeta = this.buildQueueMeta(opts.queueMeta);
    var durableForceRefresh = shouldForceRefreshDurableJob(
      forceRefresh,
      queueMeta,
    );

    if (!shouldRequest) return Promise.resolve([]);

    if (
      mode === AI_MODE.auto &&
      this.autoDebounceActive &&
      !durableForceRefresh &&
      shouldDebounceAutoRequest(queueMeta)
    ) {
      this.queuedAutoRequests[cacheKey] = {
        kind: 'table',
        prompt: prompt,
        cols: cols,
        rows: rows,
        cacheKey: cacheKey,
        onResult: opts.onResult,
        systemPrompt: systemPrompt,
        userContent: opts.userContent,
        queueMeta: queueMeta,
      };
      return Promise.resolve(cached || []);
    }

    return this.requestTable(
      prompt,
      cols,
      rows,
      cacheKey,
      durableForceRefresh,
      opts.onResult,
      systemPrompt,
      opts.userContent,
      queueMeta,
    );
  }

  buildUserMessageContent(prompt, userContent) {
    if (!Array.isArray(userContent) || !userContent.length) {
      return String(prompt == null ? '' : prompt);
    }
    var text = String(prompt == null ? '' : prompt);
    var parts = [];
    var replacedText = false;
    for (var i = 0; i < userContent.length; i++) {
      var part = userContent[i];
      if (!part || typeof part !== 'object') continue;
      if (part.type === 'text') {
        var partText = String(part.text == null ? '' : part.text);
        parts.push({
          type: 'text',
          text: replacedText ? partText : partText || text,
        });
        replacedText = true;
        continue;
      }
      if (part.type === 'image_url' && part.image_url && part.image_url.url) {
        parts.push({
          type: 'image_url',
          image_url: {
            url: String(part.image_url.url || ''),
          },
        });
      }
    }
    if (!replacedText && text) {
      parts.unshift({ type: 'text', text: text });
    }
    return parts.length ? parts : text;
  }

  loadCache(cacheKey) {
    if (Object.prototype.hasOwnProperty.call(this.cache, cacheKey)) {
      var localCached = this.cache[cacheKey];
      if (!isInvalidAIResultCacheValue(localCached)) return localCached;
      delete this.cache[cacheKey];
    }
    var stored = this.storageService.getCacheValue(cacheKey);
    if (typeof stored !== 'undefined') {
      if (isInvalidAIResultCacheValue(stored)) return;
      this.cache[cacheKey] = stored;
      return stored;
    }
    // Check shared result cache: set by concurrent server-side AIService instances
    // so this instance can pick up answers from parallel computeSheetSnapshot calls.
    if (Object.prototype.hasOwnProperty.call(SHARED_AI_RESULT_CACHE, cacheKey)) {
      var sharedResult = SHARED_AI_RESULT_CACHE[cacheKey];
      if (isInvalidAIResultCacheValue(sharedResult)) {
        delete SHARED_AI_RESULT_CACHE[cacheKey];
        return;
      }
      this.cache[cacheKey] = sharedResult;
      return sharedResult;
    }
  }

  loadListCache(cacheKey) {
    var value = this.loadCache(cacheKey);
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') return;

    try {
      var parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        this.cache[cacheKey] = parsed;
        return parsed;
      }
    } catch (e) {}
  }

  loadTableCache(cacheKey) {
    var value = this.loadCache(cacheKey);
    if (!Array.isArray(value)) {
      if (typeof value !== 'string') return;
      try {
        value = JSON.parse(value);
      } catch (e) {
        return;
      }
    }
    if (!Array.isArray(value) || !value.length) return;
    var isMatrix = value.every(function (row) {
      return Array.isArray(row);
    });
    if (!isMatrix) return;
    this.cache[cacheKey] = value;
    return value;
  }

  syncPendingWithResolvedCache(cacheKey, value) {
    if (typeof value === 'undefined') return value;
    delete this.pending[cacheKey];
    delete SHARED_AI_PENDING[cacheKey];
    return value;
  }

  flushQueuedAutoRequests() {
    var queued = this.queuedAutoRequests;
    this.queuedAutoRequests = {};

    for (var cacheKey in queued) {
      if (!Object.prototype.hasOwnProperty.call(queued, cacheKey)) continue;
      var task = queued[cacheKey];
      if (task.kind === 'list') {
        this.requestList(
          task.prompt,
          task.count,
          task.cacheKey,
          false,
          task.onResult,
          task.systemPrompt,
          task.userContent,
          task.queueMeta,
        );
      } else if (task.kind === 'table') {
        this.requestTable(
          task.prompt,
          task.cols,
          task.rows,
          task.cacheKey,
          false,
          task.onResult,
          task.systemPrompt,
          task.userContent,
          task.queueMeta,
        );
      } else {
        this.requestAsk(
          task.prompt,
          task.cacheKey,
          false,
          task.systemPrompt,
          task.userContent,
          task.queueMeta,
        );
      }
    }
  }

  hasInFlightWork() {
    if (this.editDraftLocked) return false;
    if (this.autoDebounceActive) return true;

    for (var p in this.pending) {
      if (Object.prototype.hasOwnProperty.call(this.pending, p)) return true;
    }
    for (var q in this.queuedAutoRequests) {
      if (Object.prototype.hasOwnProperty.call(this.queuedAutoRequests, q))
        return true;
    }
    return false;
  }

  isSourceCellPending(queueMeta) {
    var meta = queueMeta || {};
    var sheetId = String(meta.activeSheetId || '');
    var cellId = String(meta.sourceCellId || '').toUpperCase();
    if (!sheetId || !cellId) return false;
    var state = CELL_STATUSES.EMPTY;
    if (
      this.storageService &&
      typeof this.storageService.getCellState === 'function'
    ) {
      state = normalizeCellStatusCode(
        this.storageService.getCellState(sheetId, cellId),
        CELL_STATUSES.EMPTY,
      );
    }
    return state === CELL_STATUSES.PENDING;
  }

  appendAttachmentLinksToAnswer(answer, queueMeta) {
    var meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : {};
    var links = Array.isArray(meta.attachmentLinks) ? meta.attachmentLinks : [];
    if (!links.length) return String(answer == null ? '' : answer);
    var markdown = buildAttachmentLinksMarkdown(links);
    if (!markdown) return String(answer == null ? '' : answer);
    var text = String(answer == null ? '' : answer).trim();
    if (!text) return markdown;
    return text + '\n\n' + markdown;
  }

  buildImageAttachmentCacheKey(prompt, override) {
    return (
      'AI_IMAGE_CACHE:\n---\n' +
      String(prompt == null ? '' : prompt) +
      this.buildAttachmentProviderCacheSuffix(override)
    );
  }

  buildImageReferenceCacheSuffix(referenceImage) {
    var source =
      referenceImage && typeof referenceImage === 'object' ? referenceImage : null;
    if (!source) return '';
    var binaryArtifactId = String(source.binaryArtifactId || '').trim();
    if (!binaryArtifactId) return '';
    return '\nreference-image:' + binaryArtifactId;
  }

  buildPendingImageAttachmentSource(
    fileName,
    artifactStatus = ARTIFACT_STATUSES.GENERATING,
  ) {
    return buildAttachmentSourceValue({
      name: String(fileName || 'image.png').trim() || 'image.png',
      type: 'image/png',
      content: '',
      generated: true,
      generatedAs: 'IMAGE',
      pending: true,
      artifactStatus,
      startedAt: new Date().toISOString(),
    });
  }

  buildFailedImageAttachmentSource(fileName, message) {
    return buildAttachmentSourceValue({
      name: String(fileName || 'image.png').trim() || 'image.png',
      type: 'image/png',
      content: '',
      generated: true,
      pending: false,
      error: String(message || 'Image generation failed').trim(),
    });
  }

  buildVideoAttachmentCacheKey(prompt, override) {
    return (
      'AI_VIDEO_CACHE:\n---\n' +
      String(prompt == null ? '' : prompt) +
      this.buildAttachmentProviderCacheSuffix(override)
    );
  }

  buildReferenceImageCacheSuffix(referenceImage) {
    var source =
      referenceImage && typeof referenceImage === 'object' ? referenceImage : null;
    if (!source) return '';
    var binaryArtifactId = String(source.binaryArtifactId || '').trim();
    if (!binaryArtifactId) return '';
    return '\nreference-image:' + binaryArtifactId;
  }

  buildVideoDurationCacheSuffix(durationSeconds) {
    var duration = Number(durationSeconds);
    if (!Number.isFinite(duration) || duration <= 0) return '';
    return '\nduration-seconds:' + Math.round(duration);
  }

  buildPendingVideoAttachmentSource(
    fileName,
    artifactStatus = ARTIFACT_STATUSES.GENERATING,
  ) {
    return buildAttachmentSourceValue({
      name: String(fileName || 'video.mp4').trim() || 'video.mp4',
      type: 'video/mp4',
      content: '',
      generated: true,
      generatedAs: 'VIDEO',
      pending: true,
      artifactStatus,
      startedAt: new Date().toISOString(),
    });
  }

  buildFailedVideoAttachmentSource(fileName, message) {
    return buildAttachmentSourceValue({
      name: String(fileName || 'video.mp4').trim() || 'video.mp4',
      type: 'video/mp4',
      content: '',
      generated: true,
      pending: false,
      error: String(message || 'Video generation failed').trim(),
    });
  }

  buildAudioAttachmentCacheKey(text, override, mediaKind) {
    return (
      'AI_AUDIO_CACHE:\n---\n' +
      String(mediaKind || 'audio') +
      '\n---\n' +
      String(text == null ? '' : text) +
      this.buildAttachmentProviderCacheSuffix(override)
    );
  }

  buildContentAttachmentCacheKey(prompt, media, override) {
    var mediaKey = '';
    try {
      mediaKey = JSON.stringify(Array.isArray(media) ? media : []);
    } catch (_error) {
      mediaKey = '';
    }
    return (
      'AI_CONTENT_CACHE:\n---\n' +
      String(prompt == null ? '' : prompt) +
      '\n---\n' +
      mediaKey +
      this.buildAttachmentProviderCacheSuffix(override)
    );
  }

  buildWebsiteAttachmentCacheKey(prompt, override) {
    return (
      'AI_WEBSITE_CACHE:\n---\n' +
      WEBSITE_SYSTEM_PROMPT +
      '\n---\n' +
      String(prompt == null ? '' : prompt) +
      this.buildAttachmentProviderCacheSuffix(override)
    );
  }

  buildPendingAudioAttachmentSource(
    fileName,
    artifactStatus = ARTIFACT_STATUSES.GENERATING,
  ) {
    return buildAttachmentSourceValue({
      name: String(fileName || 'audio.mp3').trim() || 'audio.mp3',
      type: 'audio/mpeg',
      content: '',
      generated: true,
      generatedAs: 'AUDIO',
      pending: true,
      artifactStatus,
    });
  }

  buildPendingContentAttachmentSource(
    fileName,
    artifactStatus = ARTIFACT_STATUSES.GENERATING,
  ) {
    return buildAttachmentSourceValue({
      name: String(fileName || 'content.bin').trim() || 'content.bin',
      type: 'application/octet-stream',
      content: '',
      generated: true,
      generatedAs: 'CREATE_CONTENT',
      pending: true,
      artifactStatus,
      startedAt: new Date().toISOString(),
    });
  }

  buildPendingWebsiteAttachmentSource(
    fileName,
    artifactStatus = ARTIFACT_STATUSES.GENERATING,
  ) {
    return buildAttachmentSourceValue({
        name: String(fileName || 'website.html').trim() || 'website.html',
        type: 'text/html; charset=utf-8',
        content: '',
        generated: true,
        generatedAs: 'WEBSITE',
        pending: true,
        artifactStatus,
        startedAt: new Date().toISOString(),
      });
  }

  normalizeGeneratedWebsiteHtml(content, options) {
    var opts = options && typeof options === 'object' ? options : {};
    var unwrapped = unwrapAIOutputContent(content);
    var source = extractAIOutputText(unwrapped).trim();
    var attachment = parseAttachmentSourceValue(source);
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
    var doctypeIndex = source.toLowerCase().indexOf('<!doctype');
    var htmlIndex = source.toLowerCase().indexOf('<html');
    var startIndex = -1;
    if (doctypeIndex >= 0 && htmlIndex >= 0) {
      startIndex = Math.min(doctypeIndex, htmlIndex);
    } else {
      startIndex = doctypeIndex >= 0 ? doctypeIndex : htmlIndex;
    }
    if (startIndex > 0) source = source.slice(startIndex).trim();
    var endIndex = source.toLowerCase().lastIndexOf('</html>');
    if (endIndex >= 0) source = source.slice(0, endIndex + 7).trim();
    if (!/^<!doctype/i.test(source) && !/^<html[\s>]/i.test(source)) {
      source =
        '<!doctype html><html lang="en"><head><meta charset="utf-8" />' +
        '<meta name="viewport" content="width=device-width, initial-scale=1" />' +
        '<title>Generated website</title></head><body>' +
        source +
        '</body></html>';
    }
    source = source
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/\s+on[a-z]+\s*=\s*"[^"]*"/gi, '')
      .replace(/\s+on[a-z]+\s*=\s*'[^']*'/gi, '')
      .replace(/\s+on[a-z]+\s*=\s*[^\s>]+/gi, '');
    return source;
  }

  buildWebsiteAttachmentSource(fileName, content, options) {
    var opts = options && typeof options === 'object' ? options : {};
    var websiteContextArtifacts = normalizeWebsiteContextArtifacts(
      opts.websiteContextArtifacts,
    );
    return buildAttachmentSourceValue({
      name: String(fileName || 'website.html').trim() || 'website.html',
      type: 'text/html; charset=utf-8',
      content: this.normalizeGeneratedWebsiteHtml(content, opts),
      encoding: 'utf8',
      generated: true,
      generatedAs: 'WEBSITE',
      ...(websiteContextArtifacts.length ? { websiteContextArtifacts } : {}),
    });
  }

  buildFailedWebsiteAttachmentSource(fileName, message) {
    return buildAttachmentSourceValue({
      name: String(fileName || 'website.html').trim() || 'website.html',
      type: 'text/html; charset=utf-8',
      content: '',
      generated: true,
      generatedAs: 'WEBSITE',
      pending: false,
      error: String(message || 'Website generation failed').trim(),
    });
  }

  buildFailedAudioAttachmentSource(fileName, message) {
    return buildAttachmentSourceValue({
      name: String(fileName || 'audio.mp3').trim() || 'audio.mp3',
      type: 'audio/mpeg',
      content: '',
      generated: true,
      pending: false,
      error: String(message || 'Audio generation failed').trim(),
    });
  }

  generateImageAttachment(text, options) {
    var prompt = String(text == null ? '' : text).trim();
    if (!prompt) return '';
    var opts = options || {};
    var queueMeta = this.buildQueueMeta(opts.queueMeta);
    var referenceImage =
      opts.referenceImage && typeof opts.referenceImage === 'object'
        ? opts.referenceImage
        : null;
    var cacheKey = String(
      opts.cacheKey ||
        this.buildImageAttachmentCacheKey(prompt, queueMeta.aiProviderOverride) +
          this.buildImageReferenceCacheSuffix(referenceImage),
    );
    var fileName = String(opts.fileName || 'image.png').trim() || 'image.png';
    var cached = this.syncPendingWithResolvedCache(
      cacheKey,
      this.loadCache(cacheKey),
    );
    var mode = this.getMode();
    var requestForced = !!opts.forceRefresh;
    var suppressionBlocked =
      (this.suppressRequests || this.editDraftLocked) && !requestForced;
    var shouldRequest =
      (mode === AI_MODE.auto || this.manualTrigger || requestForced) &&
      !suppressionBlocked;
    var forceRefresh = requestForced || this.forceRefresh;
    var pendingSource = String(
      opts.pendingAttachmentSource ||
        this.buildPendingImageAttachmentSource(
          fileName,
          resolvePendingGeneratedArtifactStatus(mode, shouldRequest),
        ),
    );

    if (typeof cached !== 'undefined' && !forceRefresh) {
      return cached;
    }

    if (shouldRequest) {
      this.requestImageAttachment(
        prompt,
        cacheKey,
        fileName,
        forceRefresh,
        queueMeta,
        referenceImage,
      );
    }

    if (typeof cached !== 'undefined' && !forceRefresh) return cached;
    return pendingSource;
  }

  generateVideoAttachment(text, options) {
    var prompt = String(text == null ? '' : text).trim();
    if (!prompt) return '';
    var opts = options || {};
    var queueMeta = this.buildQueueMeta(opts.queueMeta);
    var referenceImage =
      opts.referenceImage && typeof opts.referenceImage === 'object'
        ? opts.referenceImage
        : null;
    var durationSeconds = Number(opts.durationSeconds);
    var cacheKey = String(
      opts.cacheKey ||
        this.buildVideoAttachmentCacheKey(prompt, queueMeta.aiProviderOverride) +
          this.buildReferenceImageCacheSuffix(referenceImage) +
          this.buildVideoDurationCacheSuffix(durationSeconds),
    );
    var fileName = String(opts.fileName || 'video.mp4').trim() || 'video.mp4';
    var cached = this.syncPendingWithResolvedCache(
      cacheKey,
      this.loadCache(cacheKey),
    );
    var mode = this.getMode();
    var requestForced = !!opts.forceRefresh;
    var suppressionBlocked =
      (this.suppressRequests || this.editDraftLocked) && !requestForced;
    var shouldRequest =
      (mode === AI_MODE.auto || this.manualTrigger || requestForced) &&
      !suppressionBlocked;
    var forceRefresh = requestForced || this.forceRefresh;
    var pendingSource = String(
      opts.pendingAttachmentSource ||
        this.buildPendingVideoAttachmentSource(
          fileName,
          resolvePendingGeneratedArtifactStatus(mode, shouldRequest),
        ),
    );

    if (typeof cached !== 'undefined' && !forceRefresh) {
      return cached;
    }

    if (shouldRequest) {
      this.requestVideoAttachment(
        prompt,
        cacheKey,
        fileName,
        forceRefresh,
        queueMeta,
        referenceImage,
        durationSeconds,
      );
    }

    if (typeof cached !== 'undefined' && !forceRefresh) return cached;
    return pendingSource;
  }

  generateWebsiteAttachment(text, options) {
    var prompt = String(text == null ? '' : text).trim();
    if (!prompt) return '';
    var opts = options || {};
    var queueMeta = this.buildQueueMeta(opts.queueMeta);
    var cacheKey = String(
      opts.cacheKey ||
        this.buildWebsiteAttachmentCacheKey(prompt, queueMeta.aiProviderOverride),
    );
    var fileName = String(opts.fileName || 'website.html').trim() || 'website.html';
    var websiteContextArtifacts = normalizeWebsiteContextArtifacts(
      opts.websiteContextArtifacts,
    );
    var cached = this.syncPendingWithResolvedCache(
      cacheKey,
      this.loadCache(cacheKey),
    );
    var mode = this.getMode();
    var requestForced = !!opts.forceRefresh;
    var suppressionBlocked =
      (this.suppressRequests || this.editDraftLocked) && !requestForced;
    var shouldRequest =
      (mode === AI_MODE.auto || this.manualTrigger || requestForced) &&
      !suppressionBlocked;
    var forceRefresh = requestForced || this.forceRefresh;
    var pendingSource = String(
      opts.pendingAttachmentSource ||
        this.buildPendingWebsiteAttachmentSource(
          fileName,
          resolvePendingGeneratedArtifactStatus(mode, shouldRequest),
        ),
    );

    if (typeof cached !== 'undefined' && !forceRefresh) {
      return cached;
    }

    if (shouldRequest) {
      this.requestWebsiteAttachment(
        prompt,
        cacheKey,
        fileName,
        forceRefresh,
        queueMeta,
        websiteContextArtifacts,
      );
    }

    if (typeof cached !== 'undefined' && !forceRefresh) return cached;
    return pendingSource;
  }

  generateAudioAttachment(text, options) {
    var prompt = String(text == null ? '' : text).trim();
    if (!prompt) return '';
    var opts = options || {};
    var queueMeta = this.buildQueueMeta(opts.queueMeta);
    var mediaKind = String(opts.mediaKind || 'audio').trim().toLowerCase() || 'audio';
    var cacheKey = String(
      opts.cacheKey ||
        this.buildAudioAttachmentCacheKey(prompt, queueMeta.aiProviderOverride, mediaKind),
    );
    var fileName = String(opts.fileName || 'audio.mp3').trim() || 'audio.mp3';
    var cached = this.syncPendingWithResolvedCache(
      cacheKey,
      this.loadCache(cacheKey),
    );
    var mode = this.getMode();
    var requestForced = !!opts.forceRefresh;
    var suppressionBlocked =
      (this.suppressRequests || this.editDraftLocked) && !requestForced;
    var shouldRequest =
      (mode === AI_MODE.auto || this.manualTrigger || requestForced) &&
      !suppressionBlocked;
    var forceRefresh = requestForced || this.forceRefresh;
    var pendingSource = String(
      opts.pendingAttachmentSource ||
        this.buildPendingAudioAttachmentSource(
          fileName,
          resolvePendingGeneratedArtifactStatus(mode, shouldRequest),
        ),
    );

    if (typeof cached !== 'undefined' && !forceRefresh) {
      return cached;
    }

    if (shouldRequest) {
      this.requestAudioAttachment(
        prompt,
        cacheKey,
        fileName,
        forceRefresh,
        queueMeta,
        mediaKind,
      );
    }

    if (typeof cached !== 'undefined' && !forceRefresh) return cached;
    return pendingSource;
  }

  generateContentAttachment(text, options) {
    var prompt = String(text == null ? '' : text).trim();
    if (!prompt) return '';
    var opts = options || {};
    var queueMeta = this.buildQueueMeta(opts.queueMeta);
    var media = Array.isArray(opts.media) ? opts.media : [];
    var cacheKey = String(
      opts.cacheKey ||
        this.buildContentAttachmentCacheKey(prompt, media, queueMeta.aiProviderOverride),
    );
    var fileName = String(opts.fileName || 'content.bin').trim() || 'content.bin';
    var cached = this.syncPendingWithResolvedCache(
      cacheKey,
      this.loadCache(cacheKey),
    );
    var mode = this.getMode();
    var requestForced = !!opts.forceRefresh;
    var suppressionBlocked =
      (this.suppressRequests || this.editDraftLocked) && !requestForced;
    var shouldRequest =
      (mode === AI_MODE.auto || this.manualTrigger || requestForced) &&
      !suppressionBlocked;
    var forceRefresh = requestForced || this.forceRefresh;
    var pendingSource = String(
      opts.pendingAttachmentSource ||
        this.buildPendingContentAttachmentSource(
          fileName,
          resolvePendingGeneratedArtifactStatus(mode, shouldRequest),
        ),
    );

    if (typeof cached !== 'undefined' && !forceRefresh) {
      return cached;
    }

    if (shouldRequest) {
      this.requestContentAttachment(
        prompt,
        cacheKey,
        fileName,
        forceRefresh,
        queueMeta,
        media,
      );
    }

    if (typeof cached !== 'undefined' && !forceRefresh) return cached;
    return pendingSource;
  }

  requestWebsiteAttachment(
    prompt,
    cacheKey,
    fileName,
    forceRefresh,
    queueMeta,
    websiteContextArtifacts,
  ) {
    if (this.pending[cacheKey]) {
      return this.pending[cacheKey];
    }
    if (
      SHARED_AI_PENDING[cacheKey] &&
      typeof SHARED_AI_PENDING[cacheKey].then === 'function'
    ) {
      return SHARED_AI_PENDING[cacheKey];
    }

    if (!forceRefresh) {
      var existing = this.loadCache(cacheKey);
      if (typeof existing !== 'undefined') {
        return Promise.resolve(existing);
      }
    }

    var done = () => {
      delete this.pending[cacheKey];
      delete SHARED_AI_PENDING[cacheKey];
      return Promise.resolve(this.onInvalidate(queueMeta || null));
    };

    var durableForceRefresh = shouldForceRefreshDurableJob(
      forceRefresh,
      queueMeta,
    );
    var preparedQueueMeta =
      queueMeta && typeof queueMeta === 'object'
        ? {
            ...queueMeta,
            preparedCacheKey: cacheKey,
            preparedCacheKind: 'ask',
            outputFormat: 'html_attachment',
            websiteContextArtifacts: normalizeWebsiteContextArtifacts(
              websiteContextArtifacts ||
                (queueMeta && queueMeta.websiteContextArtifacts),
            ),
            forceRefresh: durableForceRefresh,
            refreshNonce: buildRefreshNonce(durableForceRefresh),
          }
        : queueMeta;
    var messages = [
      { role: 'system', content: WEBSITE_SYSTEM_PROMPT },
      { role: 'user', content: String(prompt || '') },
    ];
    var enqueueMethod = this.acceptedOnlyTransport
      ? this.requestChatAccepted.bind(this)
      : this.requestChat.bind(this);
    var requestPromise = this.enrichPromptWithFetchedUrls(prompt)
      .then((finalPrompt) => {
        messages[1] = { role: 'user', content: String(finalPrompt || '') };
        return enqueueMethod(messages, preparedQueueMeta);
      })
      .then((content) => {
        if (this.acceptedOnlyTransport && isAcceptedAIJobResponse(content)) {
          return this.handleAcceptedJob(cacheKey, preparedQueueMeta, '');
        }
        var result = this.buildWebsiteAttachmentSource(fileName, content, {
          websiteContextArtifacts,
          queueMeta: preparedQueueMeta,
        });
        this.cache[cacheKey] = result;
        this.storageService.setCacheValue(cacheKey, result);
        SHARED_AI_RESULT_CACHE[cacheKey] = result;
        return done().then(() => result);
      })
      .catch((error) => {
        var failure = this.buildFailedWebsiteAttachmentSource(
          fileName,
          error && error.message ? error.message : String(error),
        );
        this.cache[cacheKey] = failure;
        this.storageService.setCacheValue(cacheKey, failure);
        SHARED_AI_RESULT_CACHE[cacheKey] = failure;
        return done().then(() => failure);
      });

    this.pending[cacheKey] = requestPromise;
    SHARED_AI_PENDING[cacheKey] = requestPromise;
    this._trackPromise(requestPromise);
    return requestPromise;
  }

  requestAsk(
    prompt,
    cacheKey,
    forceRefresh,
    systemPrompt,
    userContent,
    queueMeta,
  ) {
    var isDebugH1 =
      String(queueMeta && queueMeta.sourceCellId || '').toUpperCase() === 'H1';
    if (isDebugH1) {
      console.info('[ai-service] requestAsk-enter', {
        sourceCellId: 'H1',
        hasLocalPending: !!this.pending[cacheKey],
        hasSharedPending: !!SHARED_AI_PENDING[cacheKey],
        forceRefresh: !!forceRefresh,
      });
    }
    if (this.pending[cacheKey]) {
      if (isDebugH1) console.info('[ai-service] requestAsk-return-local-pending');
      return;
    }
    if (SHARED_AI_PENDING[cacheKey]) {
      // Another concurrent compute is already processing this key.
      // Track the shared Promise so waitForPendingRequests() can wait for it.
      var sharedP = SHARED_AI_PENDING[cacheKey];
      if (sharedP && typeof sharedP.then === 'function') {
        this._trackPromise(sharedP.catch(function () {}));
      }
      if (isDebugH1) console.info('[ai-service] requestAsk-return-shared-pending');
      return;
    }

    if (!forceRefresh) {
      var existing = this.loadCache(cacheKey);
      if (typeof existing !== 'undefined') {
        if (isDebugH1) {
          console.info('[ai-service] requestAsk-return-cache', {
            value: String(existing || '').slice(0, 120),
          });
        }
        return;
      }
    }

    var done = () => {
      delete this.pending[cacheKey];
      delete SHARED_AI_PENDING[cacheKey];
      return Promise.resolve(this.onInvalidate(queueMeta || null));
    };

    var messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({
      role: 'user',
      content: this.buildUserMessageContent(prompt, userContent),
    });
    var preparedQueueMeta =
      queueMeta && typeof queueMeta === 'object'
        ? (() => {
            var durableForceRefresh = shouldForceRefreshDurableJob(
              forceRefresh,
              queueMeta,
            );
            return {
              ...queueMeta,
              preparedCacheKey: cacheKey,
              preparedCacheKind: 'ask',
              forceRefresh: durableForceRefresh,
              refreshNonce: buildRefreshNonce(durableForceRefresh),
            };
          })()
        : queueMeta;

    var enqueueMethod = this.acceptedOnlyTransport
      ? this.requestChatAccepted.bind(this)
      : this.requestChat.bind(this);
    if (isDebugH1) {
      console.info('[ai-service] requestAsk-enqueue', {
        acceptedOnlyTransport: !!this.acceptedOnlyTransport,
        cacheKey: String(cacheKey || '').slice(0, 80),
      });
    }
    var requestPromise = this.enrichPromptWithFetchedUrls(prompt)
      .then((finalPrompt) => {
        messages[messages.length - 1] = {
          role: 'user',
          content: this.buildUserMessageContent(finalPrompt, userContent),
        };
        return enqueueMethod(messages, preparedQueueMeta);
      })
      .then((content) => {
        if (this.acceptedOnlyTransport && isAcceptedAIJobResponse(content)) {
          return this.handleAcceptedJob(
            cacheKey,
            preparedQueueMeta,
            runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC),
          );
        }
        if (isSkippedAIJobResultEnvelope(content)) {
          return done().then(() =>
            runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC),
          );
        }
        var answer = this.appendAttachmentLinksToAnswer(
          String(unwrapAIOutputContent(content) || '').trim() || '(empty response)',
          queueMeta,
        );
        this.cache[cacheKey] = answer;
        this.storageService.setCacheValue(cacheKey, answer);
        // Share the result globally so concurrent server-side computeSheetSnapshot
        // instances (different RPC requests) can pick up the answer on re-evaluation.
        SHARED_AI_RESULT_CACHE[cacheKey] = answer;
        return done();
      })
      .catch((err) => {
        this.cache[cacheKey] = '#AI_ERROR: ' + err.message;
        return done();
      });
    // Store the Promise in SHARED_AI_PENDING so concurrent requests can track it.
    SHARED_AI_PENDING[cacheKey] = requestPromise;
    this._trackPromise(requestPromise);
  }

  requestList(
    prompt,
    count,
    cacheKey,
    forceRefresh,
    onResult,
    systemPrompt,
    userContent,
    queueMeta,
  ) {
    if (
      this.pending[cacheKey] &&
      typeof this.pending[cacheKey].then === 'function'
    ) {
      return this.pending[cacheKey];
    }
    if (
      SHARED_AI_PENDING[cacheKey] &&
      typeof SHARED_AI_PENDING[cacheKey].then === 'function'
    ) {
      return SHARED_AI_PENDING[cacheKey];
    }
    if (this.pending[cacheKey] || SHARED_AI_PENDING[cacheKey]) {
      return;
    }

    if (!forceRefresh) {
      var existing = this.loadListCache(cacheKey);
      if (existing && existing.length) {
        return;
      }
    }

    var done = () => {
      delete this.pending[cacheKey];
      delete SHARED_AI_PENDING[cacheKey];
      return Promise.resolve(this.onInvalidate(queueMeta || null));
    };

    var listSystemPrompt = buildListSystemPrompt(count, AI_LIST_DELIMITER);
    var messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'system', content: listSystemPrompt });
    messages.push({
      role: 'user',
      content: this.buildUserMessageContent(prompt, userContent),
    });
    var preparedQueueMeta =
      queueMeta && typeof queueMeta === 'object'
        ? (() => {
            var durableForceRefresh = shouldForceRefreshDurableJob(
              forceRefresh,
              queueMeta,
            );
            return {
              ...queueMeta,
              preparedCacheKey: cacheKey,
              preparedCacheKind: 'list',
              forceRefresh: durableForceRefresh,
              refreshNonce: buildRefreshNonce(durableForceRefresh),
            };
          })()
        : queueMeta;

    var enqueueMethod = this.acceptedOnlyTransport
      ? this.requestChatAccepted.bind(this)
      : this.requestChat.bind(this);
    var requestPromise = this.enrichPromptWithFetchedUrls(prompt)
      .then((finalPrompt) => {
        messages[messages.length - 1] = {
          role: 'user',
          content: this.buildUserMessageContent(finalPrompt, userContent),
        };
        return enqueueMethod(messages, preparedQueueMeta);
      })
      .then((content) => {
        if (this.acceptedOnlyTransport && isAcceptedAIJobResponse(content)) {
          return this.handleAcceptedJob(cacheKey, preparedQueueMeta, []);
        }
        if (isSkippedAIJobResultEnvelope(content)) {
          return done().then(() => []);
        }
        var enriched = this.appendAttachmentLinksToAnswer(
          String(unwrapAIOutputContent(content) || ''),
          queueMeta,
        );
        var options = this.parseListOptions(enriched, count);
        this.cache[cacheKey] = options;
        this.storageService.setCacheValue(cacheKey, JSON.stringify(options));
        SHARED_AI_RESULT_CACHE[cacheKey] = options;
        if (typeof onResult === 'function') onResult(options);
        return done();
      })
      .catch((err) => {
        this.cache[cacheKey] = ['#AI_ERROR: ' + err.message];
        this.storageService.setCacheValue(
          cacheKey,
          JSON.stringify(this.cache[cacheKey]),
        );
        SHARED_AI_RESULT_CACHE[cacheKey] = this.cache[cacheKey];
        if (typeof onResult === 'function') onResult(this.cache[cacheKey]);
        return done();
      });
    this.pending[cacheKey] = requestPromise;
    SHARED_AI_PENDING[cacheKey] = requestPromise;
    this._trackPromise(requestPromise);
    return requestPromise;
  }

  requestTable(
    prompt,
    cols,
    rows,
    cacheKey,
    forceRefresh,
    onResult,
    systemPrompt,
    userContent,
    queueMeta,
  ) {
    var sharedPending = SHARED_AI_PENDING[cacheKey];
    if (
      this.pending[cacheKey] &&
      typeof this.pending[cacheKey].then === 'function'
    ) {
      return this.pending[cacheKey];
    }
    if (sharedPending && typeof sharedPending.then === 'function') {
      return sharedPending;
    }

    if (!forceRefresh) {
      var existing = this.loadTableCache(cacheKey);
      if (existing && existing.length) {
        if (typeof onResult === 'function') onResult(existing);
        return Promise.resolve(existing);
      }
    }

    var done = () => {
      delete this.pending[cacheKey];
      delete SHARED_AI_PENDING[cacheKey];
      return Promise.resolve(this.onInvalidate(queueMeta || null));
    };

    var tableInstruction = buildTableSystemPrompt(cols, rows);
    var messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'system', content: tableInstruction });
    messages.push({
      role: 'user',
      content: this.buildUserMessageContent(prompt, userContent),
    });
    var preparedQueueMeta =
      queueMeta && typeof queueMeta === 'object'
        ? (() => {
            var durableForceRefresh = shouldForceRefreshDurableJob(
              forceRefresh,
              queueMeta,
            );
            return {
              ...queueMeta,
              preparedCacheKey: cacheKey,
              preparedCacheKind: 'table',
              forceRefresh: durableForceRefresh,
              refreshNonce: buildRefreshNonce(durableForceRefresh),
            };
          })()
        : queueMeta;

    var enqueueMethod = this.acceptedOnlyTransport
      ? this.requestChatAccepted.bind(this)
      : this.requestChat.bind(this);
    var requestPromise = this.enrichPromptWithFetchedUrls(prompt)
      .then((finalPrompt) => {
        messages[messages.length - 1] = {
          role: 'user',
          content: this.buildUserMessageContent(finalPrompt, userContent),
        };
        return enqueueMethod(messages, preparedQueueMeta);
      })
      .then((content) => {
        if (this.acceptedOnlyTransport && isAcceptedAIJobResponse(content)) {
          return this.handleAcceptedJob(cacheKey, preparedQueueMeta, []);
        }
        if (isSkippedAIJobResultEnvelope(content)) {
          return done().then(() => []);
        }
        var matrix = this.parseTableResponse(
          String(unwrapAIOutputContent(content) || ''),
          cols,
          rows,
        );
        this.cache[cacheKey] = matrix;
        this.storageService.setCacheValue(cacheKey, JSON.stringify(matrix));
        SHARED_AI_RESULT_CACHE[cacheKey] = matrix;
        if (typeof onResult === 'function') onResult(matrix);
        return done().then(() => matrix);
      })
      .catch((error) => {
        var errorMatrix = [['#AI_ERROR: ' + (error && error.message ? error.message : String(error))]];
        this.cache[cacheKey] = errorMatrix;
        this.storageService.setCacheValue(cacheKey, JSON.stringify(errorMatrix));
        SHARED_AI_RESULT_CACHE[cacheKey] = errorMatrix;
        if (typeof onResult === 'function') onResult(errorMatrix);
        return done().then(() => errorMatrix);
      });

    this.pending[cacheKey] = requestPromise;
    SHARED_AI_PENDING[cacheKey] = requestPromise;
    this._trackPromise(requestPromise);
    return requestPromise;
  }

  requestImageAttachment(
    prompt,
    cacheKey,
    fileName,
    forceRefresh,
    queueMeta,
    referenceImage,
  ) {
    if (this.pending[cacheKey]) {
      return this.pending[cacheKey];
    }
    if (
      SHARED_AI_PENDING[cacheKey] &&
      typeof SHARED_AI_PENDING[cacheKey].then === 'function'
    ) {
      return SHARED_AI_PENDING[cacheKey];
    }

    if (!forceRefresh) {
      var existing = this.loadCache(cacheKey);
      if (typeof existing !== 'undefined') {
        return Promise.resolve(existing);
      }
    }

    var done = () => {
      delete this.pending[cacheKey];
      delete SHARED_AI_PENDING[cacheKey];
      return Promise.resolve(this.onInvalidate(queueMeta || null));
    };

    var rpcMethod = this.acceptedOnlyTransport
      ? 'ai.generateImageAttachmentAccepted'
      : 'ai.generateImageAttachment';
    var requestPromise = rpc(rpcMethod, prompt, {
      cacheKey: cacheKey,
      fileName: fileName,
      queueMeta: queueMeta,
      referenceImage:
        referenceImage && typeof referenceImage === 'object'
          ? referenceImage
          : null,
    })
      .then((attachmentSource) => {
        if (this.acceptedOnlyTransport && isAcceptedAIJobResponse(attachmentSource)) {
          return this.handleAcceptedJob(cacheKey, queueMeta, '');
        }
        var result = String(attachmentSource || '').trim();
        if (!result) {
          result = this.buildFailedImageAttachmentSource(
            fileName,
            'Image generation returned no file',
          );
        }
        this.cache[cacheKey] = result;
        this.storageService.setCacheValue(cacheKey, result);
        SHARED_AI_RESULT_CACHE[cacheKey] = result;
        return done().then(() => result);
      })
      .catch((error) => {
        var failure = this.buildFailedImageAttachmentSource(
          fileName,
          error && error.message ? error.message : String(error),
        );
        this.cache[cacheKey] = failure;
        this.storageService.setCacheValue(cacheKey, failure);
        SHARED_AI_RESULT_CACHE[cacheKey] = failure;
        return done().then(() => failure);
      });

    this.pending[cacheKey] = requestPromise;
    SHARED_AI_PENDING[cacheKey] = requestPromise;
    this._trackPromise(requestPromise);
    return requestPromise;
  }

  requestVideoAttachment(
    prompt,
    cacheKey,
    fileName,
    forceRefresh,
    queueMeta,
    referenceImage,
    durationSeconds,
  ) {
    if (this.pending[cacheKey]) {
      return this.pending[cacheKey];
    }
    if (
      SHARED_AI_PENDING[cacheKey] &&
      typeof SHARED_AI_PENDING[cacheKey].then === 'function'
    ) {
      return SHARED_AI_PENDING[cacheKey];
    }

    if (!forceRefresh) {
      var existing = this.loadCache(cacheKey);
      if (typeof existing !== 'undefined') {
        return Promise.resolve(existing);
      }
    }

    var done = () => {
      delete this.pending[cacheKey];
      delete SHARED_AI_PENDING[cacheKey];
      return Promise.resolve(this.onInvalidate(queueMeta || null));
    };

    var rpcMethod = this.acceptedOnlyTransport
      ? 'ai.generateVideoAttachmentAccepted'
      : 'ai.generateVideoAttachment';
    var requestPromise = rpc(rpcMethod, prompt, {
      cacheKey: cacheKey,
      fileName: fileName,
      queueMeta: queueMeta,
      referenceImage:
        referenceImage && typeof referenceImage === 'object'
          ? referenceImage
          : null,
      durationSeconds:
        Number.isFinite(Number(durationSeconds)) && Number(durationSeconds) > 0
          ? Math.round(Number(durationSeconds))
          : null,
    })
      .then((attachmentSource) => {
        if (this.acceptedOnlyTransport && isAcceptedAIJobResponse(attachmentSource)) {
          return this.handleAcceptedJob(cacheKey, queueMeta, '');
        }
        var result = String(attachmentSource || '').trim();
        if (!result) {
          result = this.buildFailedVideoAttachmentSource(
            fileName,
            'Video generation returned no file',
          );
        }
        this.cache[cacheKey] = result;
        this.storageService.setCacheValue(cacheKey, result);
        SHARED_AI_RESULT_CACHE[cacheKey] = result;
        return done().then(() => result);
      })
      .catch((error) => {
        var failure = this.buildFailedVideoAttachmentSource(
          fileName,
          error && error.message ? error.message : String(error),
        );
        this.cache[cacheKey] = failure;
        this.storageService.setCacheValue(cacheKey, failure);
        SHARED_AI_RESULT_CACHE[cacheKey] = failure;
        return done().then(() => failure);
      });

    this.pending[cacheKey] = requestPromise;
    SHARED_AI_PENDING[cacheKey] = requestPromise;
    this._trackPromise(requestPromise);
    return requestPromise;
  }

  requestAudioAttachment(prompt, cacheKey, fileName, forceRefresh, queueMeta, mediaKind) {
    if (this.pending[cacheKey]) {
      return this.pending[cacheKey];
    }
    if (
      SHARED_AI_PENDING[cacheKey] &&
      typeof SHARED_AI_PENDING[cacheKey].then === 'function'
    ) {
      return SHARED_AI_PENDING[cacheKey];
    }

    if (!forceRefresh) {
      var existing = this.loadCache(cacheKey);
      if (typeof existing !== 'undefined') {
        return Promise.resolve(existing);
      }
    }

    var done = () => {
      delete this.pending[cacheKey];
      delete SHARED_AI_PENDING[cacheKey];
      return Promise.resolve(this.onInvalidate(queueMeta || null));
    };

    var rpcMethod = this.acceptedOnlyTransport
      ? 'ai.generateAudioAttachmentAccepted'
      : 'ai.generateAudioAttachment';
    var requestPromise = rpc(rpcMethod, prompt, {
      cacheKey: cacheKey,
      fileName: fileName,
      queueMeta: queueMeta,
      mediaKind: String(mediaKind || ''),
    })
      .then((attachmentSource) => {
        if (this.acceptedOnlyTransport && isAcceptedAIJobResponse(attachmentSource)) {
          return this.handleAcceptedJob(cacheKey, queueMeta, '');
        }
        var result = String(attachmentSource || '').trim();
        if (!result) {
          result = this.buildFailedAudioAttachmentSource(
            fileName,
            'Audio generation returned no file',
          );
        }
        this.cache[cacheKey] = result;
        this.storageService.setCacheValue(cacheKey, result);
        SHARED_AI_RESULT_CACHE[cacheKey] = result;
        return done().then(() => result);
      })
      .catch((error) => {
        var failure = this.buildFailedAudioAttachmentSource(
          fileName,
          error && error.message ? error.message : String(error),
        );
        this.cache[cacheKey] = failure;
        this.storageService.setCacheValue(cacheKey, failure);
        SHARED_AI_RESULT_CACHE[cacheKey] = failure;
        return done().then(() => failure);
      });

    this.pending[cacheKey] = requestPromise;
    SHARED_AI_PENDING[cacheKey] = requestPromise;
    this._trackPromise(requestPromise);
    return requestPromise;
  }

  requestContentAttachment(prompt, cacheKey, fileName, forceRefresh, queueMeta, media) {
    if (this.pending[cacheKey]) {
      return this.pending[cacheKey];
    }
    if (
      SHARED_AI_PENDING[cacheKey] &&
      typeof SHARED_AI_PENDING[cacheKey].then === 'function'
    ) {
      return SHARED_AI_PENDING[cacheKey];
    }

    if (!forceRefresh) {
      var existing = this.loadCache(cacheKey);
      if (typeof existing !== 'undefined') {
        return Promise.resolve(existing);
      }
    }

    var done = () => {
      delete this.pending[cacheKey];
      delete SHARED_AI_PENDING[cacheKey];
      return Promise.resolve(this.onInvalidate(queueMeta || null));
    };

    var requestPromise = rpc('ai.createContentAttachment', prompt, {
      cacheKey: cacheKey,
      fileName: fileName,
      queueMeta: queueMeta,
      media: Array.isArray(media) ? media : [],
    })
      .then((attachmentSource) => {
        var result = String(attachmentSource || '').trim();
        if (!result) {
          result = this.buildPendingContentAttachmentSource(fileName);
        }
        this.cache[cacheKey] = result;
        this.storageService.setCacheValue(cacheKey, result);
        SHARED_AI_RESULT_CACHE[cacheKey] = result;
        return done().then(() => result);
      })
      .catch((error) => {
        var failure = buildAttachmentSourceValue({
          name: String(fileName || 'content.bin').trim() || 'content.bin',
          type: 'application/octet-stream',
          content: '',
          generated: true,
          pending: false,
          error: error && error.message ? error.message : String(error),
        });
        this.cache[cacheKey] = failure;
        this.storageService.setCacheValue(cacheKey, failure);
        SHARED_AI_RESULT_CACHE[cacheKey] = failure;
        return done().then(() => failure);
      });

    this.pending[cacheKey] = requestPromise;
    SHARED_AI_PENDING[cacheKey] = requestPromise;
    this._trackPromise(requestPromise);
    return requestPromise;
  }

  extractPromptUrls(text) {
    var source = String(text == null ? '' : text);
    var rawMatches = source.match(/https?:\/\/[^\s<>"')\]>]+/g) || [];
    var unique = {};
    var urls = [];

    for (var i = 0; i < rawMatches.length; i++) {
      var url = rawMatches[i].replace(/[>\])]+$/, '').replace(/[.,;!?]+$/, '');
      if (!url) continue;
      if (unique[url]) continue;
      unique[url] = true;
      urls.push(url);
    }

    return urls;
  }

  htmlToMarkdown(html) {
    var text = String(html == null ? '' : html);
    var TurndownCtor =
      typeof window !== 'undefined' ? window.TurndownService : null;
    if (TurndownCtor) {
      try {
        var turndownService = new TurndownCtor();
        return turndownService.turndown(text);
      } catch (e) {}
    }

    return text
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  fetchUrlAsMarkdown(url) {
    var cached = this.readUrlMarkdownCache(url);
    if (cached) return Promise.resolve(cached);

    return rpc('ai.fetchUrlMarkdown', url).then((markdown) => {
      markdown = this.htmlToMarkdown(markdown);
      var maxChars = 50000;
      var finalMarkdown =
        markdown.length > maxChars ? markdown.slice(0, maxChars) : markdown;
      this.writeUrlMarkdownCache(url, finalMarkdown);
      return finalMarkdown;
    });
  }

  urlMarkdownCacheKey(url) {
    return 'AI_URL_MD_CACHE:' + String(url || '');
  }

  readUrlMarkdownCache(url) {
    var key = this.urlMarkdownCacheKey(url);
    var raw = this.storageService.getCacheValue(key);
    if (!raw) return '';
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return '';
      var ts = parseInt(parsed.ts, 10);
      var markdown = String(parsed.markdown == null ? '' : parsed.markdown);
      if (!ts || !markdown) return '';
      if (Date.now() - ts > this.urlContentCacheTTLms) {
        this.storageService.removeCacheValue(key);
        return '';
      }
      return markdown;
    } catch (e) {
      this.storageService.removeCacheValue(key);
      return '';
    }
  }

  writeUrlMarkdownCache(url, markdown) {
    var key = this.urlMarkdownCacheKey(url);
    var payload = {
      ts: Date.now(),
      markdown: String(markdown == null ? '' : markdown),
    };
    try {
      this.storageService.setCacheValue(key, JSON.stringify(payload));
    } catch (e) {}
  }

  enrichPromptWithFetchedUrls(prompt) {
    var source = String(prompt == null ? '' : prompt);
    var urls = this.extractPromptUrls(source);
    if (!urls.length) return Promise.resolve(source);

    var basePrompt = source;
    for (var i = 0; i < urls.length; i++) {
      var escaped = urls[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      basePrompt = basePrompt.replace(
        new RegExp('<\\s*' + escaped + '\\s*>|' + escaped, 'g'),
        '',
      );
    }
    basePrompt = basePrompt.replace(/\s{2,}/g, ' ').trim();

    var tasks = urls.map((url) => {
      return this.fetchUrlAsMarkdown(url)
        .then((markdown) => {
          return {
            url: url,
            markdown: String(markdown || '').trim(),
          };
        })
        .catch(() => {
          return {
            url: url,
            markdown: '',
          };
        });
    });

    return Promise.all(tasks).then((results) => {
      var blocks = [];
      for (var j = 0; j < results.length; j++) {
        if (!results[j].markdown) continue;
        blocks.push(
          '<CONTENT START>\n' + results[j].markdown + '\n<CONTENT END>',
        );
      }
      if (!blocks.length) return source;
      return (basePrompt || source) + '\n\n' + blocks.join('\n\n');
    });
  }

  parseListOptions(text, count) {
    var source = String(text || '');
    var lines =
      source.indexOf(AI_LIST_DELIMITER) !== -1
        ? source.split(AI_LIST_DELIMITER)
        : source.split(/\r?\n/);
    var options = [];

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      line = line
        .replace(/^[-*]\s+/, '')
        .replace(/^\d+[.)]\s+/, '')
        .trim();
      if (!line) continue;
      options.push(line);
    }

    if (options.length <= 1) {
      var pipeFallback = source
        .split(/\s+\|\s+|\s*\|\s*/g)
        .map(function (part) {
          return part.trim();
        })
        .filter(Boolean);
      if (pipeFallback.length > options.length) {
        options = pipeFallback;
      }
    }

    if (!options[0]) {
      var fallback = source
        .split(/[;,]/)
        .map(function (part) {
          return part.trim();
        })
        .filter(Boolean);
      if (fallback.length) {
        options = fallback;
      }
    }

    return options;
  }

  parseTableResponse(text, colsLimit, rowsLimit) {
    var lines = String(text || '')
      .split(/\r?\n/)
      .map(function (line) {
        return line.trim();
      })
      .filter(Boolean);
    var tableLines = lines.filter(function (line) {
      return /\|/.test(line);
    });
    var source = tableLines.length ? tableLines : lines;

    var rows = [];
    for (var i = 0; i < source.length; i++) {
      var line = source[i];
      if (/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line))
        continue;
      if (!/\|/.test(line)) continue;
      var row = line;
      if (row.charAt(0) === '|') row = row.substring(1);
      if (row.charAt(row.length - 1) === '|')
        row = row.substring(0, row.length - 1);
      var cells = row.split('|').map(function (cell) {
        return cell.trim();
      });
      if (cells.length) rows.push(cells);
    }

    if (!rows.length) {
      var commaDelimited =
        source.length > 1 &&
        source.every(function (line) {
          return (String(line || '').match(/,/g) || []).length > 0;
        });
      var commaCount = commaDelimited
        ? (String(source[0] || '').match(/,/g) || []).length
        : 0;
      if (commaDelimited) {
        commaDelimited = source.every(function (line) {
          return (String(line || '').match(/,/g) || []).length === commaCount;
        });
      }
      rows = source
        .map(function (line) {
          var rawLine = String(line || '');
          var delimiter = /\t/.test(rawLine) ? /\t/ : commaDelimited ? /,/ : null;
          if (!delimiter) {
            return [rawLine.trim()].filter(function (cell) {
              return cell !== '';
            });
          }
          return rawLine
            .split(delimiter)
            .map(function (cell) {
              return cell.trim();
            })
            .filter(function (cell) {
              return cell !== '';
            });
        })
        .filter(function (r) {
          return r.length > 0;
        });
    }

    if (colsLimit) {
      rows = rows.map(function (r) {
        return r.slice(0, colsLimit);
      });
    }
    if (rowsLimit) {
      rows = rows.slice(0, rowsLimit);
    }
    return rows;
  }

  requestChat(messages, queueMeta) {
    return rpc('ai.requestChat', messages, queueMeta || null);
  }

  requestChatAccepted(messages, queueMeta) {
    return rpc('ai.requestChatAccepted', messages, queueMeta || null);
  }

  getModel() {
    if (this.model) return Promise.resolve(this.model);

    return rpc('ai.getModel')
      .then((model) => {
        this.model = model || 'local-model';
        return this.model;
      })
      .catch(() => {
        this.model = 'local-model';
        return this.model;
      });
  }
}
