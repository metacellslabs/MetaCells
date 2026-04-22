import { useEffect, useMemo, useRef } from 'react';
import { buildAppAuthAssetUrl } from '../../../../../lib/auth-client.js';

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

function buildPreviewMedia(preview) {
  const source = asObject(preview);
  const attachment = asObject(source.attachment);
  const candidates = [
    attachment.previewUrl,
    attachment.url,
    source.previewUrl,
    source.url,
    source.value,
  ];
  for (let index = 0; index < candidates.length; index += 1) {
    const value = String(candidates[index] || '').trim();
    if (value) return buildAppAuthAssetUrl(value);
  }
  return '';
}

export function formatInteractChatMessage(item) {
  const source = asObject(item);
  const text = String(source.text || '').trim();
  if (text) return text;
  if (source.kind === 'progress') return 'Updating preview';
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
  return String(
    preview.displayValue || preview.value || source.statusText || 'Waiting for review',
  ).trim();
}

function buildSlotSummary(slots) {
  const items = normalizeSlotItems(slots)
    .filter((slot) => slot && slot.label)
    .slice(0, 2)
    .map((slot) => `${slot.label}: ${slot.value || '...'}`);
  return items.join('  •  ').trim();
}

function formatKindLabel(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return '';
  if (normalized === 'runtime-step') return 'Runtime review';
  if (normalized === 'ai-value') return 'AI value';
  return normalized
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function buildInteractRequestCardSummary(request) {
  const source = asObject(request);
  const payload = asObject(source.payload);
  const interaction = asObject(payload.interaction);
  const preview = asObject(interaction.preview);
  const wrappedFormula = String(
    interaction.wrappedFormulaSource || interaction.effectiveFormulaSource || '',
  ).trim();
  const previewText = String(preview.displayValue || preview.value || '').trim();
  const slotSummary = buildSlotSummary(interaction.slots);
  const kindLabel =
    formatKindLabel(preview.kind) ||
    formatKindLabel(interaction.sourceKind) ||
    'Review';

  if (wrappedFormula) {
    return {
      kindLabel,
      headline: wrappedFormula,
      detail: previewText || slotSummary || String(source.statusText || 'Waiting for review').trim(),
    };
  }

  return {
    kindLabel,
    headline: previewText || 'Review this runtime step',
    detail: slotSummary || String(source.statusText || 'Waiting for review').trim(),
  };
}

function normalizeSlotItems(slots) {
  return (Array.isArray(slots) ? slots : []).map((slot, index) => {
    const item = asObject(slot);
    const slotId = String(item.id || `slot-${index}`);
    const label = String(item.label || slotId || `Arg ${index + 1}`).trim();
    const value = String(
      item.effectiveValue == null
        ? item.baseValue == null
          ? ''
          : item.baseValue
        : item.effectiveValue,
    ).trim();
    const changed = String(item.effectiveValue || '') !== String(item.baseValue || '');
    return {
      id: slotId,
      label,
      value,
      changed,
      attachment: asObject(item.attachment),
    };
  });
}

function buildAttachmentMedia(attachment) {
  const source = asObject(attachment);
  const type = String(source.type || '').trim().toLowerCase();
  const url = String(
    source.previewUrl || source.url || source.downloadUrl || '',
  ).trim();
  const authorizedUrl = buildAppAuthAssetUrl(url);
  if (!authorizedUrl) return null;
  if (type.startsWith('image/')) {
    return { kind: 'image', url: authorizedUrl };
  }
  if (type.startsWith('video/')) {
    return { kind: 'video', url: authorizedUrl };
  }
  return null;
}

export function InteractRequestThread({
  request,
  draft,
  onDraftChange,
  onSend,
  onResolve,
  onOpenOrigin,
  busy = false,
  errorText = '',
}) {
  const messagesRef = useRef(null);
  const interaction = asObject(request && request.payload && request.payload.interaction);
  const preview = asObject(interaction.preview);
  const slots = Array.isArray(interaction.slots) ? interaction.slots : [];
  const chat = Array.isArray(interaction.chat) ? interaction.chat : [];
  const previewKind = String(preview.kind || '').trim().toLowerCase();
  const previewMediaUrl = buildPreviewMedia(preview);
  const normalizedSlots = useMemo(() => normalizeSlotItems(slots), [slots]);
  const wrappedFormula = String(
    interaction.wrappedFormulaSource || interaction.effectiveFormulaSource || '',
  ).trim();
  const previewText = String(
    preview.displayValue || preview.value || 'Preview is being prepared',
  ).trim();
  const isBusy =
    String(request && request.statusText ? request.statusText : '')
      .toLowerCase()
      .includes('updating');

  useEffect(() => {
    const node = messagesRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [chat.length, previewKind, previewMediaUrl, previewText]);

  return (
    <div className="sheet-approvals-sidebar__interact">
      <div className="sheet-approvals-sidebar__interact-status">
        <span className="interact-panel__status">
          {String(request && request.statusText ? request.statusText : 'Waiting for review')}
        </span>
        {errorText ? <span className="interact-panel__error">{errorText}</span> : null}
      </div>

      <div ref={messagesRef} className="interact-panel__messages">
        <div className="interact-panel__message-row interact-panel__message-row--assistant">
          <div className="interact-panel__bubble interact-panel__bubble--preview">
            <div className="interact-panel__bubble-meta">Inputs review</div>
            {wrappedFormula ? (
              <div className="interact-panel__quote">
                <div className="interact-panel__quote-label">Wrapped formula</div>
                <div className="interact-panel__quote-text">{wrappedFormula}</div>
              </div>
            ) : null}
            {normalizedSlots.length ? (
              <div className="interact-panel__quote-fields">
                {normalizedSlots.map((slot) => (
                  <div
                    key={slot.id}
                    className={`interact-panel__quote-field${slot.changed ? ' is-changed' : ''}`}
                  >
                    <div className="interact-panel__quote-label">{slot.label}</div>
                    {(() => {
                      const media = buildAttachmentMedia(slot.attachment);
                      if (!media) return null;
                      if (media.kind === 'image') {
                        return (
                          <img
                            className="interact-panel__quote-media"
                            src={media.url}
                            alt=""
                          />
                        );
                      }
                      if (media.kind === 'video') {
                        return (
                          <video
                            className="interact-panel__quote-media"
                            src={media.url}
                            controls
                            playsInline
                          />
                        );
                      }
                      return null;
                    })()}
                    <div className="interact-panel__quote-value">{slot.value || ' '}</div>
                  </div>
                ))}
              </div>
            ) : null}
            {(previewKind === 'image' || previewKind === 'video' || previewText) ? (
              <div className="interact-panel__quote">
                <div className="interact-panel__quote-label">Current run preview</div>
                {previewKind === 'image' && previewMediaUrl ? (
                  <img className="interact-panel__bubble-media" src={previewMediaUrl} alt="" />
                ) : null}
                {previewKind === 'video' && previewMediaUrl ? (
                  <video
                    className="interact-panel__bubble-media"
                    src={previewMediaUrl}
                    controls
                    playsInline
                  />
                ) : null}
                {previewText ? (
                  <div className="interact-panel__quote-text">{previewText}</div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        {chat.length ? (
          chat.map((item, index) => {
            const messageText = formatInteractChatMessage(item);
            if (!messageText) return null;
            const role = String(item && item.role ? item.role : 'assistant').toLowerCase();
            return (
              <div
                key={`${role}:${index}`}
                className={`interact-panel__message-row interact-panel__message-row--${role}`}
              >
                <div className={`interact-panel__bubble interact-panel__bubble--${role}`}>
                  <div className="interact-panel__message-text">{messageText}</div>
                </div>
              </div>
            );
          })
        ) : (
          <div className="interact-panel__message-row interact-panel__message-row--assistant">
            <div className="interact-panel__bubble interact-panel__bubble--assistant interact-panel__bubble--empty">
              The assistant will tell you what to clarify. Reply with changes or confirm when ready.
            </div>
          </div>
        )}
      </div>

      <form
        className="interact-panel__composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          onSend();
        }}
      >
        <div className="interact-panel__composer-main">
          <textarea
            className="interact-panel__input"
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            placeholder="Write a message"
            rows={2}
            disabled={busy}
          />
          <button
            type="submit"
            className="interact-panel__button interact-panel__button--send"
            disabled={!String(draft || '').trim() || busy}
          >
            Send
          </button>
        </div>
        <div className="interact-panel__actions">
          {typeof onOpenOrigin === 'function' ? (
            <button
              type="button"
              className="interact-panel__button"
              onClick={() => onOpenOrigin(request)}
              disabled={busy}
            >
              Open cell
            </button>
          ) : null}
          <button
            type="button"
            className="interact-panel__button interact-panel__button--primary"
            onClick={() => onResolve('confirm')}
            disabled={busy || isBusy}
          >
            Confirm
          </button>
          <button
            type="button"
            className="interact-panel__button"
            onClick={() => onResolve('cancel')}
            disabled={busy}
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
