import { Link } from '../router.jsx';

export function WorkflowCard({
  title,
  description,
  tags,
  logo,
  actionLabel,
  actionHref,
  onAction,
  disabled,
  className = '',
}) {
  const normalizedTags = Array.isArray(tags)
    ? tags.map((tag) => String(tag || '').trim()).filter(Boolean)
    : [];
  const cardClassName = ['workflow-card', className].filter(Boolean).join(' ');
  const actionClassName = 'home-create-button workflow-card-action';
  const actionText = String(actionLabel || 'Open').trim() || 'Open';

  return (
    <article className={cardClassName}>
      <div className="workflow-card-main">
        {logo ? <div className="workflow-card-logo">{logo}</div> : null}
        <div className="workflow-card-copy">
          <h3>{title}</h3>
          {description ? <p>{description}</p> : null}
        </div>
        {normalizedTags.length ? (
          <div className="workflow-card-tags">
            {normalizedTags.map((tag) => (
              <span key={tag} className="workflow-card-tag">
                {tag}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {actionHref ? (
        <Link className={actionClassName} to={actionHref}>
          {actionText}
        </Link>
      ) : (
        <button
          type="button"
          className={actionClassName}
          onClick={onAction}
          disabled={disabled}
        >
          {actionText}
        </button>
      )}
    </article>
  );
}
