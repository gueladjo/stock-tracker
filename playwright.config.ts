import { defineConfig, devices } from '@playwright/test';

const E2E_DIST = 'node_modules/.cache/stock-tracker-e2e-dist';

// End-to-end tests run against an isolated Demo production build served by `vite preview`,
// verifying the service worker, CSP, responsive desktop + mobile PWA layouts, and offline demo determinism
// without overwriting dist/ (which may bake .env.local VITE_WORKER_URL for deployment).
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173/',
    trace: 'retain-on-failure',
    locale: 'en-US',
  },
  projects: [
    {
      name: 'desktop-chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 860 } },
    },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: `npx vite build --outDir ${E2E_DIST} && npx vite preview --outDir ${E2E_DIST} --host 127.0.0.1 --port 4173 --strictPort`,
    url: 'http://127.0.0.1:4173/',
    reuseExistingServer: false,
    timeout: 180_000,
    // Keep E2E isolated in deterministic Demo mode even when .env.local sets VITE_WORKER_URL.
    env: { VITE_WORKER_URL: '' },
  },
});
