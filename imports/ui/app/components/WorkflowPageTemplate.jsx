import { AppPageTemplate } from './AppPageTemplate.jsx';
import { MainAppHeader } from './MainAppHeader.jsx';
import { UniversalSearchBox } from './UniversalSearchBox.jsx';

function joinClassNames(...values) {
  return values.filter(Boolean).join(' ');
}

export function WorkflowPageTemplate({
  activePage,
  title,
  subtitle,
  className = '',
  headerClassName = '',
  bodyClassName = '',
  sidebarClassName = '',
  contentClassName = '',
  search,
  primaryAction,
  headerActions = null,
  beforeToolbar = null,
  children,
}) {
  return (
    <AppPageTemplate
      className={joinClassNames(
        'home-page home-page--dashboard workflow-page',
        `workflow-page--${activePage || 'main'}`,
        className,
      )}
      headerClassName={joinClassNames(
        'home-card home-dashboard-header app-page-shell-header',
        headerClassName,
      )}
      bodyClassName={joinClassNames(
        'home-card app-page-shell-body home-workspace-card home-workspace-card--single-column',
        bodyClassName,
      )}
      sidebarClassName={joinClassNames('home-layout-sidebar--hidden', sidebarClassName)}
      contentClassName={joinClassNames(
        'app-page-shell-content home-workspace-main',
        contentClassName,
      )}
      header={
        <MainAppHeader
          activePage={activePage}
          title={title}
          subtitle={subtitle}
          headerActions={headerActions}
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
