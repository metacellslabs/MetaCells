function normalizeVirtualFormulaName(value) {
  return String(value == null ? '' : value)
    .trim()
    .replace(/\s+/g, '_')
    .toUpperCase();
}

function cloneOptions(options) {
  return options && typeof options === 'object' ? { ...options } : {};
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
      var mention = mentions[i];
      if (!mention) continue;

      if (mention.kind === 'sheet-region') {
        pushPortableRef(results, {
          kind: 'sheet-region',
          token: String(mention.displayToken || ''),
          sheetName: String(mention.sheetName || '').trim(),
          sheetId: String(this.findSheetIdByName(mention.sheetName) || '').trim(),
          startCellId: String(mention.startCellId || '').toUpperCase(),
          endCellId: String(mention.endCellId || '').toUpperCase(),
        });
        continue;
      }

      if (mention.kind === 'region') {
        pushPortableRef(results, {
          kind: 'local-region',
          token: String(mention.displayToken || ''),
          sheetId: String(sheetId || '').trim(),
          sheetName: this.findSheetNameById(sheetId),
          startCellId: String(mention.startCellId || '').toUpperCase(),
          endCellId: String(mention.endCellId || '').toUpperCase(),
        });
        continue;
      }

      if (mention.kind === 'sheet-cell') {
        pushPortableRef(results, {
          kind: 'sheet-cell',
          token: String(mention.displayToken || ''),
          sheetName: String(mention.sheetName || '').trim(),
          sheetId: String(this.findSheetIdByName(mention.sheetName) || '').trim(),
          cellId: String(mention.cellId || '').toUpperCase(),
        });
        continue;
      }

      if (mention.kind !== 'plain') continue;
      if (this.isExistingCellId(mention.token)) {
        pushPortableRef(results, {
          kind: 'local-cell',
          token: String(mention.displayToken || ''),
          sheetId: String(sheetId || '').trim(),
          sheetName: this.findSheetNameById(sheetId),
          cellId: String(mention.token || '').toUpperCase(),
        });
        continue;
      }

      var named = this.storageService.resolveNamedCell(mention.token);
      if (!named || !named.sheetId) continue;
      if (named.startCellId && named.endCellId) {
        pushPortableRef(results, {
          kind: 'named-region',
          token: String(mention.displayToken || ''),
          name: String(mention.token || '').trim(),
          sheetId: String(named.sheetId || '').trim(),
          sheetName: this.findSheetNameById(named.sheetId),
          startCellId: String(named.startCellId || '').toUpperCase(),
          endCellId: String(named.endCellId || '').toUpperCase(),
        });
        continue;
      }
      if (named.cellId) {
        pushPortableRef(results, {
          kind: 'named-cell',
          token: String(mention.displayToken || ''),
          name: String(mention.token || '').trim(),
          sheetId: String(named.sheetId || '').trim(),
          sheetName: this.findSheetNameById(named.sheetId),
          cellId: String(named.cellId || '').toUpperCase(),
        });
      }
    }

    return results;
  },

  buildPortableVirtualFormulaOutputRef(sheetId, outputSpec) {
    var spec = String(outputSpec == null ? '' : outputSpec).trim();
    if (!spec) return null;
    var mentions = this.collectExplicitMentionTokens(spec);
    if (!mentions.length) return null;
    var mention = mentions[0];
    if (!mention) return null;

    if (mention.kind === 'sheet-region') {
      return {
        kind: 'sheet-region',
        token: String(mention.displayToken || ''),
        sheetName: String(mention.sheetName || '').trim(),
        sheetId: String(this.findSheetIdByName(mention.sheetName) || '').trim(),
        startCellId: String(mention.startCellId || '').toUpperCase(),
        endCellId: String(mention.endCellId || '').toUpperCase(),
      };
    }

    if (mention.kind === 'region') {
      return {
        kind: 'local-region',
        token: String(mention.displayToken || ''),
        sheetId: String(sheetId || '').trim(),
        sheetName: this.findSheetNameById(sheetId),
        startCellId: String(mention.startCellId || '').toUpperCase(),
        endCellId: String(mention.endCellId || '').toUpperCase(),
      };
    }

    if (mention.kind === 'sheet-cell') {
      return {
        kind: 'sheet-cell',
        token: String(mention.displayToken || ''),
        sheetName: String(mention.sheetName || '').trim(),
        sheetId: String(this.findSheetIdByName(mention.sheetName) || '').trim(),
        cellId: String(mention.cellId || '').toUpperCase(),
      };
    }

    if (mention.kind === 'plain') {
      if (this.isExistingCellId(mention.token)) {
        return {
          kind: 'local-cell',
          token: String(mention.displayToken || ''),
          sheetId: String(sheetId || '').trim(),
          sheetName: this.findSheetNameById(sheetId),
          cellId: String(mention.token || '').toUpperCase(),
        };
      }

      var named = this.storageService.resolveNamedCell(mention.token);
      if (named && named.sheetId) {
        if (named.startCellId && named.endCellId) {
          return {
            kind: 'named-region',
            token: String(mention.displayToken || ''),
            name: String(mention.token || '').trim(),
            sheetId: String(named.sheetId || '').trim(),
            sheetName: this.findSheetNameById(named.sheetId),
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
            sheetName: this.findSheetNameById(named.sheetId),
            cellId: String(named.cellId || '').toUpperCase(),
          };
        }
      }

      var reportId = this.findReportTabId(sheetId, mention.token);
      if (reportId) {
        return {
          kind: 'report',
          token: String(mention.displayToken || ''),
          reportName: String(mention.token || '').trim(),
          reportTabId: String(reportId || '').trim(),
        };
      }
    }

    return null;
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
    if (args.length < 3) return null;

    var nameArg = this.normalizeNewFormulaLiteral(args[0]);
    var inputsArg = this.normalizeNewFormulaLiteral(args[1]);
    var outputArg = this.normalizeNewFormulaLiteral(args[2]);
    var descriptionArg = this.normalizeNewFormulaLiteral(args[3] || '');
    var name = normalizeVirtualFormulaName(nameArg);
    if (!name) return null;

    var inputTargets = this.resolveVirtualFormulaInputTargets(sheetId, inputsArg);
    var outputTarget = this.resolveVirtualFormulaOutputTarget(sheetId, outputArg);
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
      portableOutputRef: this.buildPortableVirtualFormulaOutputRef(
        sheetId,
        outputArg,
      ),
      inputs: inputTargets,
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
    var spec = String(outputSpec == null ? '' : outputSpec).trim();
    if (!spec) return null;
    var mentions = this.collectExplicitMentionTokens(spec);
    if (!mentions.length) return null;
    var mention = mentions[0];
    if (!mention) return null;

    if (mention.kind === 'sheet-region') {
      var regionSheetId = this.findSheetIdByName(mention.sheetName);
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
      var refSheetId = this.findSheetIdByName(mention.sheetName);
      if (!refSheetId) return null;
      return {
        kind: 'cell',
        sheetId: refSheetId,
        cellId: String(mention.cellId || '').toUpperCase(),
      };
    }

    if (mention.kind === 'plain') {
      if (this.isExistingCellId(mention.token)) {
        return {
          kind: 'cell',
          sheetId: String(sheetId || ''),
          cellId: String(mention.token || '').toUpperCase(),
        };
      }

      var named = this.storageService.resolveNamedCell(mention.token);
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

      var reportId = this.findReportTabId(sheetId, mention.token);
      if (reportId) {
        return {
          kind: 'report',
          reportTabId: String(reportId || ''),
        };
      }
    }

    return null;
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

  buildRuntimeFormulaContext(sheetId, cellId, stack, options) {
    var definitions = this.getAvailableVirtualFormulaDefinitions();
    var context = {};
    var self = this;
    Object.keys(definitions).forEach(function (name) {
      var definition = definitions[name];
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
      context[name] = handler;
      context[name.toLowerCase()] = handler;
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
        installedRuntimeMeta.displayValue = 'Waiting for formula result';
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
          statusText: 'Waiting for formula result',
          waitingOn: ['virtual-formula.run'],
        };
      }
      return '...';
    }
    if (!definition || !definition.output) return '';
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
      outputKind: definition && definition.output ? String(definition.output.kind || '') : '',
      args: Array.isArray(args) ? args.slice() : [],
      statusText: 'Waiting for AI response',
    };

    if (definition.output.kind === 'cell') {
      this.recordDependencyCell(
        options,
        definition.output.sheetId,
        definition.output.cellId,
      );
      return this.evaluateCell(
        definition.output.sheetId,
        definition.output.cellId,
        stack,
        nextOptions,
      );
    }

    if (definition.output.kind === 'region') {
      var outputResult = this.evaluateVirtualFormulaOutputRegion(
        definition,
        callerSheetId,
        callerCellId,
        stack,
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
          runtimeMeta.displayValue = 'Waiting for AI response';
          runtimeMeta.virtualFormulaInvocation = {
            pending: true,
            definitionName: String(definition.name || '').trim(),
            definition: {
              name: String(definition.name || '').trim(),
              description: String(definition.description || '').trim(),
              sheetId: String(definition.sheetId || '').trim(),
              cellId: String(definition.cellId || '').trim().toUpperCase(),
              inputs: Array.isArray(definition.inputs) ? definition.inputs.slice() : [],
              output:
                definition.output && typeof definition.output === 'object'
                  ? { ...definition.output }
                  : null,
            },
            outputKind: 'region',
            outputSourceCellId: String(outputResult.sourceCellId || '').trim().toUpperCase(),
            args: Array.isArray(args) ? args.slice() : [],
            invocationFormula: String(
              this.storageService.getCellValue(callerSheetId, callerCellId) || '',
            ),
            statusText: 'Waiting for AI response',
            waitingOn: ['ai.request_chat'],
          };
        }
        return '...';
      }
      return '';
    }

    if (definition.output.kind === 'report') {
      return this.getReportContentValue(
        definition.output.reportTabId,
        stack,
        nextOptions,
        false,
      );
    }

    return '';
  },
};
import { getAIResultMode } from '../../lib/ai-formula.js';
