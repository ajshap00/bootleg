import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './design/tokens.css';
import { App } from './App';
import { queryClient } from './api/queryClient';
import { persistQueryCache } from './api/persist';
import { preloadMainRoutes, preloadRoute } from './layout/lazyRoutes';
import { playIntro } from './layout/intro';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

// Paint from the saved cache: restore it (and the current route's chunk) before the first render,
// waiting half a second at most.
await Promise.race([
  Promise.all([persistQueryCache(queryClient), preloadRoute(window.location.pathname)]),
  new Promise((r) => setTimeout(r, 500)),
]);

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
playIntro();
preloadMainRoutes();

// Offline support (app shell, downloaded music). Service workers need a secure context:
// HTTPS (Tailscale serve) or localhost. The dev server never registers one.
if (import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator) {
  const register = () => void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  // The awaited restore above can finish after `load` has already fired.
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register);
}
