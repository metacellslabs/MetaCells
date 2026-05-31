import { t } from "../../../i18n/index.js";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rpc } from '../../../../../lib/rpc-client.js';
import { subscribeServerEvents } from '../../../../../lib/transport/ws-client.js';
import { buildAppAuthAssetUrl } from '../../../../../lib/auth-client.js';
import { isAttachmentSourceValue } from '../../../../engine/attachment-source.js';
import {
  ATTACHMENT_CONTENT_STATUSES,
  RUNTIME_STATUS_CODES,
  isRuntimeInvocationPending,
  runtimeStatusText,
} from '../../../../lib/cell-state.js';
import {
  buildInteractAttachmentMedia,
  buildInteractArtifactPreviewDescriptor,
  buildInteractPreviewMediaUrl,
  isInteractPreviewPending,
} from '../actions/interact-preview-helpers.js';
const DEFAULT_ACTOR_ID = 'local-user';
const INTERACT_PREVIEW_KINDS = Object.freeze({
  PROGRESS: 'progress',
});
function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function normalizeRequests(items) {
  return Array.isArray(items) ? items.filter(item => {
    const source = asObject(item);
    const payload = asObject(source.payload);
    return !!(payload.interaction && typeof payload.interaction === 'object');
  }) : [];
}
function buildOriginLabel(request) {
  const source = asObject(request);
  const payload = asObject(source.payload);
  const originLabel = String(payload.originLabel || '').trim();
  if (originLabel) return originLabel;
  const sheetId = String(source.sheetId || '').trim();
  const cellId = String(source.cellId || '').trim().toUpperCase();
  return sheetId && cellId ? `${sheetId}!${cellId}` : cellId || '';
}
function buildSourceLabel(request) {
  const source = asObject(request);
  const cellId = String(source.cellId || '').trim().toUpperCase();
  if (cellId) return `Source cell ${cellId}`;
  return buildOriginLabel(request) || 'Source cell';
}
function isPlainCellFormula(value) {
  return /^@?[A-Z]+[0-9]+$/i.test(String(value || '').trim());
}
function isNoisyInteractMessage(value) {
  const text = String(value || '').trim();
  return /^Wrapped formula:/i.test(text) && /Please review these inputs first/i.test(text);
}
function normalizeReviewText(
  value,
  fallback = runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
) {
  const text = String(value || '').trim();
  if (!text) return fallback;
  const normalized = text.toLowerCase();
  if (normalized === 'waiting for review') return runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT);
  if (normalized === 'waiting for file attachment') return 'Open preview';
  if (normalized === 'waiting for confirmation') return runtimeStatusText(RUNTIME_STATUS_CODES.CONFIRM_OR_CANCEL);
  if (normalized === 'preview is being prepared') return 'Open preview';
  if (isAttachmentSourceValue(text)) return fallback;
  return text;
}
function isPlaceholderPreviewText(value) {
  return new RegExp(
    `^(?:${runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT)}|Open preview|Load preview|${runtimeStatusText(RUNTIME_STATUS_CODES.ADD_FILE)})$`,
    'i',
  ).test(String(value || '').trim());
}
function isInteractRequestBusy(request) {
  const source = asObject(request);
  const payload = asObject(source.payload);
  const interaction = asObject(payload.interaction);
  const preview = asObject(interaction.preview);
  const statusCode = String(source.statusCode || source.runtimeStatusCode || '').trim();
  const kind = String(preview.kind || '').trim().toLowerCase();
  const statusText = String(source.statusText || '').trim();
  return !!(
    isRuntimeInvocationPending(source) ||
    isInteractPreviewPending(preview) ||
    kind === INTERACT_PREVIEW_KINDS.PROGRESS ||
    statusCode === RUNTIME_STATUS_CODES.UPDATING_PREVIEW ||
    statusText === runtimeStatusText(RUNTIME_STATUS_CODES.UPDATING_PREVIEW)
  );
}
function buildPreviewMedia(preview) {
  return buildInteractPreviewMediaUrl(preview, {
    authorizeUrl: buildAppAuthAssetUrl,
  });
}
function formatChatMessage(item) {
  const source = asObject(item);
  const text = String(source.text || '').trim();
  if (isNoisyInteractMessage(text)) return '';
  if (text) return text;
  if (source.kind === INTERACT_PREVIEW_KINDS.PROGRESS) {
    return runtimeStatusText(RUNTIME_STATUS_CODES.UPDATING_PREVIEW);
  }
  return '';
}
function buildRequestPreviewText(request) {
  const source = asObject(request);
  const payload = asObject(source.payload);
  const interaction = asObject(payload.interaction);
  const chat = Array.isArray(interaction.chat) ? interaction.chat : [];
  for (let index = chat.length - 1; index >= 0; index -= 1) {
    const text = formatChatMessage(chat[index]);
    if (text) return text;
  }
  const preview = asObject(interaction.preview);
  return normalizeReviewText(
    preview.displayValue || preview.value || source.statusText,
    runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
  );
}
function buildSlotSummary(slots) {
  const items = normalizeSlotItems(slots).filter(slot => slot && slot.label).slice(0, 2).map(slot => `${slot.label}: ${slot.value || '...'}`);
  return items.join('  •  ').trim();
}
function inferRequestTitle(preview, wrappedFormula) {
  const kind = String(preview && preview.kind ? preview.kind : '').trim().toLowerCase();
  const formula = String(wrappedFormula || '').trim().toLowerCase();
  const attachment = asObject(preview && preview.attachment);
  const type = String(attachment.type || '').trim().toLowerCase();
  const generatedAs = String(attachment.generatedAs || '').trim().toUpperCase();
  if (kind === 'html' || generatedAs === 'WEBSITE' || type.indexOf('text/html') === 0 || formula.indexOf('webpage') >= 0 || formula.indexOf('website') >= 0 || /^@?[A-Z]+[0-9]+$/i.test(String(wrappedFormula || '').trim())) {
    return 'Generated page';
  }
  if (kind === 'image') return 'Generated image';
  if (kind === 'video') return 'Generated video';
  return 'Generated result';
}
function formatKindLabel(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return '';
  if (normalized === 'runtime-step') return 'Run step';
  if (normalized === 'ai-value') return 'AI value';
  if (normalized === 'attachment') return 'Preview';
  return normalized.split(/[-_\s]+/).filter(Boolean).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
}
function buildRequestCardSummary(request) {
  const source = asObject(request);
  const payload = asObject(source.payload);
  const interaction = asObject(payload.interaction);
  const preview = asObject(interaction.preview);
  const wrappedFormula = String(interaction.wrappedFormulaSource || interaction.effectiveFormulaSource || '').trim();
  const previewText = normalizeReviewText(preview.displayValue || preview.value, '');
  const thumbnailUrl = buildPreviewMedia(preview);
  const thumbnailKind = String(preview.kind || '').trim().toLowerCase();
  const previewPending = isInteractPreviewPending(preview);
  const slotSummary = buildSlotSummary(interaction.slots);
  const kindLabel = thumbnailUrl ? formatKindLabel(preview.kind) : '';
  const sourceLabel = buildSourceLabel(request);
  const statusText = normalizeReviewText(
    source.statusText,
    runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
  );
  const title = inferRequestTitle(preview, wrappedFormula);
  const headline = thumbnailUrl && previewText && !isPlaceholderPreviewText(previewText) ? previewText : statusText === runtimeStatusText(RUNTIME_STATUS_CODES.UPDATING_PREVIEW) ? runtimeStatusText(RUNTIME_STATUS_CODES.UPDATING_PREVIEW) : previewPending || isPlaceholderPreviewText(previewText) ? 'Open to review' : previewText || statusText;
  const isCellReference = isPlainCellFormula(wrappedFormula);
  if (isCellReference) {
    return {
      kindLabel,
      title,
      headline,
      detail: sourceLabel,
      thumbnailUrl,
      thumbnailKind
    };
  }
  if (wrappedFormula) {
    return {
      kindLabel,
      title,
      headline: slotSummary || headline,
      detail: sourceLabel,
      thumbnailUrl,
      thumbnailKind
    };
  }
  return {
    kindLabel,
    title,
    headline,
    detail: slotSummary || sourceLabel,
    thumbnailUrl,
    thumbnailKind
  };
}
function normalizeSlotItems(slots) {
  return (Array.isArray(slots) ? slots : []).map((slot, index) => {
    const item = asObject(slot);
    const slotId = String(item.id || `slot-${index}`);
    const label = String(item.label || slotId || `Arg ${index + 1}`).trim();
    const value = String(item.effectiveValue == null ? item.baseValue == null ? '' : item.baseValue : item.effectiveValue).trim();
    const changed = String(item.effectiveValue || '') !== String(item.baseValue || '');
    return {
      id: slotId,
      label,
      value,
      changed,
      attachment: asObject(item.attachment)
    };
  });
}
function buildAttachmentMedia(attachment) {
  return buildInteractAttachmentMedia(attachment, {
    authorizeUrl: buildAppAuthAssetUrl,
  });
}
function buildArtifactPreviewDescriptor(preview) {
  return buildInteractArtifactPreviewDescriptor(preview, {
    authorizeUrl: buildAppAuthAssetUrl,
  });
}
function authorizeHtmlAssetUrls(html) {
  return String(html || '').replace(/\b(src|href)\s*=\s*(["'])(\/artifacts\/[^"'?#\s]+(?:\?[^"']*)?(?:#[^"']*)?)\2/gi, (match, attr, quote, url) => {
    const authorizedUrl = buildAppAuthAssetUrl(url);
    return `${attr}=${quote}${authorizedUrl || url}${quote}`;
  });
}
function renderArtifactPreviewContent(descriptor, contentState, fullscreen) {
  if (!descriptor) return null;
  const className = fullscreen ? 'interact-panel__artifact-fullscreen-body' : 'interact-panel__artifact-body';
  if (descriptor.pending) {
    return <div className={`${className} interact-panel__artifact-placeholder`}>{t("action.loadPreview")}</div>;
  }
  if (descriptor.kind === 'html') {
    const body = String(descriptor.inlineContent || (contentState && contentState.status === ATTACHMENT_CONTENT_STATUSES.READY ? contentState.body : ''));
    if (!body && contentState && contentState.status === ATTACHMENT_CONTENT_STATUSES.LOADING) {
      return <div className={`${className} interact-panel__artifact-placeholder`}>{t("state.loadingPreview")}</div>;
    }
    if (!body && contentState && contentState.status === ATTACHMENT_CONTENT_STATUSES.ERROR) {
      return <div className={`${className} interact-panel__artifact-placeholder`}>{contentState.body || 'Failed to load preview'}</div>;
    }
    if (!body) {
      return <div className={`${className} interact-panel__artifact-placeholder`}>{t("state.htmlPreviewUnavailable")}</div>;
    }
    return <iframe className={`${className} interact-panel__artifact-frame`} title={descriptor.title || 'HTML preview'} srcDoc={authorizeHtmlAssetUrls(body)} sandbox="" />;
  }
  if (descriptor.kind === 'image' && descriptor.url) {
    return <div className={`${className} interact-panel__artifact-media-button`}>
        <img className="interact-panel__artifact-media" src={descriptor.url} alt="" />
      </div>;
  }
  if (descriptor.kind === 'video' && descriptor.url) {
    return <video className={`${className} interact-panel__artifact-media`} src={descriptor.url} controls playsInline preload="metadata" />;
  }
  if (descriptor.kind === 'pdf' && descriptor.url) {
    return <iframe className={`${className} interact-panel__artifact-frame`} title={descriptor.title || 'PDF preview'} src={descriptor.url} />;
  }
  if (descriptor.kind === 'text') {
    const body = String(descriptor.inlineContent || (contentState && contentState.status === ATTACHMENT_CONTENT_STATUSES.READY ? contentState.body : ''));
    if (!body && contentState && contentState.status === ATTACHMENT_CONTENT_STATUSES.LOADING) {
      return <div className={`${className} interact-panel__artifact-placeholder`}>{t("state.loadingPreview")}</div>;
    }
    if (!body && contentState && contentState.status === ATTACHMENT_CONTENT_STATUSES.ERROR) {
      return <div className={`${className} interact-panel__artifact-placeholder`}>{contentState.body || 'Failed to load preview'}</div>;
    }
    return <pre className={`${className} interact-panel__artifact-text`}>{body || 'Text preview is unavailable'}</pre>;
  }
  return <div className={`${className} interact-panel__artifact-placeholder`}>{t("state.previewUnavailable")}</div>;
}
export function WorkbookInteractPanel({
  workbookUiState,
  appRef
}) {
  const [requests, setRequests] = useState([]);
  const [busyRequestId, setBusyRequestId] = useState('');
  const [draft, setDraft] = useState('');
  const [errorText, setErrorText] = useState('');
  const [activeRequestId, setActiveRequestId] = useState('');
  const [artifactContentState, setArtifactContentState] = useState({
    key: '',
    status: ATTACHMENT_CONTENT_STATUSES.IDLE,
    body: ''
  });
  const [fullscreenArtifact, setFullscreenArtifact] = useState(null);
  const messagesRef = useRef(null);
  const app = appRef && appRef.current ? appRef.current : null;
  const sheetDocumentId = String(app && app.sheetDocumentId ? app.sheetDocumentId : '').trim();
  const visibleSheetId = String(workbookUiState && workbookUiState.visibleSheetId ? workbookUiState.visibleSheetId : '').trim();
  const loadRequests = useCallback(() => {
    if (!sheetDocumentId) {
      setRequests([]);
      return Promise.resolve([]);
    }
    setErrorText('');
    return rpc('actions.listPending', {
      actorId: DEFAULT_ACTOR_ID,
      sheetDocumentId
    }).then(items => {
      const nextRequests = normalizeRequests(items);
      setRequests(nextRequests);
      setActiveRequestId(current => {
        if (current && nextRequests.some(item => String(item && item._id ? item._id : '') === current)) {
          return current;
        }
        return '';
      });
      return nextRequests;
    }).catch(error => {
      console.error('Failed to load interact requests', error);
      setRequests([]);
      setErrorText(error.reason || error.message || 'Failed to load review requests');
      return [];
    });
  }, [sheetDocumentId]);
  useEffect(() => {
    loadRequests();
  }, [loadRequests]);
  useEffect(() => {
    const unsubscribe = subscribeServerEvents(message => {
      const event = message && message.type === 'server.event' && message.event && typeof message.event === 'object' ? message.event : null;
      if (!event || String(event.scope || '') !== 'actions') return;
      const payload = asObject(event.payload);
      const request = asObject(payload.request);
      if (String(request.sheetDocumentId || '').trim() && String(request.sheetDocumentId || '').trim() !== sheetDocumentId) {
        return;
      }
      loadRequests();
    });
    return unsubscribe;
  }, [loadRequests, sheetDocumentId]);
  const activeRequest = useMemo(() => {
    if (!requests.length || !activeRequestId) return null;
    return requests.find(item => String(item && item._id ? item._id : '') === activeRequestId) || null;
  }, [activeRequestId, requests]);
  const interaction = asObject(activeRequest && activeRequest.payload && activeRequest.payload.interaction);
  const preview = asObject(interaction.preview);
  const slots = Array.isArray(interaction.slots) ? interaction.slots : [];
  const chat = Array.isArray(interaction.chat) ? interaction.chat : [];
  const isBusy = isInteractRequestBusy(activeRequest);
  const previewKind = String(preview.kind || '').trim().toLowerCase();
  const previewMediaUrl = buildPreviewMedia(preview);
  const artifactPreview = useMemo(() => buildArtifactPreviewDescriptor(preview), [preview]);
  const artifactPreviewKey = useMemo(() => {
    if (!artifactPreview) return '';
    return [activeRequestId, String(preview.iteration || ''), artifactPreview.kind, artifactPreview.contentArtifactId, artifactPreview.inlineContent ? String(artifactPreview.inlineContent).length : '', artifactPreview.url].join(':');
  }, [activeRequestId, artifactPreview, preview.iteration]);
  const normalizedSlots = useMemo(() => normalizeSlotItems(slots), [slots]);
  const wrappedFormula = String(interaction.wrappedFormulaSource || interaction.effectiveFormulaSource || '').trim();
  const previewText = normalizeReviewText(preview.displayValue || preview.value || 'Open preview', 'Open preview');
  const activeStatusText = normalizeReviewText(
    activeRequest && activeRequest.statusText,
    runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
  );
  const activeSourceLabel = buildSourceLabel(activeRequest);
  const visibleChat = useMemo(() => chat.map((item, index) => ({
    item,
    index,
    messageText: formatChatMessage(item),
    role: String(item && item.role ? item.role : 'assistant').toLowerCase()
  })).filter(item => item.messageText), [chat]);
  useEffect(() => {
    if (!activeRequestId) return;
    const node = messagesRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [activeRequestId, chat.length, previewKind, previewMediaUrl, previewText]);
  useEffect(() => {
    if (!activeRequest) {
      setDraft('');
      setFullscreenArtifact(null);
    }
  }, [activeRequest]);
  useEffect(() => {
    if (!artifactPreview || !artifactPreviewKey) {
      setArtifactContentState({
        key: '',
        status: ATTACHMENT_CONTENT_STATUSES.IDLE,
        body: ''
      });
      return;
    }
    if (artifactPreview.inlineContent || !artifactPreview.contentArtifactId) {
      setArtifactContentState({
        key: artifactPreviewKey,
        status: artifactPreview.inlineContent
          ? ATTACHMENT_CONTENT_STATUSES.READY
          : ATTACHMENT_CONTENT_STATUSES.IDLE,
        body: artifactPreview.inlineContent || ''
      });
      return;
    }
    let cancelled = false;
    setArtifactContentState({
      key: artifactPreviewKey,
      status: ATTACHMENT_CONTENT_STATUSES.LOADING,
      body: ''
    });
    rpc('artifacts.get', artifactPreview.contentArtifactId).then(artifact => {
      if (cancelled) return;
      setArtifactContentState({
        key: artifactPreviewKey,
        status: ATTACHMENT_CONTENT_STATUSES.READY,
        body: String(artifact && artifact.text || '')
      });
    }).catch(error => {
      if (cancelled) return;
      setArtifactContentState({
        key: artifactPreviewKey,
        status: ATTACHMENT_CONTENT_STATUSES.ERROR,
        body: String(error && (error.reason || error.message) ? error.reason || error.message : 'Failed to load preview')
      });
    });
    return () => {
      cancelled = true;
    };
  }, [artifactPreview, artifactPreviewKey]);
  useEffect(() => {
    if (!fullscreenArtifact) return undefined;
    const handleKeydown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setFullscreenArtifact(null);
      }
    };
    document.addEventListener('keydown', handleKeydown);
    return () => document.removeEventListener('keydown', handleKeydown);
  }, [fullscreenArtifact]);
  const handleOpenRequest = useCallback(requestId => {
    setActiveRequestId(String(requestId || '').trim());
    setErrorText('');
  }, []);
  const handleBack = useCallback(() => {
    setActiveRequestId('');
    setDraft('');
    setErrorText('');
  }, []);
  const handleSend = useCallback(async () => {
    const requestId = String(activeRequest && activeRequest._id ? activeRequest._id : '').trim();
    const nextDraft = String(draft || '').trim();
    if (!requestId || !nextDraft) return;
    setBusyRequestId(requestId);
    setErrorText('');
    try {
      await rpc('actions.respond', {
        requestId,
        actorId: DEFAULT_ACTOR_ID,
        decision: 'message',
        message: nextDraft,
        channel: 'desktop'
      });
      setDraft('');
      await loadRequests();
    } catch (error) {
      console.error('Failed to send interact message', error);
      setErrorText(error.reason || error.message || 'Failed to send message');
    } finally {
      setBusyRequestId('');
    }
  }, [activeRequest, draft, loadRequests]);
  const handleResolve = useCallback(async decision => {
    const requestId = String(activeRequest && activeRequest._id ? activeRequest._id : '').trim();
    if (!requestId) return;
    setBusyRequestId(requestId);
    setErrorText('');
    try {
      await rpc('actions.respond', {
        requestId,
        actorId: DEFAULT_ACTOR_ID,
        decision,
        channel: 'desktop'
      });
      setDraft('');
      await loadRequests();
    } catch (error) {
      console.error('Failed to resolve interact request', error);
      setErrorText(error.reason || error.message || 'Failed to update request');
    } finally {
      setBusyRequestId('');
    }
  }, [activeRequest, loadRequests]);
  const handleOpenOrigin = useCallback(() => {
    const targetSheetId = String(activeRequest && activeRequest.sheetId ? activeRequest.sheetId : '').trim();
    const targetCellId = String(activeRequest && activeRequest.cellId ? activeRequest.cellId : '').trim().toUpperCase();
    const currentApp = appRef && appRef.current ? appRef.current : null;
    if (!currentApp || !targetSheetId || !targetCellId) return;
    if (typeof currentApp.switchToSheet === 'function') {
      currentApp.switchToSheet(targetSheetId);
    }
    window.requestAnimationFrame(() => {
      const nextApp = appRef && appRef.current ? appRef.current : null;
      if (!nextApp) return;
      if (typeof nextApp.ensureGridCapacityForCellIds === 'function') {
        nextApp.ensureGridCapacityForCellIds([targetCellId]);
      }
      const element = typeof nextApp.getCellElement === 'function' ? nextApp.getCellElement(targetCellId) : null;
      const input = typeof nextApp.getCellInput === 'function' ? nextApp.getCellInput(targetCellId) : null;
      const target = element || input || null;
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
          inline: 'center'
        });
      }
      if (input && typeof input.focus === 'function') {
        input.focus();
      }
    });
  }, [activeRequest, appRef]);
  const activeArtifactContentState = artifactContentState.key === artifactPreviewKey ? artifactContentState : {
    key: artifactPreviewKey,
    status: ATTACHMENT_CONTENT_STATUSES.IDLE,
    body: ''
  };
  if (!requests.length) return null;
  return <aside className="interact-panel" aria-label={activeRequest ? 'Formula review chat' : 'Formula review list'}>
      {activeRequest ? <>
          <div className="interact-panel__head interact-panel__head--chat">
            <button type="button" className="interact-panel__button interact-panel__button--back" onClick={handleBack}>{t("action.back")}</button>
            <div className="interact-panel__title-wrap">
              <h2 className="interact-panel__title">{t("review.generatedResult")}</h2>
              <div className="interact-panel__meta">
                <button type="button" className="interact-panel__link" onClick={handleOpenOrigin}>
                  {activeSourceLabel}
                </button>
              </div>
            </div>
          </div>
          <div className="interact-panel__status-row">
            <span className="interact-panel__status">
              {activeStatusText}
            </span>
            {errorText ? <span className="interact-panel__error">{errorText}</span> : null}
          </div>

          <div ref={messagesRef} className="interact-panel__messages">
            <div className="interact-panel__message-row interact-panel__message-row--assistant">
              <div className="interact-panel__bubble interact-panel__bubble--preview">
                <div className="interact-panel__bubble-meta">{t("action.preview")}</div>
                {wrappedFormula ? isPlainCellFormula(wrappedFormula) ? null : <div className="interact-panel__quote">
                      <div className="interact-panel__quote-label">{t("label.sourceFormula")}</div>
                      <div className="interact-panel__quote-text">{wrappedFormula}</div>
                    </div> : null}
                {normalizedSlots.length ? <div className="interact-panel__quote-fields">
                    {normalizedSlots.map(slot => <div key={slot.id} className={`interact-panel__quote-field${slot.changed ? ' is-changed' : ''}`}>
                        <div className="interact-panel__quote-label">{slot.label}</div>
                        {(() => {
                  const media = buildAttachmentMedia(slot.attachment);
                  if (!media) return null;
                  if (media.kind === 'image') {
                    return <img className="interact-panel__quote-media" src={media.url} alt="" />;
                  }
                  if (media.kind === 'video') {
                    return <video className="interact-panel__quote-media" src={media.url} controls playsInline />;
                  }
                  return null;
                })()}
                        <div className="interact-panel__quote-value">{slot.value || ' '}</div>
                      </div>)}
                  </div> : null}
                {artifactPreview ? <div className="interact-panel__quote interact-panel__artifact">
                    <div className="interact-panel__artifact-head">
                      <div className="interact-panel__quote-label">{t("action.preview")}</div>
                      <button type="button" className="interact-panel__artifact-fullscreen" onClick={() => setFullscreenArtifact(artifactPreview)} disabled={artifactPreview.pending} title={t("action.openFullscreen")} aria-label={t("action.openArtifactFullscreen")}>
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M8 3H3v5" />
                          <path d="M16 3h5v5" />
                          <path d="M21 16v5h-5" />
                          <path d="M8 21H3v-5" />
                        </svg>
                      </button>
                    </div>
                    <div className="interact-panel__artifact-preview" role="button" tabIndex={artifactPreview.pending ? -1 : 0} onClick={() => {
                if (!artifactPreview.pending) setFullscreenArtifact(artifactPreview);
              }} onKeyDown={event => {
                if (artifactPreview.pending) return;
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  setFullscreenArtifact(artifactPreview);
                }
              }}>
                      {renderArtifactPreviewContent(artifactPreview, activeArtifactContentState, false)}
                    </div>
                    {previewText ? <div className="interact-panel__quote-text">{previewText}</div> : null}
                  </div> : previewKind === 'image' || previewKind === 'video' || previewText && !isPlaceholderPreviewText(previewText) ? <div className="interact-panel__quote">
                    <div className="interact-panel__quote-label">{t("action.preview")}</div>
                    {previewKind === 'image' && previewMediaUrl ? <img className="interact-panel__bubble-media" src={previewMediaUrl} alt="" /> : null}
                    {previewKind === 'video' && previewMediaUrl ? <video className="interact-panel__bubble-media" src={previewMediaUrl} controls playsInline /> : null}
                    {previewText ? <div className="interact-panel__quote-text">{previewText}</div> : null}
                  </div> : null}
              </div>
            </div>

            {visibleChat.length ? visibleChat.map(({
          item,
          index,
          messageText,
          role
        }) => {
          return <div key={`${role}:${index}`} className={`interact-panel__message-row interact-panel__message-row--${role}`}>
                    <div className={`interact-panel__bubble interact-panel__bubble--${role}`}>
                      <div className="interact-panel__message-text">{messageText}</div>
                    </div>
                  </div>;
        }) : <div className="interact-panel__message-row interact-panel__message-row--assistant">
                <div className="interact-panel__bubble interact-panel__bubble--assistant interact-panel__bubble--empty">{t("review.prompt")}</div>
              </div>}
          </div>

          <form className="interact-panel__composer" onSubmit={event => {
        event.preventDefault();
        if (busyRequestId) return;
        handleSend();
      }}>
            <div className="interact-panel__composer-main">
              <textarea className="interact-panel__input" value={draft} onChange={event => setDraft(event.target.value)} placeholder={t("field.message")} rows={2} disabled={busyRequestId === String(activeRequest._id || '')} />
              <button type="submit" className="interact-panel__button interact-panel__button--send" disabled={!String(draft || '').trim() || busyRequestId === String(activeRequest._id || '')}>{t("action.send")}</button>
            </div>
            <div className="interact-panel__actions">
              <button type="button" className="interact-panel__button interact-panel__button--primary" onClick={() => handleResolve('confirm')} disabled={busyRequestId === String(activeRequest._id || '') || isBusy}>{t("action.confirm")}</button>
              <button type="button" className="interact-panel__button" onClick={() => handleResolve('cancel')} disabled={busyRequestId === String(activeRequest._id || '')}>{t("action.cancel")}</button>
            </div>
          </form>
          {fullscreenArtifact ? <div className="interact-panel__artifact-fullscreen-overlay" role="dialog" aria-modal="true" aria-label={fullscreenArtifact.title || 'Artifact preview'} onClick={event => {
        if (event.target === event.currentTarget) {
          setFullscreenArtifact(null);
        }
      }}>
              <div className="interact-panel__artifact-fullscreen-panel">
                <div className="interact-panel__artifact-fullscreen-head">
                  <div className="interact-panel__artifact-fullscreen-title">
                    {fullscreenArtifact.title || 'Generated artifact'}
                  </div>
                  <button type="button" className="interact-panel__artifact-fullscreen-close" onClick={() => setFullscreenArtifact(null)} aria-label={t("action.closeFullscreenPreview")}>{t("action.closeX")}</button>
                </div>
                {renderArtifactPreviewContent(fullscreenArtifact, activeArtifactContentState, true)}
              </div>
            </div> : null}
        </> : <>
          <div className="interact-panel__head">
            <div className="interact-panel__title-wrap">
              <h2 className="interact-panel__title">{t("review.requests")}</h2>
              <div className="interact-panel__meta">
                <span>{requests.length}{t("review.toDecide")}</span>
                {errorText ? <span className="interact-panel__error">{errorText}</span> : null}
              </div>
            </div>
          </div>

          <div className="interact-panel__request-list" role="list" aria-label={t("review.openRequests")}>
            {requests.map((item, index) => {
          const requestId = String(item && item._id ? item._id : '');
          const summary = buildRequestCardSummary(item);
          return <button key={requestId || `request-${index}`} type="button" className={`interact-panel__request-item${summary.thumbnailUrl ? ' has-preview' : ''}`} onClick={() => handleOpenRequest(requestId)}>
                  {summary.thumbnailUrl ? <div className="interact-panel__request-preview" aria-hidden="true">
                      {summary.thumbnailKind === 'video' ? <video className="interact-panel__request-preview-media" src={summary.thumbnailUrl} muted playsInline preload="metadata" /> : <img className="interact-panel__request-preview-media" src={summary.thumbnailUrl} alt="" />}
                    </div> : null}
                  <div className="interact-panel__request-main">
                    <div className="interact-panel__request-top">
                      <div className="interact-panel__request-title">
                        {summary.title || 'Generated result'}
                      </div>
                      {summary.kindLabel ? <span className="interact-panel__request-kind">{summary.kindLabel}</span> : null}
                    </div>
                    <div className="interact-panel__request-headline">
                      {summary.headline || runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT)}
                    </div>
                    {summary.detail ? <div className="interact-panel__request-detail">{summary.detail}</div> : null}
                  </div>
                </button>;
        })}
          </div>
        </>}
    </aside>;
}
