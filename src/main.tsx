// First, so Android's install offer is caught however early it arrives.
import { settleAfterKeyboard } from './lib/keyboard';
import './lib/install';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { SessionProvider } from './state/SessionContext';
import './styles/global.css';
import { clearBadgeWhenSeen } from './lib/push/badge';

/*
 * Register the service worker on every launch, not only when someone opts in.
 * Registering is also what makes the browser check for a newer sw.js, so a
 * change to how notifications look reaches phones the next time the app opens.
 */
if ('serviceWorker' in navigator) {
  const base = import.meta.env.BASE_URL || '/';
  void navigator.serviceWorker
    .register(`${base}sw.js`, { scope: base })
    .then((registration) => registration.update())
    .catch(() => undefined);
}
clearBadgeWhenSeen();
settleAfterKeyboard();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* BASE_URL keeps routing correct whether the app is served from the
        domain root or from a /<repo>/ subpath on GitHub Pages. */}
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <SessionProvider>
        <App />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
