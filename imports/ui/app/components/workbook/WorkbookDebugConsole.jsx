import { useEffect, useRef, useState } from 'react';
import {
  subscribeServerEvents,
  subscribeWorkbookEvents,
  subscribeWorkbookSocketStatus,
} from '../../../../../lib/transport/ws-client.js';

function buildLiveIndicatorFromEvent(event) {
  const payload =
    event && event.payload && typeof event.payload === 'object'
      ? event.payload
      : {};
  const type = String((event && event.type) || '');
  const timestamp = Number((event && event.timestamp) || Date.now());

  if (type === 'channels.event.received') {
    return {
      id: `channel:${timestamp}:${event.sequence || 0}`,
      tone: 'info',
      title: String(event.channelLabel || 'Channel event'),
      text: `New ${String(payload.eventType || 'event')} received`,
      timestamp,
    };
  }

  if (type === 'jobs.failed') {
    return {
      id: `job-failed:${timestamp}:${event.sequence || 0}`,
      tone: 'error',
      title: String(event.jobType || 'Job failed'),
      text: String(payload.message || 'Background job failed'),
      timestamp,
    };
  }

  if (type === 'jobs.completed') {
    return {
      id: `job-completed:${timestamp}:${event.sequence || 0}`,
      tone: 'success',
      title: String(event.jobType || 'Job completed'),
      text: 'Background task finished',
      timestamp,
    };
  }

  if (type === 'jobs.retrying') {
    return {
      id: `job-retrying:${timestamp}:${event.sequence || 0}`,
      tone: 'warn',
      title: String(event.jobType || 'Job retrying'),
      text: payload.delayMs
        ? `Retry scheduled in ${Number(payload.delayMs) || 0}ms`
        : 'Retry scheduled',
      timestamp,
    };
  }

  return null;
}

function formatDebugTime(timestamp) {
  return new Date(Number(timestamp) || Date.now()).toLocaleTimeString();
}

function buildDebugEntry(kind, label, detail, signature) {
  return {
    id: `${Date.now()}:${Math.random().toString(36).slice(2)}`,
    kind: String(kind || 'runtime'),
    label: String(label || ''),
    detail: String(detail || ''),
    signature: String(signature || ''),
    timestamp: Date.now(),
  };
}

function summarizeDebugFields(fields) {
  return fields
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .join(' ');
}

function summarizeJobEventDetail(event, payload) {
  const jobType = String(event.jobType || payload.jobType || '').trim();
  const jobStatus = String(event.jobStatus || payload.status || '')
    .trim()
    .toLowerCase();
  const ownerType = String(payload.ownerType || '').trim();
  const ownerId = String(payload.ownerId || '').trim();
  const cellId = String(payload.cellId || '').trim().toUpperCase();
  const sheetId = String(payload.sheetId || '').trim();
  const fileName = String(
    payload.fileName || payload.name || payload.attachmentName || '',
  ).trim();
  const text =
    String(payload.message || payload.reason || payload.error || '').trim() ||
    (String(event.type || '') === 'jobs.completed'
      ? 'Completed'
      : String(event.type || '') === 'jobs.running'
        ? 'Started running'
        : String(event.type || '') === 'jobs.queued'
          ? 'Queued'
          : String(event.type || '') === 'jobs.retrying'
            ? `Retrying${payload.delayMs ? ` in ${payload.delayMs}ms` : ''}`
            : String(event.type || '') === 'jobs.deferred'
              ? `Deferred${payload.delayMs ? ` for ${payload.delayMs}ms` : ''}`
              : String(event.type || '') === 'jobs.claimed'
                ? 'Claimed by worker'
                : String(event.type || '') === 'jobs.cancelled'
                  ? 'Cancelled'
                  : jobStatus || '');

  const location = summarizeDebugFields([
    sheetId ? `sheet=${sheetId}` : '',
    cellId ? `cell=${cellId}` : '',
    ownerType ? `owner=${ownerType}` : '',
    ownerId && !cellId ? `id=${ownerId}` : '',
  ]);

  return summarizeDebugFields([
    fileName ? `file=${fileName}` : '',
    text,
    location,
  ]);
}

function summarizeServerEventMessage(message) {
  const event =
    message &&
    message.type === 'server.event' &&
    message.event &&
    typeof message.event === 'object'
      ? message.event
      : null;
  if (!event) return null;
  const type = String(event.type || '');
  const payload =
    event.payload && typeof event.payload === 'object' ? event.payload : {};
  if (type.indexOf('jobs.') === 0) {
    const label = String(event.jobType || type || '').trim();
    const detail = summarizeJobEventDetail(event, payload);
    if (!label && !detail) return null;
    return buildDebugEntry(
      'job',
      label,
      detail,
      ['job', String(event.jobId || ''), type, label, detail].join('|'),
    );
  }
  if (type.indexOf('channels.') === 0) {
    return buildDebugEntry(
      'server',
      type,
      summarizeDebugFields([
        event.channelLabel || payload.channelLabel || '',
        payload.eventType ? `event=${payload.eventType}` : '',
        Number.isFinite(Number(payload.attachmentCount))
          ? `attachments=${Number(payload.attachmentCount)}`
          : '',
        payload.status ? `status=${payload.status}` : '',
      ]),
    );
  }
  if (type.indexOf('sheets.') === 0) {
    return buildDebugEntry(
      'server',
      type,
      summarizeDebugFields([
        payload.sheetId ? `sheet=${payload.sheetId}` : '',
        payload.name ? `"${payload.name}"` : '',
      ]),
    );
  }
  return buildDebugEntry(
    'server',
    type,
    summarizeDebugFields([
      payload.message || payload.status || '',
      payload.fileName ? `file=${payload.fileName}` : '',
      payload.attachmentName ? `attachment=${payload.attachmentName}` : '',
      payload.binaryArtifactId ? `binary=${payload.binaryArtifactId}` : '',
      payload.contentArtifactId ? `content=${payload.contentArtifactId}` : '',
    ]),
    ['server', type, payload.message || payload.status || ''].join('|'),
  );
}

function summarizeWorkbookEventMessage(message) {
  if (!message || String(message.type || '') !== 'workbook.event') return null;
  const event =
    message.event && typeof message.event === 'object' ? message.event : {};
  const eventType = String(event.type || 'workbook.event');
  if (eventType === 'workbook.runtime.updated') return null;
  const changedCount = Array.isArray(event.changedCellIds)
    ? event.changedCellIds.length
    : 0;
  const pendingCount = Array.isArray(event.pendingCellIds)
    ? event.pendingCellIds.length
    : 0;
  return buildDebugEntry(
    'ws',
    eventType,
    summarizeDebugFields([
      message.sheetDocumentId ? `doc=${message.sheetDocumentId}` : '',
      event.sheetId ? `sheet=${event.sheetId}` : '',
      event.activeSheetId ? `sheet=${event.activeSheetId}` : '',
      event.cellId || event.sourceCellId
        ? `cell=${String(event.cellId || event.sourceCellId || '').toUpperCase()}`
        : '',
      changedCount ? `changed=${changedCount}` : '',
      pendingCount ? `pending=${pendingCount}` : '',
      event.status ? `status=${event.status}` : '',
      event.formulaKind ? `formula=${event.formulaKind}` : '',
      message.sequence ? `seq=${message.sequence}` : '',
    ]),
    ['ws', eventType, String(message.sheetDocumentId || ''), String(message.sequence || '')].join('|'),
  );
}

function buildRuntimeSnapshotSummary(state) {
  const snapshot = state && typeof state === 'object' ? state : {};
  return {
    activeCellId: String(snapshot.activeCellId || ''),
    reportMode: String(snapshot.reportMode || ''),
    isReportActive: snapshot.isReportActive === true,
    surfaceStatus: snapshot.surfaceStatusUi
      ? String(snapshot.surfaceStatusUi.status || '')
      : '',
    surfaceDetail: snapshot.surfaceStatusUi
      ? String(snapshot.surfaceStatusUi.detail || '')
      : '',
    serverPushState: snapshot.serverPushUi
      ? String(snapshot.serverPushUi.state || '')
      : '',
    editorOverlayVisible: !!(snapshot.editorOverlayUi && snapshot.editorOverlayUi.visible),
    contextMenuOpen: !!(snapshot.contextMenuUi && snapshot.contextMenuUi.open),
    fullscreenActive: !!(snapshot.fullscreenUi && snapshot.fullscreenUi.active),
    assistantBusy: !!(snapshot.assistantUi && snapshot.assistantUi.busy),
    assistantOpen: !!(snapshot.assistantUi && snapshot.assistantUi.open),
  };
}

function buildRuntimeDebugEntries(prevState, nextState) {
  if (!prevState || !nextState) return [];
  const prev = buildRuntimeSnapshotSummary(prevState);
  const next = buildRuntimeSnapshotSummary(nextState);
  const entries = [];

  if (prev.activeCellId !== next.activeCellId) {
    entries.push(buildDebugEntry('runtime', 'activeCell', next.activeCellId || '(none)'));
  }
  if (prev.serverPushState !== next.serverPushState) {
    entries.push(buildDebugEntry('runtime', 'serverPush', next.serverPushState || 'disconnected'));
  }
  if (
    prev.surfaceStatus !== next.surfaceStatus ||
    prev.surfaceDetail !== next.surfaceDetail
  ) {
    entries.push(
      buildDebugEntry(
        'runtime',
        'surfaceStatus',
        [next.surfaceStatus, next.surfaceDetail].filter(Boolean).join(' '),
      ),
    );
  }
  if (prev.reportMode !== next.reportMode || prev.isReportActive !== next.isReportActive) {
    entries.push(
      buildDebugEntry(
        'runtime',
        'reportMode',
        next.isReportActive ? next.reportMode || 'edit' : 'sheet',
      ),
    );
  }
  if (prev.editorOverlayVisible !== next.editorOverlayVisible) {
    entries.push(
      buildDebugEntry(
        'runtime',
        'editorOverlay',
        next.editorOverlayVisible ? 'opened' : 'closed',
      ),
    );
  }
  if (prev.contextMenuOpen !== next.contextMenuOpen) {
    entries.push(
      buildDebugEntry(
        'runtime',
        'contextMenu',
        next.contextMenuOpen ? 'opened' : 'closed',
      ),
    );
  }
  if (prev.scheduleDialogOpen !== next.scheduleDialogOpen) {
    entries.push(
      buildDebugEntry(
        'runtime',
        'scheduleDialog',
        next.scheduleDialogOpen ? 'opened' : 'closed',
      ),
    );
  }
  if (prev.fullscreenActive !== next.fullscreenActive) {
    entries.push(
      buildDebugEntry(
        'runtime',
        'fullscreen',
        next.fullscreenActive ? 'opened' : 'closed',
      ),
    );
  }
  if (prev.assistantOpen !== next.assistantOpen) {
    entries.push(
      buildDebugEntry(
        'runtime',
        'assistant',
        next.assistantOpen ? 'opened' : 'closed',
      ),
    );
  }
  if (prev.assistantBusy !== next.assistantBusy) {
    entries.push(
      buildDebugEntry(
        'runtime',
        'assistantBusy',
        next.assistantBusy ? 'busy' : 'idle',
      ),
    );
  }

  return entries;
}

export function WorkbookLiveIndicators() {
  const [items, setItems] = useState([]);

  useEffect(() => {
    const unsubscribe = subscribeServerEvents((message) => {
      const event =
        message &&
        message.type === 'server.event' &&
        message.event &&
        typeof message.event === 'object'
          ? message.event
          : null;
      if (!event) return;

      const indicator = buildLiveIndicatorFromEvent(event);
      if (!indicator) return;

      setItems((current) => [indicator, ...current].slice(0, 4));

      window.setTimeout(() => {
        setItems((current) =>
          current.filter((entry) => entry && entry.id !== indicator.id),
        );
      }, indicator.tone === 'error' ? 6000 : 3600);
    });
    return unsubscribe;
  }, []);

  if (!items.length) return null;

  return (
    <div className="workbook-live-indicators" aria-live="polite" aria-atomic="false">
      {items.map((item) => (
        <div
          key={item.id}
          className={`workbook-live-indicator workbook-live-indicator-${item.tone}`}
        >
          <div className="workbook-live-indicator-title">{item.title}</div>
          <div className="workbook-live-indicator-text">{item.text}</div>
        </div>
      ))}
    </div>
  );
}

function formatDebugNumber(value) {
  const next = Number(value);
  if (!Number.isFinite(next)) return '';
  return String(Math.round(next * 100) / 100);
}

function getCellIdFromElement(element) {
  if (!element || !element.closest) return '';
  const cell = element.closest('td');
  if (!cell) return '';
  if (cell.dataset && cell.dataset.cellId) {
    return String(cell.dataset.cellId || '').toUpperCase();
  }
  const input =
    cell.querySelector && cell.querySelector(':scope > .cell-anchor-input');
  return input && input.id ? String(input.id || '').toUpperCase() : '';
}

function describeDebugElement(element) {
  if (!element || !element.tagName) return '';
  const tag = String(element.tagName || '').toLowerCase();
  const className =
    typeof element.className === 'string'
      ? element.className
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 3)
          .join('.')
      : '';
  return className ? `${tag}.${className}` : tag;
}

function collectPointerDebugSnapshot(event, workbookUiState) {
  if (
    typeof document === 'undefined' ||
    !event ||
    typeof event.clientX !== 'number' ||
    typeof event.clientY !== 'number'
  ) {
    return null;
  }

  const x = Number(event.clientX || 0);
  const y = Number(event.clientY || 0);
  const hoveredCell = document.querySelector(
    '.table-wrap > table.workbook-grid > tbody > tr > td[data-cell-id]:hover',
  );
  const pointElements =
    typeof document.elementsFromPoint === 'function'
      ? document.elementsFromPoint(x, y)
      : [];
  const stack = (Array.isArray(pointElements) ? pointElements : [])
    .slice(0, 6)
    .map((element) => {
      const rect =
        element && typeof element.getBoundingClientRect === 'function'
          ? element.getBoundingClientRect()
          : null;
      return {
        label: describeDebugElement(element),
        cellId: getCellIdFromElement(element),
        top: rect ? formatDebugNumber(rect.top) : '',
        left: rect ? formatDebugNumber(rect.left) : '',
      };
    });

  const pointCell = (Array.isArray(pointElements) ? pointElements : []).find(
    (element) => getCellIdFromElement(element),
  );
  const pointCellNode =
    pointCell && pointCell.closest ? pointCell.closest('td') : null;
  const pointCellRect =
    pointCellNode && typeof pointCellNode.getBoundingClientRect === 'function'
      ? pointCellNode.getBoundingClientRect()
      : null;
  const wrap = document.querySelector('.table-wrap');
  const table = document.querySelector('.table-wrap > table.workbook-grid');
  const formulaBar = document.querySelector('.formula-bar');
  const floatingActions = document.querySelector('.floating-cell-actions');
  const activeOverlay = document.querySelector('.selection-overlay-active');
  const wrapRect =
    wrap && typeof wrap.getBoundingClientRect === 'function'
      ? wrap.getBoundingClientRect()
      : null;
  const tableRect =
    table && typeof table.getBoundingClientRect === 'function'
      ? table.getBoundingClientRect()
      : null;
  const formulaBarRect =
    formulaBar && typeof formulaBar.getBoundingClientRect === 'function'
      ? formulaBar.getBoundingClientRect()
      : null;
  const floatingRect =
    floatingActions && typeof floatingActions.getBoundingClientRect === 'function'
      ? floatingActions.getBoundingClientRect()
      : null;
  const activeRect =
    activeOverlay && typeof activeOverlay.getBoundingClientRect === 'function'
      ? activeOverlay.getBoundingClientRect()
      : null;

  return {
    x: formatDebugNumber(x),
    y: formatDebugNumber(y),
    hoverCellId:
      hoveredCell && hoveredCell.dataset ? String(hoveredCell.dataset.cellId || '') : '',
    pointCellId: getCellIdFromElement(pointCell),
    activeCellId:
      workbookUiState &&
      workbookUiState.selectionUi &&
      workbookUiState.selectionUi.activeCellId
        ? String(workbookUiState.selectionUi.activeCellId || '')
        : '',
    wrapTop: wrapRect ? formatDebugNumber(wrapRect.top) : '',
    tableTop: tableRect ? formatDebugNumber(tableRect.top) : '',
    formulaBarBottom: formulaBarRect ? formatDebugNumber(formulaBarRect.bottom) : '',
    pointCellTop: pointCellRect ? formatDebugNumber(pointCellRect.top) : '',
    pointCellLeft: pointCellRect ? formatDebugNumber(pointCellRect.left) : '',
    activeOverlayTop: activeRect ? formatDebugNumber(activeRect.top) : '',
    activeOverlayLeft: activeRect ? formatDebugNumber(activeRect.left) : '',
    floatingTop: floatingRect ? formatDebugNumber(floatingRect.top) : '',
    floatingLeft: floatingRect ? formatDebugNumber(floatingRect.left) : '',
    stack,
  };
}

function buildPointerDebugDetail(snapshot) {
  if (!snapshot) return 'Move the pointer over the grid.';
  const parseDebugNumber = (value) => {
    const next = Number(String(value || '').trim());
    return Number.isFinite(next) ? next : null;
  };
  const formatDelta = (value) => {
    if (!Number.isFinite(value)) return '-';
    const rounded = Math.round(value * 100) / 100;
    return rounded > 0 ? `+${rounded}` : String(rounded);
  };
  const formulaBarBottom = parseDebugNumber(snapshot.formulaBarBottom);
  const wrapTop = parseDebugNumber(snapshot.wrapTop);
  const wrapGap =
    wrapTop != null && formulaBarBottom != null
      ? wrapTop - formulaBarBottom
      : null;
  const lines = [
    `pointer=${snapshot.x},${snapshot.y}`,
    `hoverCell=${snapshot.hoverCellId || '-'}`,
    `pointCell=${snapshot.pointCellId || '-'}`,
    `activeCell=${snapshot.activeCellId || '-'}`,
    `formulaBarBottom=${snapshot.formulaBarBottom || '-'}`,
    `wrapTop=${snapshot.wrapTop || '-'} tableTop=${snapshot.tableTop || '-'}`,
    `wrapGap=${formatDelta(wrapGap)}`,
    `pointCellTop=${snapshot.pointCellTop || '-'} pointCellLeft=${snapshot.pointCellLeft || '-'}`,
    `activeOverlayTop=${snapshot.activeOverlayTop || '-'} activeOverlayLeft=${snapshot.activeOverlayLeft || '-'}`,
    `floatingTop=${snapshot.floatingTop || '-'} floatingLeft=${snapshot.floatingLeft || '-'}`,
  ];
  if (Array.isArray(snapshot.stack) && snapshot.stack.length) {
    lines.push(
      `stack=${snapshot.stack
        .map((entry) =>
          `${entry.label || 'node'}${entry.cellId ? `@${entry.cellId}` : ''}`,
        )
        .join(' > ')}`,
    );
  }
  return lines.join('\n');
}

function parsePointerCoordinate(value) {
  const next = Number(String(value || '').trim());
  return Number.isFinite(next) ? next : null;
}

export function WorkbookDebugConsole({ workbookUiState, appRef }) {
  const [open, setOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [entries, setEntries] = useState([]);
  const [pointerDebug, setPointerDebug] = useState(null);
  const [floatingOffset, setFloatingOffset] = useState({ x: 0, y: 0 });
  const previousUiStateRef = useRef(null);
  const previousSocketStateRef = useRef('');
  const dragRef = useRef(null);
  const pointerFrameRef = useRef(0);
  const pointerEventRef = useRef(null);

  const floatingStyle =
    floatingOffset.x || floatingOffset.y
      ? {
          transform: `translate(${floatingOffset.x}px, ${floatingOffset.y}px)`,
        }
      : undefined;
  const pointerX = parsePointerCoordinate(pointerDebug && pointerDebug.x);
  const pointerY = parsePointerCoordinate(pointerDebug && pointerDebug.y);
  const pointerMarkerVisible =
    open &&
    pointerX != null &&
    pointerY != null &&
    (!!(pointerDebug && pointerDebug.hoverCellId) ||
      !!(pointerDebug && pointerDebug.pointCellId));

  const appendEntry = (entry) => {
    if (!entry || paused) return;
    setEntries((current) => {
      const head = Array.isArray(current) && current.length ? current[0] : null;
      if (
        head &&
        String(head.signature || '') &&
        String(head.signature || '') === String(entry.signature || '') &&
        Math.abs(Number(entry.timestamp || 0) - Number(head.timestamp || 0)) < 2000
      ) {
        return current;
      }
      return [entry, ...current].slice(0, 200);
    });
  };

  useEffect(() => {
    const handlePointerMove = (event) => {
      pointerEventRef.current = event;
      if (
        !pointerFrameRef.current &&
        typeof window.requestAnimationFrame === 'function'
      ) {
        pointerFrameRef.current = window.requestAnimationFrame(() => {
          pointerFrameRef.current = 0;
          setPointerDebug(
            collectPointerDebugSnapshot(pointerEventRef.current, workbookUiState),
          );
        });
      } else if (!pointerFrameRef.current) {
        setPointerDebug(collectPointerDebugSnapshot(event, workbookUiState));
      }
      const drag = dragRef.current;
      if (!drag) return;
      setFloatingOffset({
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
      if (
        pointerFrameRef.current &&
        typeof window.cancelAnimationFrame === 'function'
      ) {
        window.cancelAnimationFrame(pointerFrameRef.current);
      }
      pointerFrameRef.current = 0;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [workbookUiState]);

  useEffect(() => {
    const unsubscribeStatus = subscribeWorkbookSocketStatus((status) => {
      const nextState = status && status.state ? String(status.state) : 'disconnected';
      if (previousSocketStateRef.current === nextState) return;
      previousSocketStateRef.current = nextState;
      appendEntry(
        buildDebugEntry(
          'ws',
          'socket',
          [
            nextState,
            status && status.lastServerMessageAt
              ? `last=${formatDebugTime(status.lastServerMessageAt)}`
              : '',
          ]
            .filter(Boolean)
            .join(' '),
          `socket|${nextState}`,
        ),
      );
    });
    const unsubscribeWorkbook = subscribeWorkbookEvents((message) => {
      appendEntry(summarizeWorkbookEventMessage(message));
    });
    const unsubscribeServer = subscribeServerEvents((message) => {
      appendEntry(summarizeServerEventMessage(message));
    });
    return () => {
      unsubscribeStatus();
      unsubscribeWorkbook();
      unsubscribeServer();
    };
  }, [paused]);

  useEffect(() => {
    if (!workbookUiState) return;
    const previous = previousUiStateRef.current;
    const nextEntries = buildRuntimeDebugEntries(previous, workbookUiState);
    nextEntries.forEach((entry) => appendEntry(entry));
    previousUiStateRef.current = workbookUiState;
  }, [workbookUiState, paused]);

  return (
    <>
      {pointerMarkerVisible ? (
        <div
          className="workbook-debug-pointer-marker"
          aria-hidden="true"
          style={{
            left: `${pointerX}px`,
            top: `${pointerY}px`,
          }}
        >
          <div className="workbook-debug-pointer-marker-dot" />
          <div className="workbook-debug-pointer-marker-label">
            {pointerDebug && (pointerDebug.pointCellId || pointerDebug.hoverCellId)
              ? String(pointerDebug.pointCellId || pointerDebug.hoverCellId || '')
              : 'pointer'}
          </div>
        </div>
      ) : null}
      <button
        type="button"
        className="workbook-debug-console-toggle"
        style={floatingStyle}
        onClick={() => setOpen((current) => !current)}
      >
        Debug Console
      </button>
      {open ? (
        <div
          className="workbook-debug-console"
          style={floatingStyle}
          role="dialog"
          aria-label="Debug console"
        >
          <div
            className="workbook-debug-console-head"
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
                startX: floatingOffset.x,
                startY: floatingOffset.y,
              };
              event.preventDefault();
            }}
          >
            <strong>Debug Console</strong>
            <div className="workbook-debug-console-actions">
              <button type="button" onClick={() => setPaused((current) => !current)}>
                {paused ? 'Resume' : 'Pause'}
              </button>
              <button type="button" onClick={() => setEntries([])}>
                Clear
              </button>
              <button type="button" onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
          </div>
          <div className="workbook-debug-console-list">
            <div className="workbook-debug-console-entry workbook-debug-console-entry-runtime workbook-debug-console-entry-pointer">
              <div className="workbook-debug-console-entry-meta">
                <span>pointer</span>
                <span>live</span>
                <span>{appRef && appRef.current ? 'runtime' : 'dom'}</span>
              </div>
              <pre className="workbook-debug-console-entry-detail workbook-debug-console-entry-detail-pre">
                {buildPointerDebugDetail(pointerDebug)}
              </pre>
            </div>
            {entries.length ? (
              entries.map((entry) => (
                <div
                  key={entry.id}
                  className={`workbook-debug-console-entry workbook-debug-console-entry-${entry.kind}`}
                >
                  <div className="workbook-debug-console-entry-meta">
                    <span>{formatDebugTime(entry.timestamp)}</span>
                    <span>{entry.kind}</span>
                    <span>{entry.label}</span>
                  </div>
                  <div className="workbook-debug-console-entry-detail">
                    {entry.detail || '(no detail)'}
                  </div>
                </div>
              ))
            ) : (
              <div className="workbook-debug-console-empty">No events yet.</div>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
