import { lazy } from 'react';
import { Navigate, Route } from './router.jsx';
import { AuthCallbackPage } from './auth.jsx';
import { isTauriDesktopApp } from '../metacell/runtime/browser-runtime.js';

const HomePage = lazy(() =>
  import('./pages/HomePage.jsx').then((module) => ({
    default: module.HomePage,
  })),
);
const MarketplacePage = lazy(() =>
  import('./pages/MarketplacePage.jsx').then((module) => ({
    default: module.MarketplacePage,
  })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage.jsx').then((module) => ({
    default: module.SettingsPage,
  })),
);
const ActionRequestsPage = lazy(() =>
  import('./pages/ActionRequestsPage.jsx').then((module) => ({
    default: module.ActionRequestsPage,
  })),
);
const MediaLibraryPage = lazy(() =>
  import('./pages/MediaLibraryPage.jsx').then((module) => ({
    default: module.MediaLibraryPage,
  })),
);
const SheetPage = lazy(() =>
  import('./pages/SheetPage.jsx').then((module) => ({
    default: module.SheetPage,
  })),
);
const TestPage = lazy(() =>
  import('./pages/TestPage.jsx').then((module) => ({
    default: module.TestPage,
  })),
);
const StatsPage = lazy(() =>
  import('./pages/StatsPage.jsx').then((module) => ({
    default: module.StatsPage,
  })),
);
const RunMonitorPage = lazy(() =>
  import('./pages/RunMonitorPage.jsx').then((module) => ({
    default: module.RunMonitorPage,
  })),
);
const BillingPage = lazy(() =>
  import('./pages/BillingPage.jsx').then((module) => ({
    default: module.BillingPage,
  })),
);
const LogoIconPreviewPage = lazy(() =>
  import('./pages/LogoIconPreviewPage.jsx').then((module) => ({
    default: module.LogoIconPreviewPage,
  })),
);
function NotFoundPage() {
  return (
    <main className="home-page">
      <section className="home-card">
        <div className="home-section-head">
          <h2>Page not found</h2>
        </div>
        <p className="home-empty-note">
          The requested route does not exist in this app.
        </p>
      </section>
    </main>
  );
}

export function AppRoutes({ onOpenHelp }) {
  return buildAppRoutes(onOpenHelp);
}

export function buildAppRoutes(onOpenHelp) {
  const billingRouteElement = isTauriDesktopApp()
    ? <Navigate to="/settings?tab=ai" replace />
    : <BillingPage />;
  const billingPaymentsRouteElement = isTauriDesktopApp()
    ? <Navigate to="/settings?tab=ai" replace />
    : <BillingPage mode="payments" />;
  const billingUsageRouteElement = isTauriDesktopApp()
    ? <Navigate to="/settings?tab=ai" replace />
    : <BillingPage mode="usage" />;
  const billingTopUpRouteElement = isTauriDesktopApp()
    ? <Navigate to="/settings?tab=ai" replace />
    : <BillingPage mode="top-up" />;
  const billingReturnRouteElement = isTauriDesktopApp()
    ? <Navigate to="/settings?tab=ai" replace />
    : <BillingPage mode="return" />;
  return (
    <>
      <Route
        path="/report/:sheetId/:tabId"
        element={<SheetPage onOpenHelp={onOpenHelp} publishedMode={true} />}
      />
      <Route
        path="/metacell/:sheetId/:tabId"
        element={<SheetPage onOpenHelp={onOpenHelp} />}
      />
      <Route
        path="/metacell/:sheetId"
        element={<SheetPage onOpenHelp={onOpenHelp} />}
      />
      <Route
        path="/sheet/:sheetId/:tabId"
        element={<SheetPage onOpenHelp={onOpenHelp} />}
      />
      <Route path="/sheet/:sheetId" element={<SheetPage onOpenHelp={onOpenHelp} />} />
      <Route path="/settings" element={<SettingsPage />} />
      <Route path="/auth/callback" element={<AuthCallbackPage />} />
      <Route path="/actions" element={<ActionRequestsPage />} />
      <Route path="/media" element={<MediaLibraryPage />} />
      <Route path="/hub" element={<MarketplacePage />} />
      <Route path="/marketplace/workbook/:workbookSlug" element={<MarketplacePage />} />
      <Route path="/marketplace/workbooks/:workbookSlug" element={<MarketplacePage />} />
      <Route path="/marketplace/:workbookSlug" element={<MarketplacePage />} />
      <Route path="/marketplace" element={<MarketplacePage />} />
      <Route path="/stats" element={<StatsPage />} />
      <Route path="/billing" element={billingRouteElement} />
      <Route path="/billing/payments" element={billingPaymentsRouteElement} />
      <Route path="/billing/usage" element={billingUsageRouteElement} />
      <Route path="/billing/top-up" element={billingTopUpRouteElement} />
      <Route path="/billing/return" element={billingReturnRouteElement} />
      <Route path="/runs/:runId" element={<RunMonitorPage />} />
      <Route path="/runs" element={<RunMonitorPage />} />
      <Route path="/__logo-icon" element={<LogoIconPreviewPage />} />
      <Route path="/test" element={<TestPage />} />
      <Route path="/run/trigger" element={<HomePage key="home-run-trigger" mode="trigger" />} />
      <Route path="/run" element={<HomePage key="home-run" mode="run" />} />
      <Route path="/sandbox" element={<HomePage key="home-sandbox" mode="sandbox" />} />
      <Route path="/" element={<HomePage key="home-root" mode="sandbox" />} />
      <Route path="/home" element={<HomePage key="home-home" mode="sandbox" />} />
      <Route path="*" element={<NotFoundPage />} />
    </>
  );
}
