import { t } from "../../../i18n/index.js";
import { useEffect, useRef } from 'react';
import { getFormulaBarDisplayValue } from '../../../metacell/runtime/formula-bar-display-runtime.js';
import { syncMentionTokenHighlight } from '../../../metacell/runtime/mention-token-highlight-runtime.js';
import { OverlayDropdown } from './WorkbookOverlayDropdown.jsx';
import { buildAppAuthAssetUrl } from '../../../../../lib/auth-client.js';
import { ATTACHMENT_CONTENT_STATUSES } from '../../../../lib/cell-state.js';
import './workbook-attachment-overlays.css';
import './workbook-fullscreen-overlay.css';
export function WorkbookAttachmentOverlays({
  workbookUiState,
  appRef
}) {
  const closeButtonRef = useRef(null);
  const contentUi = workbookUiState && workbookUiState.attachmentContentUi ? workbookUiState.attachmentContentUi : null;
  const contentBody = appRef?.current?.getAttachmentContentOverlayBody && typeof appRef.current.getAttachmentContentOverlayBody === 'function' ? appRef.current.getAttachmentContentOverlayBody() : contentUi && typeof contentUi.body === 'string' ? contentUi.body : '';
  const previewUi = workbookUiState && workbookUiState.floatingAttachmentPreviewUi ? workbookUiState.floatingAttachmentPreviewUi : null;
  const previewUrl = buildAppAuthAssetUrl(String(previewUi && previewUi.previewUrl || ''));
  const previewSourceUrl = buildAppAuthAssetUrl(String(previewUi && (previewUi.sourceUrl || previewUi.previewUrl) || ''));
  useEffect(() => {
    if (!contentUi || contentUi.open !== true) return;
    if (closeButtonRef.current && typeof closeButtonRef.current.focus === 'function') {
      closeButtonRef.current.focus();
    }
  }, [contentUi && contentUi.open, contentUi && contentUi.bodyVersion]);
  return <>
      <div className="attachment-content-overlay" style={{
      display: contentUi && contentUi.open ? 'flex' : 'none'
    }} onKeyDownCapture={event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (appRef?.current?.hideAttachmentContentOverlay) {
        appRef.current.hideAttachmentContentOverlay();
      }
    }} onMouseDown={event => {
      if (event.target !== event.currentTarget) return;
      if (appRef?.current?.hideAttachmentContentOverlay) {
        appRef.current.hideAttachmentContentOverlay();
      }
    }}>
        <div className="attachment-content-panel">
          <div className="attachment-content-header">
            <div className="attachment-content-title">
              {contentUi ? contentUi.title : ''}
            </div>
            <div className="attachment-content-actions">
              {contentUi && contentUi.canShare ? <button type="button" className="attachment-content-share" title={t("action.copyPublicLink")} aria-label={t("overlay.copyPublicWebsiteLink")} onClick={() => {
              if (appRef?.current?.copyPublicWebsiteCellLink) {
                appRef.current.copyPublicWebsiteCellLink({
                  sheetId: contentUi.sheetId,
                  cellId: contentUi.cellId
                });
              }
            }}>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L11 4.93" />
                    <path d="M14 11a5 5 0 0 0-7.07 0L4.81 13.12a5 5 0 0 0 7.07 7.07L13 19.07" />
                  </svg>
                  <span>{t("action.link")}</span>
                </button> : null}
              <button ref={closeButtonRef} type="button" className="attachment-content-close" title={t("action.close")} aria-label={t("overlay.closeContentPreview")} onClick={() => {
              if (appRef?.current?.hideAttachmentContentOverlay) {
                appRef.current.hideAttachmentContentOverlay();
              }
            }}>{t("action.closeX")}</button>
            </div>
          </div>
          {contentUi && contentUi.previewKind === 'html' && contentUi.status === ATTACHMENT_CONTENT_STATUSES.READY ? <iframe className="attachment-content-body attachment-content-body--html" title={contentUi ? contentUi.title || 'HTML preview' : 'HTML preview'} srcDoc={contentBody} sandbox="" /> : <pre className="attachment-content-body">
              {contentUi ? contentBody : ''}
            </pre>}
        </div>
      </div>
      <div className="floating-attachment-preview" style={{
      display: previewUi && previewUi.open ? 'block' : 'none',
      left: `${Number(previewUi && previewUi.left || 0)}px`,
      top: `${Number(previewUi && previewUi.top || 0)}px`
    }}>
        {previewUi && previewUi.open ? <>
            <div className="floating-attachment-preview-head">
              <div className="floating-attachment-preview-title">
                {String(previewUi.previewName || 'attachment')}
              </div>
              <button type="button" className="floating-attachment-preview-close" title={t("action.closePreview")} aria-label={t("action.closePreview")} onClick={() => {
            if (appRef?.current?.hideFloatingAttachmentPreview) {
              appRef.current.hideFloatingAttachmentPreview();
            }
          }}>{t("action.closeSymbol")}</button>
            </div>
            <div className="floating-attachment-preview-media">
              {previewUi.previewKind === 'pdf' ? <iframe src={previewUrl} title={String(previewUi.previewName || 'attachment')} loading="lazy" /> : previewUi.previewKind === 'video' ? <video src={previewUrl} title={String(previewUi.previewName || 'attachment')} controls playsInline preload="metadata" /> : <img src={previewUrl} alt={String(previewUi.previewName || 'attachment')} />}
            </div>
            <div className="floating-attachment-preview-actions">
              {previewUi.sheetId && previewUi.cellId ? <button type="button" className="floating-attachment-preview-link" title={t("action.copyPublicLink")} aria-label={t("action.copyPublicLink")} onClick={() => {
            if (appRef?.current?.copyPublicWebsiteCellLink) {
              appRef.current.copyPublicWebsiteCellLink({
                sheetId: previewUi.sheetId,
                cellId: previewUi.cellId
              });
            }
          }}>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L11 4.93" />
                    <path d="M14 11a5 5 0 0 0-7.07 0L4.81 13.12a5 5 0 0 0 7.07 7.07L13 19.07" />
                  </svg>
                  <span>{t("overlay.publicLink")}</span>
                </button> : null}
              <a className="floating-attachment-preview-fullscreen" href={previewSourceUrl} target="_blank" rel="noopener noreferrer" title={t("action.openFullscreen")} aria-label={t("action.openFullscreen")}>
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
              <a className="embedded-attachment-open" href={previewSourceUrl} target="_blank" rel="noopener noreferrer">{t("overlay.open")}</a>
              <a className="embedded-attachment-download" href={previewSourceUrl} download={String(previewUi.previewName || 'attachment')}>{t("action.download")}</a>
            </div>
          </> : null}
      </div>
    </>;
}
export { WorkbookCellContentLayer } from './WorkbookCellContentLayer.jsx';
export { WorkbookConfirmationRequestLayer } from './WorkbookConfirmationRequestLayer.jsx';
export function WorkbookFullscreenOverlay({
  workbookUiState,
  appRef
}) {
  const toolbarUi = workbookUiState && workbookUiState.toolbarUi ? workbookUiState.toolbarUi : null;
  const formulaBarUi = toolbarUi && toolbarUi.formulaBarUi ? toolbarUi.formulaBarUi : null;
  const fullscreenUi = workbookUiState && workbookUiState.fullscreenUi ? workbookUiState.fullscreenUi : null;
  const isActive = fullscreenUi ? fullscreenUi.active === true : false;
  const isEditing = fullscreenUi ? fullscreenUi.isEditing === true : false;
  const editMode = fullscreenUi ? String(fullscreenUi.editMode || 'value') : 'value';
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
      app.fullscreenOverlayContent = overlay && typeof overlay.querySelector === 'function' ? overlay.querySelector('.fullscreen-content') : null;
      app.fullscreenCellLabel = overlay && typeof overlay.querySelector === 'function' ? overlay.querySelector('.fullscreen-cell-label') : null;
      app.fullscreenModeButtons = overlay && typeof overlay.querySelectorAll === 'function' ? Array.from(overlay.querySelectorAll('.fullscreen-mode-button')) : [];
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
      preview.innerHTML = app && typeof app.renderMarkdown === 'function' ? app.renderMarkdown(draftValue || '') : String(draftValue || '');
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
  const handleSetMode = mode => {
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
  const handleMarkdownCommand = command => {
    if (appRef?.current?.applyFullscreenMarkdownCommand) {
      appRef.current.applyFullscreenMarkdownCommand(command);
    }
  };
  const handleSave = () => {
    if (appRef?.current?.saveFullscreenDraft) {
      appRef.current.saveFullscreenDraft();
    }
  };
  const handleAIResultModeSelect = nextMode => {
    const app = appRef?.current;
    if (!app || typeof app.applyAIResultMode !== 'function') return;
    app.applyAIResultMode(String(nextMode || 'none'));
    requestAnimationFrame(syncFullscreenDraftFromRaw);
  };
  return <div ref={overlayRef} className={`fullscreen-overlay${isEditing ? ' fullscreen-is-editing' : ''}`} hidden={!isActive} style={{
    display: isActive ? 'flex' : 'none'
  }}>
      <div className="fullscreen-panel">
        <div className="fullscreen-toolbar">
          <div className="fullscreen-toolbar-group">
            <span className="fullscreen-cell-label">
              <svg className="fullscreen-cell-label-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 3H5a2 2 0 0 0-2 2v3" />
                <path d="M16 3h3a2 2 0 0 1 2 2v3" />
                <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
                <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
              </svg>
              <span>{cellId || 'Cell'}</span>
            </span>
            <div className="fullscreen-mode-switch">
              <button type="button" className={`fullscreen-mode-button${editMode === 'value' ? ' is-active' : ''}`} data-mode="value" title={t("overlay.editValue")} onClick={() => handleSetMode('value')}>{t("label.value")}</button>
              <button type="button" className={`fullscreen-mode-button${editMode === 'formula' ? ' is-active' : ''}`} data-mode="formula" title={t("overlay.editFormula")} onClick={() => handleSetMode('formula')}>{t("label.formula")}</button>
            </div>
            <div className="fullscreen-preview-toggle">
              <span className="fullscreen-preview-label">{t("action.preview")}</span>
              <button type="button" className="fullscreen-edit-toggle" title={t("action.edit")} aria-label={t("action.edit")} onClick={handleEdit}>
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
                </svg>
              </button>
            </div>
            <div className="fullscreen-inline-controls">
              <label className="fullscreen-inline-field">
                <span className="fullscreen-inline-label">{t("label.promptType")}</span>
                <OverlayDropdown className="fullscreen-inline-dropdown" value={aiResultMode} disabled={aiResultModeDisabled} onChange={handleAIResultModeSelect} options={[{
                value: 'none',
                label: 'Plain'
              }, {
                value: 'value',
                label: 'Value'
              }, {
                value: 'list',
                label: 'List'
              }, {
                value: 'table',
                label: 'Table'
              }]} />
              </label>
            </div>
            <button type="button" className="fullscreen-md-button" data-cmd="heading" title={t("overlay.heading")} onClick={() => handleMarkdownCommand('heading')}>{t("overlay.h")}</button>
            <button type="button" className="fullscreen-md-button" data-cmd="bold" title={t("action.bold")} onClick={() => handleMarkdownCommand('bold')}>{t("overlay.b")}</button>
            <button type="button" className="fullscreen-md-button" data-cmd="italic" title={t("action.italic")} onClick={() => handleMarkdownCommand('italic')}>{t("overlay.i")}</button>
            <button type="button" className="fullscreen-md-button" data-cmd="list" title={t("action.bulletList")} onClick={() => handleMarkdownCommand('list')}>{t("overlay.list")}</button>
            <button type="button" className="fullscreen-md-button" data-cmd="link" title={t("action.link")} onClick={() => handleMarkdownCommand('link')}>{t("action.link")}</button>
            <button type="button" className="fullscreen-md-button" data-cmd="code" title={t("action.code")} onClick={() => handleMarkdownCommand('code')}>{t("action.code")}</button>
          </div>
          <div className="fullscreen-toolbar-group">
            <button type="button" className="app-dialog-button app-dialog-button-primary fullscreen-save" title={t("action.saveAndClose")} aria-label={t("action.saveAndClose")} onClick={handleSave}>{t("action.saveAndClose")}</button>
            <button type="button" className="app-dialog-button fullscreen-close" title={t("action.discardAndClose")} aria-label={t("action.discardAndClose")} onClick={handleClose}>{t("action.discardAndClose")}</button>
          </div>
        </div>
        <div className="fullscreen-content">
          <div className="fullscreen-pane fullscreen-pane-editor">
            <div className="fullscreen-pane-title">{t("overlay.markdown")}</div>
            <div className="mention-token-textarea-shell fullscreen-editor-shell">
              <div className="mention-token-input-mirror fullscreen-editor-mention-mirror" aria-hidden="true" />
              <textarea ref={editorRef} className="fullscreen-editor" spellCheck={false} defaultValue={draftValue} onInput={event => {
              const app = appRef?.current;
              const nextValue = String(event.currentTarget.value || '');
              if (app && typeof app.setFullscreenDraft === 'function') {
                app.setFullscreenDraft(nextValue);
              }
              if (app && app.fullscreenIsEditing === true && typeof app.updateMentionAutocomplete === 'function') {
                app.updateMentionAutocomplete(event.currentTarget);
              }
            }} onBlur={() => {
              const app = appRef?.current;
              if (app && typeof app.hideMentionAutocompleteSoon === 'function') {
                app.hideMentionAutocompleteSoon();
              }
            }} />
            </div>
          </div>
          <div className="fullscreen-pane fullscreen-pane-preview">
            <div className="fullscreen-pane-title">{t("action.preview")}</div>
            <div ref={previewRef} className="fullscreen-preview" />
          </div>
        </div>
      </div>
    </div>;
}
export function WorkbookMentionAutocomplete({
  workbookUiState,
  appRef
}) {
  const ui = workbookUiState && workbookUiState.mentionAutocompleteUi ? workbookUiState.mentionAutocompleteUi : null;
  const overlayUi = workbookUiState && workbookUiState.editorOverlayUi ? workbookUiState.editorOverlayUi : null;
  if (overlayUi && overlayUi.visible && ui && ui.visible) return null;
  const style = ui ? {
    display: ui.visible ? 'block' : 'none',
    left: `${Number(ui.left || 0)}px`,
    top: `${Number(ui.top || 0)}px`,
    minWidth: `${Number(ui.minWidth || 0)}px`
  } : {
    display: 'none'
  };
  const items = ui && Array.isArray(ui.items) ? ui.items : [];
  return <div className={`mention-autocomplete${ui && ui.sourceKind === 'overlay' ? ' is-overlay-editor' : ''}${ui && ui.sourceKind === 'fullscreen' ? ' is-fullscreen-editor' : ''}`} style={style}>
      <div className="mention-autocomplete-list">
        {items.map((item, index) => <button key={`${item.token || item.label || 'item'}:${index}`} type="button" className={`mention-autocomplete-item${ui && ui.activeIndex === index ? ' active' : ''}`} data-index={String(index)} onMouseDown={event => {
        event.preventDefault();
        event.stopPropagation();
        if (!appRef || !appRef.current) return;
        appRef.current.applyMentionAutocompleteSelection(index);
      }}>
            {item.label}
          </button>)}
      </div>
    </div>;
}
export function WorkbookFormulaAutocomplete({
  workbookUiState,
  appRef
}) {
  const ui = workbookUiState && workbookUiState.formulaAutocompleteUi ? workbookUiState.formulaAutocompleteUi : null;
  const mentionUi = workbookUiState && workbookUiState.mentionAutocompleteUi ? workbookUiState.mentionAutocompleteUi : null;
  if (mentionUi && mentionUi.visible && ui && ui.visible) return null;
  const style = ui ? {
    display: ui.visible ? 'block' : 'none',
    left: `${Number(ui.left || 0)}px`,
    top: `${Number(ui.top || 0)}px`,
    minWidth: `${Number(ui.minWidth || 0)}px`
  } : {
    display: 'none'
  };
  const items = ui && Array.isArray(ui.items) ? ui.items : [];
  return <div className={`formula-autocomplete${ui && ui.sourceKind === 'formula-bar' ? ' is-formula-bar' : ''}${ui && ui.sourceKind === 'overlay' ? ' is-overlay-editor' : ''}${ui && ui.sourceKind === 'fullscreen' ? ' is-fullscreen-editor' : ''}`} style={style}>
      <div className="formula-autocomplete-list">
        {items.map((item, index) => <button key={`${item.name || item.signature || 'formula'}:${index}`} type="button" className={`formula-autocomplete-item${ui && ui.activeIndex === index ? ' active' : ''}`} data-index={String(index)} onMouseDown={event => {
        event.preventDefault();
        event.stopPropagation();
        if (!appRef || !appRef.current) return;
        appRef.current.applyFormulaAutocompleteSelection(index);
      }}>
            <span className="formula-autocomplete-item-name">
              {item.name}
            </span>
            <span className="formula-autocomplete-item-signature">
              {item.signatureSuffix || item.signature}
            </span>
            <span className="formula-autocomplete-item-summary">
              {item.summary}
            </span>
          </button>)}
      </div>
    </div>;
}
