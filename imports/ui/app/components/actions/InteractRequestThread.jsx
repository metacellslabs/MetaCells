import { t } from "../../../i18n/index.js";
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildAppAuthAssetUrl } from '../../../../../lib/auth-client.js';
import { rpc } from '../../../../../lib/rpc-client.js';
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
} from './interact-preview-helpers.js';
const INTERACT_PREVIEW_KINDS = Object.freeze({
  PROGRESS: 'progress',
});
function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
export function buildInteractRequestOriginLabel(request) {
  const source = asObject(request);
  const payload = asObject(source.payload);
  const originLabel = String(payload.originLabel || '').trim();
  if (originLabel) return originLabel;
  const sheetId = String(source.sheetId || '').trim();
  const cellId = String(source.cellId || '').trim().toUpperCase();
  return sheetId && cellId ? `${sheetId}!${cellId}` : cellId || '';
}
export function buildInteractRequestSourceLabel(request) {
  const source = asObject(request);
  const cellId = String(source.cellId || '').trim().toUpperCase();
  if (cellId) return `Source cell ${cellId}`;
  return buildInteractRequestOriginLabel(request) || 'Source cell';
}
function isPlainCellFormula(value) {
  return /^@?[A-Z]+[0-9]+$/i.test(String(value || '').trim());
}
function isNoisyInteractMessage(value) {
  const text = String(value || '').trim();
  return /^Wrapped formula:/i.test(text) && /Please review these inputs first/i.test(text);
}
export function normalizeInteractReviewText(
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
export function isInteractRequestBusy(request) {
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
export function formatInteractChatMessage(item) {
  const source = asObject(item);
  const text = String(source.text || '').trim();
  if (isNoisyInteractMessage(text)) return '';
  if (text) return text;
  if (source.kind === INTERACT_PREVIEW_KINDS.PROGRESS) {
    return runtimeStatusText(RUNTIME_STATUS_CODES.UPDATING_PREVIEW);
  }
  return '';
}
export function buildInteractRequestPreviewText(request) {
  const source = asObject(request);
  const payload = asObject(source.payload);
  const interaction = asObject(payload.interaction);
  const chat = Array.isArray(interaction.chat) ? interaction.chat : [];
  for (let index = chat.length - 1; index >= 0; index -= 1) {
    const text = formatInteractChatMessage(chat[index]);
    if (text) return text;
  }
  const preview = asObject(interaction.preview);
  return normalizeInteractReviewText(
    preview.displayValue || preview.value || source.statusText,
    runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
  );
}
function buildSlotSummary(slots) {
  const items = normalizeSlotItems(slots).filter(slot => slot && slot.label).slice(0, 2).map(slot => `${slot.label}: ${slot.value || '...'}`);
  return items.join('  •  ').trim();
}
function inferInteractRequestTitle(preview, wrappedFormula) {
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
export function buildInteractRequestCardSummary(request) {
  const source = asObject(request);
  const payload = asObject(source.payload);
  const interaction = asObject(payload.interaction);
  const preview = asObject(interaction.preview);
  const wrappedFormula = String(interaction.wrappedFormulaSource || interaction.effectiveFormulaSource || '').trim();
  const previewText = normalizeInteractReviewText(preview.displayValue || preview.value, '');
  const thumbnailUrl = buildPreviewMedia(preview);
  const thumbnailKind = String(preview.kind || '').trim().toLowerCase();
  const previewPending = isInteractPreviewPending(preview);
  const slotSummary = buildSlotSummary(interaction.slots);
  const kindLabel = thumbnailUrl ? formatKindLabel(preview.kind) : '';
  const sourceLabel = buildInteractRequestSourceLabel(request);
  const statusText = normalizeInteractReviewText(
    source.statusText,
    runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
  );
  const title = inferInteractRequestTitle(preview, wrappedFormula);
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
function renderArtifactPreviewContent(descriptor, contentState, fullscreen = false) {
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
    return <img className={`${className} interact-panel__artifact-media`} src={descriptor.url} alt="" />;
  }
  if (descriptor.kind === 'video' && descriptor.url) {
    return <video className={`${className} interact-panel__artifact-media`} src={descriptor.url} controls playsInline preload="metadata" />;
  }
  if (descriptor.kind === 'pdf' && descriptor.url) {
    return <iframe className={`${className} interact-panel__artifact-frame`} title={descriptor.title || 'PDF preview'} src={descriptor.url} />;
  }
  return <div className={`${className} interact-panel__artifact-placeholder`}>{t("state.previewUnavailable")}</div>;
}
export function InteractRequestThread({
  request,
  draft,
  onDraftChange,
  onSend,
  onResolve,
  onOpenOrigin,
  busy = false,
  errorText = ''
}) {
  const messagesRef = useRef(null);
  const [artifactContentState, setArtifactContentState] = useState({
    key: '',
    status: ATTACHMENT_CONTENT_STATUSES.IDLE,
    body: ''
  });
  const [fullscreenArtifact, setFullscreenArtifact] = useState(null);
  const interaction = asObject(request && request.payload && request.payload.interaction);
  const preview = asObject(interaction.preview);
  const slots = Array.isArray(interaction.slots) ? interaction.slots : [];
  const chat = Array.isArray(interaction.chat) ? interaction.chat : [];
  const previewKind = String(preview.kind || '').trim().toLowerCase();
  const previewMediaUrl = buildPreviewMedia(preview);
  const artifactPreview = useMemo(() => buildArtifactPreviewDescriptor(preview), [preview]);
  const artifactPreviewKey = useMemo(() => {
    if (!artifactPreview) return '';
    return [String(request && request._id ? request._id : ''), String(preview.iteration || ''), artifactPreview.kind, artifactPreview.contentArtifactId, artifactPreview.inlineContent ? String(artifactPreview.inlineContent).length : '', artifactPreview.url].join(':');
  }, [request, artifactPreview, preview.iteration]);
  const normalizedSlots = useMemo(() => normalizeSlotItems(slots), [slots]);
  const wrappedFormula = String(interaction.wrappedFormulaSource || interaction.effectiveFormulaSource || '').trim();
  const previewText = normalizeInteractReviewText(preview.displayValue || preview.value || 'Open preview', 'Open preview');
  const statusText = normalizeInteractReviewText(
    request && request.statusText,
    runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
  );
  const sourceLabel = buildInteractRequestSourceLabel(request);
  const isBusy = isInteractRequestBusy(request);
  const visibleChat = useMemo(() => chat.map((item, index) => ({
    item,
    index,
    messageText: formatInteractChatMessage(item),
    role: String(item && item.role ? item.role : 'assistant').toLowerCase()
  })).filter(item => item.messageText), [chat]);
  useEffect(() => {
    const node = messagesRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [chat.length, previewKind, previewMediaUrl, previewText]);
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
  const activeArtifactContentState = artifactContentState.key === artifactPreviewKey ? artifactContentState : {
    key: artifactPreviewKey,
    status: ATTACHMENT_CONTENT_STATUSES.IDLE,
    body: ''
  };
  return <div className="sheet-approvals-sidebar__interact">
      <div className="sheet-approvals-sidebar__interact-status">
        <span className="interact-panel__status">
          {statusText}
        </span>
        {errorText ? <span className="interact-panel__error">{errorText}</span> : null}
      </div>

      <div ref={messagesRef} className="interact-panel__messages">
        <div className="interact-panel__message-row interact-panel__message-row--assistant">
          <div className="interact-panel__bubble interact-panel__bubble--preview">
            <div className="interact-panel__artifact-head">
              <div className="interact-panel__bubble-meta">{t("action.preview")}</div>
              {artifactPreview ? <button type="button" className="interact-panel__artifact-fullscreen" onClick={() => setFullscreenArtifact(artifactPreview)} disabled={artifactPreview.pending} title={t("action.openFullscreen")} aria-label={t("action.openArtifactFullscreen")}>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M8 3H3v5" />
                    <path d="M16 3h5v5" />
                    <path d="M21 16v5h-5" />
                    <path d="M8 21H3v-5" />
                  </svg>
                </button> : null}
            </div>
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
            {artifactPreview ? <div className="interact-panel__artifact-preview interact-panel__artifact-preview--flush" role="button" tabIndex={artifactPreview.pending ? -1 : 0} onClick={() => {
            if (!artifactPreview.pending) setFullscreenArtifact(artifactPreview);
          }} onKeyDown={event => {
            if (artifactPreview.pending) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              setFullscreenArtifact(artifactPreview);
            }
          }}>
                {renderArtifactPreviewContent(artifactPreview, activeArtifactContentState, false)}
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
      if (busy) return;
      onSend();
    }}>
        <div className="interact-panel__composer-main">
          <textarea className="interact-panel__input" value={draft} onChange={event => onDraftChange(event.target.value)} placeholder={t("field.message")} rows={2} disabled={busy} />
          <button type="submit" className="interact-panel__button interact-panel__button--send" disabled={!String(draft || '').trim() || busy}>{t("action.send")}</button>
        </div>
        <div className="interact-panel__actions">
          {typeof onOpenOrigin === 'function' ? <button type="button" className="interact-panel__button" onClick={() => onOpenOrigin(request)} disabled={busy}>{t("action.openCell")}</button> : null}
          <button type="button" className="interact-panel__button interact-panel__button--primary" onClick={() => onResolve('confirm')} disabled={busy || isBusy}>{t("action.confirm")}</button>
          <button type="button" className="interact-panel__button" onClick={() => onResolve('cancel')} disabled={busy}>{t("action.cancel")}</button>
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
    </div>;
}
