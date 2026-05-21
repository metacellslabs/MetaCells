import { useEffect, useRef } from 'react';
import { getFormulaBarDisplayValue } from '../../../metacell/runtime/formula-bar-display-runtime.js';
import { syncMentionTokenHighlight } from '../../../metacell/runtime/mention-token-highlight-runtime.js';
import { OverlayDropdown } from './WorkbookOverlayDropdown.jsx';
import { buildAppAuthAssetUrl } from '../../../../../lib/auth-client.js';
import './workbook-attachment-overlays.css';
import './workbook-fullscreen-overlay.css';

export function WorkbookAttachmentOverlays({ workbookUiState, appRef }) {
  const closeButtonRef = useRef(null);
  const contentUi =
    workbookUiState && workbookUiState.attachmentContentUi
      ? workbookUiState.attachmentContentUi
      : null;
  const contentBody =
    appRef?.current?.getAttachmentContentOverlayBody &&
    typeof appRef.current.getAttachmentContentOverlayBody === 'function'
      ? appRef.current.getAttachmentContentOverlayBody()
      : contentUi && typeof contentUi.body === 'string'
        ? contentUi.body
        : '';
  const previewUi =
    workbookUiState && workbookUiState.floatingAttachmentPreviewUi
      ? workbookUiState.floatingAttachmentPreviewUi
      : null;
  const previewUrl = buildAppAuthAssetUrl(String((previewUi && previewUi.previewUrl) || ''));
  const previewSourceUrl = buildAppAuthAssetUrl(
    String((previewUi && (previewUi.sourceUrl || previewUi.previewUrl)) || ''),
  );

  useEffect(() => {
    if (!contentUi || contentUi.open !== true) return;
    if (closeButtonRef.current && typeof closeButtonRef.current.focus === 'function') {
      closeButtonRef.current.focus();
    }
  }, [contentUi && contentUi.open, contentUi && contentUi.bodyVersion]);

  return (
    <>
      <div
        className="attachment-content-overlay"
        style={{ display: contentUi && contentUi.open ? 'flex' : 'none' }}
        onKeyDownCapture={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          if (appRef?.current?.hideAttachmentContentOverlay) {
            appRef.current.hideAttachmentContentOverlay();
          }
        }}
        onMouseDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (appRef?.current?.hideAttachmentContentOverlay) {
            appRef.current.hideAttachmentContentOverlay();
          }
        }}
      >
        <div className="attachment-content-panel">
          <div className="attachment-content-header">
            <div className="attachment-content-title">
              {contentUi ? contentUi.title : ''}
            </div>
            <div className="attachment-content-actions">
              {contentUi && contentUi.canShare ? (
                <button
                  type="button"
                  className="attachment-content-share"
                  title="Copy public link"
                  aria-label="Copy public website link"
                  onClick={() => {
                    if (appRef?.current?.copyPublicWebsiteCellLink) {
                      appRef.current.copyPublicWebsiteCellLink({
                        sheetId: contentUi.sheetId,
                        cellId: contentUi.cellId,
                      });
                    }
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L11 4.93" />
                    <path d="M14 11a5 5 0 0 0-7.07 0L4.81 13.12a5 5 0 0 0 7.07 7.07L13 19.07" />
                  </svg>
                  <span>Link</span>
                </button>
              ) : null}
              <button
                ref={closeButtonRef}
                type="button"
                className="attachment-content-close"
                title="Close"
                aria-label="Close content preview"
                onClick={() => {
                  if (appRef?.current?.hideAttachmentContentOverlay) {
                    appRef.current.hideAttachmentContentOverlay();
                  }
                }}
              >
                x
              </button>
            </div>
          </div>
          {contentUi && contentUi.previewKind === 'html' && contentUi.status === 'ready' ? (
            <iframe
              className="attachment-content-body attachment-content-body--html"
              title={contentUi ? contentUi.title || 'HTML preview' : 'HTML preview'}
              srcDoc={contentBody}
              sandbox=""
            />
          ) : (
            <pre className="attachment-content-body">
              {contentUi ? contentBody : ''}
            </pre>
          )}
        </div>
      </div>
      <div
        className="floating-attachment-preview"
        style={{
          display: previewUi && previewUi.open ? 'block' : 'none',
          left: `${Number((previewUi && previewUi.left) || 0)}px`,
          top: `${Number((previewUi && previewUi.top) || 0)}px`,
        }}
      >
        {previewUi && previewUi.open ? (
          <>
            <div className="floating-attachment-preview-head">
              <div className="floating-attachment-preview-title">
                {String(previewUi.previewName || 'attachment')}
              </div>
              <button
                type="button"
                className="floating-attachment-preview-close"
                title="Close preview"
                aria-label="Close preview"
                onClick={() => {
                  if (appRef?.current?.hideFloatingAttachmentPreview) {
                    appRef.current.hideFloatingAttachmentPreview();
                  }
                }}
              >
                ×
              </button>
            </div>
            <div className="floating-attachment-preview-media">
              {previewUi.previewKind === 'pdf' ? (
                <iframe
                  src={previewUrl}
                  title={String(previewUi.previewName || 'attachment')}
                  loading="lazy"
                />
              ) : previewUi.previewKind === 'video' ? (
                <video
                  src={previewUrl}
                  title={String(previewUi.previewName || 'attachment')}
                  controls
                  playsInline
                  preload="metadata"
                />
              ) : (
                <img
                  src={previewUrl}
                  alt={String(previewUi.previewName || 'attachment')}
                />
              )}
            </div>
            <div className="floating-attachment-preview-actions">
              {previewUi.sheetId && previewUi.cellId ? (
                <button
                  type="button"
                  className="floating-attachment-preview-link"
                  title="Copy public link"
                  aria-label="Copy public link"
                  onClick={() => {
                    if (appRef?.current?.copyPublicWebsiteCellLink) {
                      appRef.current.copyPublicWebsiteCellLink({
                        sheetId: previewUi.sheetId,
                        cellId: previewUi.cellId,
                      });
                    }
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L11 4.93" />
                    <path d="M14 11a5 5 0 0 0-7.07 0L4.81 13.12a5 5 0 0 0 7.07 7.07L13 19.07" />
                  </svg>
                  <span>Public link</span>
                </button>
              ) : null}
              <a
                className="floating-attachment-preview-fullscreen"
                href={previewSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Open fullscreen"
                aria-label="Open fullscreen"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M8 3H3v5" />
                  <path d="M16 3h5v5" />
                  <path d="M21 16v5h-5" />
                  <path d="M8 21H3v-5" />
                  <path d="M3 8l6-6" />
                  <path d="M21 8l-6-6" />
                  <path d="M3 16l6 6" />
                  <path d="M21 16l-6 6" />
                </svg>
              </a>
              <a
                className="embedded-attachment-open"
                href={previewSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open
              </a>
              <a
                className="embedded-attachment-download"
                href={previewSourceUrl}
                download={String(previewUi.previewName || 'attachment')}
              >
                Download
              </a>
            </div>
          </>
        ) : null}
      </div>
    </>
  );
}

export { WorkbookCellContentLayer } from './WorkbookCellContentLayer.jsx';
export { WorkbookConfirmationRequestLayer } from './WorkbookConfirmationRequestLayer.jsx';

export function WorkbookFullscreenOverlay({ workbookUiState, appRef }) {
  const toolbarUi =
    workbookUiState && workbookUiState.toolbarUi ? workbookUiState.toolbarUi : null;
  const formulaBarUi =
    toolbarUi && toolbarUi.formulaBarUi ? toolbarUi.formulaBarUi : null;
  const fullscreenUi =
    workbookUiState && workbookUiState.fullscreenUi
      ? workbookUiState.fullscreenUi
      : null;
  const isActive = fullscreenUi ? fullscreenUi.active === true : false;
  const isEditing = fullscreenUi ? fullscreenUi.isEditing === true : false;
  const editMode = fullscreenUi
    ? String(fullscreenUi.editMode || 'value')
    : 'value';
  const cellId = fullscreenUi ? String(fullscreenUi.cellId || '') : '';
  const draftValue = fullscreenUi ? String(fullscreenUi.draft || '') : '';
  const aiResultMode = formulaBarUi ? String(formulaBarUi.aiResultMode || 'none') : 'none';
  const aiResultModeDisabled = !!(formulaBarUi && formulaBarUi.aiResultModeDisabled);
  const overlayRef = useRef(null);
  const editorRef = useRef(null);
  const previewRef = useRef(null);

  useEffect(() => {
    const overlay = overlayRef.current;
    const editor = editorRef.current;
    const preview = previewRef.current;
    const app = appRef?.current;

    if (app) {
      app.fullscreenOverlay = overlay;
      app.fullscreenOverlayContent =
        overlay && typeof overlay.querySelector === 'function'
          ? overlay.querySelector('.fullscreen-content')
          : null;
      app.fullscreenCellLabel =
        overlay && typeof overlay.querySelector === 'function'
          ? overlay.querySelector('.fullscreen-cell-label')
          : null;
      app.fullscreenModeButtons =
        overlay && typeof overlay.querySelectorAll === 'function'
          ? Array.from(overlay.querySelectorAll('.fullscreen-mode-button'))
          : [];
      app.fullscreenEditor = editor;
      app.fullscreenPreview = preview;
    }

    if (editor && String(editor.value || '') !== draftValue) {
      editor.value = draftValue;
    }
    if (editor) {
      syncMentionTokenHighlight(editor);
    }
    if (preview) {
      preview.innerHTML =
        app && typeof app.renderMarkdown === 'function'
          ? app.renderMarkdown(draftValue || '')
          : String(draftValue || '');
    }
  }, [appRef, draftValue, isActive, isEditing, editMode, cellId]);

  const syncFullscreenDraftFromRaw = () => {
    const app = appRef?.current;
    if (!app || !cellId || typeof app.setFullscreenDraft !== 'function') return;
    if (editMode === 'formula' && typeof app.getRawCellValue === 'function') {
      const nextRaw = String(app.getRawCellValue(cellId) || '');
      app.setFullscreenDraft(getFormulaBarDisplayValue(app, nextRaw, cellId));
      return;
    }
    app.setFullscreenDraft(draftValue);
  };

  const handleClose = () => {
    if (appRef?.current?.closeFullscreenCell) {
      appRef.current.closeFullscreenCell();
    }
  };

  const handleSetMode = (mode) => {
    if (appRef?.current?.startFullscreenEditing) {
      appRef.current.startFullscreenEditing(mode);
      return;
    }
    if (appRef?.current?.setFullscreenMode) {
      appRef.current.setFullscreenMode(mode);
    }
  };

  const handleEdit = () => {
    if (appRef?.current?.startFullscreenEditing) {
      appRef.current.startFullscreenEditing('value');
      return;
    }
    if (appRef?.current?.setFullscreenMode) {
      appRef.current.setFullscreenMode('value');
    }
  };

  const handleMarkdownCommand = (command) => {
    if (appRef?.current?.applyFullscreenMarkdownCommand) {
      appRef.current.applyFullscreenMarkdownCommand(command);
    }
  };

  const handleSave = () => {
    if (appRef?.current?.saveFullscreenDraft) {
      appRef.current.saveFullscreenDraft();
    }
  };

  const handleAIResultModeSelect = (nextMode) => {
    const app = appRef?.current;
    if (!app || typeof app.applyAIResultMode !== 'function') return;
    app.applyAIResultMode(String(nextMode || 'none'));
    requestAnimationFrame(syncFullscreenDraftFromRaw);
  };

  return (
    <div
      ref={overlayRef}
      className={`fullscreen-overlay${isEditing ? ' fullscreen-is-editing' : ''}`}
      hidden={!isActive}
      style={{ display: isActive ? 'flex' : 'none' }}
    >
      <div className="fullscreen-panel">
        <div className="fullscreen-toolbar">
          <div className="fullscreen-toolbar-group">
            <span className="fullscreen-cell-label">
              <svg
                className="fullscreen-cell-label-icon"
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
              <span>{cellId || 'Cell'}</span>
            </span>
            <div className="fullscreen-mode-switch">
              <button
                type="button"
                className={`fullscreen-mode-button${
                  editMode === 'value' ? ' is-active' : ''
                }`}
                data-mode="value"
                title="Edit value"
                onClick={() => handleSetMode('value')}
              >
                Value
              </button>
              <button
                type="button"
                className={`fullscreen-mode-button${
                  editMode === 'formula' ? ' is-active' : ''
                }`}
                data-mode="formula"
                title="Edit formula"
                onClick={() => handleSetMode('formula')}
              >
                Formula
              </button>
            </div>
            <div className="fullscreen-preview-toggle">
              <span className="fullscreen-preview-label">Preview</span>
              <button
                type="button"
                className="fullscreen-edit-toggle"
                title="Edit"
                aria-label="Edit"
                onClick={handleEdit}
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
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
                </svg>
              </button>
            </div>
            <div className="fullscreen-inline-controls">
              <label className="fullscreen-inline-field">
                <span className="fullscreen-inline-label">Prompt type</span>
                <OverlayDropdown
                  className="fullscreen-inline-dropdown"
                  value={aiResultMode}
                  disabled={aiResultModeDisabled}
                  onChange={handleAIResultModeSelect}
                  options={[
                    { value: 'none', label: 'Plain' },
                    { value: 'value', label: 'Value' },
                    { value: 'list', label: 'List' },
                    { value: 'table', label: 'Table' },
                  ]}
                />
              </label>
            </div>
            <button type="button" className="fullscreen-md-button" data-cmd="heading" title="Heading" onClick={() => handleMarkdownCommand('heading')}>H</button>
            <button type="button" className="fullscreen-md-button" data-cmd="bold" title="Bold" onClick={() => handleMarkdownCommand('bold')}>B</button>
            <button type="button" className="fullscreen-md-button" data-cmd="italic" title="Italic" onClick={() => handleMarkdownCommand('italic')}>I</button>
            <button type="button" className="fullscreen-md-button" data-cmd="list" title="Bullet list" onClick={() => handleMarkdownCommand('list')}>List</button>
            <button type="button" className="fullscreen-md-button" data-cmd="link" title="Link" onClick={() => handleMarkdownCommand('link')}>Link</button>
            <button type="button" className="fullscreen-md-button" data-cmd="code" title="Code" onClick={() => handleMarkdownCommand('code')}>Code</button>
          </div>
          <div className="fullscreen-toolbar-group">
            <button
              type="button"
              className="app-dialog-button app-dialog-button-primary fullscreen-save"
              title="Save and close"
              aria-label="Save and close"
              onClick={handleSave}
            >
              Save and close
            </button>
            <button
              type="button"
              className="app-dialog-button fullscreen-close"
              title="Discard and close"
              aria-label="Discard and close"
              onClick={handleClose}
            >
              Discard and close
            </button>
          </div>
        </div>
        <div className="fullscreen-content">
          <div className="fullscreen-pane fullscreen-pane-editor">
            <div className="fullscreen-pane-title">Markdown</div>
            <div className="mention-token-textarea-shell fullscreen-editor-shell">
              <div
                className="mention-token-input-mirror fullscreen-editor-mention-mirror"
                aria-hidden="true"
              />
              <textarea
                ref={editorRef}
                className="fullscreen-editor"
                spellCheck={false}
                defaultValue={draftValue}
                onInput={(event) => {
                  const app = appRef?.current;
                  const nextValue = String(event.currentTarget.value || '');
                  if (app && typeof app.setFullscreenDraft === 'function') {
                    app.setFullscreenDraft(nextValue);
                  }
                  if (
                    app &&
                    app.fullscreenIsEditing === true &&
                    typeof app.updateMentionAutocomplete === 'function'
                  ) {
                    app.updateMentionAutocomplete(event.currentTarget);
                  }
                }}
                onBlur={() => {
                  const app = appRef?.current;
                  if (app && typeof app.hideMentionAutocompleteSoon === 'function') {
                    app.hideMentionAutocompleteSoon();
                  }
                }}
              />
            </div>
          </div>
          <div className="fullscreen-pane fullscreen-pane-preview">
            <div className="fullscreen-pane-title">Preview</div>
            <div ref={previewRef} className="fullscreen-preview" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function WorkbookMentionAutocomplete({ workbookUiState, appRef }) {
  const ui =
    workbookUiState && workbookUiState.mentionAutocompleteUi
      ? workbookUiState.mentionAutocompleteUi
      : null;
  const overlayUi =
    workbookUiState && workbookUiState.editorOverlayUi
      ? workbookUiState.editorOverlayUi
      : null;
  if (overlayUi && overlayUi.visible && ui && ui.visible) return null;
  const style = ui
    ? {
        display: ui.visible ? 'block' : 'none',
        left: `${Number(ui.left || 0)}px`,
        top: `${Number(ui.top || 0)}px`,
        minWidth: `${Number(ui.minWidth || 0)}px`,
      }
    : { display: 'none' };
  const items = ui && Array.isArray(ui.items) ? ui.items : [];

  return (
    <div
      className={`mention-autocomplete${
        ui && ui.sourceKind === 'overlay' ? ' is-overlay-editor' : ''
      }${
        ui && ui.sourceKind === 'fullscreen' ? ' is-fullscreen-editor' : ''
      }`}
      style={style}
    >
      <div className="mention-autocomplete-list">
        {items.map((item, index) => (
          <button
            key={`${item.token || item.label || 'item'}:${index}`}
            type="button"
            className={`mention-autocomplete-item${
              ui && ui.activeIndex === index ? ' active' : ''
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
  );
}

export function WorkbookFormulaAutocomplete({ workbookUiState, appRef }) {
  const ui =
    workbookUiState && workbookUiState.formulaAutocompleteUi
      ? workbookUiState.formulaAutocompleteUi
      : null;
  const mentionUi =
    workbookUiState && workbookUiState.mentionAutocompleteUi
      ? workbookUiState.mentionAutocompleteUi
      : null;
  if (mentionUi && mentionUi.visible && ui && ui.visible) return null;
  const style = ui
    ? {
        display: ui.visible ? 'block' : 'none',
        left: `${Number(ui.left || 0)}px`,
        top: `${Number(ui.top || 0)}px`,
        minWidth: `${Number(ui.minWidth || 0)}px`,
      }
    : { display: 'none' };
  const items = ui && Array.isArray(ui.items) ? ui.items : [];

  return (
    <div
      className={`formula-autocomplete${
        ui && ui.sourceKind === 'formula-bar' ? ' is-formula-bar' : ''
      }${
        ui && ui.sourceKind === 'overlay' ? ' is-overlay-editor' : ''
      }${
        ui && ui.sourceKind === 'fullscreen' ? ' is-fullscreen-editor' : ''
      }`}
      style={style}
    >
      <div className="formula-autocomplete-list">
        {items.map((item, index) => (
          <button
            key={`${item.name || item.signature || 'formula'}:${index}`}
            type="button"
            className={`formula-autocomplete-item${
              ui && ui.activeIndex === index ? ' active' : ''
            }`}
            data-index={String(index)}
            onMouseDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (!appRef || !appRef.current) return;
              appRef.current.applyFormulaAutocompleteSelection(index);
            }}
          >
            <span className="formula-autocomplete-item-name">
              {item.name}
            </span>
            <span className="formula-autocomplete-item-signature">
              {item.signatureSuffix || item.signature}
            </span>
            <span className="formula-autocomplete-item-summary">
              {item.summary}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
