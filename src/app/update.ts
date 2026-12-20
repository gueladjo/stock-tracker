import { registerSW } from 'virtual:pwa-register';

let initialized = false;
let reloadPending = false;

export interface PwaUpdateDeps {
  register?: typeof registerSW;
  reload?: () => void;
  doc?: Pick<Document, 'visibilityState' | 'addEventListener'>;
}

/**
 * Register the service worker and defer reload until the app is hidden so a background update
 * never reloads the page while the user is actively reading quotes or scrubbing a chart.
 *
 * With `registerType: 'autoUpdate'`, passing `onNeedReload` suppresses vite-plugin-pwa's
 * immediate reload and the returned `updateSW` callback becomes a no-op, so we trigger
 * `window.location.reload()` directly once the app transitions to `hidden`.
 */
export function initPwaUpdates(deps: PwaUpdateDeps = {}): boolean {
  const isDefaultRuntime = deps.register === undefined && deps.doc === undefined;
  if (isDefaultRuntime && initialized) return false;
  if (deps.doc === undefined && (typeof window === 'undefined' || !('serviceWorker' in navigator))) {
    return false;
  }

  const register = deps.register ?? registerSW;
  const reload = deps.reload ?? (() => window.location.reload());
  const doc = deps.doc ?? document;

  if (isDefaultRuntime) {
    initialized = true;
  }

  let pending = false;
  register({
    immediate: true,
    onNeedReload() {
      pending = true;
      reloadPending = true;
    },
    onOfflineReady() {
      // App shell precached; no intrusive toast needed.
    },
  });

  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'hidden' && pending) {
      pending = false;
      reloadPending = false;
      reload();
    }
  });

  return true;
}

export function isPwaReloadPending(): boolean {
  return reloadPending;
}
