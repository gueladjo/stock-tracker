import { registerSW } from 'virtual:pwa-register';

let reloadPending = false;

/**
 * Register the service worker and defer reload until the app is hidden so a background update
 * never reloads the page while the user is actively reading quotes or scrubbing a chart.
 */
export function initPwaUpdates(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

  const updateSW = registerSW({
    immediate: true,
    onNeedReload() {
      reloadPending = true;
    },
    onOfflineReady() {
      // App shell precached; no intrusive toast needed.
    },
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && reloadPending) {
      reloadPending = false;
      void updateSW(true);
    }
  });
}
