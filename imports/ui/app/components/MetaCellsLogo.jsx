import '../../../../client/styles/toolbar.css';

function joinClassNames(...values) {
  return values.filter(Boolean).join(' ');
}

const ROBOT_LOGO_SRC = '/robot-logo.png';

export function MetaCellsLogo({
  className = '',
  variant = 'hero',
  compact = false,
  iconOnly = false,
  decorative = false,
  title = 'MetaCells',
}) {
  const accessibleLabel = decorative ? undefined : title;
  const isHero = variant === 'hero' && !iconOnly;

  return (
    <span
      className={joinClassNames(
        'metacells-logo',
        variant ? `metacells-logo--${variant}` : '',
        compact ? 'metacells-logo--compact' : '',
        iconOnly ? 'metacells-logo--icon-only' : '',
        className,
      )}
      role={decorative ? undefined : 'img'}
      aria-label={accessibleLabel}
      aria-hidden={decorative ? 'true' : undefined}
    >
      <span
        className={joinClassNames(
          'metacells-logo__surface',
          isHero ? 'metacells-logo__surface--hero' : '',
        )}
        aria-hidden="true"
      >
        <span className="metacells-logo__corner metacells-logo__corner--top-left">
          <span className="metacells-logo__segment metacells-logo__segment--horizontal" />
          <span className="metacells-logo__segment metacells-logo__segment--vertical" />
        </span>
        <span className="metacells-logo__corner metacells-logo__corner--top-right">
          <span className="metacells-logo__segment metacells-logo__segment--horizontal" />
          <span className="metacells-logo__segment metacells-logo__segment--vertical" />
        </span>
        <span className="metacells-logo__corner metacells-logo__corner--bottom-left">
          <span className="metacells-logo__segment metacells-logo__segment--horizontal" />
          <span className="metacells-logo__segment metacells-logo__segment--vertical" />
        </span>
        <span className="metacells-logo__corner metacells-logo__corner--bottom-right">
          <span className="metacells-logo__segment metacells-logo__segment--horizontal" />
          <span className="metacells-logo__segment metacells-logo__segment--vertical" />
        </span>
        <span className="metacells-logo__content">
          <img className="metacells-logo__robot" src={ROBOT_LOGO_SRC} alt="" />
          {iconOnly ? null : (
            <span className="metacells-logo__wordmark" aria-hidden="true">
              MetaCells
            </span>
          )}
        </span>
        <span className="metacells-logo__frame" />
        <span className="metacells-logo__dot" />
      </span>
    </span>
  );
}
