import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rpc } from '../../../../../lib/rpc-client.js';
import { subscribeServerEvents } from '../../../../../lib/transport/ws-client.js';

const DEFAULT_ACTOR_ID = 'local-user';

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeRequests(items) {
  return Array.isArray(items)
    ? items.filter((item) => String(item && item.kind ? item.kind : '').toLowerCase() === 'interact')
    : [];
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
    if (value) return value;
  }
  return '';
}

function formatChatMessage(item) {
  const source = asObject(item);
  const text = String(source.text || '').trim();
  if (text) return text;
  if (source.kind === 'progress') return 'Updating preview';
  if (source.kind === 'applied_changes') return 'Applied changes';
  return '';
}

export function WorkbookInteractPanel({ workbookUiState, appRef }) {
  const [requests, setRequests] = useState([]);
  const [busyRequestId, setBusyRequestId] = useState('');
  const [draft, setDraft] = useState('');
  const [errorText, setErrorText] = useState('');
  const [activeRequestId, setActiveRequestId] = useState('');
  const messagesRef = useRef(null);
  const app = appRef && appRef.current ? appRef.current : null;
  const sheetDocumentId = String(app && app.sheetDocumentId ? app.sheetDocumentId : '').trim();
  const visibleSheetId = String(
    workbookUiState && workbookUiState.visibleSheetId ? workbookUiState.visibleSheetId : '',
  ).trim();

  const loadRequests = useCallback(() => {
    if (!sheetDocumentId) {
      setRequests([]);
      return Promise.resolve([]);
    }
    setErrorText('');
    return rpc('actions.listPending', {
      actorId: DEFAULT_ACTOR_ID,
      sheetDocumentId,
    })
      .then((items) => {
        const nextRequests = normalizeRequests(items);
        setRequests(nextRequests);
        setActiveRequestId((current) => {
          if (current && nextRequests.some((item) => String(item && item._id ? item._id : '') === current)) {
            return current;
          }
          return String(nextRequests[0] && nextRequests[0]._id ? nextRequests[0]._id : '');
        });
        return nextRequests;
      })
      .catch((error) => {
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
    const unsubscribe = subscribeServerEvents((message) => {
      const event =
        message &&
        message.type === 'server.event' &&
        message.event &&
        typeof message.event === 'object'
          ? message.event
          : null;
      if (!event || String(event.scope || '') !== 'actions') return;
      const payload = asObject(event.payload);
      const request = asObject(payload.request);
      if (
        String(request.sheetDocumentId || '').trim() &&
        String(request.sheetDocumentId || '').trim() !== sheetDocumentId
      ) {
        return;
      }
      loadRequests();
    });
    return unsubscribe;
  }, [loadRequests, sheetDocumentId]);

  const activeRequest = useMemo(() => {
    if (!requests.length) return null;
    return (
      requests.find((item) => String(item && item._id ? item._id : '') === activeRequestId) ||
      requests[0] ||
      null
    );
  }, [activeRequestId, requests]);

  const interaction = asObject(activeRequest && activeRequest.payload && activeRequest.payload.interaction);
  const preview = asObject(interaction.preview);
  const slots = Array.isArray(interaction.slots) ? interaction.slots : [];
  const chat = Array.isArray(interaction.chat) ? interaction.chat : [];
  const isBusy =
    activeRequest &&
    String(activeRequest && activeRequest.statusText ? activeRequest.statusText : '')
      .toLowerCase()
      .includes('updating');
  const previewKind = String(preview.kind || '').trim().toLowerCase();
  const previewMediaUrl = buildPreviewMedia(preview);

  useEffect(() => {
    const node = messagesRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [activeRequestId, chat.length]);

  useEffect(() => {
    if (!activeRequest) {
      setDraft('');
    }
  }, [activeRequest]);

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
        channel: 'desktop',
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

  const handleResolve = useCallback(
    async (decision) => {
      const requestId = String(activeRequest && activeRequest._id ? activeRequest._id : '').trim();
      if (!requestId) return;
      setBusyRequestId(requestId);
      setErrorText('');
      try {
        await rpc('actions.respond', {
          requestId,
          actorId: DEFAULT_ACTOR_ID,
          decision,
          channel: 'desktop',
        });
        setDraft('');
        await loadRequests();
      } catch (error) {
        console.error('Failed to resolve interact request', error);
        setErrorText(error.reason || error.message || 'Failed to update request');
      } finally {
        setBusyRequestId('');
      }
    },
    [activeRequest, loadRequests],
  );

  const handleOpenOrigin = useCallback(() => {
    const targetSheetId = String(activeRequest && activeRequest.sheetId ? activeRequest.sheetId : '').trim();
    const targetCellId = String(activeRequest && activeRequest.cellId ? activeRequest.cellId : '')
      .trim()
      .toUpperCase();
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
      const element =
        typeof nextApp.getCellElement === 'function'
          ? nextApp.getCellElement(targetCellId)
          : null;
      const input =
        typeof nextApp.getCellInput === 'function'
          ? nextApp.getCellInput(targetCellId)
          : null;
      const target = element || input || null;
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
          inline: 'center',
        });
      }
      if (input && typeof input.focus === 'function') {
        input.focus();
      }
    });
  }, [activeRequest, appRef]);

  if (!activeRequest) return null;

  return (
    <aside className="interact-panel" aria-label="Formula review chat">
      <div className="interact-panel__head">
        <div className="interact-panel__title-wrap">
          <h2 className="interact-panel__title">Review Result</h2>
          <div className="interact-panel__meta">
            <button
              type="button"
              className="interact-panel__link"
              onClick={handleOpenOrigin}
            >
              {buildOriginLabel(activeRequest)}
            </button>
            {visibleSheetId ? <span>{visibleSheetId}</span> : null}
          </div>
        </div>
        {requests.length > 1 ? (
          <div className="interact-panel__tabs" role="tablist" aria-label="Pending review requests">
            {requests.map((item, index) => {
              const requestId = String(item && item._id ? item._id : '');
              const isActive = requestId === String(activeRequestId || '');
              return (
                <button
                  key={requestId || `request-${index}`}
                  type="button"
                  className={`interact-panel__tab${isActive ? ' is-active' : ''}`}
                  onClick={() => setActiveRequestId(requestId)}
                >
                  {String(item && item.cellId ? item.cellId : index + 1).toUpperCase()}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="interact-panel__status-row">
        <span className="interact-panel__status">
          {String(activeRequest.statusText || 'Waiting for review')}
        </span>
        {errorText ? <span className="interact-panel__error">{errorText}</span> : null}
      </div>

      <div className="interact-panel__preview">
        {previewKind === 'image' && previewMediaUrl ? (
          <img className="interact-panel__preview-media" src={previewMediaUrl} alt="" />
        ) : null}
        {previewKind === 'video' && previewMediaUrl ? (
          <video className="interact-panel__preview-media" src={previewMediaUrl} controls playsInline />
        ) : null}
        {(previewKind !== 'image' && previewKind !== 'video') || !previewMediaUrl ? (
          <div className="interact-panel__preview-text">
            {String(preview.displayValue || preview.value || 'Preview is being prepared')}
          </div>
        ) : null}
      </div>

      {slots.length ? (
        <div className="interact-panel__slots">
          {slots.map((slot, index) => {
            const item = asObject(slot);
            const slotId = String(item.id || `slot-${index}`);
            const label = String(item.label || slotId || `Arg ${index + 1}`);
            const value = String(
              item.effectiveValue == null
                ? item.baseValue == null
                  ? ''
                  : item.baseValue
                : item.effectiveValue,
            );
            const changed = String(item.effectiveValue || '') !== String(item.baseValue || '');
            return (
              <div
                key={slotId}
                className={`interact-panel__slot${changed ? ' is-changed' : ''}`}
              >
                <div className="interact-panel__slot-label">{label}</div>
                <div className="interact-panel__slot-value">{value || ' '}</div>
              </div>
            );
          })}
        </div>
      ) : null}

      <div ref={messagesRef} className="interact-panel__messages">
        {chat.length ? (
          chat.map((item, index) => {
            const messageText = formatChatMessage(item);
            if (!messageText) return null;
            const role = String(item && item.role ? item.role : 'assistant').toLowerCase();
            return (
              <div
                key={`${role}:${index}`}
                className={`interact-panel__message interact-panel__message--${role}`}
              >
                <div className="interact-panel__message-role">
                  {role === 'user' ? 'You' : 'Runtime'}
                </div>
                <div className="interact-panel__message-text">{messageText}</div>
              </div>
            );
          })
        ) : (
          <div className="interact-panel__empty">
            Add a clarification in chat. You can write free text or use `Prompt: ...`.
          </div>
        )}
      </div>

      <form
        className="interact-panel__composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (busyRequestId) return;
          handleSend();
        }}
      >
        <textarea
          className="interact-panel__input"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Refine the prompt or set a slot, for example: Prompt: make it cinematic"
          rows={3}
          disabled={busyRequestId === String(activeRequest._id || '')}
        />
        <div className="interact-panel__actions">
          <button
            type="submit"
            className="interact-panel__button"
            disabled={!String(draft || '').trim() || busyRequestId === String(activeRequest._id || '')}
          >
            Send
          </button>
          <button
            type="button"
            className="interact-panel__button interact-panel__button--primary"
            onClick={() => handleResolve('confirm')}
            disabled={busyRequestId === String(activeRequest._id || '') || isBusy}
          >
            Confirm
          </button>
          <button
            type="button"
            className="interact-panel__button"
            onClick={() => handleResolve('cancel')}
            disabled={busyRequestId === String(activeRequest._id || '')}
          >
            Cancel
          </button>
        </div>
      </form>
    </aside>
  );
}
