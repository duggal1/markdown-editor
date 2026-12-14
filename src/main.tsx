import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import BootShell from './components/BootShell';
import { applyAccentTheme } from './lib/accentTheme';

// Apply the saved appearance before either Flow or Draw mounts.
let savedAppearance: { theme?: string; accentTheme?: Parameters<typeof applyAccentTheme>[0] } = {};
try { savedAppearance = JSON.parse(localStorage.getItem('flow.preferences.v1') || '{}') || {}; } catch { /* Storage unavailable. */ }
applyAccentTheme(savedAppearance.accentTheme);
document.documentElement.dataset.theme = savedAppearance.theme === 'light' ? 'light' : 'dark';

/**
 * A lazy chunk can fail transiently, or permanently for a tab that loaded
 * index.html before a deploy replaced the hashed assets. Retrying the import
 * fixes the transient case; one guarded hard reload fixes the stale-deploy
 * case (a reload fetches the current index.html and its matching chunks).
 * Without this, the boot shell shimmers forever until a manual reload.
 */
function lazyPage(factory: () => Promise<{ default: React.ComponentType<any> }>) {
  return React.lazy(async () => {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await factory(); }
      catch (error) {
        lastError = error;
        if (attempt < 2) await new Promise(resolve => window.setTimeout(resolve, 400 * (attempt + 1)));
      }
    }
    try {
      const key = 'flow.chunk.reload.v1';
      const last = Number(sessionStorage.getItem(key) || 0);
      if (Date.now() - last > 30_000) {
        sessionStorage.setItem(key, String(Date.now()));
        window.location.reload();
        await new Promise(resolve => window.setTimeout(resolve, 5_000));
      }
    } catch { /* Storage blocked: surface the error boundary below. */ }
    throw lastError instanceof Error ? lastError : new Error('Page chunk failed to load');
  });
}

const App = lazyPage(() => import('./App'));
const DrawPage = lazyPage(() => import('./draw/DrawPage'));
const SharedPage = lazyPage(() => import('./components/SharedPage'));
const HtmlPlayPage = lazyPage(() => import('./components/HtmlPlayPage'));
const route = window.location.pathname.replace(/\/+$/, '') || '/';
const Page = (route === '/draw' || (window.location.hostname === 'draw.finrow.pro' && route === '/')) ? DrawPage : route.startsWith('/s/') ? SharedPage
  : route.startsWith('/slug/') || route.startsWith('/play/') ? HtmlPlayPage : App;

// A rendering exception must never leave an unexplained white screen.
class DrawErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    console.error('Flow could not render:', error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="boot" role="alert">
      Flow could not open.
      <button type="button" onClick={() => window.location.reload()}>Reload</button>
    </div>;
  }
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <DrawErrorBoundary>
      <React.Suspense fallback={<BootShell />}>
        <Page />
      </React.Suspense>
    </DrawErrorBoundary>
  </React.StrictMode>,
);
