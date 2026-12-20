import { expect, test } from '@playwright/test';

test.describe('StockTracker 24h production build', () => {
  test('renders 24h overnight quote, chart, watchlist, and persists custom tradables with zero console/network errors', async ({
    page,
    isMobile,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const externalRequests: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('request', (req) => {
      const url = req.url();
      if (!url.startsWith('http://127.0.0.1:4173') && !url.startsWith('data:') && !url.startsWith('blob:')) {
        externalRequests.push(url);
      }
    });

    await page.goto('/');

    // 1. Default META asset shows live 24h overnight headline + regular close secondary chip
    await expect(page.getByRole('heading', { name: 'Meta Platforms Inc' })).toBeVisible();
    await expect(page.getByTestId('hero-live-price')).toHaveText('718.40');
    await expect(page.getByTestId('hero-session-badge')).toContainText('Overnight · 23/5');
    await expect(page.getByText('Regular close')).toBeVisible();
    await expect(page.getByText('712.46 USD')).toBeVisible();

    // 2. Interactive chart range switch & crosshair hover
    const svg = page.locator('svg.chart-svg');
    await expect(svg).toBeVisible();
    await expect(svg).toContainText('OVERNIGHT 23/5');

    const box = await svg.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.5);
      await expect(page.getByTestId('chart-tooltip')).toBeVisible();
    }

    await page.getByRole('tab', { name: '1M' }).click();
    await expect(page.getByRole('tab', { name: '1M' })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: '1D' }).click();

    // 3. Search & follow a custom ticker not in default watchlist (TSLA)
    const search = page.getByRole('combobox', { name: 'Search tradables' });
    await search.click();
    await search.fill('TSLA');
    const results = page.getByTestId('search-results');
    await expect(results).toBeVisible();
    await results.getByRole('button', { name: 'Follow TSLA' }).click();
    await results.getByText('Tesla Inc').click();

    await expect(page.getByRole('heading', { name: 'Tesla Inc' })).toBeVisible();
    expect(page.url()).toContain('#/asset/TSLA');

    // 4. Reload and confirm watchlist + selected route persist
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Tesla Inc' })).toBeVisible();

    if (isMobile) {
      await page.getByRole('button', { name: 'Following' }).last().click();
    }
    const followingList = page.getByTestId('following-list');
    await expect(followingList).toContainText('Tesla Inc');

    // 5. Switch to crypto (BTC-USD) via Following list
    await followingList.getByText('Bitcoin USD').click();
    await expect(page.getByRole('heading', { name: 'Bitcoin USD' })).toBeVisible();
    await expect(page.getByTestId('hero-session-badge')).toContainText('24/7 Live');

    // 6. Toggle Dark Theme & inspect Settings modal
    await page.getByRole('button', { name: 'Toggle light or dark theme' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.getByRole('button', { name: 'Open settings' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByText('Cloudflare Worker Proxy (Live 23/5 All Assets)')).toBeVisible();
    await page.getByRole('button', { name: 'Close settings' }).click();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });

  test('displays clear visual error status, diagnostics, and recovery actions when Cloudflare Worker fails', async ({
    page,
  }) => {
    const fakeWorker = 'https://broken-proxy.example.workers.dev';
    await page.route(`${fakeWorker}/**`, async (route) => {
      const url = route.request().url();
      if (url.includes('/api/health')) {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: JSON.stringify({ error: 'Origin not allowed by ALLOWED_ORIGINS', code: 'CORS_FORBIDDEN' }),
        });
        return;
      }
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

    await page.goto('/');
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByLabel('Cloudflare Worker URL').fill(fakeWorker);

    // Test button surfaces clear 403 ALLOWED_ORIGINS diagnostic
    await page.getByRole('button', { name: 'Test', exact: true }).click();
    const diag = page.getByTestId('worker-test-status');
    await expect(diag).toBeVisible();
    await expect(diag).toContainText('HTTP 403');
    await expect(diag).toContainText('ALLOWED_ORIGINS');

    // Save activates Worker mode -> 502 upstream failure renders alert banner & red status chip
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Close settings' }).click();

    const banner = page.getByTestId('data-issue-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('HTTP 502');
    await expect(banner).toContainText('Yahoo Finance returned HTTP 429');
    await expect(page.locator('.status-chip--error')).toBeVisible();

    // Quick recovery button switches cleanly back to Demo mode and clears the alert
    await banner.getByRole('button', { name: 'Use Demo' }).click();
    await expect(banner).toBeHidden();
    await expect(page.locator('.status-chip--demo')).toBeVisible();
  });
});
