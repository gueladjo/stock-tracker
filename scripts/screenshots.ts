/**
 * Build the app, serve it locally, and capture desktop + mobile screenshots into ./screenshots
 * (git-ignored) for visual inspection.
 *
 *   npm run screenshots
 */
import { chromium, devices } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ensurePlaywright } from './ensure-playwright.mjs';

const OUT = process.argv[2] ?? join(process.cwd(), 'screenshots');
const DIST = join(process.cwd(), 'node_modules', '.cache', 'stock-tracker-screenshots-dist');
const PORT = 4174;
mkdirSync(OUT, { recursive: true });

const pwEnv = await ensurePlaywright({ install: true });
Object.assign(process.env, pwEnv);

execFileSync('npx', ['vite', 'build', '--outDir', DIST], {
  stdio: 'inherit',
  env: { ...process.env, VITE_WORKER_URL: '' },
});
const preview = spawn(
  'npx',
  ['vite', 'preview', '--outDir', DIST, '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
  { stdio: 'ignore' },
);
await new Promise((r) => setTimeout(r, 2000));

const browser = await chromium.launch();
const base = `http://127.0.0.1:${PORT}/`;

try {
  // Desktop captures (1280x860)
  const dCtx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-US' });
  const dPage = await dCtx.newPage();
  await dPage.goto(base);
  await dPage.getByRole('heading', { name: 'Meta Platforms Inc' }).waitFor({ timeout: 20_000 });
  await dPage.waitForTimeout(300);
  await dPage.screenshot({ path: join(OUT, '01-desktop-meta-24h-light.png') });

  // Multi-day 1Y view showing period headline + companion 1D pill
  await dPage.getByRole('tab', { name: '1Y' }).click();
  await dPage.waitForTimeout(250);
  await dPage.screenshot({ path: join(OUT, '01b-desktop-meta-1y-light.png') });
  await dPage.getByTestId('hero-day-delta').click();
  await dPage.waitForTimeout(200);

  // Hover chart to show interactive tooltip
  const box = await dPage.locator('svg.chart-svg').boundingBox();
  if (box) {
    await dPage.mouse.move(box.x + box.width * 0.88, box.y + box.height * 0.4);
    await dPage.waitForTimeout(200);
    await dPage.screenshot({ path: join(OUT, '02-desktop-meta-crosshair.png') });
  }

  // Dark mode + Related tab
  await dPage.getByRole('button', { name: 'Toggle light or dark theme' }).click();
  await dPage.getByRole('tab', { name: 'Related' }).click();
  await dPage.waitForTimeout(250);
  await dPage.screenshot({ path: join(OUT, '03-desktop-meta-dark-related.png') });

  // Crypto 24/7 view
  await dPage.goto(`${base}#/asset/BTC-USD`);
  await dPage.getByRole('heading', { name: 'Bitcoin USD' }).waitFor();
  await dPage.waitForTimeout(250);
  await dPage.screenshot({ path: join(OUT, '04-desktop-btc-dark.png') });

  // Settings modal
  await dPage.getByRole('button', { name: 'Toggle light or dark theme' }).click();
  await dPage.getByRole('button', { name: 'Open settings' }).click();
  await dPage.waitForTimeout(250);
  await dPage.screenshot({ path: join(OUT, '05-desktop-settings.png') });

  // Visual Worker error state (intercepted cleanly, no real network)
  const fakeWorker = 'https://broken-proxy.example.workers.dev';
  await dPage.route(`${fakeWorker}/**`, async (route) => {
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({
        error: 'Upstream Yahoo Finance quotes failed',
        code: 'UPSTREAM_ERROR',
        detail: 'Yahoo Finance returned HTTP 429',
      }),
    });
  });
  await dPage.getByLabel('Cloudflare Worker URL').fill(fakeWorker);
  await dPage.getByRole('button', { name: 'Save', exact: true }).click();
  await dPage.getByRole('button', { name: 'Close settings' }).click();
  await dPage.getByTestId('data-issue-banner').waitFor();
  await dPage.waitForTimeout(250);
  await dPage.screenshot({ path: join(OUT, '08-desktop-worker-error.png') });
  await dCtx.close();

  // Mobile PWA captures (iPhone 13 — 390x844)
  const mCtx = await browser.newContext({ ...devices['iPhone 13'], locale: 'en-US' });
  const mPage = await mCtx.newPage();
  await mPage.goto(base);
  await mPage.getByRole('heading', { name: 'Meta Platforms Inc' }).waitFor({ timeout: 20_000 });
  await mPage.waitForTimeout(300);
  await mPage.screenshot({ path: join(OUT, '06-mobile-meta-24h.png') });

  // Mobile search dropdown with right-aligned Follow button visible
  const mSearch = mPage.getByRole('combobox', { name: 'Search tradables' });
  await mSearch.click();
  await mSearch.fill('TSLA');
  await mPage.getByTestId('search-results').waitFor();
  await mPage.waitForTimeout(200);
  await mPage.screenshot({ path: join(OUT, '06c-mobile-search.png') });
  await mPage.getByRole('button', { name: 'Clear search' }).click();
  await mSearch.press('Escape');
  await mPage.waitForTimeout(150);

  await mPage.getByRole('tab', { name: '1Y' }).click();
  await mPage.waitForTimeout(250);
  await mPage.screenshot({ path: join(OUT, '06b-mobile-meta-1y.png') });
  await mPage.getByTestId('hero-day-delta').click();
  await mPage.waitForTimeout(200);

  await mPage.getByRole('button', { name: 'Following' }).last().click();
  await mPage.waitForTimeout(250);
  await mPage.screenshot({ path: join(OUT, '07-mobile-watchlist.png') });

  await mPage.getByRole('button', { name: 'Related' }).last().click();
  await mPage.waitForTimeout(250);
  await mPage.screenshot({ path: join(OUT, '07b-mobile-related.png') });

  // Mobile dark theme check on Market view
  await mPage.getByRole('button', { name: 'Market', exact: true }).click();
  await mPage.getByRole('button', { name: 'Toggle light or dark theme' }).click();
  await mPage.waitForTimeout(250);
  await mPage.screenshot({ path: join(OUT, '06d-mobile-meta-dark.png') });
  await mPage.getByRole('button', { name: 'Toggle light or dark theme' }).click();

  await mPage.getByRole('button', { name: 'Open settings' }).click();
  await mPage.waitForTimeout(250);
  await mPage.screenshot({ path: join(OUT, '07c-mobile-settings.png') });
  await mCtx.close();

  console.log(`Screenshots written to ${OUT}`);
} finally {
  await browser.close();
  preview.kill();
}
