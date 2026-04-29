import { createRoot } from 'react-dom/client';
import { App } from '../imports/ui/app/App.jsx';
import { AuthProvider } from '../imports/ui/app/auth.jsx';
import { RouterProvider } from '../imports/ui/app/router.jsx';
import './main.css';

const DEFAULT_BOOTSTRAP_THEME = 'minimal';
const WORKBOOK_THEME_STORAGE_KEY = 'metacells.workbookTheme';

function readBootstrapTheme() {
  if (typeof window === 'undefined' || !window.localStorage) {
    return DEFAULT_BOOTSTRAP_THEME;
  }
  try {
    const storedTheme = String(
      window.localStorage.getItem(WORKBOOK_THEME_STORAGE_KEY) || '',
    )
      .trim()
      .toLowerCase();
    if (
      storedTheme === 'dark' ||
      storedTheme === 'minimal' ||
      storedTheme === 'productive'
    ) {
      return storedTheme;
    }
  } catch (_error) {}
  return DEFAULT_BOOTSTRAP_THEME;
}

if (typeof document !== 'undefined') {
  const bootstrapTheme = readBootstrapTheme();
  document.documentElement.setAttribute('data-theme', bootstrapTheme);
  if (document.body) {
    document.body.setAttribute('data-theme', bootstrapTheme);
  }
}

const container = document.getElementById('react-target');
const root = createRoot(container);
root.render(
  <RouterProvider>
    <AuthProvider>
      <App />
    </AuthProvider>
  </RouterProvider>,
);
