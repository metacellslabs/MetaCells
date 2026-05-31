import { t } from "../../../i18n/index.js";
export function WorkbookPublishSuccessDialog({
  result,
  onClose
}) {
  if (!result) return null;
  const solutionUrl = String(result.solutionUrl || '').trim();
  const dashboardUrl = String(result.dashboardUrl || '').trim();
  const isPrivate = String(result.visibility || '').toLowerCase() === 'private';
  const description = result.title ? isPrivate ? t("publish.privateNamed", {
    title: result.title
  }) : t("publish.publicNamed", {
    title: result.title
  }) : isPrivate ? t("publish.privateFallback") : t("publish.publicFallback");
  return <div className="app-dialog-overlay" role="presentation" onClick={event => {
    if (event.target === event.currentTarget) {
      onClose();
    }
  }}>
      <div className="app-dialog-modal workbook-publish-result-dialog" role="dialog" aria-modal="true" aria-labelledby="workbook-publish-result-title">
        <div className="app-dialog-header">
          <div className="workbook-publish-result-badge">
            {isPrivate ? t("publish.privateDraft") : t("publish.submitted")}
          </div>
          <h2 id="workbook-publish-result-title" className="app-dialog-title">
            {isPrivate ? t("publish.privateTitle") : t("publish.publicTitle")}
          </h2>
          <p className="app-dialog-description">
            {description}
          </p>
        </div>
        <div className="app-dialog-body workbook-publish-result-body">
          {isPrivate && dashboardUrl ? <a className="workbook-publish-result-link workbook-publish-result-link--secondary" href={dashboardUrl} target="_blank" rel="noreferrer">{t("app.openHubDashboard")}</a> : null}
          {!isPrivate && solutionUrl ? <a className="workbook-publish-result-link workbook-publish-result-link--secondary" href={solutionUrl} target="_blank" rel="noreferrer">{t("app.openPublicHubPage")}</a> : null}
        </div>
        <div className="app-dialog-actions">
          <button type="button" className="app-dialog-button" onClick={onClose}>{t("action.close")}</button>
        </div>
      </div>
    </div>;
}
