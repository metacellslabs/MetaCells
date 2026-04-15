import { useMemo, useState } from 'react';
import { Link } from '../router.jsx';
import { useLocation, useNavigate } from '../router.jsx';
import { useAuth } from '../auth.jsx';
import { MetaCellsLogo } from './MetaCellsLogo.jsx';
import {
  ToolbarDropdown,
  ToolbarDropdownOption,
} from './workbook/ToolbarDropdownMenu.jsx';

function joinClassNames(...values) {
  return values.filter(Boolean).join(' ');
}

function buildAvatarInitials(user) {
  const name = String((user && user.name) || '').trim();
  if (name) {
    const parts = name.split(/\s+/).filter(Boolean).slice(0, 2);
    const initials = parts.map((part) => part.charAt(0).toUpperCase()).join('');
    if (initials) return initials;
  }
  const email = String((user && user.email) || '').trim();
  return email ? email.charAt(0).toUpperCase() : 'U';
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
  const auth = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [authMenuOpen, setAuthMenuOpen] = useState(false);
  const hasTitle = String(title || '').trim().length > 0;
  const hasSubtitle = String(subtitle || '').trim().length > 0;
  const hasMain = showLogo || top || hasTitle || hasSubtitle;
  const authUser = auth.user && typeof auth.user === 'object' ? auth.user : null;
  const authInitials = useMemo(() => buildAvatarInitials(authUser), [authUser]);
  const isSettingsPage = String(location && location.pathname ? location.pathname : '') === '/settings';
  const authAside =
    auth.enabled === true && auth.authenticated === true ? (
      <ToolbarDropdown
        className="app-page-header__auth-dropdown"
        triggerClassName="app-page-header__auth-trigger"
        popoverClassName="app-page-header__auth-popover"
        open={authMenuOpen}
        onOpenChange={setAuthMenuOpen}
        ariaLabel="Open account menu"
        title="Account"
        trigger={
          <>
            <span className="app-page-header__avatar" aria-hidden="true">
              {authInitials}
            </span>
            <span className="app-page-header__auth-trigger-icon" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="none">
                <path
                  d="M4 6.5 8 10l4-3.5"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
          </>
        }
      >
        <div className="app-page-header__auth-menu-copy">
          <span className="app-page-header__auth-name">
            {String((authUser && authUser.name) || '').trim() || 'Signed in'}
          </span>
          {String((authUser && authUser.email) || '').trim() ? (
            <span className="app-page-header__auth-email">
              {String(authUser.email || '').trim()}
            </span>
          ) : null}
        </div>
        <ToolbarDropdownOption
          isActive={isSettingsPage}
          onClick={() => {
            setAuthMenuOpen(false);
            if (!isSettingsPage) navigate('/settings');
          }}
        >
          Settings
        </ToolbarDropdownOption>
        <ToolbarDropdownOption
          onClick={() => {
            setAuthMenuOpen(false);
            auth.logout();
          }}
        >
          Log out
        </ToolbarDropdownOption>
      </ToolbarDropdown>
    ) : null;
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
