// Stream overlay entry (overlay.html, served at /overlay). Deliberately separate from the app:
// no shell, no login redirect, no service worker, no cache restore. Just the now-playing card.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './overlay.css';
import { Overlay } from './Overlay';
import { parseOverlayOptions } from './options';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

createRoot(root).render(
  <StrictMode>
    <Overlay opts={parseOverlayOptions(window.location.search)} />
  </StrictMode>,
);
