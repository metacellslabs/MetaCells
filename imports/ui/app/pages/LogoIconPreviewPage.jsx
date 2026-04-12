import { useEffect } from 'react';
import { MetaCellsLogo } from '../components/MetaCellsLogo.jsx';

export function LogoIconPreviewPage() {
  useEffect(() => {
    if (typeof document === 'undefined' || !document.body) return undefined;
    document.body.classList.add('route-logo-icon');
    return () => {
      document.body.classList.remove('route-logo-icon');
    };
  }, []);

  return (
    <main className="logo-icon-preview-page" aria-label="MetaCells app icon preview">
      <div className="logo-icon-preview-canvas" aria-hidden="true">
        <div className="logo-icon-preview-tile">
          <MetaCellsLogo variant="app-icon" iconOnly decorative />
        </div>
      </div>
    </main>
  );
}
