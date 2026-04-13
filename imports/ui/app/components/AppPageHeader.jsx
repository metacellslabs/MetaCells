import { Link } from '../router.jsx';
import { MetaCellsLogo } from './MetaCellsLogo.jsx';

function joinClassNames(...values) {
  return values.filter(Boolean).join(' ');
}

export function AppPageHeader({
  className = '',
  title = '',
  subtitle = '',
  top = null,
  aside = null,
  compactLogo = false,
  showLogo = true,
}) {
  const hasTitle = String(title || '').trim().length > 0;
  const hasSubtitle = String(subtitle || '').trim().length > 0;
  const hasMain = showLogo || top || hasTitle || hasSubtitle;

  return (
    <div
      className={joinClassNames(
        'app-page-header',
        !hasMain ? 'app-page-header--aside-only' : '',
        className,
      )}
    >
      {hasMain ? (
        <div className="app-page-header__main">
          {showLogo ? (
            <Link className="app-page-header__brand" to="/" aria-label="Go to home">
              <MetaCellsLogo
                className="app-page-header__logo"
                compact={compactLogo}
                decorative
              />
            </Link>
          ) : null}
          <div className="app-page-header__copy">
            {top ? <div className="app-page-header__top">{top}</div> : null}
            {hasTitle ? <h1 className="app-page-header__title">{title}</h1> : null}
            {hasSubtitle ? <p className="app-page-header__subtitle">{subtitle}</p> : null}
          </div>
        </div>
      ) : null}
      {aside ? <div className="app-page-header__aside">{aside}</div> : null}
    </div>
  );
}
