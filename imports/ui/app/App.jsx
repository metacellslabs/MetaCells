import { Suspense, lazy, useEffect, useState } from 'react';
import { buildAppRoutes } from './routes.jsx';
import { Routes } from './router.jsx';
import { fetchSettingsCachedLazy } from './pages/load-ui-data-cache.js';
import { AuthGate, useAuth } from './auth.jsx';
import { AppNotificationCenter } from './components/AppNotificationCenter.jsx';
import '../../../client/styles/pages/app-pages.css';

const HelpOverlay = lazy(() =>
  import('../help/HelpOverlay.jsx').then((module) => ({
    default: module.HelpOverlay,
  })),
);

export const App = () => {
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const auth = useAuth();

  useEffect(() => {
    if (auth.ready !== true) return;
    if (auth.enabled === true && auth.authenticated !== true) return;
    var cancelled = false;
    var timeoutId = null;
    var idleCallbackId = null;
    var startFetch = function () {
      if (cancelled) return;
      fetchSettingsCachedLazy().catch(() => {});
    };
    if (
      typeof window !== 'undefined' &&
      typeof window.requestIdleCallback === 'function'
    ) {
      idleCallbackId = window.requestIdleCallback(startFetch, { timeout: 500 });
    } else if (typeof window !== 'undefined') {
      timeoutId = window.setTimeout(startFetch, 120);
    } else {
      startFetch();
    }
    return () => {
      cancelled = true;
      if (
        idleCallbackId != null &&
        typeof window !== 'undefined' &&
        typeof window.cancelIdleCallback === 'function'
      ) {
        window.cancelIdleCallback(idleCallbackId);
      }
      if (timeoutId != null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
    };
  }, [auth.authenticated, auth.enabled, auth.ready]);

  useEffect(() => {
    if (typeof document === 'undefined' || !document.body) return undefined;
    const isDesktopApp =
      typeof window !== 'undefined' &&
      !!(
        window.__TAURI_INTERNALS__ ||
        window.__TAURI__ ||
        String(
          (window.navigator && window.navigator.userAgent) || '',
        ).includes('Tauri')
      );
    document.body.classList.toggle('is-desktop-app', isDesktopApp);
    return () => {
      document.body.classList.remove('is-desktop-app');
    };
  }, []);

  return (
    <>
      {isHelpOpen ? (
        <Suspense fallback={null}>
          <HelpOverlay isOpen={isHelpOpen} onClose={() => setIsHelpOpen(false)} />
        </Suspense>
      ) : null}
      <AppNotificationCenter />
      <Suspense
        fallback={
          <main className="home-page">
            <section className="home-card">
              <p className="home-empty-note">Loading page...</p>
            </section>
          </main>
        }
      >
        <AuthGate>
          <Routes>{buildAppRoutes(() => setIsHelpOpen(true))}</Routes>
        </AuthGate>
      </Suspense>
    </>
  );
};
