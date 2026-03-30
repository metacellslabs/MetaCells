import { getRegisteredFormulas } from '../../../engine/formulas/index.js';
import { buildFormulaBarRawValue } from './formula-bar-display-runtime.js';
import {
  buildFormulaAutocompleteUiState,
  publishFormulaAutocompleteUiState,
  syncFormulaAutocompleteUiToAnchor,
} from './formula-autocomplete-facade.js';
import { applyActiveSourceCellEdit } from './source-edit-facade.js';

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

function restoreFormulaEditorValue(input, value, start, end) {
  if (!input) return;
  if (String(input.value || '') !== String(value || '')) {
    input.value = String(value || '');
  }
  if (typeof input.setSelectionRange === 'function') {
    input.setSelectionRange(start, end);
  }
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
  if (/(?:^|[=,(+\-*/^&<>:])\s*$/.test(left)) {
    return {
      query: '',
      start: start,
      end: start,
    };
  }
  return null;
}

export function getFormulaAutocompleteItems(app, query) {
  var target = String(query == null ? '' : query).trim().toUpperCase();
  var items = REGISTERED_FORMULA_ITEMS.filter(function (item) {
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
    sourceKind: input === app.formulaInput ? 'formula-bar' : 'cell',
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
    sourceKind: input === app.formulaInput ? 'formula-bar' : 'cell',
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
  if (
    !app.formulaAutocompleteState ||
    (app.formulaAutocompleteState.input !== input &&
      String(app.formulaAutocompleteState.inputId || '') !==
        String((input && input.id) || ''))
  ) {
    return false;
  }
  if (e.key === 'ArrowDown') {
    var downValue = String(input && input.value != null ? input.value : '');
    var downStart =
      input && typeof input.selectionStart === 'number'
        ? input.selectionStart
        : downValue.length;
    var downEnd =
      input && typeof input.selectionEnd === 'number'
        ? input.selectionEnd
        : downValue.length;
    e.preventDefault();
    var next = app.formulaAutocompleteState.activeIndex + 1;
    if (next >= app.formulaAutocompleteState.items.length) next = 0;
    app.formulaAutocompleteState.activeIndex = next;
    renderFormulaAutocompleteList(app);
    restoreFormulaEditorValue(input, downValue, downStart, downEnd);
    return true;
  }
  if (e.key === 'ArrowUp') {
    var upValue = String(input && input.value != null ? input.value : '');
    var upStart =
      input && typeof input.selectionStart === 'number'
        ? input.selectionStart
        : upValue.length;
    var upEnd =
      input && typeof input.selectionEnd === 'number'
        ? input.selectionEnd
        : upValue.length;
    e.preventDefault();
    var prev = app.formulaAutocompleteState.activeIndex - 1;
    if (prev < 0) prev = app.formulaAutocompleteState.items.length - 1;
    app.formulaAutocompleteState.activeIndex = prev;
    renderFormulaAutocompleteList(app);
    restoreFormulaEditorValue(input, upValue, upStart, upEnd);
    return true;
  }
  if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    applyFormulaAutocompleteSelection(app, app.formulaAutocompleteState.activeIndex);
    return true;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    hideFormulaAutocomplete(app);
    return true;
  }
  return false;
}

export function applyFormulaAutocompleteSelection(app, index) {
  if (!app.formulaAutocompleteState) return;
  var state = app.formulaAutocompleteState;
  var input = state.input;
  var item = state.items[index];
  if (!input || !item) return hideFormulaAutocomplete(app);

  var value = String(input.value == null ? '' : input.value);
  var before = value.slice(0, state.start);
  var after = value.slice(state.end);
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
        if (!app.isEditingCell(activeInput)) {
          app.enterFormulaBarEditing(activeInput, {
            draftRaw: raw,
            origin: 'formula-bar',
          });
        }
        app.syncCellDraft(activeInput, raw, {
          origin: 'formula-bar',
          syncFormula: false,
        });
      }
      app.updateEditingSessionDraft(raw, {
        origin: 'formula-bar',
        publish: false,
      });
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
    if (typeof app.handleCellInputDraft === 'function') {
      app.handleCellInputDraft(input, {
        origin: 'cell',
        rawValue: nextValue,
      });
    }
    if (input === app.activeInput) {
      applyActiveSourceCellEdit(app, {
        cellId: input.id,
        rawValue: nextValue,
      });
    }
  }

  if (typeof app.setEditorSelectionRange === 'function') {
    app.setEditorSelectionRange(caret, caret, input);
  } else if (typeof input.setSelectionRange === 'function') {
    input.setSelectionRange(caret, caret);
  }
  input.focus();
  hideFormulaAutocomplete(app);
}
