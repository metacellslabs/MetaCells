import { useState } from 'react';

export function WorkbookPublishSuccessDialog({ result, onClose }) {
  const [copiedLink, setCopiedLink] = useState('');
  if (!result) return null;

  const appWorkbookUrl = String(result.appWorkbookUrl || '').trim();
  const solutionUrl = String(result.solutionUrl || '').trim();
  const copyUrl = appWorkbookUrl || solutionUrl || '';
  const handleCopyLink = async () => {
    if (!copyUrl || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(copyUrl);
      setCopiedLink(copyUrl);
    } catch (_error) {}
  };

  return (
    <div
      className="app-dialog-overlay"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="app-dialog-modal workbook-publish-result-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="workbook-publish-result-title"
      >
        <div className="app-dialog-header">
          <div className="workbook-publish-result-badge">Submitted</div>
          <h2
            id="workbook-publish-result-title"
            className="app-dialog-title"
          >
            Workbook sent to hub review
          </h2>
          <p className="app-dialog-description">
            {result.title
              ? `"${result.title}" is now waiting for moderation in the hub.`
              : 'Your workbook is now waiting for moderation in the hub.'}
          </p>
        </div>
        <div className="app-dialog-body workbook-publish-result-body">
          {appWorkbookUrl ? (
            <a
              className="workbook-publish-result-link"
              href={appWorkbookUrl}
              target="_blank"
              rel="noreferrer"
            >
              Open remix link
            </a>
          ) : null}
          {solutionUrl ? (
            <a
              className="workbook-publish-result-link workbook-publish-result-link--secondary"
              href={solutionUrl}
              target="_blank"
              rel="noreferrer"
            >
              Open public hub page
            </a>
          ) : null}
          {copyUrl ? (
            <button
              type="button"
              className="workbook-publish-result-copy"
              onClick={handleCopyLink}
            >
              {copiedLink === copyUrl
                ? 'Copied'
                : appWorkbookUrl
                  ? 'Copy remix link'
                  : 'Copy public link'}
            </button>
          ) : null}
          {result.dashboardUrl ? (
            <a
              className="workbook-publish-result-link workbook-publish-result-link--secondary"
              href={result.dashboardUrl}
              target="_blank"
              rel="noreferrer"
            >
              Open hub dashboard
            </a>
          ) : null}
        </div>
        <div className="app-dialog-actions">
          <button
            type="button"
            className="app-dialog-button"
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
