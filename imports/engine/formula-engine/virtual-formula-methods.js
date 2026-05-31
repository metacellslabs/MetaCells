import {
  ARTIFACT_LIFECYCLES,
  RUNTIME_STATUS_CODES,
  getAttachmentLifecycle,
  isRuntimeInvocationPending,
  isRuntimePendingPlaceholder,
  runtimeStatusText,
} from '../../lib/cell-state.js';
import { parseAttachmentSourceValue } from '../attachment-source.js';

function normalizeVirtualFormulaName(value) {
  return String(value == null ? '' : value)
    .trim()
    .replace(/\s+/g, '_')
    .toUpperCase();
}

function cloneOptions(options) {
  return options && typeof options === 'object' ? { ...options } : {};
}

function normalizeVirtualFormulaStatusText(value, fallback) {
  var text = String(value == null ? '' : value).trim();
  return text || String(fallback || '').trim();
}

function isVirtualFormulaPendingPlaceholder(value) {
  return isRuntimePendingPlaceholder(value);
}

function parseRuntimeAttachmentPlaceholder(value) {
  return parseAttachmentSourceValue(value);
}

function isPendingRuntimeAttachmentPlaceholder(value) {
  var attachment = parseRuntimeAttachmentPlaceholder(value);
  return !!(
    attachment &&
    getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.PENDING
  );
}

function getRuntimeFormulaWaitingOn(runtimeMeta, fallback) {
  var meta = runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : {};
  if (isRuntimeInvocationPending(meta.actionFormulaInvocation)) {
    return ['human.action'];
  }
  if (isRuntimeInvocationPending(meta.channelFormulaInvocation)) {
    return ['channel.invoke'];
  }
  if (isRuntimeInvocationPending(meta.shortlinkFormulaInvocation)) {
    return ['shortlink.create'];
  }
  if (meta.scheduleFormulaInvocation && typeof meta.scheduleFormulaInvocation === 'object') {
    return ['schedule.create'];
  }
  if (isRuntimeInvocationPending(meta.virtualFormulaInvocation)) {
    return Array.isArray(meta.virtualFormulaInvocation.waitingOn)
      ? meta.virtualFormulaInvocation.waitingOn.slice()
      : ['virtual-formula.run'];
  }
  return Array.isArray(fallback) && fallback.length ? fallback.slice() : [];
}

function shouldPromoteRuntimeFormulaCellOutputToRun(engine, output, value, runtimeMeta) {
  var meta = runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : {};
  if (
    isRuntimeInvocationPending(meta.actionFormulaInvocation) ||
    isRuntimeInvocationPending(meta.channelFormulaInvocation) ||
    isRuntimeInvocationPending(meta.shortlinkFormulaInvocation) ||
    isRuntimeInvocationPending(meta.virtualFormulaInvocation) ||
    (meta.scheduleFormulaInvocation && typeof meta.scheduleFormulaInvocation === 'object')
  ) {
    return true;
  }
  if (isPendingRuntimeAttachmentPlaceholder(value)) return true;
  if (!isVirtualFormulaPendingPlaceholder(value)) return false;
  var target = output && typeof output === 'object' ? output : {};
  if (!target.sheetId || !target.cellId) return false;
  var raw =
    engine && typeof engine.getCellSourceValue === 'function'
      ? engine.getCellSourceValue(target.sheetId, target.cellId)
      : engine &&
          engine.storageService &&
          typeof engine.storageService.getCellValue === 'function'
        ? engine.storageService.getCellValue(target.sheetId, target.cellId)
        : '';
  if (/^\s*=/.test(String(raw || ''))) return true;
  var metaValue =
    engine &&
    engine.storageService &&
    typeof engine.storageService.getCellMeta === 'function'
      ? engine.storageService.getCellMeta(target.sheetId, target.cellId)
      : null;
  return !!getAIResultMode(raw, metaValue);
}

function buildRuntimeFormulaInvocationDefinition(definition, outputs) {
  var source = definition && typeof definition === 'object' ? definition : {};
  return {
    name: String(source.name || '').trim(),
    description: String(source.description || '').trim(),
    sheetId: String(source.sheetId || '').trim(),
    cellId: String(source.cellId || '').trim().toUpperCase(),
    inputs: Array.isArray(source.inputs) ? source.inputs.slice() : [],
    outputs: Array.isArray(outputs)
      ? outputs.map(function (entry) {
          return entry && typeof entry === 'object' ? { ...entry } : entry;
        })
      : [],
    output:
      Array.isArray(outputs) && outputs[0] && typeof outputs[0] === 'object'
        ? { ...outputs[0] }
        : null,
  };
}

function promoteRuntimeFormulaCellOutputToRun(
  engine,
  definition,
  outputs,
  primaryOutput,
  args,
  callerSheetId,
  callerCellId,
  runtimeMeta,
) {
  var meta = runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : null;
  if (!meta) return;
  var statusText = normalizeVirtualFormulaStatusText(
    meta.displayValue,
    runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_FORMULA_RESULT),
  );
  meta.displayValue = statusText;
  meta.virtualFormulaInvocation = {
    pending: true,
    definitionName: String(definition && definition.name || '').trim(),
    definition: buildRuntimeFormulaInvocationDefinition(definition, outputs),
    outputKind: 'cell',
    outputSourceCellId: String(primaryOutput && primaryOutput.cellId || '')
      .trim()
      .toUpperCase(),
    args: Array.isArray(args) ? args.slice() : [],
    invocationFormula: String(
      engine && typeof engine.getCellSourceValue === 'function'
        ? engine.getCellSourceValue(callerSheetId, callerCellId)
        : engine &&
              engine.storageService &&
              typeof engine.storageService.getCellValue === 'function'
          ? engine.storageService.getCellValue(callerSheetId, callerCellId)
          : '',
    ),
    statusText,
    waitingOn: getRuntimeFormulaWaitingOn(meta, ['ai.request_chat']),
  };
}

function createVirtualFormulaDependencyCollector() {
  var cellKeys = {};
  var cells = [];
  var namedRefKeys = {};
  var namedRefs = [];
  var channelKeys = {};
  var channelLabels = [];
  var attachmentKeys = {};
  var attachments = [];

  return {
    addCell(sheetId, cellId) {
      var normalizedSheetId = String(sheetId || '').trim();
      var normalizedCellId = String(cellId || '').trim().toUpperCase();
      if (!normalizedSheetId || !normalizedCellId) return;
      var key = normalizedSheetId + ':' + normalizedCellId;
      if (cellKeys[key]) return;
      cellKeys[key] = true;
      cells.push({ sheetId: normalizedSheetId, cellId: normalizedCellId });
    },
    addNamedRef(name) {
      var normalizedName = String(name || '').trim();
      if (!normalizedName || namedRefKeys[normalizedName]) return;
      namedRefKeys[normalizedName] = true;
      namedRefs.push(normalizedName);
    },
    addChannel(label) {
      var normalizedLabel = String(label || '').trim();
      if (!normalizedLabel || channelKeys[normalizedLabel]) return;
      channelKeys[normalizedLabel] = true;
      channelLabels.push(normalizedLabel);
    },
    addAttachment(sheetId, cellId) {
      var normalizedSheetId = String(sheetId || '').trim();
      var normalizedCellId = String(cellId || '').trim().toUpperCase();
      if (!normalizedSheetId || !normalizedCellId) return;
      var key = normalizedSheetId + ':' + normalizedCellId;
      if (attachmentKeys[key]) return;
      attachmentKeys[key] = true;
      attachments.push({ sheetId: normalizedSheetId, cellId: normalizedCellId });
    },
    snapshot() {
      return {
        cells: cells.map(function (item) { return { ...item }; }),
        namedRefs: namedRefs.slice(),
        channelLabels: channelLabels.slice(),
        attachments: attachments.map(function (item) { return { ...item }; }),
      };
    },
  };
}

function normalizeVirtualFormulaOutputKind(definition) {
  var source =
    definition && typeof definition === 'object' ? definition : null;
  if (!source) return 'cell';
  if (source.output && source.output.kind) {
    return String(source.output.kind || '').trim().toLowerCase() || 'cell';
  }
  var runtimeOutput =
    source.defaults && source.defaults.runtimeOutput && typeof source.defaults.runtimeOutput === 'object'
      ? source.defaults.runtimeOutput
      : null;
  if (runtimeOutput && runtimeOutput.kind) {
    return String(runtimeOutput.kind || '').trim().toLowerCase() || 'cell';
  }
  var outputs = Array.isArray(source.outputs) ? source.outputs : [];
  var firstOutput = outputs.length ? outputs[0] : null;
  var outputType = String(firstOutput && firstOutput.type ? firstOutput.type : '')
    .trim()
    .toLowerCase();
  if (outputType === 'table' || outputType === 'region') return 'region';
  if (outputType === 'report') return 'report';
  return 'cell';
}

function pushResolvedInput(targets, sheetId, cellId) {
  if (!sheetId || !cellId) return;
  targets.push({
    sheetId: String(sheetId || ''),
    cellId: String(cellId || '').toUpperCase(),
  });
}

function pushPortableRef(targets, ref) {
  if (!ref || typeof ref !== 'object') return;
  targets.push({ ...ref });
}

function getVirtualFormulaOutputs(definition) {
  var source = definition && typeof definition === 'object' ? definition : null;
  if (!source) return [];
  if (Array.isArray(source.outputs) && source.outputs.length) {
    return source.outputs.filter(function (entry) {
      return entry && typeof entry === 'object';
    });
  }
  if (source.output && typeof source.output === 'object') {
    return [source.output];
  }
  return [];
}

function resolveVirtualFormulaTargetFromMention(engine, sheetId, mention) {
  if (!mention || typeof mention !== 'object') return null;

  if (mention.kind === 'sheet-region') {
    var regionSheetId = engine.findSheetIdByName(mention.sheetName);
    if (!regionSheetId) return null;
    return {
      kind: 'region',
      sheetId: regionSheetId,
      startCellId: String(mention.startCellId || '').toUpperCase(),
      endCellId: String(mention.endCellId || '').toUpperCase(),
    };
  }

  if (mention.kind === 'region') {
    return {
      kind: 'region',
      sheetId: String(sheetId || ''),
      startCellId: String(mention.startCellId || '').toUpperCase(),
      endCellId: String(mention.endCellId || '').toUpperCase(),
    };
  }

  if (mention.kind === 'sheet-cell') {
    var refSheetId = engine.findSheetIdByName(mention.sheetName);
    if (!refSheetId) return null;
    return {
      kind: 'cell',
      sheetId: refSheetId,
      cellId: String(mention.cellId || '').toUpperCase(),
    };
  }

  if (mention.kind !== 'plain') return null;
  if (engine.isExistingCellId(mention.token)) {
    return {
      kind: 'cell',
      sheetId: String(sheetId || ''),
      cellId: String(mention.token || '').toUpperCase(),
    };
  }

  var named = engine.storageService.resolveNamedCell(mention.token);
  if (named && named.sheetId) {
    if (named.startCellId && named.endCellId) {
      return {
        kind: 'region',
        sheetId: String(named.sheetId || ''),
        startCellId: String(named.startCellId || '').toUpperCase(),
        endCellId: String(named.endCellId || '').toUpperCase(),
      };
    }
    if (named.cellId) {
      return {
        kind: 'cell',
        sheetId: String(named.sheetId || ''),
        cellId: String(named.cellId || '').toUpperCase(),
      };
    }
  }

  var reportId = engine.findReportTabId(sheetId, mention.token);
  if (reportId) {
    return {
      kind: 'report',
      reportTabId: String(reportId || ''),
    };
  }

  return null;
}

function buildPortableVirtualFormulaRefFromMention(engine, sheetId, mention) {
  if (!mention || typeof mention !== 'object') return null;

  if (mention.kind === 'sheet-region') {
    return {
      kind: 'sheet-region',
      token: String(mention.displayToken || ''),
      sheetName: String(mention.sheetName || '').trim(),
      sheetId: String(engine.findSheetIdByName(mention.sheetName) || '').trim(),
      startCellId: String(mention.startCellId || '').toUpperCase(),
      endCellId: String(mention.endCellId || '').toUpperCase(),
    };
  }

  if (mention.kind === 'region') {
    return {
      kind: 'local-region',
      token: String(mention.displayToken || ''),
      sheetId: String(sheetId || '').trim(),
      sheetName: engine.findSheetNameById(sheetId),
      startCellId: String(mention.startCellId || '').toUpperCase(),
      endCellId: String(mention.endCellId || '').toUpperCase(),
    };
  }

  if (mention.kind === 'sheet-cell') {
    return {
      kind: 'sheet-cell',
      token: String(mention.displayToken || ''),
      sheetName: String(mention.sheetName || '').trim(),
      sheetId: String(engine.findSheetIdByName(mention.sheetName) || '').trim(),
      cellId: String(mention.cellId || '').toUpperCase(),
    };
  }

  if (mention.kind !== 'plain') return null;
  if (engine.isExistingCellId(mention.token)) {
    return {
      kind: 'local-cell',
      token: String(mention.displayToken || ''),
      sheetId: String(sheetId || '').trim(),
      sheetName: engine.findSheetNameById(sheetId),
      cellId: String(mention.token || '').toUpperCase(),
    };
  }

  var named = engine.storageService.resolveNamedCell(mention.token);
  if (named && named.sheetId) {
    if (named.startCellId && named.endCellId) {
      return {
        kind: 'named-region',
        token: String(mention.displayToken || ''),
        name: String(mention.token || '').trim(),
        sheetId: String(named.sheetId || '').trim(),
        sheetName: engine.findSheetNameById(named.sheetId),
        startCellId: String(named.startCellId || '').toUpperCase(),
        endCellId: String(named.endCellId || '').toUpperCase(),
      };
    }
    if (named.cellId) {
      return {
        kind: 'named-cell',
        token: String(mention.displayToken || ''),
        name: String(mention.token || '').trim(),
        sheetId: String(named.sheetId || '').trim(),
        sheetName: engine.findSheetNameById(named.sheetId),
        cellId: String(named.cellId || '').toUpperCase(),
      };
    }
  }

  var reportId = engine.findReportTabId(sheetId, mention.token);
  if (reportId) {
    return {
      kind: 'report',
      token: String(mention.displayToken || ''),
      reportName: String(mention.token || '').trim(),
      reportTabId: String(reportId || '').trim(),
    };
  }

  return null;
}

export const virtualFormulaMethods = {
  findSheetNameById(sheetId) {
    var target = String(sheetId || '').trim();
    if (!target) return '';
    var tabs = this.getTabs ? this.getTabs() : [];
    for (var i = 0; i < tabs.length; i += 1) {
      if (String(tabs[i] && tabs[i].id ? tabs[i].id : '').trim() === target) {
        return String(tabs[i] && tabs[i].name ? tabs[i].name : '').trim();
      }
    }
    return '';
  },

  buildPortableVirtualFormulaDefinitionRef(sheetId, cellId) {
    var normalizedSheetId = String(sheetId || '').trim();
    var normalizedCellId = String(cellId || '').trim().toUpperCase();
    return {
      kind: 'local-cell',
      sheetId: normalizedSheetId,
      sheetName: this.findSheetNameById(normalizedSheetId),
      cellId: normalizedCellId,
      token:
        normalizedSheetId && normalizedCellId
          ? '@' + normalizedCellId
          : '',
    };
  },

  buildPortableVirtualFormulaInputRefs(sheetId, inputSpec) {
    var spec = String(inputSpec == null ? '' : inputSpec).trim();
    if (!spec) return [];
    var mentions = this.collectExplicitMentionTokens(spec);
    if (!mentions.length) return [];
    var results = [];

    for (var i = 0; i < mentions.length; i += 1) {
      pushPortableRef(
        results,
        buildPortableVirtualFormulaRefFromMention(this, sheetId, mentions[i]),
      );
    }

    return results;
  },

  buildPortableVirtualFormulaOutputRef(sheetId, outputSpec) {
    var refs = this.buildPortableVirtualFormulaOutputRefs(sheetId, outputSpec);
    return refs.length ? refs[0] : null;
  },

  buildPortableVirtualFormulaOutputRefs(sheetId, outputSpec) {
    var spec = String(outputSpec == null ? '' : outputSpec).trim();
    if (!spec) return [];
    var mentions = this.collectExplicitMentionTokens(spec);
    if (!mentions.length) return [];
    var results = [];
    for (var i = 0; i < mentions.length; i += 1) {
      pushPortableRef(
        results,
        buildPortableVirtualFormulaRefFromMention(this, sheetId, mentions[i]),
      );
    }
    return results;
  },

  getFormulaCellOverride(options, sheetId, cellId) {
    var opts = options && typeof options === 'object' ? options : null;
    var overrides =
      opts && opts.virtualFormulaOverrides && typeof opts.virtualFormulaOverrides === 'object'
        ? opts.virtualFormulaOverrides
        : null;
    if (!overrides) return { exists: false, value: '' };
    var sheetMap = overrides[String(sheetId || '')];
    if (!sheetMap || typeof sheetMap !== 'object') {
      return { exists: false, value: '' };
    }
    var targetCellId = String(cellId || '').toUpperCase();
    if (!Object.prototype.hasOwnProperty.call(sheetMap, targetCellId)) {
      return { exists: false, value: '' };
    }
    return {
      exists: true,
      value: sheetMap[targetCellId],
    };
  },

  getCellSourceValue(sheetId, cellId, options) {
    var override = this.getFormulaCellOverride(options, sheetId, cellId);
    if (override.exists) return override.value;
    return this.storageService.getCellValue(sheetId, cellId);
  },

  parseNewFormulaDefinitionSource(sheetId, cellId, rawValue) {
    var raw = String(rawValue == null ? '' : rawValue).trim();
    if (!/^=NEWFORMULA\s*\(/i.test(raw)) return null;
    var body = raw.replace(/^=\s*/u, '');
    var openParen = body.indexOf('(');
    var closeParen = body.lastIndexOf(')');
    if (openParen === -1 || closeParen <= openParen) return null;
    var args = this.splitFormulaArgumentList(body.slice(openParen + 1, closeParen));
    if (args.length < 3 || args.length > 4) return null;

    var nameArg = this.normalizeNewFormulaLiteral(args[0]);
    var inputsArg = this.normalizeNewFormulaLiteral(args[1]);
    var outputArg = this.normalizeNewFormulaLiteral(args[2]);
    var descriptionArg = this.normalizeNewFormulaLiteral(args[3] || '');
    var name = normalizeVirtualFormulaName(nameArg);
    if (!name) return null;

    var inputTargets = this.resolveVirtualFormulaInputTargets(sheetId, inputsArg);
    var outputTargets = this.resolveVirtualFormulaOutputTargets(sheetId, outputArg);
    var outputTarget = outputTargets.length ? outputTargets[0] : null;
    if (!inputTargets.length || !outputTarget) return null;

    return {
      name: name,
      description: String(descriptionArg || '').trim(),
      sheetId: String(sheetId || ''),
      cellId: String(cellId || '').toUpperCase(),
      inputSpec: String(inputsArg || '').trim(),
      outputSpec: String(outputArg || '').trim(),
      portableDefinitionRef: this.buildPortableVirtualFormulaDefinitionRef(
        sheetId,
        cellId,
      ),
      portableInputRefs: this.buildPortableVirtualFormulaInputRefs(
        sheetId,
        inputsArg,
      ),
      portableOutputRefs: this.buildPortableVirtualFormulaOutputRefs(
        sheetId,
        outputArg,
      ),
      portableOutputRef: this.buildPortableVirtualFormulaOutputRef(
        sheetId,
        outputArg,
      ),
      inputs: inputTargets,
      outputs: outputTargets,
      output: outputTarget,
    };
  },

  resolveVirtualFormulaInputTargets(sheetId, inputSpec) {
    var spec = String(inputSpec == null ? '' : inputSpec).trim();
    if (!spec) return [];
    var mentions = this.collectExplicitMentionTokens(spec);
    if (!mentions.length) return [];
    var results = [];

    for (var i = 0; i < mentions.length; i += 1) {
      var mention = mentions[i];
      if (!mention) continue;
      if (mention.kind === 'sheet-region') {
        var rangeSheetId = this.findSheetIdByName(mention.sheetName);
        if (!rangeSheetId) continue;
        var sheetRegionIds = this.enumerateRegionCellIds(
          mention.startCellId,
          mention.endCellId,
        );
        for (var s = 0; s < sheetRegionIds.length; s += 1) {
          pushResolvedInput(results, rangeSheetId, sheetRegionIds[s]);
        }
        continue;
      }
      if (mention.kind === 'region') {
        var regionIds = this.enumerateRegionCellIds(
          mention.startCellId,
          mention.endCellId,
        );
        for (var r = 0; r < regionIds.length; r += 1) {
          pushResolvedInput(results, sheetId, regionIds[r]);
        }
        continue;
      }
      if (mention.kind === 'sheet-cell') {
        var refSheetId = this.findSheetIdByName(mention.sheetName);
        if (!refSheetId) continue;
        pushResolvedInput(results, refSheetId, mention.cellId);
        continue;
      }
      if (mention.kind !== 'plain') continue;
      if (this.isExistingCellId(mention.token)) {
        pushResolvedInput(results, sheetId, mention.token);
        continue;
      }
      var named = this.storageService.resolveNamedCell(mention.token);
      if (!named || !named.sheetId) continue;
      if (named.startCellId && named.endCellId) {
        var namedRangeIds = this.enumerateRegionCellIds(
          String(named.startCellId).toUpperCase(),
          String(named.endCellId).toUpperCase(),
        );
        for (var n = 0; n < namedRangeIds.length; n += 1) {
          pushResolvedInput(results, named.sheetId, namedRangeIds[n]);
        }
        continue;
      }
      if (named.cellId) {
        pushResolvedInput(results, named.sheetId, named.cellId);
      }
    }

    return results;
  },

  resolveVirtualFormulaOutputTarget(sheetId, outputSpec) {
    var outputs = this.resolveVirtualFormulaOutputTargets(sheetId, outputSpec);
    return outputs.length ? outputs[0] : null;
  },

  resolveVirtualFormulaOutputTargets(sheetId, outputSpec) {
    var spec = String(outputSpec == null ? '' : outputSpec).trim();
    if (!spec) return [];
    var mentions = this.collectExplicitMentionTokens(spec);
    if (!mentions.length) return [];
    var results = [];
    for (var i = 0; i < mentions.length; i += 1) {
      var next = resolveVirtualFormulaTargetFromMention(this, sheetId, mentions[i]);
      if (next) results.push(next);
    }
    return results;
  },

  getRuntimeFormulaDefinitions() {
    var entries =
      this.storageService && typeof this.storageService.listAllCellIds === 'function'
        ? this.storageService.listAllCellIds()
        : [];
    var byName = {};
    for (var i = 0; i < entries.length; i += 1) {
      var entry = entries[i];
      if (!entry || !entry.sheetId || !entry.cellId) continue;
      var raw = this.storageService.getCellValue(entry.sheetId, entry.cellId);
      var definition = this.parseNewFormulaDefinitionSource(
        entry.sheetId,
        entry.cellId,
        raw,
      );
      if (!definition || !definition.name) continue;
      byName[definition.name] = definition;
    }
    return byName;
  },

  getInstalledFormulaDefinitions() {
    var definitions =
      this && this.installedVirtualFormulaDefinitions && typeof this.installedVirtualFormulaDefinitions === 'object'
        ? this.installedVirtualFormulaDefinitions
        : {};
    var byName = {};
    Object.keys(definitions).forEach(function (name) {
      var item = definitions[name];
      if (!item) return;
      var key = String(name || '').trim().toUpperCase();
      if (!key) return;
      byName[key] = item;
    });
    return byName;
  },

  getAvailableVirtualFormulaDefinitions() {
    return {
      ...this.getInstalledFormulaDefinitions(),
      ...this.getRuntimeFormulaDefinitions(),
    };
  },

  isRuntimeFormulaDefinitionOutputEmpty(definition, options) {
    var outputs = getVirtualFormulaOutputs(definition);
    if (!outputs.length) return true;
    for (var i = 0; i < outputs.length; i += 1) {
      var output = outputs[i];
      if (!output || output.kind !== 'cell') return false;
      var sheetId = String(output.sheetId || '').trim();
      var cellId = String(output.cellId || '').trim().toUpperCase();
      if (!sheetId || !cellId) continue;
      var value = String(this.getCellSourceValue(sheetId, cellId, options) || '').trim();
      if (value) return false;
      if (
        this.storageService &&
        typeof this.storageService.getCellComputedValue === 'function' &&
        String(this.storageService.getCellComputedValue(sheetId, cellId) || '').trim()
      ) {
        return false;
      }
    }
    return true;
  },

  buildRuntimeFormulaContext(sheetId, cellId, stack, options, baseContext) {
    var definitions = this.getAvailableVirtualFormulaDefinitions();
    var context = {};
    var self = this;
    var existingContext =
      baseContext && typeof baseContext === 'object' ? baseContext : {};
    Object.keys(definitions).forEach(function (name) {
      var definition = definitions[name];
      var normalizedName = String(name || '').trim();
      var lowerName = normalizedName.toLowerCase();
      if (
        definition &&
        definition.kind !== 'installed' &&
        self.isRuntimeFormulaDefinitionOutputEmpty(definition, options) &&
        (typeof existingContext[normalizedName] === 'function' ||
          typeof existingContext[lowerName] === 'function')
      ) {
        return;
      }
      var handler = function () {
        return self.evaluateRuntimeFormulaInvocation(
          definition,
          Array.prototype.slice.call(arguments),
          sheetId,
          cellId,
          stack,
          options,
        );
      };
      context[normalizedName] = handler;
      context[lowerName] = handler;
    });
    return context;
  },

  buildVirtualFormulaOverrides(definition, args) {
    var overrides = {};
    var inputs = Array.isArray(definition && definition.inputs)
      ? definition.inputs
      : [];
    for (var i = 0; i < inputs.length; i += 1) {
      var target = inputs[i];
      if (!target || !target.sheetId || !target.cellId) continue;
      var sheetId = String(target.sheetId || '');
      var cellId = String(target.cellId || '').toUpperCase();
      if (!overrides[sheetId]) overrides[sheetId] = {};
      overrides[sheetId][cellId] = i < args.length ? args[i] : '';
    }
    return overrides;
  },

  parseRuntimeFormulaInvocationSource(rawValue) {
    var raw = String(rawValue == null ? '' : rawValue).trim();
    if (!raw || raw.charAt(0) !== '=' || /^=NEWFORMULA\s*\(/i.test(raw)) {
      return null;
    }
    var body = raw.replace(/^=\s*/u, '');
    var openParen = body.indexOf('(');
    var closeParen = body.lastIndexOf(')');
    if (openParen === -1 || closeParen <= openParen) return null;

    var invokedName = normalizeVirtualFormulaName(body.slice(0, openParen));
    if (!invokedName) return null;
    var definitions = this.getAvailableVirtualFormulaDefinitions();
    var definition =
      definitions && Object.prototype.hasOwnProperty.call(definitions, invokedName)
        ? definitions[invokedName]
        : null;
    if (!definition) return null;

    return {
      definition: definition,
      args: this.splitFormulaArgumentList(body.slice(openParen + 1, closeParen)),
    };
  },

  evaluateRuntimeFormulaInvocationArgs(
    invocation,
    callerSheetId,
    callerCellId,
    stack,
    options,
  ) {
    if (!invocation || !Array.isArray(invocation.args)) return [];
    var args = [];
    for (var i = 0; i < invocation.args.length; i += 1) {
      var expression = String(invocation.args[i] == null ? '' : invocation.args[i]).trim();
      if (!expression) {
        args.push('');
        continue;
      }
      try {
        var context = this.createContext(
          callerSheetId,
          callerCellId,
          stack || {},
          options,
          {
            emptyMentionAsZero: this.shouldTreatEmptyMentionsAsZero(expression),
          },
        );
        var processed = this.preprocessFormula(expression, callerCellId);
        var fn = Function(
          'context',
          'with (context) { return (' + processed + '); }',
        );
        args.push(fn(context));
      } catch (error) {
        args.push(this.normalizeNewFormulaLiteral(expression));
      }
    }
    return args;
  },

  findVirtualFormulaRegionSpillSource(definition) {
    if (!definition || !definition.output || definition.output.kind !== 'region') {
      return '';
    }
    var output = definition.output;
    var cellIds = this.enumerateRegionCellIds(output.startCellId, output.endCellId);
    if (!cellIds.length) return '';
    var sourceCellId = '';
    for (var i = 0; i < cellIds.length; i += 1) {
      var generatedBy = String(
        this.storageService.getGeneratedCellSource(output.sheetId, cellIds[i]) || '',
      ).toUpperCase();
      if (!generatedBy) return '';
      if (!sourceCellId) {
        sourceCellId = generatedBy;
        continue;
      }
      if (generatedBy !== sourceCellId) return '';
    }
    return sourceCellId;
  },

  evaluateVirtualFormulaSpillSource(definition, sourceCellId, options) {
    var storage =
      this.storageService && this.storageService.storage
        ? this.storageService.storage
        : null;
    if (
      !storage ||
      typeof storage.snapshot !== 'function' ||
      typeof storage.constructor !== 'function' ||
      typeof this.storageService.constructor !== 'function' ||
      typeof this.constructor !== 'function'
    ) {
      return null;
    }

    var scratchStorage = new storage.constructor(storage.snapshot());
    var scratchService = new this.storageService.constructor(scratchStorage);
    var scratchEngine = new this.constructor(
      scratchService,
      this.aiService,
      () => scratchService.readTabs(),
      Array.isArray(this.cellIds) ? this.cellIds.slice() : [],
    );
    var scratchOptions = cloneOptions(options);
    if (
      scratchService &&
      typeof scratchService.clearGeneratedCellsBySource === 'function'
    ) {
      scratchService.clearGeneratedCellsBySource(
        definition.output.sheetId,
        sourceCellId,
      );
    }

    scratchEngine.evaluateCell(
      definition.output.sheetId,
      sourceCellId,
      {},
      scratchOptions,
    );

    return {
      engine: scratchEngine,
      storageService: scratchService,
    };
  },

  evaluateVirtualFormulaGeneratedRegionSource(
    definition,
    sourceCellId,
    callerSheetId,
    callerCellId,
    stack,
    options,
  ) {
    var sourceRaw = String(
      this.getCellSourceValue(definition.output.sheetId, sourceCellId, options) || '',
    );
    var sourceMeta =
      this.storageService &&
      typeof this.storageService.getCellMeta === 'function'
        ? this.storageService.getCellMeta(definition.output.sheetId, sourceCellId)
        : null;
    var aiResultMode = getAIResultMode(sourceRaw, sourceMeta);

    if (aiResultMode === 'table') {
      var tableSpec = this.parseTablePromptSpec(sourceRaw);
      if (!tableSpec || !tableSpec.prompt) {
        return { mode: 'sync', matrix: [] };
      }
      var cachedScratch = this.evaluateVirtualFormulaSpillSource(
        definition,
        sourceCellId,
        options,
      );
      if (cachedScratch && cachedScratch.engine) {
        var cachedMatrix = cachedScratch.engine.readTableShortcutMatrix(
          definition.output.sheetId,
          sourceCellId,
          {},
          options,
        );
        if (Array.isArray(cachedMatrix) && cachedMatrix.length) {
          return { mode: 'sync', matrix: cachedMatrix, sourceCellId: sourceCellId };
        }
      }
      this.tableAI(
        callerSheetId,
        callerCellId,
        tableSpec.prompt,
        tableSpec.cols,
        tableSpec.rows,
        false,
        stack,
        options,
      );
      return { mode: 'async', matrix: [], sourceCellId: sourceCellId };
    }

    if (aiResultMode === 'list') {
      var listPrompt = this.parseListShortcutPrompt(sourceRaw);
      if (!listPrompt) {
        return { mode: 'sync', matrix: [], sourceCellId: sourceCellId };
      }
      this.listAI(
        callerSheetId,
        callerCellId,
        listPrompt,
        null,
        false,
        stack,
        options,
        0,
      );
      return { mode: 'async', matrix: [], sourceCellId: sourceCellId };
    }

    var scratch = this.evaluateVirtualFormulaSpillSource(
      definition,
      sourceCellId,
      options,
    );
    if (scratch && scratch.storageService) {
      return {
        mode: 'sync',
        sourceCellId: sourceCellId,
        matrix: this.readVirtualFormulaRegionMatrix(
          scratch.storageService,
          definition.output.sheetId,
          definition.output.startCellId,
          definition.output.endCellId,
        ),
      };
    }

    return { mode: 'sync', matrix: [], sourceCellId: sourceCellId };
  },

  readVirtualFormulaRegionMatrix(storageService, sheetId, startCellId, endCellId) {
    var start = this.parseCellId(startCellId);
    var end = this.parseCellId(endCellId);
    if (!start || !end) return [];

    var rowStart = Math.min(start.row, end.row);
    var rowEnd = Math.max(start.row, end.row);
    var colStart = Math.min(start.col, end.col);
    var colEnd = Math.max(start.col, end.col);
    var matrix = [];

    for (var row = rowStart; row <= rowEnd; row += 1) {
      var rowValues = [];
      for (var col = colStart; col <= colEnd; col += 1) {
        var targetCellId = this.columnIndexToLabel(col) + row;
        rowValues.push(
          storageService.getCellValue(sheetId, targetCellId),
        );
      }
      matrix.push(rowValues);
    }

    return matrix;
  },

  evaluateVirtualFormulaOutputRegion(
    definition,
    callerSheetId,
    callerCellId,
    stack,
    options,
  ) {
    if (!definition || !definition.output || definition.output.kind !== 'region') {
      return { mode: 'sync', matrix: [] };
    }
    var output = definition.output;
    var cellIds = this.enumerateRegionCellIds(output.startCellId, output.endCellId);
    for (var i = 0; i < cellIds.length; i += 1) {
      this.recordDependencyCell(options, output.sheetId, cellIds[i]);
    }
    var spillSourceCellId = this.findVirtualFormulaRegionSpillSource(definition);
    if (spillSourceCellId) {
      this.recordDependencyCell(options, output.sheetId, spillSourceCellId);
      var generatedResult = this.evaluateVirtualFormulaGeneratedRegionSource(
        definition,
        spillSourceCellId,
        callerSheetId,
        callerCellId,
        stack,
        options,
      );
      if (generatedResult && !generatedResult.sourceCellId) {
        generatedResult.sourceCellId = spillSourceCellId;
      }
      return generatedResult;
    }
    return {
      mode: 'sync',
      sourceCellId: '',
      matrix: this.readVirtualFormulaRegionMatrix(
        {
          getCellValue: (sheetId, cellId) =>
            this.evaluateCell(sheetId, cellId, stack, options),
        },
        output.sheetId,
        output.startCellId,
        output.endCellId,
        options,
      ),
    };
  },

  evaluateRuntimeFormulaInvocation(
    definition,
    args,
    callerSheetId,
    callerCellId,
    stack,
    options,
  ) {
    if (definition.kind === 'installed') {
      var installedDefinition =
        definition.definition && typeof definition.definition === 'object'
          ? definition.definition
          : {};
      var installedRuntimeMeta = this.getRuntimeMeta(options);
      if (installedRuntimeMeta) {
        installedRuntimeMeta.displayValue = runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_FORMULA_RESULT);
        installedRuntimeMeta.virtualFormulaInvocation = {
          pending: true,
          definitionId: String(definition.definitionId || '').trim(),
          installationId: String(definition.installationId || '').trim(),
          definitionName: String(installedDefinition.name || definition.name || '').trim(),
          definition: installedDefinition,
          outputKind: normalizeVirtualFormulaOutputKind(installedDefinition),
          args: Array.isArray(args) ? args.slice() : [],
          invocationFormula: String(
            this.storageService.getCellValue(callerSheetId, callerCellId) || '',
          ),
          statusText: runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_FORMULA_RESULT),
          waitingOn: ['virtual-formula.run'],
        };
      }
      return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
    }
    var outputs = getVirtualFormulaOutputs(definition);
    var primaryOutput = outputs.length ? outputs[0] : null;
    if (!definition || !primaryOutput) return '';
    if (definition.sheetId && definition.cellId) {
      this.recordDependencyCell(options, definition.sheetId, definition.cellId);
    }

    var nextOptions = cloneOptions(options);
    nextOptions.virtualFormulaOverrides = this.buildVirtualFormulaOverrides(
      definition,
      Array.isArray(args) ? args : [],
    );
    nextOptions.virtualFormulaQueueMeta = {
      definitionName: String(definition && definition.name || '').trim(),
      definitionSheetId: String(definition && definition.sheetId || '').trim(),
      definitionCellId: String(definition && definition.cellId || '').trim().toUpperCase(),
      outputKind: primaryOutput ? String(primaryOutput.kind || '') : '',
      args: Array.isArray(args) ? args.slice() : [],
      statusText: runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE),
    };
    nextOptions.dependencyCollector = createVirtualFormulaDependencyCollector();
    var instanceStack = {};

    if (primaryOutput.kind === 'cell') {
      var primaryValue = '';
      for (var cellIndex = 0; cellIndex < outputs.length; cellIndex += 1) {
        var cellOutput = outputs[cellIndex];
        if (!cellOutput || cellOutput.kind !== 'cell') continue;
        this.recordDependencyCell(
          nextOptions,
          cellOutput.sheetId,
          cellOutput.cellId,
        );
        var nextValue = this.evaluateCell(
          cellOutput.sheetId,
          cellOutput.cellId,
          instanceStack,
          nextOptions,
        );
        if (cellIndex === 0) primaryValue = nextValue;
      }
      var cellRuntimeMeta = this.getRuntimeMeta(options);
      if (
        shouldPromoteRuntimeFormulaCellOutputToRun(
          this,
          primaryOutput,
          primaryValue,
          cellRuntimeMeta,
        )
      ) {
        promoteRuntimeFormulaCellOutputToRun(
          this,
          definition,
          outputs,
          primaryOutput,
          args,
          callerSheetId,
          callerCellId,
          cellRuntimeMeta,
        );
      }
      return primaryValue;
    }

    if (primaryOutput.kind === 'region') {
      var outputResult = this.evaluateVirtualFormulaOutputRegion(
        {
          ...definition,
          output: primaryOutput,
        },
        callerSheetId,
        callerCellId,
        instanceStack,
        nextOptions,
      );
      var outputMatrix =
        outputResult && Array.isArray(outputResult.matrix) ? outputResult.matrix : [];
      var runtimeMeta = this.getRuntimeMeta(options);
      if (runtimeMeta && outputMatrix.length) {
        runtimeMeta.spillMatrix = outputMatrix;
      }
      if (outputResult && outputResult.mode === 'async') {
        if (runtimeMeta) {
          runtimeMeta.spillMatrix = [];
          runtimeMeta.displayValue = runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE);
          runtimeMeta.virtualFormulaInvocation = {
            pending: true,
            definitionName: String(definition.name || '').trim(),
            definition: {
              name: String(definition.name || '').trim(),
              description: String(definition.description || '').trim(),
              sheetId: String(definition.sheetId || '').trim(),
              cellId: String(definition.cellId || '').trim().toUpperCase(),
              inputs: Array.isArray(definition.inputs) ? definition.inputs.slice() : [],
              outputs: outputs.map(function (entry) {
                return entry && typeof entry === 'object' ? { ...entry } : entry;
              }),
              output:
                primaryOutput && typeof primaryOutput === 'object'
                  ? { ...primaryOutput }
                  : null,
            },
            outputKind: 'region',
            outputSourceCellId: String(outputResult.sourceCellId || '').trim().toUpperCase(),
            args: Array.isArray(args) ? args.slice() : [],
            invocationFormula: String(
              this.storageService.getCellValue(callerSheetId, callerCellId) || '',
            ),
            statusText: runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE),
            waitingOn: ['ai.request_chat'],
          };
        }
        return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
      }
      return '';
    }

    if (primaryOutput.kind === 'report') {
      return this.getReportContentValue(
        primaryOutput.reportTabId,
        instanceStack,
        nextOptions,
        false,
      );
    }

    return '';
  },
};
import { getAIResultMode } from '../../lib/ai-formula.js';
