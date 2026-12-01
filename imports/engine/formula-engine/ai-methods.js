import {
  extractChannelMentionLabels,
  buildChannelAttachmentLinkSystemPrompt,
  getChannelAttachmentLinkEntries,
  formatChannelEventForPrompt,
  normalizeChannelLabel,
} from '../../api/channels/mentioning.js';
import { getAIResultMode } from '../../lib/ai-formula.js';
import {
  CELL_REFERENCE_SOURCE,
  normalizeCellReference,
} from '../../lib/cell-reference.js';
import {
  ARTIFACT_LIFECYCLES,
  AI_MESSAGE_PART_TYPES,
  CELL_STATUSES,
  CONTENT_KINDS,
  FORMULA_RESULT_KINDS,
  PROMPT_DEPENDENCY_KINDS,
  RUNTIME_STATUS_CODES,
  getAttachmentLifecycle,
  isRuntimePendingPlaceholder,
  isRuntimeWaitingText,
  normalizeCellStatusCode,
  runtimeStatusText,
} from '../../lib/cell-state.js';

var SHEET_CELL_REFERENCE_PATTERN = new RegExp(
  `^(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})$`,
);
var LOCAL_CELL_REFERENCE_PATTERN = new RegExp(`^(${CELL_REFERENCE_SOURCE})$`);
var AI_PROMPT_MENTION_PATTERN = new RegExp(
  `@@?(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})|@@?(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})|@@?(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})|@@?(${CELL_REFERENCE_SOURCE})|@@?([A-Za-z_][A-Za-z0-9_]*)`,
  'g',
);
var AI_TEXT_MENTION_PATTERN = new RegExp(
  `(_)?@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})|(_)?@(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})|(_)?@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})|(_)?@(${CELL_REFERENCE_SOURCE})|(_)?@([A-Za-z_][A-Za-z0-9_]*)`,
  'g',
);

function isPendingDependencyDisplayValue(value) {
  var normalized = String(value == null ? '' : value).trim();
  if (!normalized) return false;
  return isRuntimePendingPlaceholder(normalized) || isRuntimeWaitingText(normalized);
}

function hasPendingDependencyPlaceholderInPromptValue(value) {
  if (typeof value === 'string') {
    if (isPendingDependencyDisplayValue(value)) return true;
    var lines = value.split(/\r?\n/);
    for (var i = 0; i < lines.length; i += 1) {
      var line = String(lines[i] || '').trim();
      if (!line) continue;
      var contextMatch = /^-\s*[^:]+:\s*(.*)$/.exec(line);
      if (
        contextMatch &&
        isPendingDependencyDisplayValue(contextMatch[1])
      ) {
        return true;
      }
    }
    return false;
  }
  if (Array.isArray(value)) {
    for (var i = 0; i < value.length; i += 1) {
      if (hasPendingDependencyPlaceholderInPromptValue(value[i])) return true;
    }
    return false;
  }
  if (value && typeof value === 'object') {
    for (var key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      if (hasPendingDependencyPlaceholderInPromptValue(value[key])) return true;
    }
  }
  return false;
}

// Description: ai methods extracted from FormulaEngine for smaller logical modules.
export const aiMethods = {
  buildAISpillPresentationMatrix(mode, matrix) {
    var normalizedMode = String(mode || '').trim().toLowerCase();
    var rows = Array.isArray(matrix) ? matrix : [];
    if (normalizedMode === FORMULA_RESULT_KINDS.TABLE) return rows;
    if (normalizedMode === FORMULA_RESULT_KINDS.LIST) {
      return rows.map(function (row) {
        return Array.isArray(row) ? row : [row];
      });
    }
    return rows;
  },

  stripAISpillPresentationMatrix(mode, matrix) {
    var normalizedMode = String(mode || '').trim().toLowerCase();
    var rows = Array.isArray(matrix) ? matrix : [];
    if (normalizedMode === FORMULA_RESULT_KINDS.TABLE) return rows;
    if (normalizedMode === FORMULA_RESULT_KINDS.LIST) return rows;
    return rows;
  },

  buildAISpillPromptControlInstruction(columnName, filterValue) {
    var column = String(columnName || '').trim();
    var value = String(filterValue || '').trim();
    if (!column || !value) return '';
    if (/^(?:[<>]=?|!?=)/.test(value) || /^[-+]?\d/.test(value)) {
      return column + value;
    }
    return column + ' contains "' + value.replace(/"/g, '\\"') + '"';
  },

  preparedAIPromptHasPendingDependency(prepared) {
    var prompt = prepared && typeof prepared === 'object' ? prepared : null;
    if (!prompt) return false;
    return (
      hasPendingDependencyPlaceholderInPromptValue(prompt.userPrompt) ||
      hasPendingDependencyPlaceholderInPromptValue(prompt.systemPrompt) ||
      hasPendingDependencyPlaceholderInPromptValue(prompt.userContent)
    );
  },

  applyAISpillPromptControls(sheetId, sourceCellId, promptText) {
    var targetSheetId = String(sheetId || '');
    var targetCellId = String(sourceCellId || '').toUpperCase();
    var basePrompt = String(promptText == null ? '' : promptText).trim();
    if (!targetSheetId || !targetCellId || !basePrompt) return basePrompt;
    if (
      !this.storageService ||
      typeof this.storageService.getCellMeta !== 'function' ||
      typeof this.storageService.getCellValue !== 'function'
    ) {
      return basePrompt;
    }
    var meta = this.storageService.getCellMeta(targetSheetId, targetCellId);
    var raw = this.storageService.getCellValue(targetSheetId, targetCellId);
    var mode = getAIResultMode(raw, meta);
    if (
      mode !== FORMULA_RESULT_KINDS.LIST &&
      mode !== FORMULA_RESULT_KINDS.TABLE
    )
      return basePrompt;
    var aiMeta =
      meta && meta.ai && typeof meta.ai === 'object' ? meta.ai : null;
    if (!aiMeta) return basePrompt;
    var lines = [];
    var search = String((aiMeta && aiMeta.search) || '').trim();
    if (search) {
      lines.push('search "' + search.replace(/"/g, '\\"') + '"');
    }
    var filters =
      aiMeta && aiMeta.filters && typeof aiMeta.filters === 'object'
        ? aiMeta.filters
        : null;
    Object.keys(filters || {})
      .sort()
      .forEach((columnName) => {
        var instruction = this.buildAISpillPromptControlInstruction(
          columnName,
          filters[columnName],
        );
        if (instruction) lines.push(instruction);
      });
    var sort =
      aiMeta && aiMeta.sort && typeof aiMeta.sort === 'object'
        ? aiMeta.sort
        : null;
    var sortColumn = String((sort && sort.column) || '').trim();
    var sortDirection = String((sort && sort.direction) || '')
      .trim()
      .toLowerCase();
    if (
      sortColumn &&
      (sortDirection === 'asc' || sortDirection === 'desc')
    ) {
      lines.push('by ' + sortDirection.toUpperCase() + ' ' + sortColumn);
    }
    if (!lines.length) return basePrompt;
    return basePrompt + '\n\n' + lines.join('\n');
  },

  shouldApplyAsyncPromptResult(
    sheetId,
    sourceCellId,
    promptText,
    expectedSourceRaw,
    expectedPreparedPrompt,
    stack,
    options,
  ) {
    var currentRaw = String(
      this.storageService.getCellValue(sheetId, sourceCellId) || '',
    );
    if (currentRaw !== String(expectedSourceRaw || '')) {
      return false;
    }
    var expectedPrepared =
      expectedPreparedPrompt && typeof expectedPreparedPrompt === 'object'
        ? expectedPreparedPrompt
        : {
            userPrompt: expectedPreparedPrompt,
            systemPrompt: '',
            userContent: '',
          };
    var expectedUserPrompt = String(expectedPrepared.userPrompt || '');
    var expectedSystemPrompt = String(expectedPrepared.systemPrompt || '');
    var expectedUserContent = String(expectedPrepared.userContent || '');
    if (!expectedUserPrompt && !expectedSystemPrompt && !expectedUserContent) {
      return true;
    }
    try {
      if (!this.arePromptDependenciesResolved(sheetId, promptText, options)) {
        return false;
      }
      var prepared = this.prepareAIPrompt(
        sheetId,
        promptText,
        stack || {},
        options,
      );
      return (
        String((prepared && prepared.userPrompt) || '') ===
          expectedUserPrompt &&
        String((prepared && prepared.systemPrompt) || '') ===
          expectedSystemPrompt &&
        String((prepared && prepared.userContent) || '') ===
          expectedUserContent
      );
    } catch (_error) {
      return false;
    }
  },

  stripAIPromptImagePlaceholders(text) {
    return String(text == null ? '' : text)
      .replace(
        /\b(on|in)\s+<attached image:\s*[^>]+>(?=[ \t.,!?:;\-]|$)/gim,
        'in this image',
      )
      .replace(
        /\b(from)\s+<attached image:\s*[^>]+>(?=[ \t.,!?:;\-]|$)/gim,
        '$1 this image',
      )
      .replace(/(^|[ \t])<attached image:\s*[^>]+>(?=[ \t]|$)/gim, '$1this image')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\s+\?/g, '?')
      .replace(/\s+([.,!;:])/g, '$1')
      .trim();
  },

  getAttachmentForCell(sheetId, cellId, options) {
    var targetSheetId = String(sheetId || '');
    var targetCellId = String(cellId || '').toUpperCase();
    if (
      !targetSheetId ||
      !targetCellId ||
      typeof this.parseAttachmentSource !== 'function'
    )
      return null;
    var raw = String(
      this.storageService.getCellValue(targetSheetId, targetCellId) || '',
    );
    var computed =
      this.storageService &&
      typeof this.storageService.getCellComputedValue === 'function'
        ? String(
            this.storageService.getCellComputedValue(
              targetSheetId,
              targetCellId,
            ) || '',
          )
        : '';
    var attachment =
      this.parseAttachmentSource(raw) || this.parseAttachmentSource(computed);
    if (!attachment) return null;
    if (typeof this.recordDependencyAttachment === 'function') {
      this.recordDependencyAttachment(options, targetSheetId, targetCellId);
    }
    return {
      sheetId: targetSheetId,
      cellId: targetCellId,
      name: String(attachment.name || targetCellId),
      type: String(attachment.type || ''),
      binaryArtifactId: String(attachment.binaryArtifactId || ''),
      url: String(attachment.previewUrl || ''),
      downloadUrl: String(attachment.downloadUrl || ''),
      previewUrl: String(attachment.previewUrl || ''),
      content: this.resolveAttachmentContentOrThrow(
        attachment,
        targetSheetId,
        targetCellId,
      ),
    };
  },

  getImageAttachmentForCell(sheetId, cellId, options) {
    var attachment = this.getAttachmentForCell(sheetId, cellId, options);
    if (!attachment) return null;
    var type = String(attachment.type || '').toLowerCase();
    var previewUrl = String(
      attachment.previewUrl || attachment.downloadUrl || attachment.url || '',
    );
    if (type.indexOf('image/') !== 0 || !previewUrl) return null;
    return {
      sheetId: attachment.sheetId,
      cellId: attachment.cellId,
      name: String(attachment.name || attachment.cellId),
      type: String(attachment.type || ''),
      binaryArtifactId: String(attachment.binaryArtifactId || ''),
      url: previewUrl,
      downloadUrl: String(attachment.downloadUrl || previewUrl),
    };
  },

  getTextAttachmentForCell(sheetId, cellId, options) {
    var attachment = this.getAttachmentForCell(sheetId, cellId, options);
    if (!attachment) return null;
    var type = String(attachment.type || '').toLowerCase();
    if (type.indexOf('image/') === 0) return null;
    if (!String(attachment.content || '').trim()) return null;
    return attachment;
  },

  resolveImageAttachmentMention(sheetId, token, options) {
    var sourceSheetId = String(sheetId || '');
    var rawToken = String(token || '').trim();
    if (!rawToken) return null;

    var sheetCellMatch = SHEET_CELL_REFERENCE_PATTERN.exec(rawToken);
    if (sheetCellMatch) {
      var sheetName = sheetCellMatch[1] || sheetCellMatch[2] || '';
      var refSheetId = this.findSheetIdByName(sheetName);
      if (!refSheetId) return null;
      return this.getImageAttachmentForCell(
        refSheetId,
        normalizeCellReference(sheetCellMatch[3]),
        options,
      );
    }

    var localCellMatch = LOCAL_CELL_REFERENCE_PATTERN.exec(rawToken);
    if (localCellMatch) {
      return this.getImageAttachmentForCell(
        sourceSheetId,
        normalizeCellReference(localCellMatch[1]),
        options,
      );
    }

    var named = this.storageService.resolveNamedCell(rawToken);
    if (named && named.sheetId && named.cellId) {
      return this.getImageAttachmentForCell(
        named.sheetId,
        named.cellId,
        options,
      );
    }
    return null;
  },

  resolveTextAttachmentMention(sheetId, token, options) {
    var sourceSheetId = String(sheetId || '');
    var rawToken = String(token || '').trim();
    if (!rawToken) return null;

    var sheetCellMatch = SHEET_CELL_REFERENCE_PATTERN.exec(rawToken);
    if (sheetCellMatch) {
      var sheetName = sheetCellMatch[1] || sheetCellMatch[2] || '';
      var refSheetId = this.findSheetIdByName(sheetName);
      if (!refSheetId) return null;
      return this.getTextAttachmentForCell(
        refSheetId,
        normalizeCellReference(sheetCellMatch[3]),
        options,
      );
    }

    var localCellMatch = LOCAL_CELL_REFERENCE_PATTERN.exec(rawToken);
    if (localCellMatch) {
      return this.getTextAttachmentForCell(
        sourceSheetId,
        normalizeCellReference(localCellMatch[1]),
        options,
      );
    }

    var named = this.storageService.resolveNamedCell(rawToken);
    if (named && named.sheetId && named.cellId) {
      return this.getTextAttachmentForCell(
        named.sheetId,
        named.cellId,
        options,
      );
    }
    return null;
  },

  appendAIPromptImageAttachment(options, attachment) {
    if (!attachment || !options || typeof options !== 'object') return;
    if (!options.aiImageAttachments) options.aiImageAttachments = [];
    var list = options.aiImageAttachments;
    var key = [attachment.sheetId, attachment.cellId, attachment.url].join(':');
    for (var i = 0; i < list.length; i++) {
      var existing = list[i];
      if (!existing) continue;
      var existingKey = [existing.sheetId, existing.cellId, existing.url].join(
        ':',
      );
      if (existingKey === key) return;
    }
    list.push(attachment);
  },

  appendAIPromptTextAttachment(options, attachment) {
    if (!attachment || !options || typeof options !== 'object') return;
    if (!options.aiTextAttachments) options.aiTextAttachments = [];
    var list = options.aiTextAttachments;
    var key = [attachment.sheetId, attachment.cellId, attachment.name].join(':');
    for (var i = 0; i < list.length; i++) {
      var existing = list[i];
      if (!existing) continue;
      var existingKey = [
        existing.sheetId,
        existing.cellId,
        existing.name,
      ].join(':');
      if (existingKey === key) return;
    }
    list.push(attachment);
  },

  buildTextAttachmentUserContentPart(attachment) {
    if (!attachment) return null;
    var name = String(attachment.name || attachment.cellId || 'file').trim();
    var content = String(attachment.content || '').trim();
    if (!content) return null;
    return {
      type: AI_MESSAGE_PART_TYPES.TEXT,
      text: ['Attached file: ' + name, content].join('\n\n'),
    };
  },

  buildAIUserContent(userPrompt, imageAttachments, textAttachments) {
    var text = String(userPrompt == null ? '' : userPrompt).trim();
    var files = Array.isArray(textAttachments)
      ? textAttachments.filter((item) => item && item.content)
      : [];
    var images = Array.isArray(imageAttachments)
      ? imageAttachments.filter((item) => item && item.url)
      : [];
    if (images.length) {
      text = this.stripAIPromptImagePlaceholders(text);
    }
    if (!files.length && !images.length) return text;
    var parts = [];
    if (text) parts.push({ type: AI_MESSAGE_PART_TYPES.TEXT, text: text });
    for (var j = 0; j < files.length; j++) {
      var textPart = this.buildTextAttachmentUserContentPart(files[j]);
      if (textPart) parts.push(textPart);
    }
    for (var i = 0; i < images.length; i++) {
      parts.push({
        type: AI_MESSAGE_PART_TYPES.IMAGE_URL,
        image_url: {
          url: String(images[i].url || ''),
        },
      });
    }
    return parts;
  },

  getChannelPayloadMap(options) {
    var source =
      options &&
      typeof options === 'object' &&
      options.channelPayloads &&
      typeof options.channelPayloads === 'object'
        ? options.channelPayloads
        : {};
    return source;
  },

  shouldIncludeChannelAttachments(options) {
    return !!(
      options &&
      typeof options === 'object' &&
      options.includeChannelAttachments === true
    );
  },

  getChannelMentionValue(label, options) {
    var key = normalizeChannelLabel(label);
    if (!key) return '';
    var map = this.getChannelPayloadMap(options);
    return formatChannelEventForPrompt(map[key] || null, {
      includeAttachments: this.shouldIncludeChannelAttachments(options),
    });
  },

  buildChannelAttachmentSystemPrompt(labels, options) {
    var map = this.getChannelPayloadMap(options);
    var instructions = [];
    var seen = {};
    var source = Array.isArray(labels) ? labels : [];
    for (var i = 0; i < source.length; i++) {
      var key = normalizeChannelLabel(source[i]);
      if (!key || seen[key]) continue;
      seen[key] = true;
      var instruction = buildChannelAttachmentLinkSystemPrompt(
        map[key] || null,
        {
          includeAttachments: this.shouldIncludeChannelAttachments(options),
        },
      );
      if (instruction) instructions.push(instruction);
    }
    return instructions.join('\n');
  },

  buildChannelAttachmentLinks(labels, options) {
    var map = this.getChannelPayloadMap(options);
    var results = [];
    var seen = {};
    var source = Array.isArray(labels) ? labels : [];
    for (var i = 0; i < source.length; i++) {
      var key = normalizeChannelLabel(source[i]);
      if (!key) continue;
      var entries = getChannelAttachmentLinkEntries(map[key] || null, {
        includeAttachments: this.shouldIncludeChannelAttachments(options),
      });
      for (var j = 0; j < entries.length; j++) {
        var item = entries[j];
        var dedupeKey = String(item.name || '') + '::' + String(item.url || '');
        if (!item || !item.url || seen[dedupeKey]) continue;
        seen[dedupeKey] = true;
        results.push(item);
      }
    }
    return results;
  },

  getCurrentChannelEventIds(labels, options) {
    var map = this.getChannelPayloadMap(options);
    var result = {};
    var source = Array.isArray(labels) ? labels : [];
    for (var i = 0; i < source.length; i++) {
      var key = normalizeChannelLabel(source[i]);
      if (!key) continue;
      var payload = map[key] || null;
      var eventId =
        payload && (payload.eventId || payload._id)
          ? String(payload.eventId || payload._id)
          : '';
      if (!eventId) continue;
      result[key] = eventId;
    }
    return result;
  },

  shouldAppendForChannelEvent(sheetId, sourceCellId, channelLabels, options) {
    var labels = Array.isArray(channelLabels) ? channelLabels : [];
    if (!labels.length) return false;
    if (
      !this.storageService ||
      typeof this.storageService.getCellProcessedChannelEventIds !== 'function'
    )
      return false;
    var previous =
      this.storageService.getCellProcessedChannelEventIds(
        sheetId,
        sourceCellId,
      ) || {};
    var current = this.getCurrentChannelEventIds(labels, options);
    var changed = false;
    var hadPrevious = false;

    Object.keys(current).forEach((label) => {
      if (previous[label]) hadPrevious = true;
      if (previous[label] && previous[label] !== current[label]) {
        changed = true;
      }
    });

    return hadPrevious && changed;
  },

  isChannelDependencyResolved(label, options) {
    return !!this.getChannelMentionValue(label, options);
  },

  isCellDependencyResolved(sheetId, cellId, options) {
    var appliedResults =
      options &&
      options.appliedAIResultsByCell &&
      typeof options.appliedAIResultsByCell === 'object'
        ? options.appliedAIResultsByCell
        : null;
    var appliedKey =
      String(sheetId || '').trim() + ':' + String(cellId || '').trim().toUpperCase();
    if (
      appliedResults &&
      Object.prototype.hasOwnProperty.call(appliedResults, appliedKey)
    ) {
      var appliedValue = String(appliedResults[appliedKey] || '');
      if (
        appliedValue.trim() &&
        !isPendingDependencyDisplayValue(appliedValue)
      ) {
        return true;
      }
    }
    var raw = String(this.storageService.getCellValue(sheetId, cellId) || '');
    if (!raw) return true;
    var meta =
      this.storageService &&
      typeof this.storageService.getCellMeta === 'function'
        ? this.storageService.getCellMeta(sheetId, cellId)
        : null;
    var isFormula = !!(getAIResultMode(raw, meta) || /^=/.test(raw));
    var state = normalizeCellStatusCode(
      this.storageService.getCellState(sheetId, cellId),
      CELL_STATUSES.EMPTY,
    );
    var computedValue =
      this.storageService &&
      typeof this.storageService.getCellComputedValue === 'function'
        ? String(this.storageService.getCellComputedValue(sheetId, cellId) || '')
        : '';
    var displayValue =
      this.storageService &&
      typeof this.storageService.getCellDisplayValue === 'function'
        ? String(this.storageService.getCellDisplayValue(sheetId, cellId) || '')
        : '';
    // Attachment cells that are not actively pending/converting should be
    // treated as resolved for dependency purposes. Their stored state may be
    // stale 'pending' from a previous session that was never cleared.
    var attachment = this.parseAttachmentSource
      ? this.parseAttachmentSource(raw)
      : null;
    if (attachment) {
      // An attachment is genuinely pending only if it has pending/converting
      // flags AND has something to process (a name, content, or artifact ID).
      // Empty stubs with pending:true but no file data are dead placeholders
      // that will never complete — treat them as resolved.
      var isActivelyProcessing =
        getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.PENDING &&
        !!(attachment.name || attachment.content || attachment.contentArtifactId || attachment.binaryArtifactId);
      if (isActivelyProcessing) {
        return false;
      }
      return true;
    }
    if (!state) {
      if (!isFormula) return true;
      if (
        isPendingDependencyDisplayValue(computedValue) ||
        isPendingDependencyDisplayValue(displayValue)
      ) {
        return false;
      }
      return !!(computedValue || displayValue);
    }
    if (state === CELL_STATUSES.FAILED) return true;
    if (state === CELL_STATUSES.RESOLVED) {
      if (
        isPendingDependencyDisplayValue(computedValue) ||
        isPendingDependencyDisplayValue(displayValue)
      ) {
        return false;
      }
      return true;
    }
    return false;
  },

  isRegionDependencyResolved(sheetId, startCellId, endCellId, options) {
    var start = this.parseCellId(startCellId);
    var end = this.parseCellId(endCellId);
    if (!start || !end) return true;

    var rowStart = Math.min(start.row, end.row);
    var rowEnd = Math.max(start.row, end.row);
    var colStart = Math.min(start.col, end.col);
    var colEnd = Math.max(start.col, end.col);

    for (var r = rowStart; r <= rowEnd; r++) {
      for (var c = colStart; c <= colEnd; c++) {
        var cellId = this.columnIndexToLabel(c) + r;
        if (!this.isCellDependencyResolved(sheetId, cellId, options)) return false;
      }
    }

    return true;
  },

  arePromptDependenciesResolved(sheetId, text, options) {
    var dependencies = this.collectAIPromptDependencies(sheetId, text);
    for (var i = 0; i < dependencies.length; i++) {
      var dependency = dependencies[i];
      if (!dependency || !dependency.kind) continue;
      if (dependency.kind === PROMPT_DEPENDENCY_KINDS.CELL) {
        if (
          !this.isCellDependencyResolved(dependency.sheetId, dependency.cellId, options)
        )
          return false;
        continue;
      }
      if (dependency.kind === PROMPT_DEPENDENCY_KINDS.REGION) {
        if (
          !this.isRegionDependencyResolved(
            dependency.sheetId,
            dependency.startCellId,
            dependency.endCellId,
            options,
          )
        )
          return false;
        continue;
      }
      if (dependency.kind === PROMPT_DEPENDENCY_KINDS.CHANNEL) {
        if (!this.isChannelDependencyResolved(dependency.label, options))
          return false;
      }
    }
    return true;
  },

  collectAIPromptDependencies(sheetId, text) {
    var source = String(text == null ? '' : text);
    if (!source) return [];
    var pattern = AI_PROMPT_MENTION_PATTERN;
    var results = [];
    var seen = {};
    var m;

    while ((m = pattern.exec(source))) {
      var dependency = null;

      if (m[3] && m[4]) {
        var rangeSheetName = m[1] || m[2] || '';
        var rangeSheetId = this.findSheetIdByName(rangeSheetName);
        if (rangeSheetId) {
          dependency = {
            kind: PROMPT_DEPENDENCY_KINDS.REGION,
            sheetId: rangeSheetId,
            startCellId: normalizeCellReference(m[3]),
            endCellId: normalizeCellReference(m[4]),
          };
        }
      } else if (m[5] && m[6]) {
        dependency = {
          kind: PROMPT_DEPENDENCY_KINDS.REGION,
          sheetId: sheetId,
          startCellId: normalizeCellReference(m[5]),
          endCellId: normalizeCellReference(m[6]),
        };
      } else if (m[9]) {
        var refSheetName = m[7] || m[8] || '';
        var refSheetId = this.findSheetIdByName(refSheetName);
        if (refSheetId) {
          dependency = {
            kind: PROMPT_DEPENDENCY_KINDS.CELL,
            sheetId: refSheetId,
            cellId: normalizeCellReference(m[9]),
          };
        }
      } else if (m[10]) {
        dependency = {
          kind: PROMPT_DEPENDENCY_KINDS.CELL,
          sheetId: sheetId,
          cellId: normalizeCellReference(m[10]),
        };
      } else if (m[11]) {
        var token = String(m[11] || '').trim();
        if (this.isExistingCellId(token)) {
          dependency = {
            kind: PROMPT_DEPENDENCY_KINDS.CELL,
            sheetId: sheetId,
            cellId: normalizeCellReference(token),
          };
        } else {
          var named = this.storageService.resolveNamedCell(token);
          if (named && named.sheetId && named.startCellId && named.endCellId) {
            dependency = {
              kind: PROMPT_DEPENDENCY_KINDS.REGION,
              sheetId: named.sheetId,
              startCellId: String(named.startCellId).toUpperCase(),
              endCellId: String(named.endCellId).toUpperCase(),
            };
          } else if (named && named.sheetId && named.cellId) {
            dependency = {
              kind: PROMPT_DEPENDENCY_KINDS.CELL,
              sheetId: named.sheetId,
              cellId: String(named.cellId).toUpperCase(),
            };
          }
        }
      }

      if (!dependency) continue;
      var key =
        dependency.kind === PROMPT_DEPENDENCY_KINDS.REGION
          ? PROMPT_DEPENDENCY_KINDS.REGION +
            ':' +
            dependency.sheetId +
            ':' +
            dependency.startCellId +
            ':' +
            dependency.endCellId
          : PROMPT_DEPENDENCY_KINDS.CELL +
            ':' +
            dependency.sheetId +
            ':' +
            dependency.cellId;
      if (seen[key]) continue;
      seen[key] = true;
      results.push(dependency);
    }

    var channelLabels = extractChannelMentionLabels(source);
    for (var i = 0; i < channelLabels.length; i++) {
      var label = normalizeChannelLabel(channelLabels[i]);
      var key = PROMPT_DEPENDENCY_KINDS.CHANNEL + ':' + label;
      if (!label || seen[key]) continue;
      seen[key] = true;
      results.push({
        kind: PROMPT_DEPENDENCY_KINDS.CHANNEL,
        label: label,
      });
    }

    return results;
  },

  expandChannelMentionsInPromptText(text, options) {
    var source = String(text == null ? '' : text);
    if (!source) return '';
    var self = this;
    return source.replace(
      /(^|[^A-Za-z0-9_:/])\/([A-Za-z][A-Za-z0-9_-]*)\b/g,
      function (match, prefix, label) {
        if (typeof self.recordDependencyChannel === 'function') {
          self.recordDependencyChannel(options, label);
        }
        var resolved = self.getChannelMentionValue(label, options);
        return String(prefix || '') + String(resolved || '');
      },
    );
  },

  wrapResolvedMentionsForAI(sheetId, text, stack, options) {
    var source = String(text == null ? '' : text);
    if (!source) return '';
    var pattern = AI_TEXT_MENTION_PATTERN;

    return source.replace(
      pattern,
      (
        _,
        rangeRawPrefix,
        qSheetRange,
        pSheetRange,
        rangeStart,
        rangeEnd,
        localRangeRawPrefix,
        localRangeStart,
        localRangeEnd,
        sheetRawPrefix,
        qSheetCell,
        pSheetCell,
        sheetCellId,
        localCellRawPrefix,
        localCellId,
        plainRawPrefix,
        plainToken,
      ) => {
        try {
          var resolved = '';
          var imageAttachment = null;
          var textAttachment = null;
          if (rangeStart && rangeEnd) {
            var rangeSheetName = qSheetRange || pSheetRange || '';
            var rangeSheetId = this.findSheetIdByName(rangeSheetName);
            if (!rangeSheetId) return '';
            resolved = this.regionToCsv(
              rangeSheetId,
              normalizeCellReference(rangeStart),
              normalizeCellReference(rangeEnd),
              stack || {},
              options,
            );
          } else if (localRangeStart && localRangeEnd) {
            resolved = this.regionToCsv(
              sheetId,
              normalizeCellReference(localRangeStart),
              normalizeCellReference(localRangeEnd),
              stack || {},
              options,
            );
          } else if (sheetCellId) {
            var sheetName = qSheetCell || pSheetCell || '';
            var refSheetId = this.findSheetIdByName(sheetName);
            if (!refSheetId) return '';
            var rawMode = !!sheetRawPrefix;
            var normalizedSheetCellId = normalizeCellReference(sheetCellId);
            if (!rawMode) {
              imageAttachment = this.getImageAttachmentForCell(
                refSheetId,
                normalizedSheetCellId,
                options,
              );
              if (!imageAttachment) {
                textAttachment = this.getTextAttachmentForCell(
                  refSheetId,
                  normalizedSheetCellId,
                  options,
                );
              }
            }
            resolved = rawMode
              ? this.getMentionRawValue(refSheetId, normalizedSheetCellId)
              : this.getMentionValue(
                  refSheetId,
                  normalizedSheetCellId,
                  stack,
                  options,
                );
          } else if (localCellId) {
            var localRawMode = !!localCellRawPrefix;
            var normalizedLocalCellId = normalizeCellReference(localCellId);
            if (!localRawMode) {
              imageAttachment = this.getImageAttachmentForCell(
                sheetId,
                normalizedLocalCellId,
                options,
              );
              if (!imageAttachment) {
                textAttachment = this.getTextAttachmentForCell(
                  sheetId,
                  normalizedLocalCellId,
                  options,
                );
              }
            }
            resolved = localRawMode
              ? this.getMentionRawValue(sheetId, normalizedLocalCellId)
              : this.getMentionValue(
                  sheetId,
                  normalizedLocalCellId,
                  stack,
                  options,
                );
          } else if (plainToken) {
            if (!plainRawPrefix) {
              imageAttachment = this.resolveImageAttachmentMention(
                sheetId,
                plainToken,
                options,
              );
              if (!imageAttachment) {
                textAttachment = this.resolveTextAttachmentMention(
                  sheetId,
                  plainToken,
                  options,
                );
              }
            }
            resolved = this.getPlainMentionValue(
              sheetId,
              plainToken,
              stack,
              options,
              !!plainRawPrefix,
            );
          }
          if (imageAttachment) {
            this.appendAIPromptImageAttachment(options, imageAttachment);
            return (
              '<attached image: ' +
              String(
                imageAttachment.name || imageAttachment.cellId || 'image',
              ) +
              '>'
            );
          }
          if (textAttachment) {
            this.appendAIPromptTextAttachment(options, textAttachment);
            return (
              '<attached file: ' +
              String(textAttachment.name || textAttachment.cellId || 'file') +
              '>'
            );
          }
          return String(resolved == null ? '' : resolved);
        } catch (e) {
          return '';
        }
      },
    );
  },

  expandMentionsInPromptText(sheetId, text, stack, options) {
    var source = String(text == null ? '' : text);
    if (!source) return '';
    var pattern = AI_TEXT_MENTION_PATTERN;

    return source.replace(
      pattern,
      (
        _,
        rangeRawPrefix,
        qSheetRange,
        pSheetRange,
        rangeStart,
        rangeEnd,
        localRangeRawPrefix,
        localRangeStart,
        localRangeEnd,
        sheetRawPrefix,
        qSheetCell,
        pSheetCell,
        sheetCellId,
        localCellRawPrefix,
        localCellId,
        plainRawPrefix,
        plainToken,
      ) => {
        try {
          if (rangeStart && rangeEnd) {
            var rangeSheetName = qSheetRange || pSheetRange || '';
            var rangeSheetId = this.findSheetIdByName(rangeSheetName);
            if (!rangeSheetId) return '';
            return this.regionToCsv(
              rangeSheetId,
              normalizeCellReference(rangeStart),
              normalizeCellReference(rangeEnd),
              stack || {},
              options,
            );
          }

          if (localRangeStart && localRangeEnd) {
            return this.regionToCsv(
              sheetId,
              normalizeCellReference(localRangeStart),
              normalizeCellReference(localRangeEnd),
              stack || {},
              options,
            );
          }

          if (sheetCellId) {
            var sheetName = qSheetCell || pSheetCell || '';
            var refSheetId = this.findSheetIdByName(sheetName);
            if (!refSheetId) return '';
            var rawMode = !!sheetRawPrefix;
            var normalizedSheetCellId = normalizeCellReference(sheetCellId);
            var sheetValue = rawMode
              ? this.getMentionRawValue(refSheetId, normalizedSheetCellId)
              : this.getMentionValue(
                  refSheetId,
                  normalizedSheetCellId,
                  stack,
                  options,
                );
            return String(sheetValue == null ? '' : sheetValue);
          }

          if (localCellId) {
            var localValue = !!localCellRawPrefix
              ? this.getMentionRawValue(sheetId, normalizeCellReference(localCellId))
              : this.getMentionValue(
                  sheetId,
                  normalizeCellReference(localCellId),
                  stack,
                  options,
                );
            return String(localValue == null ? '' : localValue);
          }

          if (plainToken) {
            var plainValue = this.getPlainMentionValue(
              sheetId,
              plainToken,
              stack,
              options,
              !!plainRawPrefix,
            );
            return String(plainValue == null ? '' : plainValue);
          }
        } catch (e) {
          return '';
        }
        return '';
      },
    );
  },

  parseListShortcutSpec(rawFormula) {
    var raw = String(rawFormula == null ? '' : rawFormula);
    if (!raw) return null;

    var parsed = this.parseFormulaDisplayPlaceholder(
      this.stripOptionalFormulaQuestionMarker(raw),
    );
    var body = String(parsed.content || '').trim();
    if (!body) return null;

    var includeAttachments = false;
    var days = 1;
    var prompt = body;
    var attachmentOptIn = /^\+(\d+)?\s*(.+)$/.exec(body);
    if (attachmentOptIn) {
      includeAttachments = true;
      days = attachmentOptIn[1] ? parseInt(attachmentOptIn[1], 10) : 1;
      if (isNaN(days) || days < 1) days = 1;
      prompt = String(attachmentOptIn[2] || '').trim();
    }

    if (!prompt) return null;
    return {
      prompt: prompt,
      includeAttachments: includeAttachments,
      days: days,
      placeholder: String(parsed.placeholder || ''),
    };
  },

  parseListShortcutPrompt(rawFormula) {
    var spec = this.parseListShortcutSpec(rawFormula);
    return spec && spec.prompt ? spec.prompt : '';
  },

  parseTablePromptSpec(rawValue) {
    var raw = String(rawValue == null ? '' : rawValue);
    if (!raw) return null;

    var parsed = this.parseFormulaDisplayPlaceholder(
      this.stripOptionalFormulaQuestionMarker(raw),
    );
    var payload = String(parsed.content || '').trim();
    if (!payload) {
      return {
        prompt: '',
        cols: null,
        rows: null,
        placeholder: String(parsed.placeholder || ''),
      };
    }

    var parts = payload.split(';');
    if (parts.length >= 3) {
      var maybeRows = parseInt(parts[parts.length - 1].trim(), 10);
      var maybeCols = parseInt(parts[parts.length - 2].trim(), 10);
      if (
        !isNaN(maybeCols) &&
        maybeCols > 0 &&
        !isNaN(maybeRows) &&
        maybeRows > 0
      ) {
        return {
          prompt: parts.slice(0, -2).join(';').trim(),
          cols: maybeCols,
          rows: maybeRows,
          placeholder: String(parsed.placeholder || ''),
        };
      }
    }

    return {
      prompt: payload,
      cols: null,
      rows: null,
      placeholder: String(parsed.placeholder || ''),
    };
  },

  tryDirectMentionTableSpill(sheetId, cellId, rawFormula, stack, options) {
    var target = this.resolveDirectMentionFormulaRef(sheetId, rawFormula);
    if (!target) return null;
    var targetRaw = String(
      this.storageService.getCellValue(target.sheetId, target.cellId) || '',
    );
    var targetMeta =
      this.storageService &&
      typeof this.storageService.getCellMeta === 'function'
        ? this.storageService.getCellMeta(target.sheetId, target.cellId)
        : null;
    if (getAIResultMode(targetRaw, targetMeta) !== FORMULA_RESULT_KINDS.TABLE)
      return null;

    var matrix = this.readTableShortcutMatrix(
      target.sheetId,
      target.cellId,
      stack,
      options,
    );
    if (!matrix.length) return { applied: true, value: '' };

    this.spillMatrixToSheet(sheetId, cellId, matrix);
    return {
      applied: true,
      value: String(matrix[0][0] == null ? '' : matrix[0][0]),
    };
  },

  resolveDirectMentionFormulaRef(sheetId, rawFormula) {
    var raw = String(rawFormula == null ? '' : rawFormula);
    if (!raw || raw.charAt(0) !== '=') return null;
    var body = this.stripOptionalFormulaQuestionMarker(raw.substring(1)).trim();
    if (!body || body.charAt(0) !== '@') return null;
    var token = body.substring(1).trim();
    if (!token) return null;

    var sheetCellMatch = SHEET_CELL_REFERENCE_PATTERN.exec(token);
    if (sheetCellMatch) {
      var sheetName = sheetCellMatch[1] || sheetCellMatch[2] || '';
      var refSheetId = this.findSheetIdByName(sheetName);
      if (!refSheetId) return null;
      return {
        sheetId: refSheetId,
        cellId: normalizeCellReference(sheetCellMatch[3]),
      };
    }

    var localCellMatch = LOCAL_CELL_REFERENCE_PATTERN.exec(token);
    if (localCellMatch) {
      return {
        sheetId: sheetId,
        cellId: normalizeCellReference(localCellMatch[1]),
      };
    }

    var named = this.storageService.resolveNamedCell(token);
    if (named && named.sheetId && named.cellId) {
      return {
        sheetId: named.sheetId,
        cellId: String(named.cellId).toUpperCase(),
      };
    }
    return null;
  },

  listAI(
    sheetId,
    sourceCellId,
    text,
    count,
    forceRefresh,
    stack,
    options,
    fillStartFromIndex,
  ) {
    var sourceRaw = String(
      this.storageService.getCellValue(sheetId, sourceCellId) || '',
    );
    var runtimeMeta =
      options && options.runtimeMeta && typeof options.runtimeMeta === 'object'
        ? options.runtimeMeta
        : null;
    var promptOptions = Object.assign({}, options || {}, {
      aiPromptSourceCellId: sourceCellId,
    });
    var dependencies = this.collectAIPromptDependencies(sheetId, text);
    if (typeof this.recordAIPromptDependencies === 'function') {
      this.recordAIPromptDependencies(options, dependencies);
    }
    if (
      typeof this.shouldCollectDependenciesOnly === 'function' &&
      this.shouldCollectDependenciesOnly(options)
    ) {
      if (runtimeMeta) {
        runtimeMeta.spillMatrix = [];
      }
      return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
    }
    if (!this.arePromptDependenciesResolved(sheetId, text, options)) {
      return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
    }
    var prepared = this.prepareAIPrompt(sheetId, text, stack, promptOptions);
    if (this.preparedAIPromptHasPendingDependency(prepared)) {
      if (runtimeMeta) {
        runtimeMeta.spillMatrix = [];
      }
      return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
    }
    var prompt = prepared.userPrompt;
    if (!String(prompt == null ? '' : prompt).trim()) {
      if (runtimeMeta) {
        runtimeMeta.spillMatrix = [];
      }
      if (
        this.storageService &&
        typeof this.storageService.clearGeneratedCellsBySource === 'function'
      ) {
        this.storageService.clearGeneratedCellsBySource(sheetId, sourceCellId);
      }
      return '';
    }
    var total = parseInt(count, 10);
    if (isNaN(total) || total < 1) total = 5;
    if (total > 50) total = 50;
    var startIndex =
      typeof fillStartFromIndex === 'number' ? fillStartFromIndex : 0;

    var resolvedItems = null;
    var immediateResult = this.aiService.list(
      prompt,
      total,
      (items) => {
        if (
          !this.shouldApplyAsyncPromptResult(
            sheetId,
            sourceCellId,
            text,
            sourceRaw,
            prepared,
            stack,
            promptOptions,
          )
        ) {
          if (
            String(this.storageService.getCellValue(sheetId, sourceCellId) || '') ===
              sourceRaw &&
            typeof this.deferRecalc === 'function'
          ) {
            this.deferRecalc(sheetId, sourceCellId);
          }
          return;
        }
        var itemList = Array.isArray(items) ? items : [];
        resolvedItems = itemList;
        var rows = itemList
          .slice(startIndex)
          .map((item) => [String(item == null ? '' : item)]);
        this.spillMatrixToSheet(
          sheetId,
          sourceCellId,
          this.buildAISpillPresentationMatrix(FORMULA_RESULT_KINDS.LIST, rows),
          {
          preserveSourceCell: true,
          },
        );
      },
      {
        forceRefresh: !!forceRefresh,
        systemPrompt: prepared.systemPrompt,
        userContent: prepared.userContent,
        queueMeta: this.buildAsyncCellQueueMeta(sheetId, sourceCellId, {
          ...(options && options.virtualFormulaQueueMeta
            ? { virtualFormula: options.virtualFormulaQueueMeta }
            : {}),
          formulaKind: FORMULA_RESULT_KINDS.LIST,
          triggerReason: String(options && options.computeReasonAI ? options.computeReasonAI : ''),
          triggeredBy:
            options && options.manualTriggerAI
              ? 'user'
              : 'auto',
          promptTemplate: this.normalizeQueuedPromptTemplate(text),
          count: total,
          dependencies: dependencies,
          dependencyTokenDependencies:
            this.getAsyncCellDependencyTokenDependencies(
              options,
              dependencies,
            ),
          attachmentLinks: prepared.attachmentLinks,
        }),
      },
    );
    if (runtimeMeta) {
      var cachedItems = Array.isArray(resolvedItems)
        ? resolvedItems
        : Array.isArray(immediateResult)
          ? immediateResult
          : [];
      runtimeMeta.spillMatrix = cachedItems.length
        ? this.buildAISpillPresentationMatrix(
            FORMULA_RESULT_KINDS.LIST,
            cachedItems
              .slice(startIndex)
              .map(function (item) {
                return [String(item == null ? '' : item)];
              }),
          )
        : [];
    }
    return immediateResult;
  },

  tableAI(
    sheetId,
    sourceCellId,
    text,
    cols,
    rows,
    forceRefresh,
    stack,
    options,
  ) {
    var sourceRaw = String(
      this.storageService.getCellValue(sheetId, sourceCellId) || '',
    );
    var runtimeMeta =
      options && options.runtimeMeta && typeof options.runtimeMeta === 'object'
        ? options.runtimeMeta
        : null;
    var promptOptions = Object.assign({}, options || {}, {
      aiPromptSourceCellId: sourceCellId,
    });
    var dependencies = this.collectAIPromptDependencies(sheetId, text);
    if (typeof this.recordAIPromptDependencies === 'function') {
      this.recordAIPromptDependencies(options, dependencies);
    }
    if (
      typeof this.shouldCollectDependenciesOnly === 'function' &&
      this.shouldCollectDependenciesOnly(options)
    ) {
      if (runtimeMeta) {
        runtimeMeta.spillMatrix = [];
      }
      return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
    }
    if (!this.arePromptDependenciesResolved(sheetId, text, options)) {
      return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
    }
    var prepared = this.prepareAIPrompt(sheetId, text, stack, promptOptions);
    if (this.preparedAIPromptHasPendingDependency(prepared)) {
      if (runtimeMeta) {
        runtimeMeta.spillMatrix = [];
      }
      return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
    }
    var prompt = prepared.userPrompt;
    if (!String(prompt == null ? '' : prompt).trim()) {
      if (runtimeMeta) {
        runtimeMeta.spillMatrix = [];
      }
      if (
        this.storageService &&
        typeof this.storageService.clearGeneratedCellsBySource === 'function'
      ) {
        this.storageService.clearGeneratedCellsBySource(sheetId, sourceCellId);
      }
      return '';
    }
    var channelLabels = extractChannelMentionLabels(
      String(text == null ? '' : text),
    );
    var appendBelowExisting = this.shouldAppendForChannelEvent(
      sheetId,
      sourceCellId,
      channelLabels,
      options,
    );

    var tablePromiseOrValue = this.aiService.askTable(prompt, cols, rows, {
        forceRefresh: !!forceRefresh,
        onResult: (matrix) => {
          if (
            !this.shouldApplyAsyncPromptResult(
              sheetId,
              sourceCellId,
              text,
              sourceRaw,
              prepared,
              stack,
              promptOptions,
            )
          ) {
            if (
              String(this.storageService.getCellValue(sheetId, sourceCellId) || '') ===
                sourceRaw &&
              typeof this.deferRecalc === 'function'
            ) {
              this.deferRecalc(sheetId, sourceCellId);
            }
            return;
          }
          this.spillMatrixToSheet(
            sheetId,
            sourceCellId,
            appendBelowExisting
              ? matrix
              : this.buildAISpillPresentationMatrix(FORMULA_RESULT_KINDS.TABLE, matrix),
            {
            preserveSourceCell: true,
            appendBelowExisting: appendBelowExisting,
            },
          );
        },
        systemPrompt: prepared.systemPrompt,
        userContent: prepared.userContent,
        queueMeta: this.buildAsyncCellQueueMeta(sheetId, sourceCellId, {
          ...(options && options.virtualFormulaQueueMeta
            ? { virtualFormula: options.virtualFormulaQueueMeta }
            : {}),
          formulaKind: FORMULA_RESULT_KINDS.TABLE,
          triggerReason: String(options && options.computeReasonAI ? options.computeReasonAI : ''),
          triggeredBy:
            options && options.manualTriggerAI
              ? 'user'
              : 'auto',
          promptTemplate: this.normalizeQueuedPromptTemplate(text),
          colsLimit: cols,
          rowsLimit: rows,
          dependencies: dependencies,
          dependencyTokenDependencies:
            this.getAsyncCellDependencyTokenDependencies(
              options,
              dependencies,
            ),
          attachmentLinks: prepared.attachmentLinks,
        }),
      });
    if (tablePromiseOrValue && typeof tablePromiseOrValue.catch === 'function') {
      tablePromiseOrValue.catch(() => {});
    }
    if (runtimeMeta && Array.isArray(tablePromiseOrValue) && tablePromiseOrValue.length) {
      runtimeMeta.spillMatrix = appendBelowExisting
        ? tablePromiseOrValue
        : this.buildAISpillPresentationMatrix(
            FORMULA_RESULT_KINDS.TABLE,
            tablePromiseOrValue,
          );
    }

    var resolvedTableValue = this.readTableShortcutResult(
      sheetId,
      sourceCellId,
      stack,
      options,
    );
    if (String(resolvedTableValue == null ? '' : resolvedTableValue).trim()) {
      return resolvedTableValue;
    }
    var aiMode =
      this.aiService && typeof this.aiService.getMode === 'function'
        ? String(this.aiService.getMode() || '')
        : '';
    if (
      aiMode === 'manual' &&
      !forceRefresh &&
      !(options && options.manualTriggerAI)
    ) {
      return runtimeStatusText(RUNTIME_STATUS_CODES.MANUAL_RUN_REQUIRED);
    }
    return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
  },

  isTableShortcutRaw(rawValue) {
    var raw = String(rawValue == null ? '' : rawValue).trim();
    return !!raw;
  },

  isListShortcutRaw(rawValue) {
    var raw = String(rawValue == null ? '' : rawValue).trim();
    return !!raw;
  },

  readListShortcutResult(sheetId, sourceCellId, stack, options) {
    var source = this.parseCellId(sourceCellId);
    if (!source) return '';
    var generatedIds =
      this.storageService.listGeneratedCellsBySource(sheetId, sourceCellId) ||
      [];
    if (generatedIds.length) {
      var generatedValues = generatedIds
        .map((cellId) => {
          var parsed = this.parseCellId(cellId);
          return {
            cellId: String(cellId || '').toUpperCase(),
            row: parsed ? parsed.row : 0,
            col: parsed ? parsed.col : 0,
          };
        })
        .sort((left, right) => {
          if (left.row !== right.row) return left.row - right.row;
          return left.col - right.col;
        })
        .map((item) => {
          var value = this.evaluateCell(
            sheetId,
            item.cellId,
            stack || {},
            options,
          );
          return String(value == null ? '' : value);
        });
      if (generatedValues.length) {
        return generatedValues
          .filter((value) => value.trim() !== '')
          .join('\n');
      }
    }
    var sourceComputed =
      this.storageService &&
      typeof this.storageService.getCellComputedValue === 'function'
        ? this.storageService.getCellComputedValue(sheetId, sourceCellId)
        : '';
    if (String(sourceComputed == null ? '' : sourceComputed).trim() !== '') {
      return sourceComputed;
    }
    var sourceDisplay =
      this.storageService &&
      typeof this.storageService.getCellDisplayValue === 'function'
        ? this.storageService.getCellDisplayValue(sheetId, sourceCellId)
        : '';
    if (String(sourceDisplay == null ? '' : sourceDisplay).trim() !== '') {
      return sourceDisplay;
    }
    var bounds = this.getGridBounds();
    var maxRow = bounds.maxRow;
    var values = [];
    for (var row = source.row + 1; row <= maxRow; row++) {
      var cellId = this.columnIndexToLabel(source.col) + row;
      var raw = String(this.storageService.getCellValue(sheetId, cellId) || '');
      if (raw.trim() === '') break;
      if (stack && stack[sheetId + ':' + cellId]) break;
      var value = this.evaluateCell(sheetId, cellId, stack || {}, options);
      values.push(String(value == null ? '' : value));
    }
    return values.join('\n');
  },

  readTableShortcutResult(sheetId, sourceCellId, stack, options) {
    var matrix = this.readTableShortcutMatrix(
      sheetId,
      sourceCellId,
      stack,
      options,
    );
    if (!matrix.length) return '';
    var lines = [];
    for (var r = 0; r < matrix.length; r++) {
      lines.push(
        matrix[r]
          .map((v) => this.escapeCsv(String(v == null ? '' : v)))
          .join(','),
      );
    }
    return lines.join('\n');
  },

  readTableShortcutMatrix(sheetId, sourceCellId, stack, options) {
    var source = this.parseCellId(sourceCellId);
    if (!source) return [];
    var generatedIds =
      this.storageService.listGeneratedCellsBySource(sheetId, sourceCellId) ||
      [];
    if (generatedIds.length) {
      var generatedCells = generatedIds
        .map((cellId) => {
          var parsed = this.parseCellId(cellId);
          if (!parsed) return null;
          return {
            cellId: String(cellId || '').toUpperCase(),
            row: parsed.row,
            col: parsed.col,
          };
        })
        .filter(Boolean);
      if (generatedCells.length) {
        var minRow = generatedCells[0].row;
        var maxRowGenerated = generatedCells[0].row;
        var minCol = generatedCells[0].col;
        var maxColGenerated = generatedCells[0].col;
        for (var g = 1; g < generatedCells.length; g++) {
          if (generatedCells[g].row < minRow) minRow = generatedCells[g].row;
          if (generatedCells[g].row > maxRowGenerated)
            maxRowGenerated = generatedCells[g].row;
          if (generatedCells[g].col < minCol) minCol = generatedCells[g].col;
          if (generatedCells[g].col > maxColGenerated)
            maxColGenerated = generatedCells[g].col;
        }

        var generatedMap = {};
        for (var gm = 0; gm < generatedCells.length; gm++) {
          generatedMap[generatedCells[gm].cellId] = true;
        }

        var generatedMatrix = [];
        for (var rowIndex = minRow; rowIndex <= maxRowGenerated; rowIndex++) {
          var rowValues = [];
          var hasAny = false;
          for (var colIndex = minCol; colIndex <= maxColGenerated; colIndex++) {
            var targetCellId = this.columnIndexToLabel(colIndex) + rowIndex;
            if (!generatedMap[targetCellId]) {
              rowValues.push('');
              continue;
            }
            var generatedValue = this.evaluateCell(
              sheetId,
              targetCellId,
              stack || {},
              options,
            );
            var stringValue = String(
              generatedValue == null ? '' : generatedValue,
            );
            if (stringValue.trim() !== '') hasAny = true;
            rowValues.push(stringValue);
          }
          if (hasAny) generatedMatrix.push(rowValues);
        }
        if (generatedMatrix.length) {
          return this.stripAISpillPresentationMatrix(
            FORMULA_RESULT_KINDS.TABLE,
            generatedMatrix,
          );
        }
      }
    }
    var bounds = this.getGridBounds();
    var maxRow = bounds.maxRow;
    var maxCol = bounds.maxCol;
    var startRow = source.row + 1;
    var startCol = source.col;

    var width = 0;
    for (var col = startCol; col <= maxCol; col++) {
      var firstRowCellId = this.columnIndexToLabel(col) + startRow;
      var firstRaw = String(
        this.storageService.getCellValue(sheetId, firstRowCellId) || '',
      );
      if (firstRaw.trim() === '') break;
      width++;
    }
    if (width < 1) return [];

    var matrix = [];
    for (var row = startRow; row <= maxRow; row++) {
      var rowValues = [];
      var hasAny = false;
      for (var c = 0; c < width; c++) {
        var cellId = this.columnIndexToLabel(startCol + c) + row;
        var raw = String(
          this.storageService.getCellValue(sheetId, cellId) || '',
        );
        if (raw.trim() !== '') hasAny = true;
        var value = this.evaluateCell(sheetId, cellId, stack || {}, options);
        rowValues.push(String(value == null ? '' : value));
      }
      if (!hasAny) break;
      matrix.push(rowValues);
    }

    return this.stripAISpillPresentationMatrix(FORMULA_RESULT_KINDS.TABLE, matrix);
  },

  spillMatrixToSheet(sheetId, sourceCellId, matrix, spillOptions) {
    var source = this.parseCellId(sourceCellId);
    var result = {
      writtenCellIds: [],
      blockedAtCellId: '',
      blockedRowIndex: -1,
      blockedColIndex: -1,
      blockedBySource: '',
    };
    if (!source) return result;
    var sourceKey = String(sourceCellId || '').toUpperCase();
    var opts =
      spillOptions && typeof spillOptions === 'object' ? spillOptions : {};
    var preserveSourceCell = opts.preserveSourceCell !== false;
    var appendBelowExisting = !!opts.appendBelowExisting;
    var baseRow = source.row + (preserveSourceCell ? 1 : 0);
    var baseCol = source.col;

    if (!appendBelowExisting) {
      this.storageService.clearGeneratedCellsBySource(sheetId, sourceCellId);
    } else {
      var existing =
        this.storageService.listGeneratedCellsBySource(sheetId, sourceCellId) ||
        [];
      var maxRow = 0;
      for (var i = 0; i < existing.length; i++) {
        var parsed = this.parseCellId(existing[i]);
        if (parsed && parsed.row > maxRow) maxRow = parsed.row;
      }
      if (maxRow > 0) {
        baseRow = maxRow + 1;
      }
    }

    for (var r = 0; r < matrix.length; r++) {
      var rowValues = Array.isArray(matrix[r]) ? matrix[r] : [matrix[r]];
      var protectedTargetFound = false;
      for (var c = 0; c < rowValues.length; c++) {
        var targetRow = baseRow + r;
        var targetCol = baseCol + c;
        if (targetRow < 1 || targetCol < 1) continue;
        var targetCellId = this.columnIndexToLabel(targetCol) + targetRow;
        var existingSource = String(
          this.storageService.getCellValue(sheetId, targetCellId) || '',
        );
        var existingGeneratedBy =
          this.storageService &&
          typeof this.storageService.getGeneratedCellSource === 'function'
            ? String(
                this.storageService.getGeneratedCellSource(sheetId, targetCellId) || '',
              ).toUpperCase()
            : '';
        if (
          String(targetCellId || '').toUpperCase() !== sourceKey &&
          existingSource.trim() &&
          existingGeneratedBy !== sourceKey
        ) {
          result.blockedAtCellId = targetCellId;
          result.blockedRowIndex = r;
          result.blockedColIndex = c;
          result.blockedBySource = existingSource;
          protectedTargetFound = true;
          break;
        }
        this.storageService.setCellValue(
          sheetId,
          targetCellId,
          String(rowValues[c] == null ? '' : rowValues[c]),
          { generatedBy: sourceKey },
        );
        result.writtenCellIds.push(targetCellId);
      }
      if (protectedTargetFound) break;
    }
    return result;
  },

  getGridBounds() {
    var maxRow = 1;
    var maxCol = 1;
    for (var i = 0; i < this.cellIds.length; i++) {
      var parsed = this.parseCellId(this.cellIds[i]);
      if (!parsed) continue;
      if (parsed.row > maxRow) maxRow = parsed.row;
      if (parsed.col > maxCol) maxCol = parsed.col;
    }
    if (
      this.storageService &&
      typeof this.storageService.listAllCellIds === 'function'
    ) {
      var refs = this.storageService.listAllCellIds();
      for (var s = 0; s < refs.length; s++) {
        var match = /^([A-Za-z]+)([0-9]+)$/.exec(
          String((refs[s] && refs[s].cellId) || '').toUpperCase(),
        );
        if (!match) continue;
        var col = this.columnLabelToIndex(String(match[1]).toUpperCase());
        var row = parseInt(match[2], 10);
        if (row > maxRow) maxRow = row;
        if (col > maxCol) maxCol = col;
      }
    }
    return { maxRow: maxRow, maxCol: maxCol };
  },

  prepareAIPrompt(sheetId, text, stack, options) {
    var rawText = String(text == null ? '' : text);
    var targetSourceCellId =
      options && options.aiPromptSourceCellId
        ? String(options.aiPromptSourceCellId || '').toUpperCase()
        : '';
    if (targetSourceCellId) {
      rawText = this.applyAISpillPromptControls(
        sheetId,
        targetSourceCellId,
        rawText,
      );
    }
    var hasVirtualFormulaOverrides = !!(
      options &&
      options.virtualFormulaOverrides &&
      typeof options.virtualFormulaOverrides === 'object'
    );
    var mentionOptions = Object.assign({}, options || {}, {
      aiPromptPreferDisplay: !hasVirtualFormulaOverrides,
      forceRefreshAI: false,
      manualTriggerAI: false,
    });
    var channelLabels = extractChannelMentionLabels(rawText);
    for (var c = 0; c < channelLabels.length; c++) {
      if (typeof this.recordDependencyChannel === 'function') {
        this.recordDependencyChannel(options, channelLabels[c]);
      }
    }
    var pattern =
      /@@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+[0-9]+)|@@(_?)([A-Za-z_][A-Za-z0-9_]*)/g;
    var contextLines = [];
    var cursor = 0;
    var userParts = [];
    var m;

    while ((m = pattern.exec(rawText))) {
      var idx = m.index;
      if (idx > cursor) userParts.push(rawText.slice(cursor, idx));

      var token = m[0];
      var sheetQuoted = m[1];
      var sheetPlain = m[2];
      var sheetCell = m[3];
      var plainRawPrefix = m[4];
      var plainToken = m[5];
      var value = '';
      var key = '';

      try {
        if (sheetCell) {
          var sheetName = sheetQuoted || sheetPlain || '';
          var refSheetId = this.findSheetIdByName(sheetName);
          if (refSheetId) {
            var refCell = sheetCell.toUpperCase();
            value = this.getMentionValue(
              refSheetId,
              refCell,
              stack,
              mentionOptions,
            );
            key = sheetName + '!' + refCell;
          }
        } else if (plainToken) {
          value = this.getPlainMentionValue(
            sheetId,
            plainToken,
            stack,
            mentionOptions,
            plainRawPrefix === '_',
          );
          key = plainToken;
        }
      } catch (e) {}

      if (key) {
        contextLines.push(
          '- ' + key + ': ' + String(value == null ? '' : value),
        );
      }

      cursor = idx + token.length;
    }

    if (cursor < rawText.length) userParts.push(rawText.slice(cursor));
    var userPrompt = userParts
      .join('')
      .replace(/\s{2,}/g, ' ')
      .trim();
    userPrompt = this.wrapResolvedMentionsForAI(
      sheetId,
      userPrompt,
      stack,
      mentionOptions,
    ).trim();
    userPrompt = this.expandChannelMentionsInPromptText(userPrompt, options)
      .replace(/\s{2,}/g, ' ')
      .trim();
    var imageAttachments =
      mentionOptions && Array.isArray(mentionOptions.aiImageAttachments)
        ? mentionOptions.aiImageAttachments.slice()
        : [];
    var textAttachments =
      mentionOptions && Array.isArray(mentionOptions.aiTextAttachments)
        ? mentionOptions.aiTextAttachments.slice()
        : [];
    var systemPrompt = '';
    if (contextLines.length) {
      systemPrompt = 'Spreadsheet context:\n' + contextLines.join('\n');
    }
    var channelAttachmentSystemPrompt = this.buildChannelAttachmentSystemPrompt(
      channelLabels,
      options,
    );
    var attachmentLinks = this.buildChannelAttachmentLinks(
      channelLabels,
      options,
    );
    if (channelAttachmentSystemPrompt) {
      systemPrompt = systemPrompt
        ? systemPrompt + '\n\n' + channelAttachmentSystemPrompt
        : channelAttachmentSystemPrompt;
    }
    var outputFormatInstruction = this.buildAIOutputFormatInstruction(
      sheetId,
      targetSourceCellId,
      options,
    );
    if (outputFormatInstruction) {
      systemPrompt = systemPrompt
        ? systemPrompt + '\n\n' + outputFormatInstruction
        : outputFormatInstruction;
    }
    return {
      userPrompt: userPrompt,
      systemPrompt: systemPrompt,
      imageAttachments: imageAttachments,
      textAttachments: textAttachments,
      userContent: this.buildAIUserContent(
        userPrompt,
        imageAttachments,
        textAttachments,
      ),
      attachmentLinks: attachmentLinks,
    };
  },

  buildAIOutputFormatInstruction(sheetId, sourceCellId, options) {
    if (!options || options.aiOutputFormatMode !== CONTENT_KINDS.VALUE) return '';
    if (
      !this.storageService ||
      typeof this.storageService.getCellFormat !== 'function'
    ) {
      return '';
    }
    var targetSheetId = String(sheetId || '').trim();
    var targetCellId = String(sourceCellId || '').trim().toUpperCase();
    if (!targetSheetId || !targetCellId) return '';
    var format = String(
      this.storageService.getCellFormat(targetSheetId, targetCellId) || 'text',
    )
      .trim()
      .toLowerCase();
    if (!format || format === 'text') {
      return (
        'Return plain text only. Output only the final value with no explanation, ' +
        'no preamble, no labels, no bullets, no markdown, and no surrounding quotes.'
      );
    }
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
      var precisionSuffix = '';
      if (format === 'number_0') {
        precisionSuffix = ' Use an integer with no decimal places.';
      } else if (format === 'number_2') {
        precisionSuffix = ' Use decimal notation with 2 fractional digits when needed.';
      }
      return (
        'Return only a numeric value. No explanation, no words, no units, no currency symbol, ' +
        'no percent sign, no commas, no markdown, and no surrounding quotes.' +
        precisionSuffix
      );
    }
    if (format === 'date') {
      return (
        'Return only a date in YYYY-MM-DD format. No explanation, no time, ' +
        'no markdown, and no surrounding quotes.'
      );
    }
    return '';
  },
};
