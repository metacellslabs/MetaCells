import { getSelectionRangeState } from './selection-range-facade.js';
import { isAIFormula } from '../../../lib/ai-formula.js';
import {
  getEditableSurfaceSelection,
  getEditableSurfaceText,
  setEditableSurfaceSelection,
  setEditableSurfaceText,
} from './editable-surface-runtime.js';

export function canInsertFormulaMention(app, raw) {
  var text = String(raw == null ? '' : raw).trim();
  if (!text) return false;
  return text.charAt(0) === '=' || isAIFormula(text, null);
}

function hasFormulaMentionPreview(app, input) {
  return !!(
    app &&
    input &&
    app.formulaMentionPreview &&
    String(app.formulaMentionPreview.inputId || '') === String(input.id || '')
  );
}

function getInputSelectionRange(input) {
  if (!input) return null;
  return getEditableSurfaceSelection(input);
}

function shouldPrefixMentionWithSpace(value, start) {
  if (start <= 0) return false;
  return !/\s|\(|,|=|\+|-|\*|\/|:|\^|&|<|>/.test(
    String(value || '').charAt(start - 1),
  );
}

function isExplicitFormulaReferenceBoundary(value, caret) {
  var source = String(value == null ? '' : value);
  var cursor = Number.isFinite(caret) ? Number(caret) : source.length;
  if (!/^\s*=/.test(source)) return false;
  if (cursor < 0 || cursor > source.length) return false;
  var left = source.slice(0, cursor).replace(/\s+$/, '');
  if (!left) return false;
  var previous = left.charAt(left.length - 1);
  if (!previous) return false;
  if (/[=,(+\-*/^&:<>]/.test(previous)) return true;
  return false;
}

export function shouldStartFormulaMentionNavigation(app, input, raw) {
  if (hasFormulaMentionPreview(app, input)) return true;
  if (!input || !canInsertFormulaMention(app, raw)) return false;
  var selection = getInputSelectionRange(input);
  if (!selection || selection.start !== selection.end) return false;

  var value = getEditableSurfaceText(input);
  var caret = selection.start;
  var trimmedRaw = String(raw == null ? '' : raw).trim();
  if (!trimmedRaw) return false;

  if (trimmedRaw.charAt(0) === '=') {
    return isExplicitFormulaReferenceBoundary(value, caret);
  }
  return caret === value.length;
}

export function findSheetIdByName(app, sheetName) {
  var target = String(sheetName || '');
  for (var i = 0; i < app.tabs.length; i++) {
    if (app.isReportTab(app.tabs[i].id)) continue;
    if (app.tabs[i].name === target) return app.tabs[i].id;
  }
  var lower = target.toLowerCase();
  for (var j = 0; j < app.tabs.length; j++) {
    if (app.isReportTab(app.tabs[j].id)) continue;
    if (app.tabs[j].name.toLowerCase() === lower) return app.tabs[j].id;
  }
}

export function getMentionSheetPrefix(app) {
  var crossSheetPickContext = app.getCrossSheetPickContext();
  if (!crossSheetPickContext) return '';
  var visibleSheetId =
    typeof app.getVisibleSheetId === 'function'
      ? String(app.getVisibleSheetId() || '')
      : String(app.activeSheetId || '');
  if (visibleSheetId === crossSheetPickContext.sourceSheetId) return '';
  var tab = app.findTabById(visibleSheetId);
  if (!tab || !tab.name) return '';
  var safe = String(tab.name).replace(/'/g, '');
  return "'" + safe + "'!";
}

export function buildMentionTokenForSelection(
  app,
  fallbackCellId,
  isRangeMode,
) {
  var selectionRange = getSelectionRangeState(app);
  var sheetPrefix = getMentionSheetPrefix(app);
  if (!isRangeMode || !selectionRange) {
    var localLabel = app.getPreferredMentionLabel(
      String(fallbackCellId).toUpperCase(),
    );
    if (sheetPrefix) {
      return '@' + sheetPrefix + String(fallbackCellId).toUpperCase();
    }
    return '@' + localLabel;
  }
  var startCellId = app.formatCellId(
    selectionRange.startCol,
    selectionRange.startRow,
  );
  var endCellId = app.formatCellId(
    selectionRange.endCol,
    selectionRange.endRow,
  );
  if (startCellId === endCellId) {
    if (sheetPrefix) return '@' + sheetPrefix + startCellId;
    return '@' + app.getPreferredMentionLabel(startCellId);
  }
  if (sheetPrefix) return '@' + sheetPrefix + startCellId + ':' + endCellId;
  return '@' + startCellId + ':' + endCellId;
}

export function insertTextIntoInputAtCursor(app, input, text) {
  if (!input) return;
  var value = getEditableSurfaceText(input);
  var insertion = String(text == null ? '' : text);
  if (!insertion) return;

  var range =
    app && typeof app.getEditorSelectionRange === 'function'
      ? app.getEditorSelectionRange(input)
      : getEditableSurfaceSelection(input);
  var start = range.start;
  var end = range.end;
  var needsSpace = shouldPrefixMentionWithSpace(value, start);
  var prefix = needsSpace ? ' ' : '';
  var nextValue = value.slice(0, start) + prefix + insertion + value.slice(end);
  setEditableSurfaceText(input, nextValue);
  var cursor = start + prefix.length + insertion.length;
  if (app && typeof app.setEditorSelectionRange === 'function') {
    app.setEditorSelectionRange(cursor, cursor, input);
  } else {
    setEditableSurfaceSelection(input, cursor, cursor);
  }
}

export function applyFormulaMentionPreview(app, input, token) {
  if (!input) return;
  var text = String(token == null ? '' : token);
  if (!text) return;
  var value = getEditableSurfaceText(input);
  var range =
    app && typeof app.getEditorSelectionRange === 'function'
      ? app.getEditorSelectionRange(input)
      : getEditableSurfaceSelection(input);
  var caretStart = range.start;
  var caretEnd = range.end;

  if (
    app.formulaMentionPreview &&
    app.formulaMentionPreview.inputId === input.id
  ) {
    var isCaretOnPreviewTail =
      caretStart === caretEnd && caretStart === app.formulaMentionPreview.end;
    if (!isCaretOnPreviewTail) {
      app.formulaMentionPreview = null;
    }
  }

  if (
    app.formulaMentionPreview &&
    app.formulaMentionPreview.inputId === input.id
  ) {
    var start = app.formulaMentionPreview.start;
    var end = app.formulaMentionPreview.end;
    if (start >= 0 && end >= start && end <= value.length) {
      value = value.slice(0, start) + text + value.slice(end);
      setEditableSurfaceText(input, value);
      app.formulaMentionPreview.start = start;
      app.formulaMentionPreview.end = start + text.length;
      if (app && typeof app.setEditorSelectionRange === 'function') {
        app.setEditorSelectionRange(
          app.formulaMentionPreview.end,
          app.formulaMentionPreview.end,
          input,
        );
      } else {
        setEditableSurfaceSelection(
          input,
          app.formulaMentionPreview.end,
          app.formulaMentionPreview.end,
        );
      }
      if (typeof app.updateEditingSessionDraft === 'function') {
        app.updateEditingSessionDraft(getEditableSurfaceText(input), {
          origin: 'cell',
        });
      }
      return;
    }
  }

  var startPos = caretStart;
  var endPos = caretEnd;
  var needsSpace = shouldPrefixMentionWithSpace(value, startPos);
  var prefix = needsSpace ? ' ' : '';
  var inserted = prefix + text;
  var nextValue = value.slice(0, startPos) + inserted + value.slice(endPos);
  setEditableSurfaceText(input, nextValue);

  app.formulaMentionPreview = {
    inputId: input.id,
    start: startPos,
    end: startPos + inserted.length,
  };
  if (app && typeof app.setEditorSelectionRange === 'function') {
    app.setEditorSelectionRange(
      app.formulaMentionPreview.end,
      app.formulaMentionPreview.end,
      input,
    );
  } else {
    setEditableSurfaceSelection(
      input,
      app.formulaMentionPreview.end,
      app.formulaMentionPreview.end,
    );
  }
  if (typeof app.updateEditingSessionDraft === 'function') {
    app.updateEditingSessionDraft(getEditableSurfaceText(input), {
      origin: 'cell',
    });
  }
}

export function clearFormulaMentionPreview(app) {
  app.formulaMentionPreview = null;
}
