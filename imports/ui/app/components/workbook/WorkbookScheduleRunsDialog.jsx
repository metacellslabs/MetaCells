import { useEffect, useMemo, useState } from 'react';
import { rpc } from '../../../../../lib/rpc-client.js';
import { subscribeServerEvents } from '../../../../../lib/transport/ws-client.js';

function formatDateTime(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : '';
}

function normalizeRuns(items) {
  return Array.isArray(items) ? items : [];
}

function statusLabel(status) {
  const normalized = String(status || '').trim().toLowerCase();
  if (!normalized) return 'Unknown';
  if (normalized === 'disabled') return 'Removed';
  return normalized.replace(/_/g, ' ');
}

function getAppInstance(appRef) {
  return appRef && appRef.current ? appRef.current : null;
}

function buildTitle(tabs, sheetId, cellId) {
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  const items = Array.isArray(tabs) ? tabs : [];
  const sheetName =
    (items.find((tab) => String((tab && tab.id) || '').trim() === normalizedSheetId) || {})
      .name || normalizedSheetId;
  return sheetName && normalizedCellId
    ? `${String(sheetName).trim()}!${normalizedCellId}`
    : normalizedCellId || 'Cell';
}

export function WorkbookScheduleRunsDialog({ workbookUiState, appRef }) {
  const runsUi =
    workbookUiState && workbookUiState.scheduleRunsUi
      ? workbookUiState.scheduleRunsUi
      : null;
  const isOpen = runsUi ? runsUi.open === true : false;
  const sheetId = runsUi ? String(runsUi.sheetId || '') : '';
  const cellId = runsUi ? String(runsUi.cellId || '').toUpperCase() : '';
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [actionErrorText, setActionErrorText] = useState('');
  const [actionName, setActionName] = useState('');
  const [invocation, setInvocation] = useState(null);
  const [runs, setRuns] = useState([]);
  const app = getAppInstance(appRef);
  const sheetDocumentId = String((app && app.sheetDocumentId) || '').trim();
  const tabs =
    workbookUiState && Array.isArray(workbookUiState.tabs) ? workbookUiState.tabs : [];

  const title = useMemo(() => buildTitle(tabs, sheetId, cellId), [tabs, sheetId, cellId]);
  const invocationStatus = String((invocation && invocation.status) || 'active').trim().toLowerCase();
  const canManageInvocation = !!invocation;
  const showPauseAction = invocationStatus === 'active';
  const showResumeAction = invocationStatus === 'paused';
  const showRunNowAction = invocationStatus === 'active';
  const showRemoveAction = invocationStatus === 'active' || invocationStatus === 'paused';

  const handleClose = () => {
    if (!app || typeof app.hideScheduleRunsDialog !== 'function') return;
    app.hideScheduleRunsDialog();
  };

  const loadData = async () => {
    if (!sheetDocumentId || !sheetId || !cellId) return;
    setLoading(true);
    setErrorText('');
    try {
      const [nextInvocation, nextRuns] = await Promise.all([
        rpc('schedules.getByOwner', sheetDocumentId, sheetId, cellId),
        rpc('schedules.listRunsForCell', sheetDocumentId, sheetId, cellId, 100),
      ]);
      setInvocation(nextInvocation || null);
      setRuns(normalizeRuns(nextRuns));
    } catch (error) {
      setInvocation(null);
      setRuns([]);
      setErrorText(
        String((error && (error.reason || error.message)) || 'Failed to load schedule logs'),
      );
    } finally {
      setLoading(false);
    }
  };

  const runAction = async (method) => {
    if (!invocation || !invocation._id) return;
    setActionName(method);
    setActionErrorText('');
    try {
      await rpc(method, String(invocation._id || ''));
      await loadData();
    } catch (error) {
      setActionErrorText(
        String((error && (error.reason || error.message)) || 'Schedule action failed'),
      );
    } finally {
      setActionName('');
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    loadData();
  }, [isOpen, sheetDocumentId, sheetId, cellId]);

  useEffect(() => {
    if (!isOpen || !sheetDocumentId || !sheetId || !cellId) return undefined;
    return subscribeServerEvents((message) => {
      const event =
        message &&
        message.type === 'server.event' &&
        message.event &&
        typeof message.event === 'object'
          ? message.event
          : null;
      if (!event || String(event.scope || '') !== 'schedules') return;
      const payload =
        event.payload && typeof event.payload === 'object' ? event.payload : {};
      if (
        String(payload.sheetDocumentId || '') !== sheetDocumentId ||
        String(payload.sheetId || '') !== sheetId ||
        String(payload.cellId || '').toUpperCase() !== cellId
      ) {
        return;
      }
      loadData();
    });
  }, [isOpen, sheetDocumentId, sheetId, cellId]);

  const nextRunText = formatDateTime(invocation && invocation.nextRunAt);
  const lastRunText = formatDateTime(invocation && invocation.lastRunAt);
  const formulaName = String((invocation && invocation.formulaName) || '').trim();
  const scheduleInput =
    invocation && invocation.scheduleInput && typeof invocation.scheduleInput === 'object'
      ? String(invocation.scheduleInput.raw || '').trim()
      : '';

  return (
    <div
      className="schedule-runs-overlay"
      hidden={!isOpen}
      style={{ display: isOpen ? 'flex' : 'none' }}
      onClick={(event) => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <div
        className="schedule-runs-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-runs-title"
      >
        <div className="schedule-runs-head">
          <div>
            <h2 id="schedule-runs-title">Run History</h2>
            <p>{title}</p>
          </div>
          <div className="schedule-runs-head-actions">
            <button type="button" onClick={loadData} disabled={loading}>
              Refresh
            </button>
            <button
              type="button"
              className="schedule-runs-close"
              onClick={handleClose}
              aria-label="Close"
            >
              X
            </button>
          </div>
        </div>

        <div className="schedule-runs-body">
          {invocation ? (
            <div className="schedule-runs-summary">
              <div className="schedule-runs-summary-row">
                <span>Status</span>
                <strong>{statusLabel(invocationStatus)}</strong>
              </div>
              <div className="schedule-runs-summary-row">
                <span>Type</span>
                <strong>{formulaName || 'Scheduled run'}</strong>
              </div>
              {scheduleInput ? (
                <div className="schedule-runs-summary-row">
                  <span>Schedule</span>
                  <strong>{scheduleInput}</strong>
                </div>
              ) : null}
              <div className="schedule-runs-summary-row">
                <span>Next run</span>
                <strong>{nextRunText || 'None'}</strong>
              </div>
              <div className="schedule-runs-summary-row">
                <span>Last run</span>
                <strong>{lastRunText || 'Never'}</strong>
              </div>
              {canManageInvocation ? (
                <div className="schedule-runs-summary-actions">
                  {showPauseAction ? (
                    <button
                      type="button"
                      onClick={() => runAction('schedules.pause')}
                      disabled={loading || !!actionName}
                    >
                      Pause schedule
                    </button>
                  ) : null}
                  {showResumeAction ? (
                    <button
                      type="button"
                      onClick={() => runAction('schedules.resume')}
                      disabled={loading || !!actionName}
                    >
                      Resume schedule
                    </button>
                  ) : null}
                  {showRunNowAction ? (
                    <button
                      type="button"
                      onClick={() => runAction('schedules.runNow')}
                      disabled={loading || !!actionName}
                    >
                      Run now
                    </button>
                  ) : null}
                  {showRemoveAction ? (
                    <button
                      type="button"
                      onClick={() => runAction('schedules.delete')}
                      disabled={loading || !!actionName}
                    >
                      Remove schedule
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="schedule-runs-empty">
              This cell does not have an active RUN_AT or RUN_ON schedule.
            </div>
          )}

          {errorText ? (
            <div className="schedule-runs-error">{errorText}</div>
          ) : null}
          {actionErrorText ? (
            <div className="schedule-runs-error">{actionErrorText}</div>
          ) : null}

          {loading ? (
            <div className="schedule-runs-loading">Loading history...</div>
          ) : runs.length ? (
            <div className="schedule-runs-list">
              {runs.map((run) => {
                const runId = String((run && run._id) || '');
                const status = String((run && run.status) || '').trim().toLowerCase();
                const dueAtText = formatDateTime(run && run.dueAt);
                const completedAtText = formatDateTime(run && run.completedAt);
                const startedAtText = formatDateTime(run && run.startedAt);
                const statusText = String((run && run.statusText) || '').trim();
                const error = String((run && run.error) || '').trim();
                return (
                  <div
                    key={runId}
                    className={`schedule-runs-item schedule-runs-item--${status || 'unknown'}`}
                  >
                    <div className="schedule-runs-item-top">
                      <span className={`schedule-runs-status schedule-runs-status--${status || 'unknown'}`}>
                        {statusLabel(status)}
                      </span>
                      <span className="schedule-runs-time">
                        {dueAtText || 'No due time'}
                      </span>
                    </div>
                    {statusText ? (
                      <div className="schedule-runs-item-text">{statusText}</div>
                    ) : null}
                    <div className="schedule-runs-item-meta">
                      <span>Started: {startedAtText || 'N/A'}</span>
                      <span>Completed: {completedAtText || 'N/A'}</span>
                    </div>
                    {error ? (
                      <pre className="schedule-runs-item-error">{error}</pre>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="schedule-runs-empty">No runs recorded yet.</div>
          )}
        </div>
      </div>
    </div>
  );
}
