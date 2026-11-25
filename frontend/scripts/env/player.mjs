// Browser stand-ins so the player store, engine and Connect modules load under node.
// Import this first, then load src/ modules with a dynamic import().
import { register } from 'node:module';

register('./resolveHooks.mjs', import.meta.url);

const define = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
const storage = () => {
  const mem = new Map();
  return { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
};
define('localStorage', storage());
define('sessionStorage', storage());
define('window', globalThis);
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
define('location', new URL('http://localhost/'));
define('matchMedia', () => ({ matches: false, addEventListener() {} }));
define('MediaError', { MEDIA_ERR_ABORTED: 1, MEDIA_ERR_NETWORK: 2, MEDIA_ERR_DECODE: 3 });

/** Minimal <audio>: enough for engine.ts to be constructed. */
class FakeAudio extends EventTarget {
  constructor() {
    super();
    Object.assign(this, {
      paused: true, ended: false, currentTime: 0, duration: NaN, readyState: 0, networkState: 0, error: null,
      volume: 1, loop: false, preload: 'auto', src: '', dataset: {}, style: {}, buffered: { length: 0 },
    });
  }
  setAttribute() {}
  removeAttribute() {}
  load() {}
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
}
define('document', {
  addEventListener() {},
  removeEventListener() {},
  visibilityState: 'visible',
  hidden: false,
  createElement: () => new FakeAudio(),
  body: { appendChild() {} },
});

/** Every request answers `[]` unless a test replaces globalThis.fetch. */
define('fetch', async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }));
