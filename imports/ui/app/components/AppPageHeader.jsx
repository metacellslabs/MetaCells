import { Link } from '../router.jsx';
import { useAuth } from '../auth.jsx';
import { MetaCellsLogo } from './MetaCellsLogo.jsx';
import { AccountDropdown } from './AccountDropdown.jsx';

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
  showAccountMenu = true,
}) {
  const auth = useAuth();
  const hasTitle = String(title || '').trim().length > 0;
  const hasSubtitle = String(subtitle || '').trim().length > 0;
  const hasMain = showLogo || top || hasTitle || hasSubtitle;
  const authAside =
    showAccountMenu && auth.enabled === true && auth.authenticated === true
      ? <AccountDropdown />
      : null;
  const renderedAside =
    aside && authAside ? (
      <>
        {aside}
        {authAside}
      </>
    ) : (
      aside || authAside
    );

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
      {renderedAside ? <div className="app-page-header__aside">{renderedAside}</div> : null}
    </div>
  );
}
