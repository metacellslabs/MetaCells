import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'Request failed.');
  return payload;
}

function App() {
  const [apps, setApps] = useState([]);
  const [selectedAppId, setSelectedAppId] = useState('');
  const [tasks, setTasks] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [comment, setComment] = useState('');
  const [message, setMessage] = useState('');

  function taskAppId(task) {
    return task.app || 'app';
  }

  function isReviewConsoleTask(task) {
    try {
      return new URL(task.url).origin === window.location.origin;
    } catch {
      return false;
    }
  }

  async function loadReviewState() {
    const [appsPayload, tasksPayload] = await Promise.all([api('/api/apps'), api('/api/tasks')]);
    setApps(appsPayload.apps);
    setTasks(tasksPayload.tasks);
    setSelectedAppId((current) => current || appsPayload.apps[0]?.id || '');
  }

  useEffect(() => {
    loadReviewState().catch((error) => setMessage(error.message));
    const timer = setInterval(() => {
      loadReviewState().catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  const selectedApp = useMemo(
    () => apps.find((app) => app.id === selectedAppId) || apps[0] || null,
    [apps, selectedAppId],
  );

  const appTasks = useMemo(
    () => tasks.filter((task) => taskAppId(task) === selectedApp?.id && !isReviewConsoleTask(task)),
    [selectedApp, tasks],
  );

  const selectedTask = useMemo(
    () => appTasks.find((task) => task.id === selectedId) || appTasks[0] || null,
    [appTasks, selectedId],
  );

  async function sendFeedback() {
    if (!selectedTask) return;
    try {
      const payload = await api(`/api/tasks/${selectedTask.id}/feedback`, {
        method: 'POST',
        body: JSON.stringify({ action: 'comment', comment }),
      });
      setComment('');
      await loadReviewState();
      setSelectedId(payload.task.id);
      setMessage('Sent to Codex.');
    } catch (error) {
      setMessage(error.message);
    }
  }

  return (
    <main className="review-console">
      <aside className="sidebar">
        <header className="sidebar-header">
          <h1>Reviews</h1>
          <button type="button" onClick={loadReviewState}>Refresh</button>
        </header>

        <section className="app-list">
          {apps.length === 0 ? (
            <p className="muted">No apps found.</p>
          ) : (
            apps.map((app) => (
              <button
                className={`app-item ${app.id === selectedApp?.id ? 'selected' : ''}`}
                key={app.id}
                type="button"
                onClick={() => {
                  setSelectedAppId(app.id);
                  setSelectedId('');
                  setMessage('');
                }}
              >
                {app.name}
              </button>
            ))
          )}
        </section>

        <section className="task-list">
          {appTasks.length === 0 ? (
            <p className="muted">No checks for {selectedApp?.name || 'this app'}.</p>
          ) : (
            appTasks.map((task) => (
              <button
                className={`task-item ${task.id === selectedTask?.id ? 'selected' : ''}`}
                key={task.id}
                type="button"
                onClick={() => setSelectedId(task.id)}
              >
                <span>{task.title}</span>
              </button>
            ))
          )}
        </section>
      </aside>

      <section className="workspace">
        {selectedTask ? (
          <>
            <header className="task-header">
              <div>
                <h2>{selectedTask.title}</h2>
                <p>{selectedTask.branch || selectedTask.url}</p>
              </div>
              <a href={selectedTask.url} target="_blank" rel="noreferrer">Open</a>
            </header>

            <div className="preview-shell">
              <iframe title={selectedTask.title} src={selectedTask.url} />
            </div>

            <section className="review-panel">
              <label>
                Comment
                <textarea
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  rows="4"
                  placeholder="What should Codex change or what is approved?"
                />
              </label>

              <div className="actions">
                <button type="button" className="primary" onClick={sendFeedback}>
                  Send to Codex
                </button>
              </div>
              {message ? <p className="message">{message}</p> : null}
            </section>
          </>
        ) : (
          <div className="empty-state">Select an app with checks.</div>
        )}
      </section>
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
