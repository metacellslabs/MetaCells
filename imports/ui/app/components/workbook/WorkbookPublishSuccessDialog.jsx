export function WorkbookPublishSuccessDialog({ result, onClose }) {
  if (!result) return null;

  const solutionUrl = String(result.solutionUrl || '').trim();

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
