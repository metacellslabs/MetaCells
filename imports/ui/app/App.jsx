import { Suspense, useEffect, useState } from 'react';
import { HelpOverlay } from '../help/HelpOverlay.jsx';
import { buildAppRoutes } from './routes.jsx';
import { Routes } from './router.jsx';
import { fetchSettingsCached } from './pages/ui-data-cache.js';
import { AuthGate, useAuth } from './auth.jsx';

export const App = () => {
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const auth = useAuth();

  useEffect(() => {
    if (auth.ready !== true) return;
    if (auth.enabled === true && auth.authenticated !== true) return;
    fetchSettingsCached().catch(() => {});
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
      <HelpOverlay isOpen={isHelpOpen} onClose={() => setIsHelpOpen(false)} />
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
