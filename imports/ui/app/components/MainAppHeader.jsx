import { Link } from '../router.jsx';
import { AccountDropdown } from './AccountDropdown.jsx';
import { AppPageHeader } from './AppPageHeader.jsx';
import { MetaCellsLogo } from './MetaCellsLogo.jsx';

function pageTabClass(page, activePage) {
  return [
    'home-workspace-tab',
    page === 'create' ? 'home-workspace-tab--sandbox' : '',
    page === 'automations' ? 'home-workspace-tab--run' : '',
    page === activePage ? 'active' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

function BellIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M15 17H5.8a1 1 0 0 1-.8-1.6l1.4-1.9A5 5 0 0 0 7.4 10.5V9a4.6 4.6 0 1 1 9.2 0v1.5a5 5 0 0 0 1 2.99l1.4 1.9a1 1 0 0 1-.8 1.6H15Z" />
      <path d="M10 19a2 2 0 0 0 4 0" />
    </svg>
  );
}

export function MainAppHeader({
  activePage = '',
  title,
  subtitle,
  className = '',
  headerActions = null,
}) {
  return (
    <AppPageHeader
      className={className}
      showLogo={false}
      showAccountMenu={false}
      top={
        <div className="home-dashboard-topbar">
          <Link className="app-page-header__brand home-dashboard-brand" to="/" aria-label="Go to home">
            <MetaCellsLogo className="app-page-header__logo" decorative />
          </Link>
          <div className="home-dashboard-controls">
            <div className="home-dashboard-nav">
              <div className="home-workspace-tabs" role="tablist" aria-label="Main navigation">
                <Link
                  to="/marketplace"
                  role="tab"
                  aria-selected={activePage === 'explore'}
                  className={pageTabClass('explore', activePage)}
                >
                  Explore
                </Link>
                <Link
                  to="/"
                  role="tab"
                  aria-selected={activePage === 'create'}
                  className={pageTabClass('create', activePage)}
                >
                  Create
                </Link>
                <Link
                  to="/run"
                  role="tab"
                  aria-selected={activePage === 'automations'}
                  className={pageTabClass('automations', activePage)}
                >
                  Automations
                </Link>
                <Link
                  to="/media"
                  role="tab"
                  aria-selected={activePage === 'media'}
                  className={pageTabClass('media', activePage)}
                >
                  Media
                </Link>
              </div>
            </div>
            <div className="home-dashboard-actions">
              <Link
                className="home-dashboard-approval-icon"
                to="/actions"
                aria-label="Open approvals"
                title="Review pending confirmation requests"
              >
                <BellIcon />
              </Link>
              {headerActions}
              <AccountDropdown />
            </div>
          </div>
        </div>
      }
      title={title}
      subtitle={subtitle}
    />
  );
}
