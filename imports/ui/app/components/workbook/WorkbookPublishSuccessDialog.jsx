export function WorkbookPublishSuccessDialog({ result, onClose }) {
  if (!result) return null;

  const solutionUrl = String(result.solutionUrl || '').trim();
  const dashboardUrl = String(result.dashboardUrl || '').trim();
  const isPrivate = String(result.visibility || '').toLowerCase() === 'private';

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
          <div className="workbook-publish-result-badge">
            {isPrivate ? 'Private draft' : 'Submitted'}
          </div>
          <h2
            id="workbook-publish-result-title"
            className="app-dialog-title"
          >
            {isPrivate ? 'Saved to your Hub drafts' : 'Workbook sent to hub review'}
          </h2>
          <p className="app-dialog-description">
            {result.title
              ? isPrivate
                ? `"${result.title}" is available only in your Hub dashboard.`
                : `"${result.title}" is now waiting for moderation in the hub.`
              : isPrivate
                ? 'Your export is available only in your Hub dashboard.'
                : 'Your workbook is now waiting for moderation in the hub.'}
          </p>
        </div>
        <div className="app-dialog-body workbook-publish-result-body">
          {isPrivate && dashboardUrl ? (
            <a
              className="workbook-publish-result-link workbook-publish-result-link--secondary"
              href={dashboardUrl}
              target="_blank"
              rel="noreferrer"
            >
              Open Hub dashboard
            </a>
          ) : null}
          {!isPrivate && solutionUrl ? (
            <a
              className="workbook-publish-result-link workbook-publish-result-link--secondary"
              href={solutionUrl}
              target="_blank"
              rel="noreferrer"
            >
              Open public hub page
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
