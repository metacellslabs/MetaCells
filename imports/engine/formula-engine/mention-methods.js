// Description: mention methods extracted from FormulaEngine for smaller logical modules.
import { getAIResultMode } from '../../lib/ai-formula.js';
import {
  CELL_REFERENCE_SOURCE,
  normalizeCellReference,
} from '../../lib/cell-reference.js';
import {
  CELL_STATUSES,
  RUNTIME_STATUS_CODES,
  normalizeCellStatusCode,
  runtimeStatusText,
} from '../../lib/cell-state.js';

var EXPLICIT_MENTION_PATTERN = new RegExp(
  `(_)?@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})|(_)?@(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})|(_)?@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})|(_)?@(${CELL_REFERENCE_SOURCE})|(_)?@([A-Za-z_][A-Za-z0-9_]*)`,
  'g',
);

function expandRowOnlyMentionRanges(text) {
  return String(text == null ? '' : text).replace(
    /(_)?@((?:'[^']+'|[A-Za-z][A-Za-z0-9 _-]*)!)?(\$?[A-Za-z]+)(\$?[0-9]+):\$?([0-9]+)\b/g,
    function (_match, rawPrefix, sheetPrefix, columnLabel, startRow, endRow) {
      return (
        (rawPrefix || '') +
        '@' +
        (sheetPrefix || '') +
        columnLabel +
        startRow +
        ':' +
        columnLabel +
        endRow
      );
    },
  );
}

function markPendingFormulaDependency(options, message) {
  var opts = options && typeof options === 'object' ? options : null;
  if (!opts) return;
  opts.pendingFormulaDependency = true;
  if (!opts.pendingFormulaDependencyMessage) {
    opts.pendingFormulaDependencyMessage = String(
      message || runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_FORMULA_RESULT),
    );
  }
}

export const mentionMethods = {
  collectExplicitMentionTokens(text) {
    var source = expandRowOnlyMentionRanges(text);
    if (!source) return [];

    var pattern = EXPLICIT_MENTION_PATTERN;
    var results = [];
    var seen = {};
    var match;

    while ((match = pattern.exec(source))) {
      var token = null;

      if (match[4] && match[5]) {
        var rangeSheetName = match[2] || match[3] || '';
        token = {
          rawMode: match[1] === '_',
          kind: 'sheet-region',
          displayToken:
            '@' +
            (match[2]
              ? "'" + rangeSheetName + "'"
              : String(rangeSheetName || '')) +
            '!' +
            normalizeCellReference(match[4]) +
            ':' +
            normalizeCellReference(match[5]),
          sheetName: rangeSheetName,
          startCellId: normalizeCellReference(match[4]),
          endCellId: normalizeCellReference(match[5]),
        };
      } else if (match[7] && match[8]) {
        token = {
          rawMode: match[6] === '_',
          kind: 'region',
          displayToken:
            '@' +
            normalizeCellReference(match[7]) +
            ':' +
            normalizeCellReference(match[8]),
          startCellId: normalizeCellReference(match[7]),
          endCellId: normalizeCellReference(match[8]),
        };
      } else if (match[12]) {
        var sheetName = match[10] || match[11] || '';
        token = {
          rawMode: match[9] === '_',
          kind: 'sheet-cell',
          displayToken:
            '@' +
            (match[10] ? "'" + sheetName + "'" : String(sheetName || '')) +
            '!' +
            normalizeCellReference(match[12]),
          sheetName: sheetName,
          cellId: normalizeCellReference(match[12]),
        };
      } else if (match[14]) {
        token = {
          rawMode: match[13] === '_',
          kind: 'plain',
          displayToken: '@' + normalizeCellReference(match[14]),
          token: normalizeCellReference(match[14]),
        };
      } else if (match[16]) {
        token = {
          rawMode: match[15] === '_',
          kind: 'plain',
          displayToken: '@' + String(match[16] || '').trim(),
          token: String(match[16] || '').trim(),
        };
      }

      if (!token || !token.displayToken || seen[token.displayToken]) continue;
      seen[token.displayToken] = true;
      results.push(token);
    }

    return results;
  },

  recordExplicitMentionDependency(sheetId, mention, options) {
    var token = mention && typeof mention === 'object' ? mention : null;
    if (!token) return;

    if (token.kind === 'sheet-region') {
      var rangeSheetId = this.findSheetIdByName(token.sheetName);
      if (!rangeSheetId) return;
      var sheetRegionCellIds = this.enumerateRegionCellIds(
        token.startCellId,
        token.endCellId,
      );
      for (var i = 0; i < sheetRegionCellIds.length; i += 1) {
        this.recordDependencyCell(options, rangeSheetId, sheetRegionCellIds[i]);
      }
      return;
    }

    if (token.kind === 'region') {
      var regionCellIds = this.enumerateRegionCellIds(
        token.startCellId,
        token.endCellId,
      );
      for (var j = 0; j < regionCellIds.length; j += 1) {
        this.recordDependencyCell(options, sheetId, regionCellIds[j]);
      }
      return;
    }

    if (token.kind === 'sheet-cell') {
      var refSheetId = this.findSheetIdByName(token.sheetName);
      if (!refSheetId) return;
      this.recordDependencyCell(options, refSheetId, token.cellId);
      return;
    }

    if (token.kind !== 'plain') return;
    if (this.isExistingCellId(token.token)) {
      this.recordDependencyCell(options, sheetId, token.token.toUpperCase());
      return;
    }

    this.recordDependencyNamedRef(options, token.token);
    var named = this.storageService.resolveNamedCell(token.token);
    if (!named || !named.sheetId) return;

    if (named.startCellId && named.endCellId) {
      var namedRegionCellIds = this.enumerateRegionCellIds(
        String(named.startCellId).toUpperCase(),
        String(named.endCellId).toUpperCase(),
      );
      for (var k = 0; k < namedRegionCellIds.length; k += 1) {
        this.recordDependencyCell(options, named.sheetId, namedRegionCellIds[k]);
      }
      return;
    }

    if (named.cellId) {
      this.recordDependencyCell(
        options,
        named.sheetId,
        String(named.cellId).toUpperCase(),
      );
    }
  },

  recordExplicitMentionDependenciesFromText(sheetId, text, options) {
    var mentions = this.collectExplicitMentionTokens(text);
    for (var i = 0; i < mentions.length; i += 1) {
      this.recordExplicitMentionDependency(sheetId, mentions[i], options);
    }
  },

  resolveExplicitMentionTokenValue(sheetId, mention, stack, options) {
    var token = mention && typeof mention === 'object' ? mention : null;
    if (!token) return null;
    var resolutionOptions =
      options && typeof options === 'object' ? { ...options } : null;

    if (token.kind === 'sheet-region') {
      var rangeSheetId = this.findSheetIdByName(token.sheetName);
      if (!rangeSheetId) return undefined;
      return token.rawMode
        ? this.regionToRawCsv(
            rangeSheetId,
            token.startCellId,
            token.endCellId,
            resolutionOptions,
          )
        : this.regionToCsv(
            rangeSheetId,
            token.startCellId,
            token.endCellId,
            stack || {},
            resolutionOptions,
          );
    }

    if (token.kind === 'region') {
      return token.rawMode
        ? this.regionToRawCsv(
            sheetId,
            token.startCellId,
            token.endCellId,
            resolutionOptions,
          )
        : this.regionToCsv(
            sheetId,
            token.startCellId,
            token.endCellId,
            stack || {},
            resolutionOptions,
          );
    }

    if (token.kind === 'sheet-cell') {
      var refSheetId = this.findSheetIdByName(token.sheetName);
      if (!refSheetId) return undefined;
      return token.rawMode
        ? this.getMentionRawValue(refSheetId, token.cellId)
        : this.getMentionValue(refSheetId, token.cellId, stack, resolutionOptions);
    }

    if (token.kind === 'plain') {
      return token.rawMode
        ? this.getPlainMentionValue(
            sheetId,
            token.token,
            stack,
            resolutionOptions,
            true,
          )
        : this.getPlainMentionValue(
            sheetId,
            token.token,
            stack,
            resolutionOptions,
          );
    }

    return null;
  },

  formatEmptyMentionDependencyMessage(tokens) {
    var source = Array.isArray(tokens) ? tokens : [];
    var labels = source
      .map((item) => String((item && item.displayToken) || '').trim())
      .filter(Boolean);
    if (!labels.length) return '';
    return 'Params: ' + labels.join(', ') + ' are empty';
  },

  formatPendingMentionDependencyMessage(tokens) {
    var source = Array.isArray(tokens) ? tokens : [];
    var labels = source
      .map((item) => String((item && item.displayToken) || '').trim())
      .filter(Boolean);
    if (!labels.length) return '';
    return runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_RECOMPUTE_FOR, {
      labels,
    });
  },

  isExplicitMentionDependencyResolved(sheetId, mention, options) {
    var token = mention && typeof mention === 'object' ? mention : null;
    if (!token) return true;

    if (token.kind === 'sheet-region') {
      var rangeSheetId = this.findSheetIdByName(token.sheetName);
      if (!rangeSheetId) return true;
      return this.isRegionDependencyResolved(
        rangeSheetId,
        token.startCellId,
        token.endCellId,
        options,
      );
    }

    if (token.kind === 'region') {
      return this.isRegionDependencyResolved(
        sheetId,
        token.startCellId,
        token.endCellId,
        options,
      );
    }

    if (token.kind === 'sheet-cell') {
      var refSheetId = this.findSheetIdByName(token.sheetName);
      if (!refSheetId) return true;
      return this.isCellDependencyResolved(refSheetId, token.cellId, options);
    }

    if (token.kind !== 'plain') return true;
    if (this.isExistingCellId(token.token)) {
      return this.isCellDependencyResolved(sheetId, token.token.toUpperCase(), options);
    }

    var named = this.storageService.resolveNamedCell(token.token);
    if (!named || !named.sheetId) return true;
    if (named.startCellId && named.endCellId) {
      return this.isRegionDependencyResolved(
        named.sheetId,
        String(named.startCellId).toUpperCase(),
        String(named.endCellId).toUpperCase(),
        options,
      );
    }
    if (named.cellId) {
      return this.isCellDependencyResolved(
        named.sheetId,
        String(named.cellId).toUpperCase(),
        options,
      );
    }
    return true;
  },

  getEmptyMentionDependencyMessage(sheetId, text, stack, options) {
    var mentions = this.collectExplicitMentionTokens(text);
    if (!mentions.length) return '';

    var emptyMentions = [];
    var pendingMentions = [];
    for (var i = 0; i < mentions.length; i += 1) {
      var mention = mentions[i];
      if (!this.isExplicitMentionDependencyResolved(sheetId, mention, options)) {
        pendingMentions.push(mention);
        continue;
      }
      var resolved = null;
      try {
        resolved = this.resolveExplicitMentionTokenValue(
          sheetId,
          mention,
          stack,
          options,
        );
      } catch (error) {
        continue;
      }
      if (typeof resolved === 'undefined') continue;
      if (String(resolved == null ? '' : resolved).trim() !== '') continue;
      emptyMentions.push(mention);
    }

    if (pendingMentions.length) {
      return this.formatPendingMentionDependencyMessage(pendingMentions);
    }
    return this.formatEmptyMentionDependencyMessage(emptyMentions);
  },

  expandResolvableMentionsInTextValue(sheetId, text, stack, options) {
    var source = String(text == null ? '' : text);
    if (!source || source.indexOf('@') === -1) return source;
    var resolutionOptions =
      options && typeof options === 'object' ? { ...options } : null;
    var pattern = EXPLICIT_MENTION_PATTERN;

    return source.replace(
      pattern,
      (
        matchText,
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
        offset,
      ) => {
        if (offset > 0) {
          var previousChar = source.charAt(offset - 1);
          if (previousChar === '@' || /[A-Za-z0-9_]/.test(previousChar)) {
            return matchText;
          }
        }

        try {
          if (rangeStart && rangeEnd) {
            var rangeSheetName = qSheetRange || pSheetRange || '';
            var rangeSheetId = this.findSheetIdByName(rangeSheetName);
            if (!rangeSheetId) return matchText;
            return rangeRawPrefix
              ? this.regionToRawCsv(
                  rangeSheetId,
                  normalizeCellReference(rangeStart),
                  normalizeCellReference(rangeEnd),
                  resolutionOptions,
                )
              : this.regionToCsv(
                  rangeSheetId,
                  normalizeCellReference(rangeStart),
                  normalizeCellReference(rangeEnd),
                  stack || {},
                  resolutionOptions,
                );
          }

          if (localRangeStart && localRangeEnd) {
            return localRangeRawPrefix
              ? this.regionToRawCsv(
                  sheetId,
                  normalizeCellReference(localRangeStart),
                  normalizeCellReference(localRangeEnd),
                  resolutionOptions,
                )
              : this.regionToCsv(
                  sheetId,
                  normalizeCellReference(localRangeStart),
                  normalizeCellReference(localRangeEnd),
                  stack || {},
                  resolutionOptions,
                );
          }

          if (sheetCellId) {
            var sheetName = qSheetCell || pSheetCell || '';
            var refSheetId = this.findSheetIdByName(sheetName);
            if (!refSheetId) return matchText;
            var normalizedSheetCellId = normalizeCellReference(sheetCellId);
            var resolvedSheetValue = sheetRawPrefix
              ? this.getMentionRawValue(refSheetId, normalizedSheetCellId)
              : this.getMentionValue(
                  refSheetId,
                  normalizedSheetCellId,
                  stack,
                  resolutionOptions,
                );
            return typeof resolvedSheetValue === 'undefined'
              ? matchText
              : String(resolvedSheetValue == null ? '' : resolvedSheetValue);
          }

          if (localCellId) {
            var normalizedLocalCellId = normalizeCellReference(localCellId);
            var resolvedLocalValue = localCellRawPrefix
              ? this.getMentionRawValue(sheetId, normalizedLocalCellId)
              : this.getMentionValue(
                  sheetId,
                  normalizedLocalCellId,
                  stack,
                  resolutionOptions,
                );
            return typeof resolvedLocalValue === 'undefined'
              ? matchText
              : String(resolvedLocalValue == null ? '' : resolvedLocalValue);
          }

          if (plainToken) {
            var resolvedPlainValue = this.getPlainMentionValue(
              sheetId,
              plainToken,
              stack,
              resolutionOptions,
              !!plainRawPrefix,
            );
            return typeof resolvedPlainValue === 'undefined'
              ? matchText
              : String(resolvedPlainValue == null ? '' : resolvedPlainValue);
          }
        } catch (error) {
          return matchText;
        }

        return matchText;
      },
    );
  },

  getMentionValue(sheetId, cellId, stack, options) {
    var targetCellId = String(cellId || '').toUpperCase();
    var override = this.getFormulaCellOverride(options, sheetId, targetCellId);
    if (override && override.exists) {
      if (typeof this.recordDependencyCell === 'function') {
        this.recordDependencyCell(options, sheetId, targetCellId);
      }
      return override.value;
    }
    var raw = this.getCellSourceValue(sheetId, targetCellId, options);
    if (!raw) return '';
    var resolutionOptions =
      options && typeof options === 'object' ? { ...options } : null;
    if (typeof this.recordDependencyCell === 'function') {
      this.recordDependencyCell(options, sheetId, targetCellId);
    }
    var attachment =
      typeof this.parseAttachmentSource === 'function'
        ? this.parseAttachmentSource(raw)
        : null;
    if (attachment) {
      if (typeof this.recordDependencyAttachment === 'function') {
        this.recordDependencyAttachment(options, sheetId, targetCellId);
      }
      return this.resolveAttachmentContentOrThrow(
        attachment,
        sheetId,
        targetCellId,
      );
    }

    var computedAttachment = null;
    if (
      this.storageService &&
      typeof this.storageService.getCellComputedValue === 'function'
    ) {
      var computedRaw = this.storageService.getCellComputedValue(
        sheetId,
        targetCellId,
      );
      computedAttachment =
        typeof this.parseAttachmentSource === 'function'
          ? this.parseAttachmentSource(computedRaw)
          : null;
    }
    if (computedAttachment) {
      if (typeof this.recordDependencyAttachment === 'function') {
        this.recordDependencyAttachment(options, sheetId, targetCellId);
      }
      return this.resolveAttachmentContentOrThrow(
        computedAttachment,
        sheetId,
        targetCellId,
      );
    }

    var targetMeta =
      this.storageService &&
      typeof this.storageService.getCellMeta === 'function'
        ? this.storageService.getCellMeta(sheetId, targetCellId)
        : null;
    var aiResultMode = getAIResultMode(raw, targetMeta);
    if (aiResultMode === 'list') {
      if (!this.isCellDependencyResolved(sheetId, targetCellId)) {
        markPendingFormulaDependency(options, runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE));
        markPendingFormulaDependency(
          resolutionOptions,
          runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE),
        );
        if (typeof this.setDisplayPlaceholder === 'function') {
          this.setDisplayPlaceholder(options, runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE));
        }
        return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
      }
      return this.readListShortcutResult(
        sheetId,
        targetCellId,
        stack,
        resolutionOptions,
      );
    }
    if (aiResultMode === 'table') {
      if (!this.isCellDependencyResolved(sheetId, targetCellId)) {
        markPendingFormulaDependency(options, runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE));
        markPendingFormulaDependency(
          resolutionOptions,
          runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE),
        );
        if (typeof this.setDisplayPlaceholder === 'function') {
          this.setDisplayPlaceholder(options, runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE));
        }
        return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
      }
      return this.readTableShortcutResult(
        sheetId,
        targetCellId,
        stack,
        resolutionOptions,
      );
    }

    var cachedEffectfulResult =
      typeof this.getCachedEffectfulFormulaReferenceValue === 'function'
        ? this.getCachedEffectfulFormulaReferenceValue(sheetId, targetCellId)
        : null;
    if (cachedEffectfulResult && cachedEffectfulResult.exists) {
      return cachedEffectfulResult.value;
    }

    if (resolutionOptions && resolutionOptions.aiPromptPreferDisplay) {
      var state = normalizeCellStatusCode(
        this.storageService.getCellState(sheetId, targetCellId),
        CELL_STATUSES.EMPTY,
      );
      var computedValue =
        this.storageService &&
        typeof this.storageService.getCellComputedValue === 'function'
          ? this.storageService.getCellComputedValue(sheetId, targetCellId)
          : '';
      var displayValue = this.storageService.getCellDisplayValue(
        sheetId,
        targetCellId,
      );
      if (state === CELL_STATUSES.RESOLVED) {
        if (String(computedValue == null ? '' : computedValue) !== '') {
          return computedValue;
        }
        if (String(displayValue == null ? '' : displayValue) !== '') {
          return displayValue;
        }
      }
    }

    var evaluated = this.evaluateCell(
      sheetId,
      targetCellId,
      stack,
      resolutionOptions,
    );
    var evaluatedAttachment =
      typeof this.parseAttachmentSource === 'function'
        ? this.parseAttachmentSource(evaluated)
        : null;
    if (evaluatedAttachment) {
      if (typeof this.recordDependencyAttachment === 'function') {
        this.recordDependencyAttachment(options, sheetId, targetCellId);
      }
      return this.resolveAttachmentContentOrThrow(
        evaluatedAttachment,
        sheetId,
        targetCellId,
      );
    }
    return typeof this.wrapFormulaReferenceValue === 'function'
      ? this.wrapFormulaReferenceValue(sheetId, targetCellId, evaluated)
      : evaluated;
  },

  getMentionRawValue(sheetId, cellId) {
    return this.getMentionRawValueWithOptions(sheetId, cellId, null);
  },

  getMentionRawValueWithOptions(sheetId, cellId, options) {
    var targetCellId = String(cellId || '').toUpperCase();
    var override = this.getFormulaCellOverride(options, sheetId, targetCellId);
    if (override && override.exists) {
      return typeof override.value === 'string'
        ? override.value
        : String(override.value == null ? '' : override.value);
    }
    if (
      this.storageService &&
      typeof this.storageService.getCellComputedValue === 'function' &&
      typeof this.parseAttachmentSource === 'function'
    ) {
      var computedRaw = this.storageService.getCellComputedValue(
        sheetId,
        targetCellId,
      );
      if (this.parseAttachmentSource(computedRaw)) {
        return String(computedRaw || '');
      }
    }
    return String(this.getCellSourceValue(sheetId, targetCellId, options) || '');
  },

  getNamedRefValue(ref, stack, options, rawMode) {
    if (!ref || !ref.sheetId) return '';
    if (ref.startCellId && ref.endCellId) {
      if (rawMode)
        return this.regionToRawCsv(
          ref.sheetId,
          String(ref.startCellId).toUpperCase(),
          String(ref.endCellId).toUpperCase(),
          options,
        );
      return this.regionToCsv(
        ref.sheetId,
        String(ref.startCellId).toUpperCase(),
        String(ref.endCellId).toUpperCase(),
        stack || {},
        options,
      );
    }
    if (!ref.cellId) return '';
    if (typeof this.recordDependencyCell === 'function') {
      this.recordDependencyCell(
        options,
        ref.sheetId,
        String(ref.cellId).toUpperCase(),
      );
    }
    if (rawMode)
      return this.getMentionRawValueWithOptions(
        ref.sheetId,
        String(ref.cellId).toUpperCase(),
        options,
      );
    return this.getMentionValue(
      ref.sheetId,
      String(ref.cellId).toUpperCase(),
      stack,
      options,
    );
  },

  getNamedOrSpecialValue(currentSheetId, name, stack, options, rawMode) {
    var key = String(name || '').trim();
    if (!key) return '';
    if (typeof this.recordDependencyNamedRef === 'function') {
      this.recordDependencyNamedRef(options, key);
    }

    var ref = this.storageService.resolveNamedCell(key);
    if (ref && ref.sheetId) {
      return this.getNamedRefValue(ref, stack, options, !!rawMode);
    }

    var reportTabId = this.findReportTabId(currentSheetId, key);
    if (reportTabId) {
      return this.getReportContentValue(reportTabId, stack, options, !!rawMode);
    }

    throw new Error('Unknown cell name: ' + key);
  },

  getReportContentValue(reportTabId, stack, options, rawMode) {
    var html = this.storageService.getReportContent(reportTabId);
    if (rawMode) return this.htmlToMarkdown(html);
    return this.renderReportAsViewText(reportTabId, html, stack, options);
  },

  findReportTabId(currentSheetId, reportToken) {
    var tabs = this.getTabs();
    var reportTabs = [];
    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i] && this.isReportSheetId(tabs[i].id)) reportTabs.push(tabs[i]);
    }

    var token = String(reportToken == null ? '' : reportToken).trim();
    if (!token) {
      if (currentSheetId && this.isReportSheetId(currentSheetId))
        return currentSheetId;
      return reportTabs[0] ? reportTabs[0].id : '';
    }

    var normalizedToken = this.normalizeReportToken(token);

    for (var n = 0; n < reportTabs.length; n++) {
      var byName = reportTabs[n];
      if (this.normalizeReportToken(byName.name) === normalizedToken)
        return byName.id;
      if (String(byName.id) === token) return byName.id;
    }

    return '';
  },

  isReportSheetId(sheetId) {
    var tab = null;
    var tabs = this.getTabs();
    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i] && tabs[i].id === sheetId) {
        tab = tabs[i];
        break;
      }
    }
    if (!tab) return false;
    return tab.type === 'report';
  },

  htmlToPlainText(html) {
    var source = String(html == null ? '' : html);
    if (!source) return '';
    if (typeof document === 'undefined' || !document.createElement) {
      return source
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }
    var tmp = document.createElement('div');
    tmp.innerHTML = source;
    return String(tmp.textContent || tmp.innerText || '')
      .replace(/\s+/g, ' ')
      .trim();
  },

  renderReportAsViewText(reportSheetId, html, stack, options) {
    var markdown = this.htmlToMarkdown(html);
    if (!markdown) return '';

    markdown = this.stripSelfReportMentions(reportSheetId, markdown);

    // Resolve linked Input: tokens to their referenced values.
    markdown = markdown.replace(
      /Input:(@[A-Za-z_][A-Za-z0-9_]*|(?:@)?(?:'[^']+'|[A-Za-z][A-Za-z0-9 _-]*)[!:][A-Za-z]+[0-9]+)/g,
      (_, token) => {
        var refToken = String(token || '').trim();
        if (!refToken) return '';
        var normalized =
          refToken.charAt(0) === '@' ? refToken.substring(1) : refToken;
        try {
          if (
            /^(?:'[^']+'|[A-Za-z][A-Za-z0-9 _-]*)[!:][A-Za-z]+[0-9]+$/.test(
              normalized,
            )
          ) {
            var m =
              /^(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))[!:]([A-Za-z]+[0-9]+)$/.exec(
                normalized,
              );
            if (!m) return '';
            var sheetName = m[1] || m[2] || '';
            var sheetId = this.findSheetIdByName(sheetName);
            if (!sheetId) return '';
            return String(
              this.getMentionValue(
                sheetId,
                String(m[3]).toUpperCase(),
                stack,
                options,
              ) || '',
            );
          }
          return String(
            this.getPlainMentionValue(
              reportSheetId,
              normalized,
              stack,
              options,
            ) || '',
          );
        } catch (e) {
          return '';
        }
      },
    );

    return this.expandMentionsInPromptText(
      reportSheetId,
      markdown,
      stack,
      options,
    );
  },

  stripSelfReportMentions(reportSheetId, text) {
    var source = String(text == null ? '' : text);
    if (!source) return '';
    var tabs = this.getTabs();
    var tab = null;
    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i] && tabs[i].id === reportSheetId) {
        tab = tabs[i];
        break;
      }
    }
    if (!tab) return source;

    var tokens = [];
    var tabId = String(tab.id || '').trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(tabId)) tokens.push(tabId);
    var tabName = String(tab.name || '').trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(tabName)) tokens.push(tabName);

    var result = source;
    for (var t = 0; t < tokens.length; t++) {
      var escaped = tokens[t].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      result = result.replace(new RegExp('@@?' + escaped, 'g'), '');
    }
    return result;
  },

  htmlToMarkdown(html) {
    var source = String(html == null ? '' : html);
    if (!source) return '';
    try {
      if (
        typeof window !== 'undefined' &&
        typeof window.TurndownService === 'function'
      ) {
        var turndown = new window.TurndownService();
        return String(turndown.turndown(source) || '').trim();
      }
    } catch (e) {}
    return this.htmlToPlainText(source);
  },

  normalizeReportToken(text) {
    return String(text == null ? '' : text)
      .toLowerCase()
      .replace(/[\s_-]+/g, '');
  },

  getPlainMentionValue(sheetId, token, stack, options, rawMode) {
    var rawKey = String(token || '').trim();
    var key = this.isExistingCellId(rawKey)
      ? normalizeCellReference(rawKey)
      : rawKey;
    if (!key) return '';
    if (this.isExistingCellId(key)) {
      if (rawMode) return this.getMentionRawValue(sheetId, normalizeCellReference(key));
      return this.getMentionValue(
        sheetId,
        normalizeCellReference(key),
        stack,
        options,
      );
    }
    return this.getNamedOrSpecialValue(sheetId, key, stack, options, !!rawMode);
  },

  isExistingCellId(token) {
    var cellId = normalizeCellReference(token);
    for (var i = 0; i < this.cellIds.length; i++) {
      if (this.cellIds[i] === cellId) return true;
    }
    return false;
  },
};
