import { useEffect, useMemo, useRef, useState } from 'react';
import { rpc } from '../../../../lib/rpc-client.js';
import { subscribeServerEvents } from '../../../../lib/transport/ws-client.js';
import { Link, useParams } from '../router.jsx';
import { MetaCellsLogo } from '../components/MetaCellsLogo.jsx';
import './settings-page.css';
import './run-monitor-page.css';

function normalizeRunRecord(run) {
  const source = run && typeof run === 'object' ? run : {};
  return {
    _id: String(source._id || source.runId || ''),
    formulaTitle: String(source.formulaTitle || source.formulaName || 'Runtime Formula'),
    formulaName: String(source.formulaName || source.definitionId || ''),
    argumentText: String(source.argumentText || '—'),
    invocationFormula: String(source.invocationFormula || ''),
    status: String(source.status || ''),
    statusText: String(source.statusText || ''),
    currentStepId: String(source.currentStepId || ''),
    currentPhase: String(source.currentPhase || ''),
    error: String(source.error || ''),
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
    completedAt: source.completedAt || null,
    failedAt: source.failedAt || null,
    lastCommitAt: source.lastCommitAt || null,
  };
}

function normalizeStepRecord(step) {
  const source = step && typeof step === 'object' ? step : {};
  return {
    _id: String(source._id || ''),
    stepId: String(source.stepId || ''),
    kind: String(source.kind || ''),
    label: String(source.label || ''),
    status: String(source.status || ''),
    statusText: String(source.statusText || ''),
    attempts: Number(source.attempts) || 0,
    error: String(source.error || ''),
    output:
      source.output && typeof source.output === 'object' && !Array.isArray(source.output)
        ? source.output
        : {},
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
    completedAt: source.completedAt || null,
  };
}

function normalizeCheckpointRecord(checkpoint) {
  const source = checkpoint && typeof checkpoint === 'object' ? checkpoint : {};
  return {
    _id: String(source._id || ''),
    phase: String(source.phase || ''),
    stepId: String(source.stepId || ''),
    cursor: String(source.cursor || ''),
    statusText: String(source.statusText || ''),
    payload:
      source.payload && typeof source.payload === 'object' && !Array.isArray(source.payload)
        ? source.payload
        : {},
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
  };
}

function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
}

function formatStatusLabel(status) {
  const value = String(status || '').trim().toLowerCase();
  if (!value) return 'Unknown';
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function formatJson(value) {
  const source =
    value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  if (!Object.keys(source).length) return '';
  try {
    return JSON.stringify(source, null, 2);
  } catch (_error) {
    return String(source);
  }
}

async function fetchRecentRuns() {
  const records = await rpc('virtualFormulas.listRecentRuns', 3);
  return (Array.isArray(records) ? records : []).map((item) => normalizeRunRecord(item));
}

async function fetchRunStatus(runId) {
  const response = await rpc('virtualFormulas.getRunStatus', runId);
  const source = response && typeof response === 'object' ? response : {};
  return {
    run: normalizeRunRecord(source.run),
    steps: (Array.isArray(source.steps) ? source.steps : []).map((item) =>
      normalizeStepRecord(item),
    ),
    checkpoints: (Array.isArray(source.checkpoints) ? source.checkpoints : []).map((item) =>
      normalizeCheckpointRecord(item),
    ),
  };
}

export function RunMonitorPage() {
  const { runId: routeRunId = '' } = useParams('/runs/:runId');
  const selectedRunId = String(routeRunId || '').trim();
  const [runs, setRuns] = useState([]);
  const [detail, setDetail] = useState(null);
  const [isLoadingRuns, setIsLoadingRuns] = useState(true);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [runsError, setRunsError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [lastEventAt, setLastEventAt] = useState(null);
  const refreshTimerRef = useRef(0);

  useEffect(() => {
    document.body.classList.add('route-home');
    document.body.classList.remove('route-sheet');
    return () => {
      document.body.classList.remove('route-home');
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setIsLoadingRuns(true);
    fetchRecentRuns()
      .then((records) => {
        if (cancelled) return;
        setRuns(records);
        setRunsError('');
        setIsLoadingRuns(false);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('Failed to load recent runs', error);
        setRunsError(
          String(
            (error && (error.reason || error.message)) || 'Failed to load recent runs',
          ),
        );
        setIsLoadingRuns(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedRunId) {
      setDetail(null);
      setDetailError('');
      setIsLoadingDetail(false);
      return () => {};
    }
    let cancelled = false;
    setIsLoadingDetail(true);
    fetchRunStatus(selectedRunId)
      .then((nextDetail) => {
        if (cancelled) return;
        setDetail(nextDetail);
        setDetailError('');
        setIsLoadingDetail(false);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('Failed to load run status', error);
        setDetail(null);
        setDetailError(
          String((error && (error.reason || error.message)) || 'Failed to load run'),
        );
        setIsLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRunId]);

  useEffect(() => {
    const unsubscribe = subscribeServerEvents((message) => {
      const event =
        message &&
        message.type === 'server.event' &&
        message.event &&
        typeof message.event === 'object'
          ? message.event
          : null;
      if (!event || String(event.scope || '') !== 'virtual-formulas') return;
      const payload =
        event.payload && typeof event.payload === 'object' ? event.payload : {};
      const eventRunId = String(payload.runId || '');
      setLastEventAt(new Date());
      if (refreshTimerRef.current) return;
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = 0;
        fetchRecentRuns()
          .then((records) => {
            setRuns(records);
            setRunsError('');
            setIsLoadingRuns(false);
          })
          .catch(() => {});
        if (!selectedRunId || !eventRunId || eventRunId !== selectedRunId) return;
        fetchRunStatus(selectedRunId)
          .then((nextDetail) => {
            setDetail(nextDetail);
            setDetailError('');
            setIsLoadingDetail(false);
          })
          .catch(() => {});
      }, 150);
    });
    return () => {
      unsubscribe();
      if (refreshTimerRef.current) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = 0;
      }
    };
  }, [selectedRunId]);

  const selectedRun = useMemo(() => {
    if (detail && detail.run && detail.run._id) return detail.run;
    return runs.find((item) => item._id === selectedRunId) || null;
  }, [detail, runs, selectedRunId]);

  return (
    <main className="home-page settings-page run-monitor-page">
      <section className="home-hero settings-hero">
        <div className="home-hero-copy">
          <div className="home-brand">
            <MetaCellsLogo className="home-brand-logo" decorative />
          </div>
          <h1>Run Monitor</h1>
          <p className="home-subtitle">
            Latest virtual formula runs with live execution updates.
          </p>
          <div className="home-actions">
            <Link className="home-secondary-link" to="/">
              Home
            </Link>
            <Link className="home-secondary-link" to="/stats">
              Stats
            </Link>
          </div>
        </div>
      </section>

      <section className="home-card">
        <div className="home-section-head">
          <h2>Latest Runs</h2>
        </div>

        <div className="settings-jobs-summary">
          <div className="settings-kv-item">
            <span className="settings-label">Loaded</span>
            <strong>{runs.length}</strong>
          </div>
          <div className="settings-kv-item">
            <span className="settings-label">Live</span>
            <strong>{lastEventAt ? formatDateTime(lastEventAt) : 'Waiting'}</strong>
          </div>
          <div className="settings-kv-item">
            <span className="settings-label">Selected</span>
            <strong>{selectedRun ? selectedRun.formulaTitle : '—'}</strong>
          </div>
        </div>

        {isLoadingRuns ? (
          <p className="home-empty-note">Loading runs...</p>
        ) : runsError ? (
          <p className="home-empty-note">Failed to load runs: {runsError}</p>
        ) : !runs.length ? (
          <p className="home-empty-note">No runs yet.</p>
        ) : (
          <div className="stats-jobs-table-wrap">
            <table className="stats-jobs-table">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Formula</th>
                  <th>Argument</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => {
                  const isActive = run._id === selectedRunId;
                  return (
                    <tr
                      key={run._id}
                      className={isActive ? 'run-monitor-row-active' : undefined}
                    >
                      <td>
                        <span
                          className={`settings-status run-monitor-status settings-status-${String(
                            run.status || 'unknown',
                          ).toLowerCase()}`}
                        >
                          {formatStatusLabel(run.status)}
                        </span>
                      </td>
                      <td>
                        <Link
                          className="run-monitor-table-link"
                          to={`/runs/${encodeURIComponent(run._id)}`}
                        >
                          {run.formulaTitle || run.formulaName || run._id}
                        </Link>
                        {run.statusText ? (
                          <span className="run-monitor-subline">{run.statusText}</span>
                        ) : null}
                      </td>
                      <td>
                        <span className="run-monitor-argument">{run.argumentText || '—'}</span>
                      </td>
                      <td>{formatDateTime(run.updatedAt || run.lastCommitAt || run.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="home-card">
        <div className="home-section-head">
          <h2>Run Details</h2>
        </div>

        {!selectedRunId ? (
          <p className="home-empty-note">Select a run to inspect its status.</p>
        ) : isLoadingDetail && !detail ? (
          <p className="home-empty-note">Loading run details...</p>
        ) : detailError ? (
          <p className="home-empty-note">Failed to load run details: {detailError}</p>
        ) : !detail || !detail.run || !detail.run._id ? (
          <p className="home-empty-note">Run details are not available.</p>
        ) : (
          <div className="run-monitor-detail-stack">
            <div className="run-monitor-detail-grid">
              <div className="settings-kv-item">
                <span className="settings-label">Status</span>
                <strong>{formatStatusLabel(detail.run.status)}</strong>
              </div>
              <div className="settings-kv-item">
                <span className="settings-label">Run ID</span>
                <strong className="stats-jobs-mono">{detail.run._id}</strong>
              </div>
              <div className="settings-kv-item">
                <span className="settings-label">Step</span>
                <strong>{detail.run.currentStepId || detail.run.currentPhase || '—'}</strong>
              </div>
              <div className="settings-kv-item">
                <span className="settings-label">Updated</span>
                <strong>{formatDateTime(detail.run.updatedAt || detail.run.createdAt)}</strong>
              </div>
            </div>

            <div className="settings-formula-detail">
              <span className="settings-label">Formula</span>
              <strong>{detail.run.formulaTitle || detail.run.formulaName || detail.run._id}</strong>
              <span className="run-monitor-subline">
                Argument: {detail.run.argumentText || '—'}
              </span>
              {detail.run.statusText ? (
                <p className="settings-provider-note">{detail.run.statusText}</p>
              ) : null}
              {detail.run.error ? (
                <p className="settings-provider-note">Error: {detail.run.error}</p>
              ) : null}
            </div>

            <div className="run-monitor-section">
              <div className="home-section-head">
                <h2>Steps</h2>
              </div>
              {!detail.steps.length ? (
                <p className="home-empty-note">No steps recorded yet.</p>
              ) : (
                <div className="stats-jobs-table-wrap">
                  <table className="stats-jobs-table">
                    <thead>
                      <tr>
                        <th>Status</th>
                        <th>Step</th>
                        <th>Kind</th>
                        <th>Updated</th>
                        <th>Details</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.steps.map((step) => {
                        const outputText = formatJson(step.output);
                        return (
                          <tr key={step._id || step.stepId}>
                            <td>
                              <span
                                className={`settings-status run-monitor-status settings-status-${String(
                                  step.status || 'unknown',
                                ).toLowerCase()}`}
                              >
                                {formatStatusLabel(step.status)}
                              </span>
                            </td>
                            <td className="stats-jobs-mono">
                              {step.label || step.stepId || '—'}
                              {step.stepId && step.label !== step.stepId ? (
                                <span className="run-monitor-subline">{step.stepId}</span>
                              ) : null}
                            </td>
                            <td>{step.kind || '—'}</td>
                            <td>
                              {formatDateTime(
                                step.updatedAt || step.completedAt || step.createdAt,
                              )}
                            </td>
                            <td>
                              {step.statusText ? (
                                <div className="run-monitor-cell-copy">{step.statusText}</div>
                              ) : null}
                              {step.error ? (
                                <div className="run-monitor-cell-copy">Error: {step.error}</div>
                              ) : null}
                              {outputText ? (
                                <pre className="run-monitor-code">{outputText}</pre>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="run-monitor-section">
              <div className="home-section-head">
                <h2>Timeline</h2>
              </div>
              {!detail.checkpoints.length ? (
                <p className="home-empty-note">No timeline events yet.</p>
              ) : (
                <div className="settings-live-feed">
                  <div className="settings-live-feed-list">
                    {detail.checkpoints.map((checkpoint) => {
                      const payloadText = formatJson(checkpoint.payload);
                      return (
                        <div
                          className="settings-live-feed-item run-monitor-timeline-item"
                          key={checkpoint._id || `${checkpoint.phase}-${checkpoint.stepId}`}
                        >
                          <time>
                            {formatDateTime(checkpoint.updatedAt || checkpoint.createdAt)}
                          </time>
                          <div className="run-monitor-timeline-copy">
                            <strong>
                              {checkpoint.phase || checkpoint.stepId || checkpoint.cursor || 'Event'}
                            </strong>
                            {checkpoint.stepId ? (
                              <span className="run-monitor-subline">
                                Step: {checkpoint.stepId}
                              </span>
                            ) : null}
                            {checkpoint.statusText ? (
                              <div className="run-monitor-cell-copy">
                                {checkpoint.statusText}
                              </div>
                            ) : null}
                            {payloadText ? (
                              <pre className="run-monitor-code">{payloadText}</pre>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
