import { Link } from '../router.jsx';
import { AppPageHeader } from './AppPageHeader.jsx';
import { AppPageTemplate } from './AppPageTemplate.jsx';
import { AccountDropdown } from './AccountDropdown.jsx';
import { MetaCellsLogo } from './MetaCellsLogo.jsx';
import { UniversalSearchBox } from './UniversalSearchBox.jsx';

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

export function WorkflowPageTemplate({
  activePage,
  title,
  subtitle,
  search,
  primaryAction,
  headerActions = null,
  beforeToolbar = null,
  children,
}) {
  return (
    <AppPageTemplate
      className={`home-page home-page--dashboard workflow-page workflow-page--${activePage || 'main'}`}
      headerClassName="home-card home-dashboard-header app-page-shell-header"
      bodyClassName="home-card app-page-shell-body home-workspace-card home-workspace-card--single-column"
      sidebarClassName="home-layout-sidebar--hidden"
      contentClassName="app-page-shell-content home-workspace-main"
      header={
        <AppPageHeader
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
                  </div>
                </div>
                <div className="home-dashboard-actions">
                  {headerActions}
                  <AccountDropdown />
                </div>
              </div>
            </div>
          }
          title={title}
          subtitle={subtitle}
        />
      }
      sidebar={null}
      content={
        <>
          {beforeToolbar}
          {search || primaryAction ? (
            <div className="home-list-toolbar">
              {search ? (
                <UniversalSearchBox
                  className="workflow-page-search"
                  label=""
                  value={search.value}
                  onChange={search.onChange}
                  onAction={search.onAction}
                  actionLabel={search.actionLabel || 'Search'}
                  placeholder={search.placeholder || 'Search workflows...'}
                  countText={search.countText || ''}
                />
              ) : null}
              {primaryAction ? (
                <button
                  type="button"
                  className="home-create-button home-list-toolbar-action"
                  onClick={primaryAction.onClick}
                  disabled={primaryAction.disabled}
                >
                  {primaryAction.label}
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="home-panel-scroll-area">{children}</div>
        </>
      }
    />
  );
}
