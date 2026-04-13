function joinClassNames(...values) {
  return values.filter(Boolean).join(' ');
}

export function AppPageTemplate({
  className = '',
  headerClassName = '',
  bodyClassName = '',
  sidebarClassName = '',
  contentClassName = '',
  header = null,
  sidebar = null,
  content = null,
}) {
  return (
    <main className={joinClassNames('app-page-template', className)}>
      <section className={joinClassNames('app-page-template__header', headerClassName)}>
        {header}
      </section>
      <section className={joinClassNames('app-page-template__body', bodyClassName)}>
        <aside className={joinClassNames('app-page-template__sidebar', sidebarClassName)}>
          {sidebar}
        </aside>
        <div className={joinClassNames('app-page-template__content', contentClassName)}>
          {content}
        </div>
      </section>
    </main>
  );
}
