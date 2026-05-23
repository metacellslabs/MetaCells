import { useEffect, useRef, useState } from 'react';
import {
  buildFormulaBarRawValue,
  getFormulaBarDisplayValue,
} from '../../../metacell/runtime/formula-bar-display-runtime.js';
import { resolveEditorSelectionRange } from '../../../metacell/runtime/editor-selection-runtime.js';
import { syncMentionTokenHighlight } from '../../../metacell/runtime/mention-token-highlight-runtime.js';
import { resolveEditorOverlayModalPosition } from './editorOverlayPosition.js';
import { resolveEditorOverlayShortcutAction } from './editorOverlayShortcut.js';
import './workbook-editor-overlay.css';

const AI_RESULT_MODE_OPTIONS = [
  {
    value: 'none',
    label: 'Plain',
    shortcut: 'Cmd+1',
    description: 'Keep the prompt as normal text with no structured AI result shape.',
  },
  {
    value: 'value',
    label: 'Value',
    shortcut: 'Cmd+2',
    description: 'Expect one final value in the current cell.',
  },
  {
    value: 'list',
    label: 'List',
    shortcut: 'Cmd+3',
    description: 'Return a vertical list that can spill into the rows below.',
  },
  {
    value: 'table',
    label: 'Table',
    shortcut: 'Cmd+4',
    description: 'Return a multi-column table that can spill into a grid.',
  },
];

function createOverlayActionHandlers(action) {
  return {
    onPointerDown: (event) => {
      event.preventDefault();
      if (typeof action === 'function') {
        action();
      }
    },
    onClick: (event) => {
      if (event.detail !== 0) return;
      if (typeof action === 'function') {
        action();
      }
    },
  };
}

function isFormulaLikeDraft(value) {
  return String(value || '').trimStart().charAt(0) === '=';
}

function getFunctionNameBeforeParen(value, parenIndex) {
  let index = parenIndex - 1;
  while (index >= 0 && /\s/.test(value.charAt(index))) {
    index -= 1;
  }
  const end = index + 1;
  while (index >= 0 && /[A-Za-z0-9_]/.test(value.charAt(index))) {
    index -= 1;
  }
  const name = value.slice(index + 1, end);
  return /^[A-Za-z][A-Za-z0-9_]*$/.test(name) ? name.toUpperCase() : '';
}

function resolveFormulaSyntaxContext(value, selectionStart, selectionEnd) {
  if (selectionStart !== selectionEnd) return null;
  const source = String(value == null ? '' : value);
  if (!isFormulaLikeDraft(source)) return null;
  const caret = Math.max(0, Math.min(Number(selectionStart || 0), source.length));
  const stack = [];
  let quote = '';

  for (let index = 0; index < caret; index += 1) {
    const char = source.charAt(index);
    if (quote) {
      if (char === quote) {
        if (quote === '"' && source.charAt(index + 1) === '"') {
          index += 1;
        } else {
          quote = '';
        }
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '(') {
      stack.push({
        name: getFunctionNameBeforeParen(source, index),
        argIndex: 0,
      });
      continue;
    }
    if (char === ')' && stack.length) {
      stack.pop();
      continue;
    }
    if (char === ',' && stack.length) {
      stack[stack.length - 1].argIndex += 1;
    }
  }

  for (let index = stack.length - 1; index >= 0; index -= 1) {
    if (stack[index].name) return stack[index];
  }
  return null;
}

function getFormulaItemByName(app, name) {
  if (!app || !name) return null;
  if (typeof app.getFormulaAutocompleteItemByName === 'function') {
    return app.getFormulaAutocompleteItemByName(name);
  }
  if (typeof app.getFormulaAutocompleteItems !== 'function') return null;
  const items = app.getFormulaAutocompleteItems(name);
  return Array.isArray(items)
    ? items.find(
        (item) => String(item && item.name ? item.name : '').toUpperCase() === name,
      ) || null
    : null;
}

function splitFormulaSignature(signature) {
  const source = String(signature || '').trim();
  const match = /^([A-Za-z][A-Za-z0-9_]*)\(([\s\S]*)\)$/.exec(source);
  if (!match) {
    return { name: '', args: [], fallback: source };
  }
  return {
    name: match[1],
    args: match[2]
      .split(',')
      .map((arg) => arg.trim())
      .filter(Boolean),
    fallback: '',
  };
}

function renderSyntaxSignature(item, activeArgIndex) {
  const parsed = splitFormulaSignature(item && item.signature);
  if (parsed.fallback) return parsed.fallback;
  return (
    <>
      <span className="cell-editor-overlay-syntax-signature-name">
        {parsed.name}
      </span>
      <span>(</span>
      {parsed.args.map((arg, index) => (
        <span
          key={`${arg}:${index}`}
          className={
            index === activeArgIndex
              ? 'cell-editor-overlay-syntax-arg is-active'
              : 'cell-editor-overlay-syntax-arg'
          }
        >
          {index > 0 ? ', ' : ''}
          {arg}
        </span>
      ))}
      <span>)</span>
    </>
  );
}

function resolveOverlayValueDraft(app, cellId, rawValue) {
  const normalizedCellId = String(cellId || '').toUpperCase();
  const raw = String(rawValue == null ? '' : rawValue);
  const input =
    app && typeof app.getCellInput === 'function' && normalizedCellId
      ? app.getCellInput(normalizedCellId)
      : app && app.inputById && normalizedCellId
        ? app.inputById[normalizedCellId]
        : null;
  const renderedValue = String(
    input && input.parentElement
      ? input.parentElement.dataset.computedValue || ''
      : '',
  );
  const sheetId =
    app && typeof app.getVisibleSheetId === 'function'
      ? String(app.getVisibleSheetId() || app.activeSheetId || '')
      : String((app && app.activeSheetId) || '');
  const storedDisplay =
    app && app.storage && typeof app.storage.getCellDisplayValue === 'function'
      ? String(app.storage.getCellDisplayValue(sheetId, normalizedCellId) || '')
      : '';
  const storedComputed =
    app && app.storage && typeof app.storage.getCellComputedValue === 'function'
      ? String(app.storage.getCellComputedValue(sheetId, normalizedCellId) || '')
      : '';
  if (isFormulaLikeDraft(raw)) {
    return String(storedComputed || storedDisplay || renderedValue || raw || '');
  }
  return String(raw || storedComputed || storedDisplay || renderedValue || '');
}

function syncOverlayDraftToApp(app, cellId, displayValue, input) {
  if (!app || !cellId) return;
  const sourceInput =
    typeof app.getActiveCellInput === 'function'
      ? app.getActiveCellInput()
      : app.activeInput;
  if (!sourceInput || !app.isEditingCell || !app.isEditingCell(sourceInput)) {
    return;
  }
  const nextRaw = buildFormulaBarRawValue(app, displayValue, {
    cellId: sourceInput.id,
    baseRawValue:
      typeof app.getEditingSessionDraft === 'function'
        ? app.getEditingSessionDraft(sourceInput.id)
        : null,
  });
  if (typeof app.syncActiveEditorValue === 'function') {
    app.syncActiveEditorValue(nextRaw, { syncOverlay: false });
  }
  if (typeof app.handleCellInputDraft === 'function') {
    app.handleCellInputDraft(sourceInput, {
      origin: 'cell',
      mentionInput: input || null,
      rawValue: nextRaw,
    });
  }
}

export function WorkbookEditorOverlay({ workbookUiState, appRef }) {
  const toolbarUi =
    workbookUiState && workbookUiState.toolbarUi ? workbookUiState.toolbarUi : null;
  const formulaBarUi =
    toolbarUi && toolbarUi.formulaBarUi ? toolbarUi.formulaBarUi : null;
  const overlayUi =
    workbookUiState && workbookUiState.editorOverlayUi
      ? workbookUiState.editorOverlayUi
      : null;
  const mentionUi =
    workbookUiState && workbookUiState.mentionAutocompleteUi
      ? workbookUiState.mentionAutocompleteUi
      : null;
  const overlayValue = String(
    (workbookUiState && workbookUiState.formulaValue) || '',
  );
  const overlayMentionMode =
    !!(
      overlayUi &&
      overlayUi.visible &&
      (overlayUi.mentionMode === true ||
        (mentionUi && mentionUi.visible && mentionUi.sourceKind === 'overlay'))
    );
  const inputRef = useRef(null);
  const dragRef = useRef(null);
  const dragCellIdRef = useRef('');
  const overlayVisibilityRef = useRef(false);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [baselineValue, setBaselineValue] = useState('');
  const [draftValue, setDraftValue] = useState('');
  const [overlayEditMode, setOverlayEditMode] = useState('value');
  const [valueDraft, setValueDraft] = useState('');
  const [formulaDraft, setFormulaDraft] = useState('');
  const [syntaxHelp, setSyntaxHelp] = useState(null);
  const frameStyle =
    overlayUi && overlayUi.visible ? undefined : { display: 'none' };
  const showEmbeddedMention =
    !!(overlayUi && overlayUi.visible && mentionUi && mentionUi.visible);
  const overlayMentionItems =
    showEmbeddedMention && Array.isArray(mentionUi.items)
      ? mentionUi.items
      : [];
  const rootStyle = frameStyle;
  const modalStyle =
    overlayUi && overlayUi.visible && typeof window !== 'undefined'
      ? (() => {
          const toolbarOffsetRaw =
            typeof window.getComputedStyle === 'function'
              ? window.getComputedStyle(document.documentElement).getPropertyValue(
                  '--toolbar-offset',
                )
              : '';
          const toolbarOffset = Number.parseFloat(toolbarOffsetRaw) || 112;
          return resolveEditorOverlayModalPosition({
            overlayUi,
            dragOffset,
            viewportWidth: window.innerWidth || 0,
            viewportHeight: window.innerHeight || 0,
            toolbarOffset,
          });
        })()
      : { position: 'absolute', left: '20px', top: '128px', transform: 'translate(0, 0)' };
  const overlayCellId = overlayUi ? String(overlayUi.cellId || '') : '';
  const overlaySaving = !!(overlayUi && overlayUi.saving);
  const aiResultMode = formulaBarUi ? String(formulaBarUi.aiResultMode || 'none') : 'none';
  const aiResultModeDisabled = !!(formulaBarUi && formulaBarUi.aiResultModeDisabled);
  const saveReady =
    !!(overlayUi && overlayUi.visible) &&
    !overlaySaving &&
    String(draftValue || '') !== String(baselineValue || '');
  const handleOpenFullscreen = () => {
    const app = appRef?.current;
    if (
      overlaySaving ||
      !app ||
      !overlayCellId ||
      typeof app.openFullscreenCell !== 'function'
    ) {
      return;
    }
    const input =
      typeof app.getCellInput === 'function'
        ? app.getCellInput(overlayCellId)
        : app.inputById && overlayCellId
          ? app.inputById[overlayCellId]
          : null;
    if (!input) return;
    app.openFullscreenCell(input);
  };
  const openFullscreenHandlers = createOverlayActionHandlers(handleOpenFullscreen);
  const commitOverlayHandlers = createOverlayActionHandlers(() => {
    if (appRef?.current?.commitEditorOverlay) {
      appRef.current.commitEditorOverlay();
    }
  });
  const dismissOverlayHandlers = createOverlayActionHandlers(() => {
    if (appRef?.current?.dismissEditorOverlay) {
      appRef.current.dismissEditorOverlay();
    }
  });
  const updateFormulaSyntaxHelp = (input = inputRef.current) => {
    if (!(overlayUi && overlayUi.visible) || overlayEditMode !== 'formula') {
      setSyntaxHelp(null);
      return;
    }
    if (
      !input ||
      typeof input.selectionStart !== 'number' ||
      typeof input.selectionEnd !== 'number'
    ) {
      setSyntaxHelp(null);
      return;
    }
    const context = resolveFormulaSyntaxContext(
      input.value,
      input.selectionStart,
      input.selectionEnd,
    );
    if (!context) {
      setSyntaxHelp(null);
      return;
    }
    const item = getFormulaItemByName(appRef?.current, context.name);
    if (!item) {
      setSyntaxHelp(null);
      return;
    }
    setSyntaxHelp({
      name: item.name,
      signature: item.signature,
      summary: item.summary,
      argIndex: context.argIndex,
      item,
    });
  };

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    if (document.activeElement === input) {
      syncMentionTokenHighlight(input);
      updateFormulaSyntaxHelp(input);
      return;
    }
    const nextValue = overlayEditMode === 'formula' ? formulaDraft : valueDraft;
    input.value = nextValue;
    syncMentionTokenHighlight(input);
    setDraftValue(String(nextValue || ''));
    requestAnimationFrame(() => updateFormulaSyntaxHelp(input));
  }, [
    overlayEditMode,
    valueDraft,
    formulaDraft,
    overlayUi && overlayUi.visible,
  ]);

  useEffect(() => {
    const isVisible = !!(overlayUi && overlayUi.visible);
    if (!isVisible) {
      setBaselineValue('');
      setDraftValue('');
      setSyntaxHelp(null);
      return;
    }
    const app = appRef?.current || null;
    const formulaValue = getFormulaBarDisplayValue(
      app,
      String(overlayValue || ''),
      overlayCellId,
    );
    const renderedValue = resolveOverlayValueDraft(app, overlayCellId, formulaValue);
    const nextMode = isFormulaLikeDraft(formulaValue) ? 'formula' : 'value';
    const normalized = nextMode === 'formula' ? formulaValue : renderedValue;
    setOverlayEditMode(nextMode);
    setFormulaDraft(formulaValue);
    setValueDraft(renderedValue);
    setBaselineValue(normalized);
    setDraftValue(normalized);
    requestAnimationFrame(() => updateFormulaSyntaxHelp(inputRef.current));
  }, [overlayUi && overlayUi.visible, overlayCellId]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input || !(overlayUi && overlayUi.visible)) return;
    const rafId = window.requestAnimationFrame(() => {
      const app = appRef?.current || null;
      const sourceInput =
        app &&
        app.editorOverlayReturnTarget === 'formula' &&
        app.formulaInput
          ? app.formulaInput
          : app && app.activeInput
            ? app.activeInput
            : null;
      const sourceFocused = !!sourceInput && document.activeElement === sourceInput;
      const liveSelectionStart =
        sourceFocused && sourceInput && typeof sourceInput.selectionStart === 'number'
          ? Number(sourceInput.selectionStart)
          : overlayUi.selectionStart;
      const liveSelectionEnd =
        sourceFocused && sourceInput && typeof sourceInput.selectionEnd === 'number'
          ? Number(sourceInput.selectionEnd)
          : overlayUi.selectionEnd;
      if (!overlaySaving && document.activeElement !== input) {
        input.focus();
      }
      const valueLength = String(input.value || '').length;
      const normalized = (
        app && typeof app.resolveEditorSelectionRange === 'function'
          ? app.resolveEditorSelectionRange({
              valueLength,
              selectionStart: liveSelectionStart,
              selectionEnd: liveSelectionEnd,
              sourceFocused,
            })
          : resolveEditorSelectionRange({
              valueLength,
              selectionStart: liveSelectionStart,
              selectionEnd: liveSelectionEnd,
              sourceFocused,
            })
      );
      if (!overlaySaving && typeof input.setSelectionRange === 'function') {
        input.setSelectionRange(normalized.start, normalized.end);
      }
    });
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [
    overlaySaving,
    overlayUi && overlayUi.visible,
    overlayUi && overlayUi.cellId,
    overlayUi && overlayUi.selectionStart,
    overlayUi && overlayUi.selectionEnd,
  ]);

  useEffect(() => {
    const isVisible = !!(overlayUi && overlayUi.visible);
    const cellId = overlayUi ? String(overlayUi.cellId || '') : '';
    const wasVisible = overlayVisibilityRef.current;
    const previousCellId = dragCellIdRef.current;

    if (!isVisible) {
      setDragOffset({ x: 0, y: 0 });
      dragRef.current = null;
      dragCellIdRef.current = '';
      overlayVisibilityRef.current = false;
      return;
    }

    if (!wasVisible || previousCellId !== cellId) {
      setDragOffset({ x: 0, y: 0 });
      dragRef.current = null;
    }

    dragCellIdRef.current = cellId;
    overlayVisibilityRef.current = true;
  }, [overlayUi && overlayUi.visible, overlayUi && overlayUi.cellId]);

  useEffect(() => {
    const handlePointerMove = (event) => {
      const drag = dragRef.current;
      if (!drag) return;
      setDragOffset({
        x: drag.startX + (event.clientX - drag.pointerStartX),
        y: drag.startY + (event.clientY - drag.pointerStartY),
      });
    };
    const handlePointerUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, []);

  const handleAIResultModeSelect = (nextMode) => {
    const app = appRef?.current;
    if (!app || typeof app.applyAIResultMode !== 'function') return;
    app.applyAIResultMode(String(nextMode || 'none'));
  };

  const handleSetOverlayEditMode = (nextMode) => {
    const normalizedMode = nextMode === 'formula' ? 'formula' : 'value';
    const input = inputRef.current;
    const currentValue = String(
      input && input.value != null ? input.value : draftValue || '',
    );
    if (overlayEditMode === 'formula') {
      setFormulaDraft(currentValue);
    } else {
      setValueDraft(currentValue);
    }
    const nextValue =
      normalizedMode === 'formula'
        ? overlayEditMode === 'formula'
          ? currentValue
          : formulaDraft
        : overlayEditMode === 'value'
          ? currentValue
          : valueDraft;
    setOverlayEditMode(normalizedMode);
    setDraftValue(nextValue);
    if (input) {
      input.value = nextValue;
      syncMentionTokenHighlight(input);
      requestAnimationFrame(() => updateFormulaSyntaxHelp(input));
      if (!overlaySaving && typeof input.focus === 'function') {
        requestAnimationFrame(() => {
          input.focus();
          if (typeof input.setSelectionRange === 'function') {
            const end = String(input.value || '').length;
            input.setSelectionRange(end, end);
          }
          updateFormulaSyntaxHelp(input);
        });
      }
    }
    syncOverlayDraftToApp(appRef?.current, overlayCellId, nextValue, input);
  };
  const handleOverlayShortcutKeyDown = (event) => {
    if (!(overlayUi && overlayUi.visible)) return;
    const shortcutAction = resolveEditorOverlayShortcutAction(event);
    if (shortcutAction && shortcutAction.type === 'mode') {
      event.preventDefault();
      event.stopPropagation();
      if (!overlaySaving && !aiResultModeDisabled) {
        handleAIResultModeSelect(shortcutAction.value);
      }
      return;
    }
    if (shortcutAction && shortcutAction.type === 'fullscreen') {
      event.preventDefault();
      event.stopPropagation();
      handleOpenFullscreen();
      return;
    }
    if (shortcutAction && shortcutAction.type === 'save') {
      event.preventDefault();
      event.stopPropagation();
      if (!overlaySaving && appRef?.current?.commitEditorOverlay) {
        appRef.current.commitEditorOverlay();
      }
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (overlaySaving) return;
    if (appRef?.current?.dismissEditorOverlay) {
      appRef.current.dismissEditorOverlay();
    }
  };

  return (
    <div
      className={`cell-editor-overlay${overlayMentionMode ? ' is-mention-mode' : ''}`}
      style={rootStyle}
      aria-hidden={overlayUi && overlayUi.visible ? 'false' : 'true'}
      data-cell-id={overlayCellId}
    >
      <div
        className="cell-editor-overlay-modal"
        style={modalStyle}
        onKeyDown={handleOverlayShortcutKeyDown}
      >
        <div
          className="cell-editor-overlay-head"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            if (
              event.target &&
              event.target.closest &&
              event.target.closest('button')
            ) {
              return;
            }
            dragRef.current = {
              pointerStartX: event.clientX,
              pointerStartY: event.clientY,
              startX: dragOffset.x,
              startY: dragOffset.y,
            };
            event.preventDefault();
          }}
        >
          <div className="cell-editor-overlay-head-main">
            <div className="cell-editor-overlay-label">
              {overlayCellId || 'Cell'}
            </div>
            <div
              className="cell-editor-overlay-value-switch"
              role="group"
              aria-label="Edit mode"
            >
              <button
                type="button"
                className={`cell-editor-overlay-value-switch-button${
                  overlayEditMode === 'value' ? ' is-active' : ''
                }`}
                aria-pressed={overlayEditMode === 'value' ? 'true' : 'false'}
                disabled={overlaySaving}
                onClick={() => handleSetOverlayEditMode('value')}
              >
                Value
              </button>
              <button
                type="button"
                className={`cell-editor-overlay-value-switch-button${
                  overlayEditMode === 'formula' ? ' is-active' : ''
                }`}
                aria-pressed={overlayEditMode === 'formula' ? 'true' : 'false'}
                disabled={overlaySaving}
                onClick={() => handleSetOverlayEditMode('formula')}
              >
                Formula
              </button>
            </div>
          </div>
          <div className="cell-editor-overlay-head-actions">
            <button
              type="button"
              className="cell-editor-overlay-fullscreen"
              title="Fullscreen (Cmd+5)"
              aria-label="Fullscreen (Cmd+5)"
              disabled={overlaySaving}
              {...openFullscreenHandlers}
            >
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M8 3H5a2 2 0 0 0-2 2v3" />
                <path d="M16 3h3a2 2 0 0 1 2 2v3" />
                <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
                <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
              </svg>
            </button>
            <button
              type="button"
              className="app-dialog-button app-dialog-button-primary cell-editor-overlay-save"
              disabled={!saveReady}
              {...commitOverlayHandlers}
            >
              {overlaySaving ? 'Saving...' : 'Save'}
            </button>
            <button
              type="button"
              className="cell-editor-overlay-close"
              title="Discard and close"
              aria-label="Discard and close"
              disabled={overlaySaving}
              {...dismissOverlayHandlers}
            >
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M6 6l12 12" />
                <path d="M18 6L6 18" />
              </svg>
            </button>
          </div>
        </div>
        <div className="cell-editor-overlay-body">
          <div className="mention-token-textarea-shell cell-editor-overlay-input-shell">
            <div
              className="mention-token-input-mirror cell-editor-overlay-mention-mirror"
              aria-hidden="true"
            />
            <textarea
              ref={inputRef}
              id={
                overlayCellId
                  ? `editor-overlay-input-${String(overlayCellId).toUpperCase()}`
                  : 'editor-overlay-input'
              }
              className="cell-editor-overlay-input app-dialog-input"
              spellCheck={false}
              rows={4}
              readOnly={overlaySaving}
              onKeyDownCapture={(event) => {
                const app = appRef?.current;
                if (!app) return;
                const input = event.currentTarget;
                if (
                  app.mentionAutocompleteState &&
                  app.handleMentionAutocompleteKeydown &&
                  app.handleMentionAutocompleteKeydown(event.nativeEvent || event, input)
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.nativeEvent?.stopImmediatePropagation) {
                    event.nativeEvent.stopImmediatePropagation();
                  }
                  requestAnimationFrame(() => updateFormulaSyntaxHelp(input));
                  return;
                }
                if (
                  app.formulaAutocompleteState &&
                  app.handleFormulaAutocompleteKeydown &&
                  app.handleFormulaAutocompleteKeydown(event.nativeEvent || event, input)
                ) {
                  const nextValue = String(input.value || '');
                  setDraftValue(nextValue);
                  if (overlayEditMode === 'formula') {
                    setFormulaDraft(nextValue);
                  } else {
                    setValueDraft(nextValue);
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.nativeEvent?.stopImmediatePropagation) {
                    event.nativeEvent.stopImmediatePropagation();
                  }
                  requestAnimationFrame(() => updateFormulaSyntaxHelp(input));
                }
              }}
              onInput={(event) => {
                if (overlaySaving) return;
                const nextDisplayValue = String(event.currentTarget.value || '');
                setDraftValue(nextDisplayValue);
                if (overlayEditMode === 'formula') {
                  setFormulaDraft(nextDisplayValue);
                } else {
                  setValueDraft(nextDisplayValue);
                }
                const app = appRef?.current;
                syncOverlayDraftToApp(
                  app,
                  overlayCellId,
                  nextDisplayValue,
                  event.currentTarget,
                );
                updateFormulaSyntaxHelp(event.currentTarget);
              }}
              onKeyUp={(event) => {
                updateFormulaSyntaxHelp(event.currentTarget);
              }}
              onClick={(event) => {
                updateFormulaSyntaxHelp(event.currentTarget);
              }}
              onSelect={(event) => {
                updateFormulaSyntaxHelp(event.currentTarget);
              }}
              onFocus={(event) => {
                updateFormulaSyntaxHelp(event.currentTarget);
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
              }}
            />
          </div>
          <div className="cell-editor-overlay-controls">
            <div className="cell-editor-overlay-field">
              <div
                className="cell-editor-overlay-chip-row"
                role="group"
                aria-label="Prompt type"
              >
                {AI_RESULT_MODE_OPTIONS.map((option) => {
                  const isActive = aiResultMode === option.value;
                  const chipHint = `${option.label} (${option.shortcut})\n${option.description}`;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      className={`cell-editor-overlay-mode-chip${
                        isActive ? ' is-active' : ''
                      }`}
                      aria-pressed={isActive ? 'true' : 'false'}
                      aria-label={chipHint}
                      disabled={aiResultModeDisabled || overlaySaving}
                      title={chipHint}
                      onClick={() => handleAIResultModeSelect(option.value)}
                    >
                      <span className="cell-editor-overlay-mode-chip-label">
                        {option.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          {showEmbeddedMention ? (
            <div className="cell-editor-overlay-mention">
              <div className="cell-editor-overlay-mention-title">References</div>
              <div className="mention-autocomplete mention-autocomplete-embedded">
                <div className="mention-autocomplete-list">
                  {overlayMentionItems.map((item, index) => (
                    <button
                      key={`${item.token || item.label || 'item'}:${index}`}
                      type="button"
                      className={`mention-autocomplete-item${
                        mentionUi.activeIndex === index ? ' active' : ''
                      }`}
                      data-index={String(index)}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        if (!appRef || !appRef.current) return;
                        appRef.current.applyMentionAutocompleteSelection(index);
                      }}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : null}
          {overlaySaving ? (
            <div className="cell-editor-overlay-foot">
              <div
                className="cell-editor-overlay-progress"
                role="progressbar"
                aria-label="Saving changes"
                aria-valuetext="Saving changes"
              >
                <span className="cell-editor-overlay-progress-bar" />
              </div>
            </div>
          ) : null}
        </div>
        {syntaxHelp ? (
          <div
            className="cell-editor-overlay-syntax formula-autocomplete is-overlay-editor"
            aria-live="polite"
          >
            <div className="cell-editor-overlay-syntax-name">
              {syntaxHelp.name}
            </div>
            <div className="cell-editor-overlay-syntax-signature">
              {renderSyntaxSignature(syntaxHelp.item, syntaxHelp.argIndex)}
            </div>
            {syntaxHelp.summary ? (
              <div className="cell-editor-overlay-syntax-summary">
                {syntaxHelp.summary}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
