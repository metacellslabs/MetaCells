import { Fragment, useMemo } from 'react';
import './workbook-brainstorm-session-dialog.css';

function getAppInstance(appRef) {
  return appRef && appRef.current ? appRef.current : null;
}

function formatDateTime(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : '';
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

function statusLabel(status) {
  const normalized = String(status || '').trim().toLowerCase();
  if (!normalized) return 'Unknown';
  return normalized.replace(/_/g, ' ');
}

function phaseLabel(entry) {
  const phase = String((entry && entry.phase) || '').trim().replace(/_/g, ' ');
  const round = Number((entry && entry.round) || 0);
  return round > 0 ? `Round ${round} / ${phase || 'message'}` : phase || 'message';
}

function parseInlineMarkdown(text, keyPrefix) {
  const source = String(text == null ? '' : text);
  const tokens = source.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g);
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-inline-${index}`;
    if (/^`[^`]+`$/.test(token)) {
      return <code key={key}>{token.slice(1, -1)}</code>;
    }
    if (/^\*\*[^*]+\*\*$/.test(token)) {
      return <strong key={key}>{parseInlineMarkdown(token.slice(2, -2), key)}</strong>;
    }
    if (/^\*[^*]+\*$/.test(token)) {
      return <em key={key}>{parseInlineMarkdown(token.slice(1, -1), key)}</em>;
    }
    const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const href = String(linkMatch[2] || '').trim();
      const safeHref = /^(https?:|\/|#)/i.test(href) ? href : '#';
      return (
        <a key={key} href={safeHref} target="_blank" rel="noreferrer">
          {linkMatch[1]}
        </a>
      );
    }
    return <Fragment key={key}>{token}</Fragment>;
  });
}

function MarkdownBlock({ text }) {
  const blocks = useMemo(() => {
    const lines = String(text == null ? '' : text).replace(/\r\n/g, '\n').split('\n');
    const result = [];
    let paragraph = [];
    let list = [];
    let code = [];
    let inCode = false;

    function flushParagraph() {
      if (!paragraph.length) return;
      result.push({ type: 'p', text: paragraph.join('\n') });
      paragraph = [];
    }

    function flushList() {
      if (!list.length) return;
      result.push({ type: 'ul', items: list });
      list = [];
    }

    function flushCode() {
      result.push({ type: 'code', text: code.join('\n') });
      code = [];
    }

    lines.forEach((line) => {
      if (/^\s*```/.test(line)) {
        if (inCode) {
          inCode = false;
          flushCode();
        } else {
          flushParagraph();
          flushList();
          inCode = true;
          code = [];
        }
        return;
      }
      if (inCode) {
        code.push(line);
        return;
      }
      if (!line.trim()) {
        flushParagraph();
        flushList();
        return;
      }
      const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
      if (headingMatch) {
        flushParagraph();
        flushList();
        result.push({ type: `h${headingMatch[1].length}`, text: headingMatch[2] });
        return;
      }
      const bulletMatch = line.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/);
      if (bulletMatch) {
        flushParagraph();
        list.push(bulletMatch[1]);
        return;
      }
      flushList();
      paragraph.push(line);
    });
    if (inCode) flushCode();
    flushParagraph();
    flushList();
    return result;
  }, [text]);

  return (
    <div className="brainstorm-session-markdown">
      {blocks.map((block, index) => {
        const key = `md-${index}`;
        if (block.type === 'h1') {
          return <h3 key={key}>{parseInlineMarkdown(block.text, key)}</h3>;
        }
        if (block.type === 'h2' || block.type === 'h3') {
          return <h4 key={key}>{parseInlineMarkdown(block.text, key)}</h4>;
        }
        if (block.type === 'ul') {
          return (
            <ul key={key}>
              {block.items.map((item, itemIndex) => (
                <li key={`${key}-${itemIndex}`}>{parseInlineMarkdown(item, `${key}-${itemIndex}`)}</li>
              ))}
            </ul>
          );
        }
        if (block.type === 'code') {
          return <pre key={key}>{block.text}</pre>;
        }
        return <p key={key}>{parseInlineMarkdown(block.text, key)}</p>;
      })}
    </div>
  );
}

export function WorkbookBrainstormSessionDialog({ workbookUiState, appRef }) {
  const ui =
    workbookUiState && workbookUiState.brainstormSessionUi
      ? workbookUiState.brainstormSessionUi
      : null;
  const isOpen = ui ? ui.open === true : false;
  const loading = ui ? ui.loading === true : false;
  const errorText = ui ? String(ui.errorText || '') : '';
  const sheetId = ui ? String(ui.sheetId || '') : '';
  const cellId = ui ? String(ui.cellId || '').toUpperCase() : '';
  const session = ui && ui.session && typeof ui.session === 'object' ? ui.session : null;
  const transcript =
    session && Array.isArray(session.transcript) ? session.transcript : [];
  const tabs =
    workbookUiState && Array.isArray(workbookUiState.tabs) ? workbookUiState.tabs : [];
  const title = useMemo(() => buildTitle(tabs, sheetId, cellId), [tabs, sheetId, cellId]);
  const app = getAppInstance(appRef);

  const handleClose = () => {
    if (app && typeof app.hideBrainstormSessionDialog === 'function') {
      app.hideBrainstormSessionDialog();
    }
  };

  const handleRefresh = () => {
    if (app && typeof app.showBrainstormSessionForCell === 'function' && cellId) {
      app.showBrainstormSessionForCell(cellId);
    }
  };

  return (
    <div
      className="brainstorm-session-overlay"
      hidden={!isOpen}
      style={{ display: isOpen ? 'flex' : 'none' }}
      onClick={(event) => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <div
        className="brainstorm-session-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="brainstorm-session-title"
      >
        <div className="brainstorm-session-head">
          <div>
            <h2 id="brainstorm-session-title">BRAINSTORM Session</h2>
            <p>{title}</p>
          </div>
          <div className="brainstorm-session-head-actions">
            <button type="button" onClick={handleRefresh} disabled={loading || !cellId}>
              Refresh
            </button>
            <button
              type="button"
              className="brainstorm-session-close"
              onClick={handleClose}
              aria-label="Close"
            >
              X
            </button>
          </div>
        </div>

        <div className="brainstorm-session-body">
          {session ? (
            <div className="brainstorm-session-summary">
              <div>
                <span>Status</span>
                <strong>{statusLabel(session.status)}</strong>
              </div>
              <div>
                <span>Rounds</span>
                <strong>{Number(session.rounds || 0) || 'N/A'}</strong>
              </div>
              <div>
                <span>Participants</span>
                <strong>{Number(session.participantCount || 0) || 'N/A'}</strong>
              </div>
              <div>
                <span>Completed</span>
                <strong>{formatDateTime(session.completedAt) || 'N/A'}</strong>
              </div>
            </div>
          ) : null}

          {errorText ? <div className="brainstorm-session-error">{errorText}</div> : null}
          {loading ? <div className="brainstorm-session-empty">Loading session...</div> : null}

          {!loading && !session ? (
            <div className="brainstorm-session-empty">
              No BRAINSTORM job has been recorded for this cell yet.
            </div>
          ) : null}

          {!loading && session && session.error ? (
            <div className="brainstorm-session-error">{session.error}</div>
          ) : null}

          {!loading && session && session.meetingMinutesSummary ? (
            <section className="brainstorm-session-minutes">
              <h3>Meeting Minutes</h3>
              <MarkdownBlock text={session.meetingMinutesSummary} />
            </section>
          ) : null}

          {!loading && transcript.length ? (
            <div className="brainstorm-session-chat" aria-label="BRAINSTORM transcript">
              {transcript.map((entry, index) => {
                const role = String((entry && entry.role) || '').toLowerCase();
                const phase = String((entry && entry.phase) || '').toLowerCase();
                const isParticipant = role === 'participant';
                const bubbleClass = [
                  'brainstorm-session-message',
                  isParticipant
                    ? 'brainstorm-session-message--participant'
                    : 'brainstorm-session-message--facilitator',
                  phase ? `brainstorm-session-message--${phase}` : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                return (
                  <article
                    key={String(entry.id || '') || `entry-${index}`}
                    className={bubbleClass}
                  >
                    <div className="brainstorm-session-message-meta">
                      <strong>{String(entry.speaker || '').trim() || 'BRAINSTORM'}</strong>
                      <span>{phaseLabel(entry)}</span>
                    </div>
                    <MarkdownBlock text={entry.text} />
                  </article>
                );
              })}
            </div>
          ) : null}

          {!loading && session && !transcript.length ? (
            <div className="brainstorm-session-empty">
              The latest job exists, but its transcript is not available yet.
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
