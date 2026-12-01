// Description: Formula parsing/evaluation orchestrator. Method implementations are split across logical modules.
import { aiMethods } from './formula-engine/ai-methods.js';
import { mentionMethods } from './formula-engine/mention-methods.js';
import { recalcMethods } from './formula-engine/recalc-methods.js';
import { parserMethods } from './formula-engine/parser-methods.js';
import { referenceMethods } from './formula-engine/reference-methods.js';
import { schedulerMethods } from './formula-engine/scheduler-methods.js';
import { virtualFormulaMethods } from './formula-engine/virtual-formula-methods.js';
import { shouldPreferAttachmentArtifactContent } from '../lib/attachment-text-placeholder.js';
import { getAIResultMode } from '../lib/ai-formula.js';
import {
  formulaValueToString,
  isFormulaMultiValue,
  isFormulaValueItem,
  unwrapFormulaValue,
} from './formula-value.js';
import {
  createFormulaDateValue,
  formulaDateCompareOp,
  isFormulaDateValue,
  formulaDateBinaryOp,
} from './date-values.js';
import { parseAttachmentSourceValue } from './attachment-source.js';
import {
  ARTIFACT_LIFECYCLES,
  RUNTIME_STATUS_CODES,
  getAttachmentLifecycle,
  isRuntimePendingPlaceholder,
  isRuntimeWaitingText,
  runtimeStatusText,
} from '../lib/cell-state.js';
import { RUNTIME_VALUE_MARKERS } from '../lib/runtime-results.js';

function isPendingDependencyMessage(message) {
  return !!String(message == null ? '' : message).trim();
}

function isPendingAIPlaceholder(value) {
  var normalized = String(value == null ? '' : value).trim();
  if (!normalized) return false;
  return isRuntimePendingPlaceholder(normalized) || isRuntimeWaitingText(normalized);
}

function shouldFallbackToAttachmentDisplayValue(attachment) {
  var source =
    attachment && typeof attachment === 'object' ? attachment : null;
  if (!source) return false;
  return source.generated !== true;
}
import { buildFormulaContext, isEffectfulFormulaName } from './formulas/index.js';

function extractCalledFormulaName(rawFormula, engine) {
  var source = String(rawFormula == null ? '' : rawFormula).trim();
  if (!source || source.charAt(0) !== '=') return '';
  source = source.substring(1);
  if (engine && typeof engine.stripOptionalFormulaQuestionMarker === 'function') {
    source = engine.stripOptionalFormulaQuestionMarker(source);
  }
  if (engine && typeof engine.parseFormulaDisplayPlaceholder === 'function') {
    source = engine.parseFormulaDisplayPlaceholder(source).content;
  }
  var match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(source);
  return match ? String(match[1] || '').trim().toUpperCase() : '';
}

const cellContextPrototypeCache = new WeakMap();

function buildCellContextGetter(cellId) {
  return function getCellReferenceValue() {
    var runtime =
      this && this.__cellContextRuntime && typeof this.__cellContextRuntime === 'object'
        ? this.__cellContextRuntime
        : null;
    var engine = runtime && runtime.engine ? runtime.engine : null;
    if (!engine) return '';
    engine.recordDependencyCell(runtime.options, runtime.sheetId, cellId);
    var cachedEffectfulResult =
      typeof engine.getCachedEffectfulFormulaReferenceValue === 'function'
        ? engine.getCachedEffectfulFormulaReferenceValue(runtime.sheetId, cellId)
        : null;
    if (cachedEffectfulResult && cachedEffectfulResult.exists) {
      return cachedEffectfulResult.value;
    }
    return engine.wrapFormulaReferenceValue(
      runtime.sheetId,
      cellId,
      engine.evaluateCell(
        runtime.sheetId,
        cellId,
        runtime.stack,
        runtime.options,
      ),
    );
  };
}

function getCellContextPrototype(cellIds) {
  if (!Array.isArray(cellIds)) return Object.prototype;
  var existing = cellContextPrototypeCache.get(cellIds);
  if (existing) return existing;
  var prototype = Object.create(Object.prototype);
  for (var i = 0; i < cellIds.length; i += 1) {
    var id = String(cellIds[i] || '').toUpperCase();
    if (!id) continue;
    if (!Object.prototype.hasOwnProperty.call(prototype, id)) {
      Object.defineProperty(prototype, id, {
        enumerable: false,
        configurable: false,
        get: buildCellContextGetter(id),
      });
    }
    var lowerId = id.toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(prototype, lowerId)) {
      Object.defineProperty(prototype, lowerId, {
        enumerable: false,
        configurable: false,
        get: buildCellContextGetter(id),
      });
    }
  }
  cellContextPrototypeCache.set(cellIds, prototype);
  return prototype;
}

function buildCompiledFormula(expression) {
  try {
    return Function(
      'context',
      'with (context) { return (' + expression + '); }',
    );
  } catch (error) {
    if (
      error &&
      (error.name === 'SyntaxError' || error instanceof SyntaxError)
    ) {
      var detail = String(error.message || 'Invalid formula');
      throw new Error('Formula syntax error: ' + detail);
    }
    throw error;
  }
}

function describeBareCallableExpression(expression) {
  var source = String(expression == null ? '' : expression).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(source)) return '';
  return source;
}

function describeCalledExpressionTarget(expression) {
  var source = String(expression == null ? '' : expression).trim();
  var match = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(source);
  return match ? String(match[1] || '').trim() : '';
}

function extractUndefinedIdentifier(error) {
  if (!error) return '';
  var message = String(error.message || '').trim();
  var match = /^([A-Za-z_][A-Za-z0-9_]*) is not defined$/.exec(message);
  return match ? String(match[1] || '').trim() : '';
}

function isReferenceMemberCallError(error) {
  if (!error) return false;
  var message = String(error.message || '').trim();
  return /(?:^|\.)(?:mention(?:Raw)?(?:Sheet)?RegionRef|mention(?:Raw)?(?:Sheet)?Ref|mention(?:Raw)?NamedRef|regionRef|sheetRegionRef) is not a function$/.test(message);
}

function namesMatch(left, right) {
  return String(left || '').trim().toUpperCase() === String(right || '').trim().toUpperCase();
}

function normalizeFormulaEvaluationError(error, formulaSource, expression) {
  if (!error) return null;
  if (isReferenceMemberCallError(error)) {
    return new Error(
      'Formula syntax error: Use commas to separate formula arguments or array items; "." cannot join references.',
    );
  }
  var missingIdentifier = extractUndefinedIdentifier(error);
  if (!missingIdentifier) return null;
  var callableName =
    describeCalledExpressionTarget(formulaSource) ||
    describeCalledExpressionTarget(expression) ||
    describeBareCallableExpression(formulaSource) ||
    describeBareCallableExpression(expression);
  if (callableName && namesMatch(callableName, missingIdentifier)) {
    return new Error(
      'Formula syntax error: Unknown function "' + missingIdentifier + '"',
    );
  }
  return new Error(
    'Formula syntax error: Unknown name "' + missingIdentifier + '"',
  );
}

function resolveContextLookupKey(target, prop) {
  if (
    !target ||
    prop == null ||
    typeof prop !== 'string' ||
    Object.prototype.hasOwnProperty.call(target, prop) ||
    prop in target
  ) {
    return prop;
  }
  var upper = prop.toUpperCase();
  if (upper !== prop && (Object.prototype.hasOwnProperty.call(target, upper) || upper in target)) {
    return upper;
  }
  var lower = prop.toLowerCase();
  if (lower !== prop && (Object.prototype.hasOwnProperty.call(target, lower) || lower in target)) {
    return lower;
  }
  return prop;
}

function buildFormulaEvaluationContext(context) {
  if (typeof Proxy !== 'function' || !context || typeof context !== 'object') {
    return context;
  }
  return new Proxy(context, {
    has(target, prop) {
      if (typeof prop === 'symbol') return prop in target;
      return resolveContextLookupKey(target, prop) in target;
    },
    get(target, prop, receiver) {
      if (typeof prop === 'symbol') {
        return Reflect.get(target, prop, receiver);
      }
      return Reflect.get(target, resolveContextLookupKey(target, prop), receiver);
    },
  });
}

export class FormulaEngine {
  constructor(storageService, aiService, getTabs, cellIds) {
    this.storageService = storageService;
    this.aiService = aiService;
    this.getTabs = getTabs;
    this.cellIds = Array.isArray(cellIds)
      ? Array.from(
          new Set(
            cellIds
              .map((cellId) => String(cellId || '').toUpperCase())
              .filter(Boolean),
          ),
        )
      : cellIds;
    this.recalcState = {};
    this.recalcQueued = {};
    this.effectfulFormulaOperations = [];
  }

  getAsyncCellDependencyTokenDependencies(options, fallbackDependencies) {
    var collector = this.getDependencyCollector(options);
    if (!collector || typeof collector.snapshot !== 'function') {
      return fallbackDependencies;
    }
    var snapshot = collector.snapshot();
    if (!snapshot || typeof snapshot !== 'object') {
      return fallbackDependencies;
    }
    var hasDependencies =
      (Array.isArray(snapshot.cells) && snapshot.cells.length > 0) ||
      (Array.isArray(snapshot.namedRefs) && snapshot.namedRefs.length > 0) ||
      (Array.isArray(snapshot.channelLabels) &&
        snapshot.channelLabels.length > 0) ||
      (Array.isArray(snapshot.attachments) && snapshot.attachments.length > 0);
    return hasDependencies ? snapshot : fallbackDependencies;
  }

  buildAsyncCellQueueMeta(sheetId, cellId, extra) {
    var normalizedCellId = String(cellId || '').trim().toUpperCase();
    var extraMeta =
      extra && typeof extra === 'object' ? { ...extra } : {};
    var dependencyTokenDependencies =
      extraMeta.dependencyTokenDependencies &&
      typeof extraMeta.dependencyTokenDependencies === 'object'
        ? extraMeta.dependencyTokenDependencies
        : extraMeta.dependencies;
    delete extraMeta.dependencyTokenDependencies;
    var versionInfo =
      this.storageService &&
      typeof this.storageService.getCellVersionInfo === 'function'
        ? this.storageService.getCellVersionInfo(sheetId, normalizedCellId)
        : null;
    var sourceText = '';
    if (
      typeof this.getCellSourceValue === 'function' &&
      this.storageService &&
      typeof this.storageService.getCellValue === 'function'
    ) {
      sourceText = this.getCellSourceValue(sheetId, normalizedCellId);
    }
    var runToken = null;
    if (typeof this.buildAsyncCellRunToken === 'function') {
      try {
        runToken = this.buildAsyncCellRunToken(sheetId, normalizedCellId, {
          ...extraMeta,
          dependencies: dependencyTokenDependencies,
          sourceText: String(sourceText == null ? '' : sourceText),
        });
      } catch (_error) {
        runToken = null;
      }
    }
    var token = runToken && typeof runToken === 'object' ? runToken : {};
    return {
      ...extraMeta,
      sourceCellId: normalizedCellId,
      sourceText: String(sourceText == null ? '' : sourceText),
      sourceVersion:
        Number(token.sourceVersion) ||
        Number(versionInfo && versionInfo.sourceVersion) ||
        Number(versionInfo && versionInfo.version) ||
        0,
      computedVersion:
        Number(token.computedVersion) ||
        Number(versionInfo && versionInfo.computedVersion) ||
        0,
      dependencyVersion:
        Number(token.dependencyVersion) ||
        Number(versionInfo && versionInfo.dependencyVersion) ||
        0,
      dependencySignature: String(
        token.dependencySignature ||
          (versionInfo && versionInfo.dependencySignature) ||
          '',
      ),
    };
  }

  getCachedEffectfulFormulaReferenceValue(sheetId, cellId) {
    var normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (!normalizedCellId || !this.storageService) return { exists: false, value: '' };
    var raw =
      typeof this.getCellSourceValue === 'function'
        ? this.getCellSourceValue(sheetId, normalizedCellId)
        : this.storageService && typeof this.storageService.getCellValue === 'function'
          ? this.storageService.getCellValue(sheetId, normalizedCellId)
          : '';
    var formulaName = extractCalledFormulaName(raw, this);
    if (!formulaName || !isEffectfulFormulaName(formulaName)) {
      return { exists: false, value: '' };
    }
    var computed =
      typeof this.storageService.getCellComputedValue === 'function'
        ? this.storageService.getCellComputedValue(sheetId, normalizedCellId)
        : '';
    if (computed !== undefined && computed !== null && String(computed) !== '') {
      return { exists: true, value: computed };
    }
    var display =
      typeof this.storageService.getCellDisplayValue === 'function'
        ? this.storageService.getCellDisplayValue(sheetId, normalizedCellId)
        : '';
    if (display !== undefined && display !== null && String(display) !== '') {
      return { exists: true, value: display };
    }
    return { exists: false, value: '' };
  }

  wrapFormulaReferenceValue(sheetId, cellId, value) {
    if (
      !this.storageService ||
      typeof this.storageService.getCellFormat !== 'function'
    ) {
      return value;
    }
    if (String(this.storageService.getCellFormat(sheetId, cellId) || '') !== 'date') {
      return value;
    }
    return createFormulaDateValue(value) || value;
  }

  scopeAsyncCellTriggerOptions(sheetId, cellId, options) {
    var opts = options && typeof options === 'object' ? options : null;
    var targetMap =
      opts &&
      opts.aiTriggerTargetCellMap &&
      typeof opts.aiTriggerTargetCellMap === 'object'
        ? opts.aiTriggerTargetCellMap
        : null;
    if (
      !opts ||
      !targetMap ||
      (!opts.forceRefreshAI && !opts.manualTriggerAI)
    ) {
      return options;
    }
    var normalizedSheetId = String(sheetId || '');
    var normalizedCellId = String(cellId || '').trim().toUpperCase();
    var sheetTargets =
      targetMap[normalizedSheetId] &&
      typeof targetMap[normalizedSheetId] === 'object'
        ? targetMap[normalizedSheetId]
        : null;
    if (sheetTargets && sheetTargets[normalizedCellId]) {
      return options;
    }
    return {
      ...opts,
      forceRefreshAI: false,
      manualTriggerAI: false,
    };
  }

  evaluateCell(sheetId, cellId, trace, options) {
    options = this.scopeAsyncCellTriggerOptions(sheetId, cellId, options);
    var stack = trace || {};
    var token = sheetId + ':' + cellId;

    if (stack[token]) throw new Error('Circular reference');
    stack[token] = true;

    try {
      var override = this.getFormulaCellOverride(options, sheetId, cellId);
      if (override && override.exists) {
        return override.value;
      }
      var raw = this.getCellSourceValue(sheetId, cellId, options);
      raw = raw == null ? '' : raw;
      var generatedBy =
        this.storageService &&
        typeof this.storageService.getGeneratedCellSource === 'function'
          ? this.storageService.getGeneratedCellSource(sheetId, cellId)
          : '';
      if (generatedBy) {
        return this.coerce(raw);
      }
      var attachment = this.parseAttachmentSource(raw);
      if (attachment) {
        this.recordDependencyAttachment(options, sheetId, cellId);
        return this.resolveAttachmentContentOrThrow(
          attachment,
          sheetId,
          cellId,
        );
      }
      var cellMeta =
        this.storageService &&
        typeof this.storageService.getCellMeta === 'function'
          ? this.storageService.getCellMeta(sheetId, cellId)
          : null;
      var aiResultMode = getAIResultMode(raw, cellMeta);
      if (aiResultMode === 'value') {
        var askSource = raw;
        var askFormulaSpec = this.parseFormulaDisplayPlaceholder(
          askSource,
        );
        var promptRaw = askFormulaSpec.content;
        if (!promptRaw.trim()) return '';
        if (
          options &&
          options.appliedAIResultsByCell &&
          typeof options.appliedAIResultsByCell === 'object'
        ) {
          var appliedResultKey =
            String(sheetId || '') + ':' + String(cellId || '').toUpperCase();
          if (
            Object.prototype.hasOwnProperty.call(
              options.appliedAIResultsByCell,
              appliedResultKey,
            )
          ) {
            var appliedAskResult = String(
              options.appliedAIResultsByCell[appliedResultKey] || '',
            );
            if (
              appliedAskResult.trim() &&
              !isRuntimePendingPlaceholder(appliedAskResult)
            ) {
              return appliedAskResult;
            }
          }
        }
        var askEmptyMessage = this.getEmptyMentionDependencyMessage(
          sheetId,
          promptRaw,
          stack,
          options,
        );
        var promptDependencies = this.collectAIPromptDependencies(
          sheetId,
          promptRaw,
        );
        if (askEmptyMessage) {
          this.recordAIPromptDependencies(options, promptDependencies);
          this.setDisplayPlaceholder(
            options,
            askFormulaSpec.placeholder || askEmptyMessage,
          );
          return isPendingDependencyMessage(askEmptyMessage)
            ? runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC)
            : '';
        }
        this.recordAIPromptDependencies(options, promptDependencies);
        if (this.shouldCollectDependenciesOnly(options))
          return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
        if (!this.arePromptDependenciesResolved(sheetId, promptRaw, options))
          return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
        var opts = options || {};
        var preparedPrompt = this.prepareAIPrompt(
          sheetId,
          promptRaw,
          stack,
          Object.assign({}, options || {}, {
            aiPromptSourceCellId: cellId,
            aiOutputFormatMode: 'value',
          }),
        );
        if (
          typeof this.preparedAIPromptHasPendingDependency === 'function' &&
          this.preparedAIPromptHasPendingDependency(preparedPrompt)
        ) {
          return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
        }
        var queueMeta = this.buildAsyncCellQueueMeta(sheetId, cellId, {
          ...(options && options.virtualFormulaQueueMeta
            ? { virtualFormula: options.virtualFormulaQueueMeta }
            : {}),
          formulaKind: 'ask',
          promptTemplate: this.normalizeQueuedPromptTemplate(promptRaw),
          outputFormat: String(
            this.storageService.getCellFormat(sheetId, cellId) || 'text',
          ),
          triggerReason: String(
            options && options.computeReasonAI ? options.computeReasonAI : '',
          ),
          manualTriggerAI: !!(options && options.manualTriggerAI),
          triggeredBy:
            options && options.manualTriggerAI
              ? 'user'
              : 'auto',
          dependencies: promptDependencies,
          dependencyTokenDependencies:
            this.getAsyncCellDependencyTokenDependencies(
              options,
              promptDependencies,
            ),
          attachmentLinks: preparedPrompt.attachmentLinks,
        });
        if (!preparedPrompt.userPrompt) {
          if (askFormulaSpec.placeholder) {
            this.setDisplayPlaceholder(options, askFormulaSpec.placeholder);
          }
          return '';
        }
        return this.aiService.ask(preparedPrompt.userPrompt, {
          forceRefresh: !!opts.forceRefreshAI,
          systemPrompt: preparedPrompt.systemPrompt,
          userContent: preparedPrompt.userContent,
          queueMeta: queueMeta,
        });
      }
      if (aiResultMode === 'list') {
        var listSpec = this.parseListShortcutSpec(raw) || {
          prompt: String(raw == null ? '' : raw).trim(),
          includeAttachments: false,
          days: 1,
          placeholder: '',
        };
        var listPrompt = listSpec && listSpec.prompt ? listSpec.prompt : '';
        if (!listPrompt) return raw;
        var listEmptyMessage = this.getEmptyMentionDependencyMessage(
          sheetId,
          listPrompt,
          stack,
          options,
        );
        if (listEmptyMessage) {
          this.recordAIPromptDependencies(
            options,
            this.collectAIPromptDependencies(sheetId, listPrompt),
          );
          this.setDisplayPlaceholder(
            options,
            (listSpec && listSpec.placeholder) || listEmptyMessage,
          );
          return isPendingDependencyMessage(listEmptyMessage)
            ? runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC)
            : '';
        }
        if (this.shouldCollectDependenciesOnly(options)) {
          this.recordAIPromptDependencies(
            options,
            this.collectAIPromptDependencies(sheetId, listPrompt),
          );
          return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
        }
        if (
          options &&
          options.appliedAIResultsByCell &&
          typeof options.appliedAIResultsByCell === 'object'
        ) {
          var appliedResultKey =
            String(sheetId || '') + ':' + String(cellId || '').toUpperCase();
          if (
            Object.prototype.hasOwnProperty.call(
              options.appliedAIResultsByCell,
              appliedResultKey,
            )
          ) {
            var appliedListResult = String(
              options.appliedAIResultsByCell[appliedResultKey] || '',
            );
            if (
              appliedListResult.trim() &&
              !isPendingAIPlaceholder(appliedListResult)
            ) {
              if (
                options &&
                options.runtimeMeta &&
                typeof options.runtimeMeta === 'object' &&
                this.aiService &&
                typeof this.aiService.parseListOptions === 'function' &&
                typeof this.buildAISpillPresentationMatrix === 'function'
              ) {
                var appliedListItems = this.aiService.parseListOptions(
                  appliedListResult,
                  50,
                );
                options.runtimeMeta.spillMatrix =
                  this.buildAISpillPresentationMatrix(
                    'list',
                    appliedListItems.map(function (item) {
                      return [String(item == null ? '' : item)];
                    }),
                  );
              }
              return appliedListResult;
            }
          }
        }
        if (
          options &&
          options.computeReasonAI === 'ai-result-apply' &&
          this.storageService &&
          typeof this.storageService.getCellComputedValue === 'function'
        ) {
          var appliedListValue = String(
            this.storageService.getCellComputedValue(sheetId, cellId) || '',
          );
          if (
            appliedListValue.trim() &&
            !isPendingAIPlaceholder(appliedListValue) &&
            appliedListValue.trim() !== String(raw || '').trim() &&
            appliedListValue.trim() !== String(listPrompt || '').trim()
          ) {
            if (
              options &&
              options.runtimeMeta &&
              typeof options.runtimeMeta === 'object' &&
              this.aiService &&
              typeof this.aiService.parseListOptions === 'function' &&
              typeof this.buildAISpillPresentationMatrix === 'function'
            ) {
              var computedListItems = this.aiService.parseListOptions(
                appliedListValue,
                50,
              );
              options.runtimeMeta.spillMatrix =
                this.buildAISpillPresentationMatrix(
                  'list',
                  computedListItems.map(function (item) {
                    return [String(item == null ? '' : item)];
                  }),
                );
            }
            return appliedListValue;
          }
        }
        var listOpts = options || {};
        var listResult = this.listAI(
          sheetId,
          cellId,
          listPrompt,
          null,
          !!listOpts.forceRefreshAI,
          stack,
          Object.assign({}, options || {}, {
            includeChannelAttachments:
              !!(listSpec && listSpec.includeAttachments),
          }),
          0,
        );
        if (isRuntimePendingPlaceholder(listResult)) {
          return listResult;
        }
        var resolvedListValue = this.readListShortcutResult(
          sheetId,
          cellId,
          stack,
          options,
        );
        if (String(resolvedListValue == null ? '' : resolvedListValue).trim()) {
          return resolvedListValue;
        }
        return listResult;
      }
      if (aiResultMode === 'table') {
        var tableSpec = this.parseTablePromptSpec(raw) || {
          prompt: String(raw == null ? '' : raw).trim(),
          cols: null,
          rows: null,
          placeholder: '',
        };
        if (!tableSpec) return raw;
        if (!tableSpec.prompt) return '';
        var tableEmptyMessage = this.getEmptyMentionDependencyMessage(
          sheetId,
          tableSpec.prompt,
          stack,
          options,
        );
        if (tableEmptyMessage) {
          this.recordAIPromptDependencies(
            options,
            this.collectAIPromptDependencies(sheetId, tableSpec.prompt),
          );
          this.setDisplayPlaceholder(
            options,
            tableSpec.placeholder || tableEmptyMessage,
          );
          return isPendingDependencyMessage(tableEmptyMessage)
            ? runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC)
            : '';
        }
        if (this.shouldCollectDependenciesOnly(options)) {
          this.recordAIPromptDependencies(
            options,
            this.collectAIPromptDependencies(sheetId, tableSpec.prompt),
          );
          return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
        }
        if (
          !this.arePromptDependenciesResolved(sheetId, tableSpec.prompt, options)
        ) {
          return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
        }
        var tableOpts = options || {};
        var tableResult = this.tableAI(
          sheetId,
          cellId,
          tableSpec.prompt,
          tableSpec.cols,
          tableSpec.rows,
          !!tableOpts.forceRefreshAI,
          stack,
          Object.assign({}, options || {}, {
            includeChannelAttachments: false,
          }),
        );
        if (isRuntimePendingPlaceholder(tableResult)) {
          return tableResult;
        }
        var resolvedTableValue = this.readTableShortcutResult(
          sheetId,
          cellId,
          stack,
          options,
        );
        if (String(resolvedTableValue == null ? '' : resolvedTableValue).trim()) {
          return resolvedTableValue;
        }
        return tableResult;
      }
      if (raw.charAt(0) !== '=') {
        return this.coerce(
          this.expandResolvableMentionsInTextValue(
            sheetId,
            raw,
            stack,
            options,
          ),
        );
      }
      var equalFormulaSpec = this.parseFormulaDisplayPlaceholder(
        this.stripOptionalFormulaQuestionMarker(raw.substring(1)),
      );
      var formulaSource = equalFormulaSpec.content;
      var tableSpill = this.tryDirectMentionTableSpill(
        sheetId,
        cellId,
        raw,
        stack,
        options,
      );
      if (tableSpill && tableSpill.applied) {
        return tableSpill.value;
      }
      var context = this.createContext(sheetId, cellId, stack, options, {
        emptyMentionAsZero: this.shouldTreatEmptyMentionsAsZero(formulaSource),
        formulaSource,
      });
      var expression = this.preprocessFormula(formulaSource, cellId);
      try {
        var result = this.executeCompiledFormula(
          formulaSource,
          expression,
          context,
        );
        if (typeof result === 'function') {
          var callableName =
            describeBareCallableExpression(formulaSource) ||
            describeBareCallableExpression(expression);
          if (callableName) {
            throw new Error(
              'Formula syntax error: Missing () after function name "' +
                callableName +
                '"',
            );
          }
          throw new Error(
            'Formula syntax error: Formula result cannot be a function',
          );
        }
        if (isFormulaMultiValue(result)) {
          return formulaValueToString(result);
        }
        if (isFormulaValueItem(result)) {
          return unwrapFormulaValue(result);
        }
        if (isFormulaDateValue(result)) {
          return String(result);
        }
        var attachmentMeta = this.parseAttachmentSource(result);
        if (attachmentMeta) {
          var displayValue = '';
          if (attachmentMeta.generatedAs === 'PDF') {
            displayValue = String(attachmentMeta.type || 'application/pdf');
          } else if (attachmentMeta.generatedAs) {
            displayValue = String(attachmentMeta.generatedAs || '');
          } else if (attachmentMeta.name) {
            displayValue = String(attachmentMeta.name || '');
          } else if (attachmentMeta.type) {
            displayValue = String(attachmentMeta.type || '');
          }
          var runtimeMeta = this.getRuntimeMeta(options);
          if (
            displayValue &&
            !(runtimeMeta && String(runtimeMeta.displayValue || ''))
          ) {
            this.setDisplayPlaceholder(options, displayValue);
          }
        }
        return result;
      } catch (error) {
        throw error;
      }
    } finally {
      delete stack[token];
    }
  }

  executeCompiledFormula(formulaSource, expression, context) {
    var fn = buildCompiledFormula(expression);
    try {
      return fn(context);
    } catch (error) {
      throw normalizeFormulaEvaluationError(
        error,
        formulaSource,
        expression,
      ) || error;
    }
  }

  parseAttachmentSource(rawValue) {
    return parseAttachmentSourceValue(rawValue);
  }

  resolveAttachmentContentOrThrow(attachment, sheetId, cellId) {
    var source =
      attachment && typeof attachment === 'object' ? attachment : null;
    if (!source) return '';
    var content = String(source.content == null ? '' : source.content);
    var trimmedContent = content.trim();
    var contentArtifactId = String(source.contentArtifactId || '').trim();
    var shouldPreferArtifactContent =
      !!contentArtifactId && shouldPreferAttachmentArtifactContent(content);
    if (
      getAttachmentLifecycle(source) === ARTIFACT_LIFECYCLES.PENDING ||
      (!trimmedContent &&
        !contentArtifactId &&
        !source.previewUrl &&
        !source.name)
    ) {
      throw new Error(RUNTIME_VALUE_MARKERS.SELECT_FILE);
    }
    if (
      contentArtifactId &&
      typeof this.resolveAttachmentArtifactText === 'function' &&
      (!trimmedContent || shouldPreferArtifactContent)
    ) {
      var hydratedContent = this.resolveAttachmentArtifactText(
        contentArtifactId,
        {
          sheetId: String(sheetId || ''),
          cellId: String(cellId || '').toUpperCase(),
          attachment: source,
        },
      );
      if (hydratedContent != null && hydratedContent !== '') {
        return String(hydratedContent);
      }
    }
    if (trimmedContent) return content;
    if (content === '' && shouldFallbackToAttachmentDisplayValue(source)) {
      var storedDisplay =
        this.storageService &&
        typeof this.storageService.getCellDisplayValue === 'function'
          ? this.storageService.getCellDisplayValue(sheetId, cellId)
          : '';
      if (storedDisplay) return String(storedDisplay);
    }
    return content;
  }

  getDependencyCollector(options) {
    var opts = options && typeof options === 'object' ? options : {};
    return opts.dependencyCollector &&
      typeof opts.dependencyCollector === 'object'
      ? opts.dependencyCollector
      : null;
  }

  recordDependencyCell(options, sheetId, cellId) {
    var collector = this.getDependencyCollector(options);
    if (collector && typeof collector.addCell === 'function') {
      collector.addCell(sheetId, String(cellId || '').toUpperCase());
    }
  }

  recordDependencyNamedRef(options, name) {
    var collector = this.getDependencyCollector(options);
    if (collector && typeof collector.addNamedRef === 'function') {
      collector.addNamedRef(String(name || '').trim());
    }
  }

  recordDependencyChannel(options, label) {
    var collector = this.getDependencyCollector(options);
    if (collector && typeof collector.addChannel === 'function') {
      collector.addChannel(String(label || '').trim());
    }
  }

  recordDependencyAttachment(options, sheetId, cellId) {
    var collector = this.getDependencyCollector(options);
    if (collector && typeof collector.addAttachment === 'function') {
      collector.addAttachment(sheetId, String(cellId || '').toUpperCase());
    }
  }

  recordAIPromptDependency(options, dependency) {
    if (!dependency || !dependency.kind) return;

    if (dependency.kind === 'cell') {
      this.recordDependencyCell(options, dependency.sheetId, dependency.cellId);
      return;
    }

    if (dependency.kind === 'region') {
      var cellIds = this.enumerateRegionCellIds(
        dependency.startCellId,
        dependency.endCellId,
      );
      for (var i = 0; i < cellIds.length; i += 1) {
        this.recordDependencyCell(options, dependency.sheetId, cellIds[i]);
      }
      return;
    }

    if (dependency.kind === 'channel') {
      this.recordDependencyChannel(options, dependency.label);
    }
  }

  recordAIPromptDependencies(options, dependencies) {
    var items = Array.isArray(dependencies) ? dependencies : [];
    for (var i = 0; i < items.length; i += 1) {
      this.recordAIPromptDependency(options, items[i]);
    }
  }

  getRuntimeMeta(options) {
    var opts = options && typeof options === 'object' ? options : {};
    return opts.runtimeMeta && typeof opts.runtimeMeta === 'object'
      ? opts.runtimeMeta
      : null;
  }

  shouldCollectDependenciesOnly(options) {
    var opts = options && typeof options === 'object' ? options : {};
    return opts.collectDependenciesOnly === true;
  }

  setDisplayPlaceholder(options, value) {
    var runtimeMeta = this.getRuntimeMeta(options);
    if (!runtimeMeta) return;
    runtimeMeta.displayValue = String(value == null ? '' : value);
  }

  enumerateRegionCellIds(startCellId, endCellId) {
    var start = this.parseCellId(startCellId);
    var end = this.parseCellId(endCellId);
    if (!start || !end) return [];

    var rowStart = Math.min(start.row, end.row);
    var rowEnd = Math.max(start.row, end.row);
    var colStart = Math.min(start.col, end.col);
    var colEnd = Math.max(start.col, end.col);
    var result = [];

    for (var r = rowStart; r <= rowEnd; r++) {
      for (var c = colStart; c <= colEnd; c++) {
        result.push(this.columnIndexToLabel(c) + r);
      }
    }

    return result;
  }

  shouldTreatEmptyMentionsAsZero(formulaSource) {
    var source = String(formulaSource == null ? '' : formulaSource);
    if (!source) return false;
    if (!/[+\-*/]/.test(source)) return false;
    if (/[&"'`]/.test(source)) return false;
    if (/(?:===|==|!==|!=|<=|>=|<|>)/.test(source)) return false;
    return true;
  }

  normalizeMentionFormulaValue(value, behavior) {
    var mode = behavior && typeof behavior === 'object' ? behavior : null;
    if (!mode || !mode.emptyMentionAsZero) return value;
    if (value == null) return 0;
    if (typeof value === 'string' && !value.trim()) return 0;
    return this.coerce(value);
  }

  createContext(sheetId, cellId, stack, options, formulaBehavior) {
    var opts = options || {};
    var forceRefreshAI = !!opts.forceRefreshAI;
    var behavior =
      formulaBehavior && typeof formulaBehavior === 'object'
        ? formulaBehavior
        : null;
    var context = Object.create(getCellContextPrototype(this.cellIds));
    Object.defineProperty(context, '__cellContextRuntime', {
      enumerable: false,
      configurable: true,
      writable: true,
      value: {
        engine: this,
        sheetId: sheetId,
        stack: stack,
        options: options,
      },
    });
    Object.assign(context, {
      askAI: (text) => {
        var dependencies = this.collectAIPromptDependencies(sheetId, text);
        this.recordAIPromptDependencies(options, dependencies);
        if (this.shouldCollectDependenciesOnly(options))
          return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
        if (!this.arePromptDependenciesResolved(sheetId, text, options))
          return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
        var prepared = this.prepareAIPrompt(
          sheetId,
          text,
          stack,
          Object.assign({}, options || {}, {
            aiPromptSourceCellId: cellId,
            aiOutputFormatMode: 'value',
          }),
        );
        var queueMeta = this.buildAsyncCellQueueMeta(sheetId, cellId, {
          formulaKind: 'ask',
          promptTemplate: this.normalizeQueuedPromptTemplate(text),
          outputFormat: String(
            this.storageService.getCellFormat(sheetId, cellId) || 'text',
          ),
          triggerReason: String(
            options && options.computeReasonAI ? options.computeReasonAI : '',
          ),
          manualTriggerAI: !!(options && options.manualTriggerAI),
          triggeredBy:
            options && options.manualTriggerAI
              ? 'user'
              : 'auto',
          dependencies: dependencies,
          dependencyTokenDependencies:
            this.getAsyncCellDependencyTokenDependencies(
              options,
              dependencies,
            ),
          attachmentLinks: prepared.attachmentLinks,
        });
        return this.aiService.ask(prepared.userPrompt, {
          forceRefresh: forceRefreshAI,
          systemPrompt: prepared.systemPrompt,
          userContent: prepared.userContent,
          queueMeta: queueMeta,
        });
      },
      listAI: (text, count) =>
        this.listAI(
          sheetId,
          cellId,
          text,
          count,
          forceRefreshAI,
          stack,
          options,
        ),
      tableAI: (text, cols, rows) =>
        this.tableAI(
          sheetId,
          cellId,
          text,
          cols,
          rows,
          forceRefreshAI,
          stack,
          options,
        ),
      recalc: (condition, targetCellRef) =>
        this.recalc(sheetId, cellId, condition, targetCellRef, stack),
      update: (targetCellRef, newFormulaValue) =>
        this.updateCellFormula(sheetId, cellId, targetCellRef, newFormulaValue),
      append: (targetCellRef, appendedText) =>
        this.appendCellText(sheetId, cellId, targetCellRef, appendedText),
      __formulaBinaryOp: (op, left, right) =>
        formulaDateBinaryOp(op, left, right),
      __formulaCompareOp: (op, left, right) =>
        formulaDateCompareOp(op, left, right),
      setNameTargetRef: (refCellId) => ({
        kind: 'set-name-target',
        sheetId: sheetId,
        cellId: String(refCellId || '').toUpperCase(),
      }),
      setNameTargetRegionRef: (startCellId, endCellId) => ({
        kind: 'set-name-target',
        sheetId: sheetId,
        startCellId: String(startCellId || '').toUpperCase(),
        endCellId: String(endCellId || '').toUpperCase(),
      }),
      setNameTargetSheetRef: (sheetName, refCellId) => {
        var refSheetId = this.findSheetIdByName(sheetName);
        if (!refSheetId) throw new Error('Unknown sheet: ' + sheetName);
        return {
          kind: 'set-name-target',
          sheetId: refSheetId,
          cellId: String(refCellId || '').toUpperCase(),
        };
      },
      setNameTargetSheetRegionRef: (sheetName, startCellId, endCellId) => {
        var refSheetId = this.findSheetIdByName(sheetName);
        if (!refSheetId) throw new Error('Unknown sheet: ' + sheetName);
        return {
          kind: 'set-name-target',
          sheetId: refSheetId,
          startCellId: String(startCellId || '').toUpperCase(),
          endCellId: String(endCellId || '').toUpperCase(),
        };
      },
      sheetRef: (sheetName, refCellId) => {
        var refSheetId = this.findSheetIdByName(sheetName);
        if (!refSheetId) throw new Error('Unknown sheet: ' + sheetName);
        this.recordDependencyCell(options, refSheetId, refCellId);
        return this.evaluateCell(
          refSheetId,
          String(refCellId).toUpperCase(),
          stack,
          options,
        );
      },
      regionRef: (startCellId, endCellId) => {
        var regionCellIds = this.enumerateRegionCellIds(startCellId, endCellId);
        for (var i = 0; i < regionCellIds.length; i++) {
          this.recordDependencyCell(options, sheetId, regionCellIds[i]);
        }
        return this.regionToMultiValue(sheetId, startCellId, endCellId, stack, options, {
          source:
            String(startCellId || '').toUpperCase() +
            ':' +
            String(endCellId || '').toUpperCase(),
        });
      },
      sheetRegionRef: (sheetName, startCellId, endCellId) => {
        var refSheetId = this.findSheetIdByName(sheetName);
        if (!refSheetId) throw new Error('Unknown sheet: ' + sheetName);
        var regionCellIds = this.enumerateRegionCellIds(startCellId, endCellId);
        for (var i = 0; i < regionCellIds.length; i++) {
          this.recordDependencyCell(options, refSheetId, regionCellIds[i]);
        }
        return this.regionToMultiValue(refSheetId, startCellId, endCellId, stack, options, {
          source:
            String(sheetName || '') +
            '!' +
            String(startCellId || '').toUpperCase() +
            ':' +
            String(endCellId || '').toUpperCase(),
        });
      },
      mentionRegionRef: (startCellId, endCellId) => {
        var regionCellIds = this.enumerateRegionCellIds(startCellId, endCellId);
        for (var i = 0; i < regionCellIds.length; i++) {
          this.recordDependencyCell(options, sheetId, regionCellIds[i]);
        }
        return this.regionToMultiValue(sheetId, startCellId, endCellId, stack, options, {
          source:
            '@' +
            String(startCellId || '').toUpperCase() +
            ':' +
            String(endCellId || '').toUpperCase(),
        });
      },
      mentionRawRegionRef: (startCellId, endCellId) => {
        var regionCellIds = this.enumerateRegionCellIds(startCellId, endCellId);
        for (var i = 0; i < regionCellIds.length; i++) {
          this.recordDependencyCell(options, sheetId, regionCellIds[i]);
        }
        return this.regionToMultiValue(sheetId, startCellId, endCellId, stack, options, {
          source:
            '_@' +
            String(startCellId || '').toUpperCase() +
            ':' +
            String(endCellId || '').toUpperCase(),
          rawMode: true,
        });
      },
      mentionSheetRegionRef: (sheetName, startCellId, endCellId) => {
        var refSheetId = this.findSheetIdByName(sheetName);
        if (!refSheetId) throw new Error('Unknown sheet: ' + sheetName);
        var regionCellIds = this.enumerateRegionCellIds(startCellId, endCellId);
        for (var i = 0; i < regionCellIds.length; i++) {
          this.recordDependencyCell(options, refSheetId, regionCellIds[i]);
        }
        return this.regionToMultiValue(refSheetId, startCellId, endCellId, stack, options, {
          source:
            '@' +
            String(sheetName || '') +
            '!' +
            String(startCellId || '').toUpperCase() +
            ':' +
            String(endCellId || '').toUpperCase(),
        });
      },
      mentionRawSheetRegionRef: (sheetName, startCellId, endCellId) => {
        var refSheetId = this.findSheetIdByName(sheetName);
        if (!refSheetId) throw new Error('Unknown sheet: ' + sheetName);
        var regionCellIds = this.enumerateRegionCellIds(startCellId, endCellId);
        for (var i = 0; i < regionCellIds.length; i++) {
          this.recordDependencyCell(options, refSheetId, regionCellIds[i]);
        }
        return this.regionToMultiValue(refSheetId, startCellId, endCellId, stack, options, {
          source:
            '_@' +
            String(sheetName || '') +
            '!' +
            String(startCellId || '').toUpperCase() +
            ':' +
            String(endCellId || '').toUpperCase(),
          rawMode: true,
        });
      },
      namedRef: (cellName) => {
        this.recordDependencyNamedRef(options, cellName);
        return this.getNamedOrSpecialValue(sheetId, cellName, stack, options);
      },
      mentionRef: (refCellId) => {
        this.recordDependencyCell(options, sheetId, refCellId);
        return this.normalizeMentionFormulaValue(
          this.getMentionValue(
            sheetId,
            String(refCellId).toUpperCase(),
            stack,
            options,
          ),
          behavior,
        );
      },
      mentionRawRef: (refCellId) => {
        this.recordDependencyCell(options, sheetId, refCellId);
        return this.getMentionRawValue(
          sheetId,
          String(refCellId).toUpperCase(),
        );
      },
      mentionSheetRef: (sheetName, refCellId) => {
        var refSheetId = this.findSheetIdByName(sheetName);
        if (!refSheetId) throw new Error('Unknown sheet: ' + sheetName);
        this.recordDependencyCell(options, refSheetId, refCellId);
        return this.normalizeMentionFormulaValue(
          this.getMentionValue(
            refSheetId,
            String(refCellId).toUpperCase(),
            stack,
            options,
          ),
          behavior,
        );
      },
      mentionRawSheetRef: (sheetName, refCellId) => {
        var refSheetId = this.findSheetIdByName(sheetName);
        if (!refSheetId) throw new Error('Unknown sheet: ' + sheetName);
        this.recordDependencyCell(options, refSheetId, refCellId);
        return this.getMentionRawValue(
          refSheetId,
          String(refCellId).toUpperCase(),
        );
      },
      mentionNamedRef: (cellName) => {
        this.recordDependencyNamedRef(options, cellName);
        return this.normalizeMentionFormulaValue(
          this.getNamedOrSpecialValue(sheetId, cellName, stack, options),
          behavior,
        );
      },
      mentionRawNamedRef: (cellName) => {
        this.recordDependencyNamedRef(options, cellName);
        return this.getNamedOrSpecialValue(
          sheetId,
          cellName,
          stack,
          options,
          true,
        );
      },
    });

    Object.assign(
      context,
      buildFormulaContext(this, {
        sheetId,
        cellId,
        formulaSource: behavior ? behavior.formulaSource : '',
        stack,
        options,
      }),
    );
    Object.assign(
      context,
      this.buildRuntimeFormulaContext(sheetId, cellId, stack, options, context),
    );

    return buildFormulaEvaluationContext(context);
  }
}

Object.assign(
  FormulaEngine.prototype,
  aiMethods,
  mentionMethods,
  recalcMethods,
  parserMethods,
  referenceMethods,
  schedulerMethods,
  virtualFormulaMethods,
);
