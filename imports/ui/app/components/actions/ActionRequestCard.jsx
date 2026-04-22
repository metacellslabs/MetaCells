import './action-request-card.css';
import { buildAppAuthAssetUrl } from '../../../../../lib/auth-client.js';

function buildRequestTitle(request) {
  const payload =
    request && request.payload && typeof request.payload === 'object'
      ? request.payload
      : {};
  const title = String(payload.title || '').trim();
  if (title) return title;
  const text = String(payload.text || '').trim();
  return text || 'Pending confirmation';
}

function buildRequestMediaLabel(request) {
  const media =
    request &&
    request.payload &&
    request.payload.media &&
    typeof request.payload.media === 'object'
      ? request.payload.media
      : null;
  if (!media) return '';
  return (
    String(media.name || '').trim() ||
    String(media.type || '').trim() ||
    String(media.url || '').trim() ||
    String(media.kind || '').trim()
  );
}

function buildRequestMediaPreview(request) {
  const media =
    request &&
    request.payload &&
    request.payload.media &&
    typeof request.payload.media === 'object'
      ? request.payload.media
      : null;
  if (!media) return null;
  const url = String(
    media.previewUrl || media.url || media.downloadUrl || '',
  ).trim();
  const authorizedUrl = buildAppAuthAssetUrl(url);
  const type = String(media.type || '').trim().toLowerCase();
  const name = String(media.name || '').trim();
  const label = buildRequestMediaLabel(request);
  if (!authorizedUrl) {
    return label ? { kind: 'label', label } : null;
  }
  if (type.startsWith('image/')) {
    return {
      kind: 'image',
      url: authorizedUrl,
      alt: name || label || 'Approval attachment',
      label,
    };
  }
  if (type.startsWith('video/')) {
    return {
      kind: 'video',
      url: authorizedUrl,
      type,
      label,
    };
  }
  if (type === 'application/pdf') {
    return {
      kind: 'link',
      url: authorizedUrl,
      label: label || name || 'Open PDF',
    };
  }
  return {
    kind: 'link',
    url: authorizedUrl,
    label: label || name || 'Open attachment',
  };
}

function formatRequestTime(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function buildRequestProgress(request) {
  const resolutionPolicy =
    request && request.resolutionPolicy && typeof request.resolutionPolicy === 'object'
      ? request.resolutionPolicy
      : {};
  const aggregate =
    request && request.aggregate && typeof request.aggregate === 'object'
      ? request.aggregate
      : {};
  const requiredApprovals = Math.max(
    1,
    Number(resolutionPolicy.requiredApprovals) || 1,
  );
  const approvalsCount = Math.max(0, Number(aggregate.approvalsCount) || 0);
  const rejectionsCount = Math.max(0, Number(aggregate.rejectionsCount) || 0);
  const pendingActorsCount = Math.max(0, Number(aggregate.pendingActorsCount) || 0);
  return {
    approvalsCount,
    requiredApprovals,
    rejectionsCount,
    pendingActorsCount,
    progressLabel: `${approvalsCount}/${requiredApprovals} approvals`,
  };
}

function buildRequestStatusLabel(request) {
  const status = String(request && request.status ? request.status : '').trim().toLowerCase();
  if (status === 'partially-approved') return 'Partially Approved';
  if (status === 'confirmed') return 'Confirmed';
  if (status === 'cancelled') return 'Cancelled';
  return 'Pending';
}

export function ActionRequestCard({
  request,
  busy,
  onRespond = null,
  onOpenOrigin = null,
  className = '',
  showRespondActions = true,
}) {
  const payload =
    request && request.payload && typeof request.payload === 'object'
      ? request.payload
      : {};
  const title = buildRequestTitle(request);
  const mediaPreview = buildRequestMediaPreview(request);
  const status = String(request && request.status ? request.status : '').trim().toLowerCase();
  const createdAt = formatRequestTime(
    status === 'confirmed' || status === 'cancelled'
      ? request && (request.resolvedAt || request.updatedAt || request.createdAt)
      : request && request.createdAt,
  );
  const progress = buildRequestProgress(request);
  const statusLabel = buildRequestStatusLabel(request);
  const payloadTitle = String(payload.title || '').trim();
  const bodyText = String(payload.text || '').trim();
  const showBodyText = Boolean(bodyText) && bodyText !== title && Boolean(payloadTitle);
  const showActionRow = Boolean(onOpenOrigin) || (showRespondActions && typeof onRespond === 'function');

  return (
    <article className={`action-request-card${className ? ` ${className}` : ''}`}>
      <div className="action-request-card__head">
        <div className="action-request-card__title-row">
          <div className="action-request-card__title-group">
            <div className="action-request-card__title">{title}</div>
            {createdAt ? <div className="action-request-card__time">{createdAt}</div> : null}
          </div>
          <div className="action-request-card__status">{statusLabel}</div>
        </div>
      </div>
      <div className="action-request-card__progress-row">
        <div className="action-request-card__progress">{progress.progressLabel}</div>
        {progress.rejectionsCount > 0 ? (
          <div className="action-request-card__progress-note">
            {progress.rejectionsCount} cancel
          </div>
        ) : null}
        {progress.pendingActorsCount > 0 ? (
          <div className="action-request-card__progress-note">
            {progress.pendingActorsCount} waiting
          </div>
        ) : null}
      </div>
      {showBodyText ? <div className="action-request-card__body">{bodyText}</div> : null}
      {mediaPreview ? (
        <div className="action-request-card__media">
          {mediaPreview.kind === 'image' ? (
            <>
              <img
                className="action-request-card__media-image"
                src={String(mediaPreview.url || '')}
                alt={String(mediaPreview.alt || 'Approval attachment')}
              />
              {mediaPreview.label ? (
                <div className="action-request-card__media-label">
                  {mediaPreview.label}
                </div>
              ) : null}
            </>
          ) : null}
          {mediaPreview.kind === 'video' ? (
            <>
              <video
                className="action-request-card__media-video"
                controls
                playsInline
                preload="metadata"
              >
                <source
                  src={String(mediaPreview.url || '')}
                  type={String(mediaPreview.type || 'video/mp4')}
                />
              </video>
              {mediaPreview.label ? (
                <div className="action-request-card__media-label">
                  {mediaPreview.label}
                </div>
              ) : null}
            </>
          ) : null}
          {mediaPreview.kind === 'link' ? (
            <a
              className="action-request-card__media-link"
              href={String(mediaPreview.url || '')}
              target="_blank"
              rel="noopener noreferrer"
            >
              {mediaPreview.label}
            </a>
          ) : null}
          {mediaPreview.kind === 'label' ? (
            <div className="action-request-card__media-label">
              {mediaPreview.label}
            </div>
          ) : null}
        </div>
      ) : null}
      {showActionRow ? (
        <div className="action-request-card__actions">
          {typeof onOpenOrigin === 'function' ? (
            <button
              type="button"
              className="action-request-button action-request-button--secondary"
              onClick={() => onOpenOrigin(request)}
            >
              Open cell
            </button>
          ) : null}
          {showRespondActions && typeof onRespond === 'function' ? (
            <>
              <button
                type="button"
                className="action-request-button action-request-button--confirm"
                disabled={busy}
                onClick={() => onRespond(request, 'confirm')}
              >
                Confirm
              </button>
              <button
                type="button"
                className="action-request-button action-request-button--cancel"
                disabled={busy}
                onClick={() => onRespond(request, 'cancel')}
              >
                Cancel
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
