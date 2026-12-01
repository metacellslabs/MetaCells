import { getRegisteredFormulas } from '../../../engine/formulas/index.js';
import { rpc } from '../../../../lib/rpc-client.js';
import { getAutocompleteRuntimeCache } from './runtime-cache-facade.js';
import { buildFormulaBarRawValue } from './formula-bar-display-runtime.js';
import {
  buildFormulaAutocompleteUiState,
  publishFormulaAutocompleteUiState,
  syncFormulaAutocompleteUiToAnchor,
} from './formula-autocomplete-facade.js';

var COMMAND_FORMULA_ITEMS = [
  {
    name: 'APPEND',
    signature: 'APPEND(cellRef, text)',
    signatureSuffix: '(cellRef, text)',
    summary: 'Appends text to the end of a regular text cell or AI prompt cell.',
    aliases: [],
  },
];

var REGISTERED_FORMULA_ITEMS = getRegisteredFormulas()
  .map(function (formula) {
    var name = String(formula.name || '').toUpperCase();
    var signature = String(formula.signature || '').trim();
    return {
      name: name,
      signature: signature,
      signatureSuffix:
        signature.indexOf(name) === 0
          ? signature.slice(name.length)
          : signature,
      summary: String(formula.summary || '').trim(),
      aliases: Array.isArray(formula.aliases)
        ? formula.aliases
            .map(function (alias) {
              return String(alias || '').trim().toUpperCase();
            })
            .filter(Boolean)
        : [],
    };
  })
  .sort(function (a, b) {
    return a.name.localeCompare(b.name, undefined, {
      sensitivity: 'base',
    });
  });

function buildFormulaAutocompleteItem(definition) {
  if (!definition || typeof definition !== 'object') return null;
  var name = String(definition.name || '').trim().toUpperCase();
  if (!name) return null;
  var signature = String(definition.signature || '').trim() || name + '(...)';
  return {
    name: name,
    signature: signature,
    signatureSuffix:
      signature.indexOf(name) === 0 ? signature.slice(name.length) : signature,
    summary: String(definition.summary || '').trim(),
    aliases: Array.isArray(definition.aliases)
      ? definition.aliases
          .map(function (alias) {
            return String(alias || '').trim().toUpperCase();
          })
          .filter(Boolean)
      : [],
  };
}

function buildRuntimeFormulaAutocompleteItems(app) {
  var engine =
    app && app.formulaEngine && typeof app.formulaEngine === 'object'
      ? app.formulaEngine
      : null;
  if (!engine || typeof engine.getRuntimeFormulaDefinitions !== 'function') {
    return [];
  }
  var definitions = engine.getRuntimeFormulaDefinitions();
  var names = Object.keys(definitions || {});
  return names
    .map(function (name) {
      var definition = definitions[name];
      if (!definition || !definition.name) return null;
      var inputCount = Array.isArray(definition.inputs) ? definition.inputs.length : 0;
      var signature =
        String(definition.name || '').toUpperCase() +
        '(' +
        Array.from({ length: inputCount }, function (_, index) {
          return 'arg' + (index + 1);
        }).join(', ') +
        ')';
      return buildFormulaAutocompleteItem({
        name: definition.name,
        signature: signature,
        summary:
          String(definition.description || '').trim() ||
          'Runtime formula created with NEWFORMULA.',
        aliases: [],
      });
    })
    .filter(Boolean);
}

function buildInstalledFormulaAutocompleteItems(definitions, installations) {
  var definitionList = Array.isArray(definitions) ? definitions : [];
  var installationList = Array.isArray(installations) ? installations : [];
  var activeDefinitionIds = {};

  installationList.forEach(function (installation) {
    var item = installation && typeof installation === 'object' ? installation : null;
    if (!item || item.active === false) return;
    var definitionId = String(item.definitionId || '').trim();
    if (!definitionId) return;
    activeDefinitionIds[definitionId] = true;
  });

  return definitionList
    .map(function (record) {
      var item = record && typeof record === 'object' ? record : null;
      var definition = item && item.definition && typeof item.definition === 'object'
        ? item.definition
        : null;
      if (!definition) return null;
      var definitionId = String(definition.id || '').trim();
      if (!definitionId || !activeDefinitionIds[definitionId]) return null;
      var name = String(definition.name || '').trim().toUpperCase();
      if (!name) return null;
      var inputs = Array.isArray(definition.inputs) ? definition.inputs : [];
      var signature =
        name +
        '(' +
        inputs
          .map(function (entry, index) {
            var input = entry && typeof entry === 'object' ? entry : null;
            return String(
              (input && (input.name || input.id)) || 'arg' + (index + 1),
            ).trim();
          })
          .filter(Boolean)
          .join(', ') +
        ')';
      return buildFormulaAutocompleteItem({
        name: name,
        signature: signature,
        summary:
          String(definition.description || '').trim() || 'Installed Hub formula.',
        aliases: [],
      });
    })
    .filter(Boolean);
}

export function refreshInstalledFormulaAutocompleteItems(app) {
  if (!app) return Promise.resolve([]);
  var autocompleteCache = getAutocompleteRuntimeCache(app);
  if (autocompleteCache.installedFormulaItemsRequest) {
    return autocompleteCache.installedFormulaItemsRequest;
  }
  autocompleteCache.installedFormulaItemsRequest = Promise.all([
    rpc('virtualFormulas.listDefinitions'),
    rpc('virtualFormulas.listInstallations', 'local-runtime'),
  ])
    .then(function (results) {
      var definitions = Array.isArray(results[0]) ? results[0] : [];
      var installations = Array.isArray(results[1]) ? results[1] : [];
      var items = buildInstalledFormulaAutocompleteItems(definitions, installations);
      var installedByName = {};
      var definitionById = {};
      definitions.forEach(function (record) {
        var definition =
          record && record.definition && typeof record.definition === 'object'
            ? record.definition
            : null;
        var definitionId = String(definition && definition.id ? definition.id : '').trim();
        if (!definitionId) return;
        definitionById[definitionId] = definition;
      });
      installations.forEach(function (installation) {
        var item = installation && typeof installation === 'object' ? installation : null;
        if (!item || item.active === false) return;
        var definitionId = String(item.definitionId || '').trim();
        var definition = definitionById[definitionId];
        var name = String(definition && definition.name ? definition.name : '')
          .trim()
          .toUpperCase();
        if (!name) return;
        installedByName[name] = {
          kind: 'installed',
          name: name,
          definitionId: definitionId,
          installationId: String(item._id || '').trim(),
          definition: definition,
          installation: item,
        };
      });
      autocompleteCache.installedFormulaItems = items;
      autocompleteCache.installedFormulaItemsLoaded = true;
      if (app.formulaEngine && typeof app.formulaEngine === 'object') {
        app.formulaEngine.installedVirtualFormulaDefinitions = installedByName;
      }
      if (app.formulaAutocompleteState) {
        updateFormulaAutocomplete(app, app.formulaInput || app.editorOverlayInput);
      }
      return items;
    })
    .catch(function (error) {
      console.warn('Failed to load installed formula autocomplete items', error);
      autocompleteCache.installedFormulaItems = [];
      autocompleteCache.installedFormulaItemsLoaded = true;
      return [];
    })
    .finally(function () {
      autocompleteCache.installedFormulaItemsRequest = null;
    });
  return autocompleteCache.installedFormulaItemsRequest;
}

function getAvailableFormulaAutocompleteItems(app) {
  var byName = {};
  var items = [];
  var addItem = function (item) {
    if (!item || !item.name) return;
    var key = String(item.name || '').toUpperCase();
    if (byName[key]) return;
    byName[key] = true;
    items.push(item);
  };

  COMMAND_FORMULA_ITEMS.forEach(addItem);
  REGISTERED_FORMULA_ITEMS.forEach(addItem);
  buildRuntimeFormulaAutocompleteItems(app).forEach(addItem);
  (Array.isArray(getAutocompleteRuntimeCache(app).installedFormulaItems)
    ? getAutocompleteRuntimeCache(app).installedFormulaItems
    : []
  ).forEach(addItem);

  items.sort(function (a, b) {
    return a.name.localeCompare(b.name, undefined, {
      sensitivity: 'base',
    });
  });
  return items;
}

function restoreFormulaEditorValue(input, value, start, end) {
  if (!input) return;
  if (String(input.value || '') !== String(value || '')) {
    input.value = String(value || '');
  }
  if (typeof input.setSelectionRange === 'function') {
    input.setSelectionRange(start, end);
  }
}

function consumeFormulaAutocompleteEvent(event) {
  if (!event) return;
  event.preventDefault();
  if (typeof event.stopPropagation === 'function') {
    event.stopPropagation();
  }
  if (typeof event.stopImmediatePropagation === 'function') {
    event.stopImmediatePropagation();
  }
}

function isSameFormulaAutocompleteInput(app, state, input) {
  if (!state || !input) return false;
  if (state.input === input) return true;
  if (
    String(state.inputId || '') &&
    String(state.inputId || '') === String(input.id || '')
  ) {
    return true;
  }
  var activeEditor =
    app && typeof app.getActiveEditorInput === 'function'
      ? app.getActiveEditorInput()
      : null;
  if (activeEditor && activeEditor === input) return true;
  if (app && input === app.formulaInput) return true;
  if (app && input === app.editorOverlayInput) return true;
  if (app && input === app.fullscreenEditor) return true;
  if (app && input === app.activeInput) return true;
  return false;
}

function resolveFormulaAutocompleteInput(app, state, targetInput) {
  if (targetInput) return targetInput;
  var activeEditor =
    app && typeof app.getActiveEditorInput === 'function'
      ? app.getActiveEditorInput()
      : null;
  if (activeEditor && isSameFormulaAutocompleteInput(app, state, activeEditor)) {
    return activeEditor;
  }
  return state && state.input ? state.input : null;
}

function getFormulaAutocompleteApplyRange(app, state, input) {
  var ctx = getFormulaAutocompleteContext(app, input);
  if (ctx) {
    return {
      start: ctx.start,
      end: ctx.end,
    };
  }
  return {
    start: Number(state && state.start) || 0,
    end: Number(state && state.end) || 0,
  };
}

export function setupFormulaAutocomplete(app) {
  document.addEventListener('mousedown', function (e) {
    if (!app.formulaAutocompleteState) return;
    var target = e.target;
    if (!target) return;
    if (
      target.closest &&
      target.closest('.formula-autocomplete')
    ) {
      return;
    }
    if (target === app.formulaInput) return;
    if (target === app.editorOverlayInput) return;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
      hideFormulaAutocompleteSoon(app);
      return;
    }
    hideFormulaAutocomplete(app);
  });
  window.addEventListener('resize', function () {
    hideFormulaAutocomplete(app);
  });
}

export function hideFormulaAutocompleteSoon(app) {
  setTimeout(function () {
    hideFormulaAutocomplete(app);
  }, 120);
}

export function hideFormulaAutocomplete(app) {
  if (
    !app.formulaAutocompleteState &&
    app.formulaAutocompleteUiState &&
    app.formulaAutocompleteUiState.visible !== true
  ) {
    return;
  }
  app.formulaAutocompleteState = null;
  publishFormulaAutocompleteUiState(app, null);
}

export function getFormulaAutocompleteContext(app, input) {
  if (!input || typeof input.selectionStart !== 'number') return null;
  var start = input.selectionStart;
  var end = input.selectionEnd;
  if (start !== end) return null;
  var value = String(input.value == null ? '' : input.value);
  if (!/^\s*=/.test(value)) return null;
  var left = value.slice(0, start);
  if (/(^|[^A-Za-z0-9_])(@@?|\/)([A-Za-z0-9_-]*)$/.test(left)) {
    return null;
  }
  var tokenMatch = /([A-Za-z][A-Za-z0-9_]*)$/.exec(left);
  if (tokenMatch) {
    var query = tokenMatch[1] || '';
    var tokenStart = start - query.length;
    var prefix = left.slice(0, tokenStart);
    if (/(?:^|[=,(+\-*/^&<>:])\s*$/.test(prefix)) {
      return {
        query: query,
        start: tokenStart,
        end: start,
      };
    }
    return null;
  }
  return null;
}

export function getFormulaAutocompleteItems(app, query) {
  var target = String(query == null ? '' : query).trim().toUpperCase();
  var items = getAvailableFormulaAutocompleteItems(app).filter(function (item) {
    if (!target) return true;
    if (item.name.indexOf(target) === 0) return true;
    for (var i = 0; i < item.aliases.length; i += 1) {
      if (item.aliases[i].indexOf(target) === 0) return true;
    }
    var haystack = (
      item.name +
      ' ' +
      item.aliases.join(' ') +
      ' ' +
      item.signature +
      ' ' +
      item.summary
    ).toUpperCase();
    return haystack.indexOf(target) !== -1;
  });

  items.sort(function (a, b) {
    var aPrefix = target && a.name.indexOf(target) === 0 ? 0 : 1;
    var bPrefix = target && b.name.indexOf(target) === 0 ? 0 : 1;
    if (aPrefix !== bPrefix) return aPrefix - bPrefix;
    return a.name.localeCompare(b.name, undefined, {
      sensitivity: 'base',
    });
  });

  return items.slice(0, 10);
}

export function getFormulaAutocompleteItemByName(app, name) {
  var target = String(name == null ? '' : name).trim().toUpperCase();
  if (!target) return null;
  var items = getAvailableFormulaAutocompleteItems(app);
  for (var i = 0; i < items.length; i += 1) {
    var item = items[i];
    if (String(item && item.name ? item.name : '').toUpperCase() === target) {
      return item;
    }
  }
  return null;
}

export function updateFormulaAutocomplete(app, input) {
  if (!input) return hideFormulaAutocomplete(app);
  var mentionState =
    app.mentionAutocompleteState &&
    (app.mentionAutocompleteState.input === input ||
      String(app.mentionAutocompleteState.inputId || '') ===
        String(input.id || ''))
      ? app.mentionAutocompleteState
      : null;
  if (mentionState) return hideFormulaAutocomplete(app);
  var ctx = getFormulaAutocompleteContext(app, input);
  if (!ctx) return hideFormulaAutocomplete(app);
  var autocompleteCache = getAutocompleteRuntimeCache(app);
  if (!autocompleteCache.installedFormulaItemsLoaded) {
    refreshInstalledFormulaAutocompleteItems(app).then(function () {
      var currentInput =
        app.formulaAutocompleteState && app.formulaAutocompleteState.input
          ? app.formulaAutocompleteState.input
          : null;
      var activeInput = currentInput || input;
      if (activeInput) {
        updateFormulaAutocomplete(app, activeInput);
      }
    });
  }
  var items = getFormulaAutocompleteItems(app, ctx.query);
  if (!items.length) return hideFormulaAutocomplete(app);

  var activeIndex = 0;
  if (
    app.formulaAutocompleteState &&
    app.formulaAutocompleteState.input === input
  ) {
    var prevName =
      app.formulaAutocompleteState.items[
        app.formulaAutocompleteState.activeIndex
      ] &&
      app.formulaAutocompleteState.items[
        app.formulaAutocompleteState.activeIndex
      ].name;
    if (prevName) {
      for (var i = 0; i < items.length; i += 1) {
        if (items[i].name === prevName) {
          activeIndex = i;
          break;
        }
      }
    }
  }

  app.formulaAutocompleteState = {
    input: input,
    inputId: String(input.id || ''),
    start: ctx.start,
    end: ctx.end,
    query: ctx.query,
    items: items,
    activeIndex: activeIndex,
  };
  syncFormulaAutocompleteUiToAnchor(app, {
    visible: true,
    anchorElement: input,
    anchorCaret: true,
    sourceKind:
      input === app.formulaInput
        ? 'formula-bar'
        : input === app.editorOverlayInput
          ? 'overlay'
          : input === app.fullscreenEditor
            ? 'fullscreen'
            : 'cell',
    activeIndex: activeIndex,
    items: items,
  });
}

export function renderFormulaAutocompleteList(app) {
  if (!app.formulaAutocompleteState) return;
  var prevUi =
    app.formulaAutocompleteUiState &&
    typeof app.formulaAutocompleteUiState === 'object'
      ? app.formulaAutocompleteUiState
      : null;
  publishFormulaAutocompleteUiState(
    app,
    buildFormulaAutocompleteUiState({
      visible: true,
      anchorRect:
        prevUi && Number.isFinite(prevUi.left) && Number.isFinite(prevUi.top)
          ? {
              left: prevUi.left,
              bottom: prevUi.top - 4,
              width: Number(prevUi.minWidth || 280),
            }
          : null,
      sourceKind:
        app.formulaAutocompleteState.input === app.formulaInput
          ? 'formula-bar'
          : app.formulaAutocompleteState.input === app.editorOverlayInput
            ? 'overlay'
            : app.formulaAutocompleteState.input === app.fullscreenEditor
              ? 'fullscreen'
              : 'cell',
      activeIndex: app.formulaAutocompleteState.activeIndex,
      items: app.formulaAutocompleteState.items,
    }),
  );
}

export function positionFormulaAutocomplete(app, input) {
  syncFormulaAutocompleteUiToAnchor(app, {
    visible: true,
    anchorElement: input,
    anchorCaret: true,
    sourceKind:
      input === app.formulaInput
        ? 'formula-bar'
        : input === app.editorOverlayInput
          ? 'overlay'
          : input === app.fullscreenEditor
            ? 'fullscreen'
            : 'cell',
    activeIndex:
      app.formulaAutocompleteState &&
      Number.isFinite(app.formulaAutocompleteState.activeIndex)
        ? app.formulaAutocompleteState.activeIndex
        : 0,
    items:
      app.formulaAutocompleteState &&
      Array.isArray(app.formulaAutocompleteState.items)
        ? app.formulaAutocompleteState.items
        : [],
  });
}

export function handleFormulaAutocompleteKeydown(app, e, input) {
  if (!app.formulaAutocompleteState) {
    return false;
  }
  var state = app.formulaAutocompleteState;
  var activeInput = resolveFormulaAutocompleteInput(app, state, input);
  if (!activeInput) {
    return false;
  }
  if (e.key === 'ArrowDown') {
    var downValue = String(activeInput && activeInput.value != null ? activeInput.value : '');
    var downStart =
      activeInput && typeof activeInput.selectionStart === 'number'
        ? activeInput.selectionStart
        : downValue.length;
    var downEnd =
      activeInput && typeof activeInput.selectionEnd === 'number'
        ? activeInput.selectionEnd
        : downValue.length;
    consumeFormulaAutocompleteEvent(e);
    var next = app.formulaAutocompleteState.activeIndex + 1;
    if (next >= app.formulaAutocompleteState.items.length) next = 0;
    app.formulaAutocompleteState.activeIndex = next;
    renderFormulaAutocompleteList(app);
    restoreFormulaEditorValue(activeInput, downValue, downStart, downEnd);
    return true;
  }
  if (e.key === 'ArrowUp') {
    var upValue = String(activeInput && activeInput.value != null ? activeInput.value : '');
    var upStart =
      activeInput && typeof activeInput.selectionStart === 'number'
        ? activeInput.selectionStart
        : upValue.length;
    var upEnd =
      activeInput && typeof activeInput.selectionEnd === 'number'
        ? activeInput.selectionEnd
        : upValue.length;
    consumeFormulaAutocompleteEvent(e);
    var prev = app.formulaAutocompleteState.activeIndex - 1;
    if (prev < 0) prev = app.formulaAutocompleteState.items.length - 1;
    app.formulaAutocompleteState.activeIndex = prev;
    renderFormulaAutocompleteList(app);
    restoreFormulaEditorValue(activeInput, upValue, upStart, upEnd);
    return true;
  }
  if (e.key === 'Enter' || e.key === 'Tab') {
    consumeFormulaAutocompleteEvent(e);
    applyFormulaAutocompleteSelection(
      app,
      app.formulaAutocompleteState.activeIndex,
      activeInput,
    );
    return true;
  }
  if (e.key === 'Escape') {
    consumeFormulaAutocompleteEvent(e);
    hideFormulaAutocomplete(app);
    return true;
  }
  return false;
}

export function applyFormulaAutocompleteSelection(app, index, targetInput) {
  if (!app.formulaAutocompleteState) return;
  var state = app.formulaAutocompleteState;
  var input = resolveFormulaAutocompleteInput(app, state, targetInput);
  var item = state.items[index];
  if (!input || !item) return hideFormulaAutocomplete(app);

  var value = String(input.value == null ? '' : input.value);
  var range = getFormulaAutocompleteApplyRange(app, state, input);
  var before = value.slice(0, range.start);
  var after = value.slice(range.end);
  var baseInsert = before + item.name;
  var hasParens = after.charAt(0) === '(';
  var nextValue = hasParens ? baseInsert + after : baseInsert + '()' + after;
  var caret = hasParens ? baseInsert.length + 1 : baseInsert.length + 1;

  input.value = nextValue;

  if (input === app.formulaInput) {
    var activeInput = app.getActiveCellInput ? app.getActiveCellInput() : null;
    var crossSheetPickContext = app.getCrossSheetPickContext();
    if (activeInput) {
      var currentRaw =
        typeof app.getEditingSessionDraft === 'function'
          ? app.getEditingSessionDraft(activeInput.id)
          : app.getRawCellValue(activeInput.id);
      var raw = buildFormulaBarRawValue(app, nextValue, {
        cellId: activeInput.id,
        baseRawValue: currentRaw,
      });
      if (!crossSheetPickContext) {
        if (typeof app.syncFormulaBarDraft === 'function') {
          app.syncFormulaBarDraft(activeInput, raw, {
            origin: 'formula-bar',
          });
        } else {
          app.updateEditingSessionDraft(raw, {
            origin: 'formula-bar',
            publish: false,
          });
        }
      } else {
        app.updateEditingSessionDraft(raw, {
          origin: 'formula-bar',
          publish: false,
        });
      }
      app.syncCrossTabMentionSourceValue(raw);
      app.syncAIDraftLock();
      app.syncAIModeUI({ publish: false });
      if (typeof app.syncEditorOverlay === 'function') {
        app.syncEditorOverlay();
      }
    }
  } else if (input === app.editorOverlayInput) {
    if (app.activeInput) {
      app.syncActiveEditorValue(nextValue, { syncOverlay: false });
      if (typeof app.updateEditingSessionDraft === 'function') {
        app.updateEditingSessionDraft(nextValue, {
          origin: 'cell',
        });
      }
      if (typeof app.handleCellInputDraft === 'function') {
        app.handleCellInputDraft(app.activeInput, {
          origin: 'cell',
          rawValue: nextValue,
          mentionInput: app.editorOverlayInput,
        });
      }
      if (typeof app.publishUiState === 'function') {
        app.publishUiState();
      }
    }
  } else {
    input.value = nextValue;
    if (app && app.grid && typeof app.grid.setEditing === 'function') {
      app.grid.setEditing(input, true);
    }
    if (typeof app.beginEditingSession === 'function') {
      app.beginEditingSession(input, {
        draftRaw: nextValue,
        origin: 'cell',
      });
    } else if (typeof app.updateEditingSessionDraft === 'function') {
      app.updateEditingSessionDraft(nextValue, {
        origin: 'cell',
      });
    }
    if (typeof app.handleCellInputDraft === 'function') {
      app.handleCellInputDraft(input, { origin: 'cell', rawValue: nextValue });
    }
    input.value = nextValue;
    if (input === app.activeInput && app.formulaInput) {
      app.formulaInput.value = nextValue;
    }
    if (typeof app.syncAIDraftLock === 'function') {
      app.syncAIDraftLock();
    }
  }

  if (typeof app.setEditorSelectionRange === 'function') {
    app.setEditorSelectionRange(caret, caret, input);
  } else if (typeof input.setSelectionRange === 'function') {
    input.setSelectionRange(caret, caret);
  }
  if (input !== app.formulaInput && input !== app.editorOverlayInput &&
      app && app.grid && typeof app.grid.setEditing === 'function') {
    app.grid.setEditing(input, true);
  }
  if (input.parentElement) {
    input.parentElement.classList.add('editing');
  }
  input.focus();
  if (typeof app.publishUiState === 'function') {
    app.publishUiState({ immediate: true });
  }
  hideFormulaAutocomplete(app);
}
