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
    await expect(page.getByTestId('hero-live-price')).toHaveText('718.40');
    await expect(page.getByTestId('hero-live-pct')).not.toContainText('2.07%');
    await expect(page.getByTestId('hero-live-delta')).toContainText('past month');
    await expect(page.getByTestId('hero-baseline')).toContainText('from ');
    // Companion 1D pill preserves 1D/24h delta on multi-day views and clicks back to 1D
    const dayPill = page.getByTestId('hero-day-delta');
    await expect(dayPill).toBeVisible();
    await expect(dayPill).toContainText('1D');
    await expect(dayPill).toContainText('2.07%');
    await expect(dayPill).toContainText('+14.60 24h');

    await page.getByRole('tab', { name: '1Y' }).click();
    await expect(page.getByTestId('hero-live-delta')).toContainText('past year');
    await expect(page.getByTestId('hero-baseline')).toContainText('2025');
    await expect(dayPill).toContainText('2.07%');

    // Clicking the companion 1D pill returns cleanly to 1D view
    await dayPill.click();
    await expect(page.getByRole('tab', { name: '1D' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('hero-live-pct')).toContainText('2.07%');
    await expect(page.getByTestId('hero-live-delta')).toContainText('+14.60 24h');
    await expect(page.getByTestId('hero-day-delta')).toHaveCount(0);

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
    const metaRow = followingList.locator('li', { hasText: 'Meta Platforms Inc' });
    await expect(metaRow.getByTestId('ticker-price')).toHaveText('$718.40');
    await expect(metaRow.getByTestId('ticker-change')).toHaveText('+2.07%');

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

  test('covers QA regressions: fast Enter search, route sync, Undo URL restore, modal focus/Escape, mobile nav sync, and malformed URLs', async ({
    page,
    isMobile,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // #15 Malformed percent-encoded URL recovers without blank page or URIError
    await page.goto('/#/asset/%25');
    await expect(page.getByRole('heading', { name: 'Meta Platforms Inc' })).toBeVisible();
    expect(page.url()).toContain('#/asset/META');

    // #08 Fast paste + Enter opens TSLA immediately without waiting for debounce
    const search = page.getByRole('combobox', { name: 'Search tradables' });
    await search.click();
    await search.fill('TSLA');
    await search.press('Enter');
    await expect(page.getByRole('heading', { name: 'Tesla Inc' })).toBeVisible();

    // #11 Mobile bottom nav and WatchlistPanel card tabs stay synchronized
    if (isMobile) {
      await page.getByRole('button', { name: 'Following' }).last().click();
      await page.getByRole('tab', { name: 'Related' }).click();
      await expect(page.locator('.mobile-nav__item--active')).toContainText('Related');
      await page.getByRole('button', { name: 'Following' }).last().click();
      await expect(page.getByRole('tab', { name: /Following/ })).toHaveAttribute('aria-selected', 'true');
      await page.getByRole('button', { name: 'Market', exact: true }).click();
    }

    // #12 Settings modal traps keyboard focus, ignores background "/" shortcut, and closes on Escape
    await page.getByRole('button', { name: 'Open settings' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('/');
    const stayedInDialogAfterSlash = await dialog.evaluate((el) => el.contains(document.activeElement));
    expect(stayedInDialogAfterSlash).toBe(true);
    await page.keyboard.press('Tab');
    const focusedInside = await dialog.evaluate((el) => el.contains(document.activeElement));
    expect(focusedInside).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // #10 & #14 Save Worker URL -> Reset synchronizes URL back to META -> Undo restores Worker URL input
    const fakeWorker = 'https://undo-test.example.workers.dev';
    await page.route(`${fakeWorker}/**`, async (route) => {
      await route.fulfill({
        status: 502,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({ error: 'Upstream down', code: 'UPSTREAM_ERROR' }),
      });
    });

    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByLabel('Cloudflare Worker URL').fill(fakeWorker);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Reset Defaults' }).click();
    await expect(page.getByLabel('Cloudflare Worker URL')).toHaveValue('');
    expect(page.url()).toContain('#/asset/META');

    await page.getByRole('button', { name: 'Undo Last Change' }).click();
    await expect(page.getByLabel('Cloudflare Worker URL')).toHaveValue(fakeWorker);
    expect(page.url()).toContain('#/asset/TSLA');
    await page.keyboard.press('Escape');

    expect(pageErrors).toEqual([]);
  });

  test('covers QA edge cases: denied localStorage, failed rollback quota, Kraken 1D consistency, slow chart loading, and extended-only Regular Only', async ({
    page,
  }) => {
    // #02 Kraken 1D headline and chart share UTC open reference and agree on direction (red)
    await page.route('https://api.kraken.com/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/Ticker')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: JSON.stringify({
            error: [],
            result: {
              XXBTZUSD: {
                c: ['46773.50', '0.1'],
                o: '47040.60',
                h: ['47100.00', '47200.00'],
                l: ['46500.00', '46400.00'],
                v: ['100', '200'],
              },
            },
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({
          error: [],
          result: {
            XXBTZUSD: [
              [1766000000, '46700', '46750', '46650', '46724.00', '46710', '5', 10],
              [1766000900, '46724', '46800', '46700', '46773.50', '46750', '6', 12],
            ],
            last: 1766000900,
          },
        }),
      });
    });

    await page.goto('/#/asset/BTC-USD');
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByText('Browser Direct (Live 24/7 Crypto + Demo Equities)').click();
    await page.keyboard.press('Escape');

    await expect(page.getByTestId('hero-live-price')).toHaveText('46,773.50');
    await expect(page.getByTestId('hero-live-pct')).toHaveClass(/pct-pill--down/);
    await expect(page.locator('svg.chart-svg')).toContainText('UTC open 47,040.60');
    await expect(page.locator('svg.chart-svg path[stroke="var(--color-down)"]').first()).toBeVisible();
    // 2-point sparse chart must emit exactly 2 unique X-axis ticks (no stacked duplicate labels)
    await expect(page.locator('svg.chart-svg text.chart-axis-text[y="282"]')).toHaveCount(2);

    // #06 Slow chart switch shows loading state instead of previous symbol chart,
    // and #09 Regular Only shows unavailable state when feed has only extended-hours ticks
    const slowWorker = 'https://slow-proxy.example.workers.dev';
    await page.route(`${slowWorker}/**`, async (route) => {
      const url = route.request().url();
      if (url.includes('/api/quotes')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: JSON.stringify({
            quotes: [
              {
                symbol: 'AAPL',
                name: 'Apple Inc',
                exchange: 'NASDAQ',
                currency: 'USD',
                assetClass: 'equity',
                supports24h: true,
                regularPrice: 337.76,
                regularTime: Date.parse('2026-12-17T21:00:00Z'),
                previousClose: 328.72,
                overnightPrice: 339.05,
                overnightTime: Date.parse('2026-12-18T04:00:00Z'),
              },
            ],
          }),
        });
        return;
      }
      if (url.includes('/api/chart')) {
        await new Promise((r) => setTimeout(r, 350));
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: JSON.stringify({
            symbol: 'AAPL',
            range: '1D',
            currency: 'USD',
            previousClose: 328.72,
            assetClass: 'equity',
            points: [
              { timestamp: Date.parse('2026-12-17T21:30:00Z'), price: 338.1 },
              { timestamp: Date.parse('2026-12-18T04:00:00Z'), price: 339.05 },
            ],
          }),
        });
        return;
      }
      await route.fulfill({ status: 404 });
    });

    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByLabel('Cloudflare Worker URL').fill(slowWorker);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.keyboard.press('Escape');

    await page.goto('/#/asset/AAPL');
    await expect(page.getByTestId('chart-loading')).toBeVisible();
    await expect(page.locator('svg.chart-svg')).toBeVisible();
    // Stitched single overnight point renders both the OVERNIGHT 23/5 band and indigo overnight curve
    await expect(page.locator('svg.chart-svg')).toContainText('OVERNIGHT 23/5');
    await expect(page.locator('svg.chart-svg path[stroke="var(--color-overnight)"]').first()).toBeVisible();

    // Switch to Regular Only -> extended-only feed must show explicit unavailable notice
    await page.getByRole('button', { name: '24h Sessions: On' }).click();
    await expect(page.getByTestId('chart-regular-empty')).toBeVisible();
    await page.getByRole('button', { name: 'Show 24h Sessions' }).click();

    // #04 Rollback snapshot QuotaExceededError aborts Reset Defaults without losing state
    await page.evaluate(() => {
      const orig = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k: string, v: string) {
        if (k === 'stock-tracker:rollback:v1') throw new DOMException('Quota exceeded', 'QuotaExceededError');
        return orig.call(this, k, v);
      };
    });
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByRole('button', { name: 'Reset Defaults' }).click();
    await expect(page.getByTestId('backup-status')).toContainText('Could not save a rollback snapshot');
    await page.keyboard.press('Escape');
  });

  test('starts cleanly in memory with a persistence warning when localStorage throws SecurityError', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new DOMException('Access denied', 'SecurityError');
        },
      });
    });

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Meta Platforms Inc' })).toBeVisible();
    await expect(page.getByTestId('data-issue-banner')).toContainText('Browser storage is unavailable');
  });

  test('fixes live QA findings: XRP 24h baseline & precision, apple/multiword search, unknown symbol state, and Related Crypto fetching', async ({
    page,
    isMobile,
  }) => {
    const mockWorker = 'https://live-qa.example.workers.dev';
    const tsNow = Date.parse('2026-12-20T17:52:00Z');

    await page.route(`${mockWorker}/**`, async (route) => {
      const url = new URL(route.request().url());
      const cors = { 'Access-Control-Allow-Origin': '*' };

      if (url.pathname === '/api/search') {
        const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
        if (q === 'apple') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: cors,
            body: JSON.stringify({
              results: [
                {
                  symbol: 'AAPL',
                  name: 'Apple Inc.',
                  exchange: 'NMS',
                  assetClass: 'equity',
                  currency: 'USD',
                  supports24h: true,
                },
                {
                  symbol: 'APLE',
                  name: 'Apple Hospitality REIT, Inc.',
                  exchange: 'NYQ',
                  assetClass: 'equity',
                  currency: 'USD',
                  supports24h: true,
                },
              ],
            }),
          });
          return;
        }
        if (q === 'oracle') {
          await new Promise((r) => setTimeout(r, 150));
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: cors,
            body: JSON.stringify({
              results: [
                {
                  symbol: 'ORCL',
                  name: 'Oracle Corporation',
                  exchange: 'NYQ',
                  assetClass: 'equity',
                  currency: 'USD',
                  supports24h: true,
                },
              ],
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({ results: [] }),
        });
        return;
      }

      if (url.pathname === '/api/quotes') {
        const syms = (url.searchParams.get('symbols') ?? '').split(',').filter(Boolean);
        if (syms.includes('XRP-USD') || syms.includes('DOGE-USD')) {
          await new Promise((r) => setTimeout(r, 180));
        }
        const catalog: Record<string, Record<string, unknown>> = {
          META: {
            symbol: 'META',
            name: 'Meta Platforms Inc',
            exchange: 'NASDAQ',
            currency: 'USD',
            assetClass: 'equity',
            supports24h: true,
            regularPrice: 712.46,
            regularTime: tsNow,
            previousClose: 703.8,
          },
          'BTC-USD': {
            symbol: 'BTC-USD',
            name: 'Bitcoin USD',
            exchange: 'CCC',
            currency: 'USD',
            assetClass: 'crypto',
            supports24h: true,
            regularPrice: 101640.5,
            regularTime: tsNow,
            previousClose: 98420.0,
          },
          'ETH-USD': {
            symbol: 'ETH-USD',
            name: 'Ethereum USD',
            exchange: 'CCC',
            currency: 'USD',
            assetClass: 'crypto',
            supports24h: true,
            regularPrice: 3528.4,
            regularTime: tsNow,
            previousClose: 3412.0,
          },
          'SOL-USD': {
            symbol: 'SOL-USD',
            name: 'Solana USD',
            exchange: 'CCC',
            currency: 'USD',
            assetClass: 'crypto',
            supports24h: true,
            regularPrice: 229.8,
            regularTime: tsNow,
            previousClose: 218.5,
          },
          'XRP-USD': {
            symbol: 'XRP-USD',
            name: 'XRP USD',
            exchange: 'CCC',
            currency: 'USD',
            assetClass: 'crypto',
            supports24h: true,
            open: 0.7936,
            previousClose: 0.7936,
            regularPrice: 0.7864,
            regularChange: -0.0056,
            regularChangePercent: -0.70707,
            regularTime: tsNow,
          },
          'DOGE-USD': {
            symbol: 'DOGE-USD',
            name: 'Dogecoin USD',
            exchange: 'CCC',
            currency: 'USD',
            assetClass: 'crypto',
            supports24h: true,
            open: 0.382,
            previousClose: 0.382,
            regularPrice: 0.3715,
            regularChange: -0.0105,
            regularChangePercent: -2.7487,
            regularTime: tsNow,
          },
          ORCL: {
            symbol: 'ORCL',
            name: 'Oracle Corporation',
            exchange: 'NYSE',
            currency: 'USD',
            assetClass: 'equity',
            supports24h: true,
            regularPrice: 185.4,
            regularTime: tsNow,
            previousClose: 182.0,
          },
          'M&M.NS': {
            symbol: 'M&M.NS',
            name: 'Mahindra & Mahindra Limited',
            exchange: 'NSI',
            currency: 'INR',
            assetClass: 'equity',
            supports24h: true,
            regularPrice: 3015.5,
            regularTime: tsNow,
            previousClose: 2990.0,
          },
        };
        const quotes = syms.map((s) => catalog[s]).filter(Boolean);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({ quotes }),
        });
        return;
      }

      if (url.pathname === '/api/chart') {
        const sym = url.searchParams.get('symbol') ?? '';
        if (sym === 'XRP-USD') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: cors,
            body: JSON.stringify({
              symbol: 'XRP-USD',
              range: '1D',
              currency: 'USD',
              previousClose: 0.7936,
              assetClass: 'crypto',
              points: [
                { timestamp: tsNow - 3600_000, price: 0.7936 },
                { timestamp: tsNow, price: 0.7864 },
              ],
            }),
          });
          return;
        }
        if (sym === 'APPLE') {
          await route.fulfill({
            status: 404,
            contentType: 'application/json',
            headers: cors,
            body: JSON.stringify({ error: 'Symbol APPLE not found', code: 'NOT_FOUND' }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({
            symbol: sym,
            range: '1D',
            currency: 'USD',
            previousClose: 703.8,
            assetClass: 'equity',
            points: [
              { timestamp: tsNow - 3600_000, price: 705.0 },
              { timestamp: tsNow, price: 712.46 },
            ],
          }),
        });
        return;
      }

      await route.fulfill({ status: 404, headers: cors });
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByLabel('Cloudflare Worker URL').fill(mockWorker);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.keyboard.press('Escape');

    // 1. Search "apple" must NOT fabricate an APPLE US equity alongside AAPL
    const search = page.getByRole('combobox', { name: 'Search tradables' });
    await search.click();
    await search.fill('apple');
    const results = page.getByTestId('search-results');
    await expect(results).toContainText('Apple Inc');
    await expect(results).toContainText('APLE');
    await expect(results.locator('.search-option__sym', { hasText: /^APPLE$/ })).toHaveCount(0);

    // 2. Unmatched multiword search shows explicit empty feedback instead of vanishing silently
    await search.fill('nonexistent company');
    await expect(page.getByTestId('search-empty')).toContainText('No matching symbols for');
    await search.press('Escape');

    // 3. Related -> Crypto shows loading hint while fetching, then populates XRP-USD & DOGE-USD without opening them
    if (isMobile) {
      await page.getByRole('button', { name: 'Related' }).last().click();
    } else {
      await page.getByRole('tab', { name: 'Related' }).click();
    }
    await page.getByRole('button', { name: 'Crypto', exact: true }).click();
    const relatedList = page.getByTestId('related-list');
    await expect(relatedList.getByTestId('ticker-loading').first()).toBeVisible();
    await expect(relatedList).toContainText('$0.7864');
    await expect(relatedList).toContainText('$0.3715');

    // 4. Open XRP-USD -> 4-decimal delta (-0.0056), consistent 24h ref baseline (0.7920), and Day open (UTC) (0.7936)
    await relatedList.getByText('XRP USD').click();
    await expect(page.getByTestId('hero-live-price')).toHaveText('0.7864');
    await expect(page.getByTestId('hero-live-delta')).toContainText('-0.0056 24h');
    await expect(page.getByTestId('hero-baseline')).toHaveText('vs 24h ref (0.7920)');
    await expect(page.locator('svg.chart-svg')).toContainText('24h ref 0.7920');
    await expect(page.locator('.stats-grid')).toContainText('Day open (UTC)');
    await expect(page.locator('.stats-grid')).toContainText('0.7936');
    await expect(page.locator('.stats-grid')).toContainText('24h ref');
    await expect(page.locator('.stats-grid')).toContainText('0.7920');

    // 5. Fast Enter on non-catalog company name ("oracle") awaits live Worker search and opens ORCL (never fake ORACLE)
    await search.click();
    await search.fill('oracle');
    await search.press('Enter');
    await expect(page.getByRole('heading', { name: 'Oracle Corporation' })).toBeVisible();
    expect(page.url()).toContain('#/asset/ORCL');

    // 6. Valid international Yahoo symbols containing "&" (M&M.NS) deep-link cleanly without redirecting away
    await page.goto('/#/asset/M%26M.NS');
    await expect(page.getByRole('heading', { name: 'Mahindra & Mahindra Limited' })).toBeVisible();
    expect(page.url()).toContain('#/asset/M%26M.NS');

    // 7. Navigating directly to an invalid symbol (/asset/APPLE) in Worker mode shows an unavailable state, never fake sample prices
    await page.goto('/#/asset/APPLE');
    await expect(page.getByTestId('quote-unavailable')).toContainText('No live quote found for APPLE');
    await expect(page.getByTestId('hero-live-price')).toHaveCount(0);
  });

  test('purges stale synthetic demo quotes immediately when switching from Demo into Worker mode', async ({
    page,
  }) => {
    const delayedWorker = 'https://delayed-switch.example.workers.dev';
    await page.route(`${delayedWorker}/**`, async (route) => {
      await new Promise((r) => setTimeout(r, 300));
      const url = new URL(route.request().url());
      if (url.pathname === '/api/quotes') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: JSON.stringify({ quotes: [] }),
        });
        return;
      }
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({ error: 'Symbol APPLE not found', code: 'NOT_FOUND' }),
      });
    });

    await page.goto('/#/asset/APPLE');
    await expect(page.getByTestId('hero-live-price')).toBeVisible();

    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByLabel('Cloudflare Worker URL').fill(delayedWorker);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.keyboard.press('Escape');

    // Must immediately show loading (never synthetic Demo price under Live · Worker), then unavailable
    await expect(page.getByTestId('quote-loading')).toBeVisible();
    await expect(page.getByTestId('hero-live-price')).toHaveCount(0);
    await expect(page.getByTestId('quote-unavailable')).toBeVisible();
  });

  test('switches headline percentage to active multi-day period in Worker mode while keeping 1D change visible', async ({
    page,
  }) => {
    const rangeWorker = 'https://range-perf.example.workers.dev';
    const tsNow = Date.parse('2026-12-18T04:20:00Z');
    const tsRegClose = Date.parse('2026-12-17T21:00:00Z');
    const tsOneYearAgo = Date.parse('2025-12-18T21:00:00Z');

    await page.route(`${rangeWorker}/**`, async (route) => {
      const url = new URL(route.request().url());
      const cors = { 'Access-Control-Allow-Origin': '*' };

      if (url.pathname === '/api/quotes') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({
            quotes: [
              {
                symbol: 'META',
                name: 'Meta Platforms Inc',
                exchange: 'NASDAQ',
                currency: 'USD',
                assetClass: 'equity',
                supports24h: true,
                previousClose: 700.0,
                regularPrice: 710.0,
                regularTime: tsRegClose,
                overnightPrice: 720.0,
                overnightTime: tsNow,
              },
            ],
          }),
        });
        return;
      }

      if (url.pathname === '/api/chart') {
        const range = url.searchParams.get('range') ?? '1D';
        if (range === '1Y') {
          await new Promise((r) => setTimeout(r, 250));
          // 1Y starts at 800.00 -> live 720.00 is -80.00 (-10.00%), opposite of positive 1D (+2.86%)
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: cors,
            body: JSON.stringify({
              symbol: 'META',
              range: '1Y',
              currency: 'USD',
              previousClose: 800.0,
              assetClass: 'equity',
              points: [
                { timestamp: tsOneYearAgo, price: 800.0 },
                { timestamp: tsRegClose, price: 710.0 },
              ],
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({
            symbol: 'META',
            range,
            currency: 'USD',
            previousClose: 700.0,
            assetClass: 'equity',
            points: [
              { timestamp: tsRegClose - 3600_000, price: 705.0 },
              { timestamp: tsRegClose, price: 710.0 },
            ],
          }),
        });
        return;
      }

      await route.fulfill({ status: 404, headers: cors });
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByLabel('Cloudflare Worker URL').fill(rangeWorker);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.keyboard.press('Escape');

    // 1D shows positive 24h delta (+2.86%, +20.00 24h)
    await expect(page.getByTestId('hero-live-price')).toHaveText('720.00');
    await expect(page.getByTestId('hero-live-pct')).toHaveClass(/pct-pill--up/);
    await expect(page.getByTestId('hero-live-pct')).toContainText('2.86%');
    await expect(page.getByTestId('hero-day-delta')).toHaveCount(0);

    // Click 1Y -> shows loading placeholder while fetching, with 1D pill already visible
    await page.getByRole('tab', { name: '1Y' }).click();
    await expect(page.getByTestId('hero-live-delta')).toContainText('Loading past year');
    await expect(page.getByTestId('hero-day-delta')).toContainText('2.86%');

    // Once 1Y resolves -> headline switches to red -10.00% (-80.00 past year) aligned with red chart,
    // while companion 1D pill preserves green +2.86% (+20.00 24h)
    await expect(page.getByTestId('hero-live-pct')).toHaveClass(/pct-pill--down/);
    await expect(page.getByTestId('hero-live-pct')).toContainText('10.00%');
    await expect(page.getByTestId('hero-live-delta')).toContainText('-80.00 past year');
    await expect(page.getByTestId('hero-baseline')).toContainText('from Dec 18, 2025 (800.00)');
    await expect(page.locator('svg.chart-svg path[stroke="var(--color-down)"]').first()).toBeVisible();
    await expect(page.getByTestId('hero-day-delta').locator('.day-delta-pill__pct')).toHaveClass(/text-up/);
    await expect(page.getByTestId('hero-day-delta')).toContainText('+20.00 24h');
  });

  test('covers audit regressions: fallback chart separation, lagging quote alignment, durable import failure, backup provider isolation, damaged cache, fast Enter F, closing print, and Settings Test stability', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // AUD-005: Corrupted cached quote lacking liveTimestamp must not blank the app on startup
    await page.addInitScript(() => {
      if (!window.sessionStorage.getItem('audit-seeded')) {
        window.sessionStorage.setItem('audit-seeded', '1');
        window.localStorage.setItem(
          'stock-tracker:v1',
          JSON.stringify({
            version: 1,
            watchlist: [
              {
                symbol: 'META',
                name: 'Meta Platforms Inc',
                exchange: 'NASDAQ',
                assetClass: 'equity',
                currency: 'USD',
                supports24h: true,
                addedAt: 1000,
              },
            ],
            settings: {
              dataMode: 'demo',
              workerUrl: '',
              refreshSeconds: 30,
              theme: 'light',
              showExtendedBands: true,
              timezoneMode: 'et',
            },
            selectedSymbol: 'META',
            cachedQuotes: {
              META: { symbol: 'META', livePrice: 700, regularPrice: 700, source: 'worker' },
            },
          }),
        );
      }
    });

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Meta Platforms Inc' })).toBeVisible();

    // AUD-004: Typing a Demo search and closing dropdown, then importing a Worker backup must prompt
    // for the new Worker destination and NEVER send the earlier Demo search to that Worker.
    const auditWorker = 'https://audit-verify.example.workers.dev';
    const workerSearchQueries: string[] = [];
    const tsClose = Date.parse('2026-12-17T21:00:00Z'); // 16:00 EST
    const tsStart1Y = Date.parse('2025-12-18T21:00:00Z');
    let fail1YChart = true;
    let lagQuote = false;

    await page.route(`${auditWorker}/**`, async (route) => {
      const url = new URL(route.request().url());
      const cors = { 'Access-Control-Allow-Origin': '*' };

      if (url.pathname === '/api/health') {
        await new Promise((r) => setTimeout(r, 250));
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({
            ok: true,
            service: 'stock-tracker-24h-proxy',
            version: '1.0.0',
            upstreamOk: true,
            upstreamSample: { symbol: 'AAPL', regularPrice: 250 },
          }),
        });
        return;
      }

      if (url.pathname === '/api/search') {
        const q = url.searchParams.get('q') ?? '';
        workerSearchQueries.push(q);
        await new Promise((r) => setTimeout(r, 120));
        if (q.toUpperCase() === 'F') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: cors,
            body: JSON.stringify({
              results: [
                {
                  symbol: 'F',
                  name: 'Ford Motor Company',
                  exchange: 'NYSE',
                  assetClass: 'equity',
                  currency: 'USD',
                  supports24h: true,
                },
              ],
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({ results: [] }),
        });
        return;
      }

      if (url.pathname === '/api/quotes') {
        const syms = (url.searchParams.get('symbols') ?? '').split(',');
        const quotes: Record<string, unknown>[] = [];
        if (syms.includes('META')) {
          quotes.push({
            symbol: 'META',
            name: 'Meta Platforms Inc',
            exchange: 'NASDAQ',
            currency: 'USD',
            assetClass: 'equity',
            supports24h: true,
            previousClose: 100,
            regularPrice: lagQuote ? 90 : 110,
            regularTime: lagQuote ? tsClose - 5 * 60_000 : tsClose,
          });
        }
        if (syms.includes('F')) {
          quotes.push({
            symbol: 'F',
            name: 'Ford Motor Company',
            exchange: 'NYSE',
            currency: 'USD',
            assetClass: 'equity',
            supports24h: true,
            previousClose: 10.5,
            regularPrice: 11.0,
            regularTime: tsClose,
          });
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({ quotes }),
        });
        return;
      }

      if (url.pathname === '/api/chart') {
        const sym = url.searchParams.get('symbol') ?? 'META';
        const range = url.searchParams.get('range') ?? '1D';
        if (range === '1Y' && fail1YChart) {
          await route.fulfill({
            status: 502,
            contentType: 'application/json',
            headers: cors,
            body: JSON.stringify({ error: 'Chart upstream 502', code: 'UPSTREAM_ERROR' }),
          });
          return;
        }
        if (range === '1Y') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: cors,
            body: JSON.stringify({
              symbol: sym,
              range: '1Y',
              currency: 'USD',
              previousClose: 100,
              assetClass: 'equity',
              points: [
                { timestamp: tsStart1Y, price: 100 },
                { timestamp: tsClose, price: 110 },
              ],
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: cors,
          body: JSON.stringify({
            symbol: sym,
            range,
            currency: 'USD',
            previousClose: 100,
            assetClass: 'equity',
            points: [
              { timestamp: tsClose - 5 * 60_000, price: 109 },
              { timestamp: tsClose, price: 110 },
              { timestamp: tsClose + 5 * 60_000, price: 111 },
            ],
          }),
        });
        return;
      }
      await route.fulfill({ status: 404, headers: cors });
    });

    const search = page.getByRole('combobox', { name: 'Search tradables' });
    await search.click();
    await search.fill('demo search example');
    await search.press('Escape');

    await page.getByRole('button', { name: 'Open settings' }).click();

    // AUD-014: Populated backup with all-invalid entries is rejected without erasing watchlist
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'invalid-watchlist.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          app: 'stock-tracker',
          version: 1,
          watchlist: [{ symbol: 'BAD TICKER!' }, null],
          selectedSymbol: 'META',
        }),
      ),
    });
    await expect(page.getByTestId('backup-status')).toContainText('no valid ticker symbols');

    // AUD-004: Importing a backup that switches to a new Worker shows confirmation before applying
    const workerBackupJson = JSON.stringify({
      app: 'stock-tracker',
      version: 1,
      watchlist: [
        {
          symbol: 'META',
          name: 'Meta Platforms Inc',
          exchange: 'NASDAQ',
          assetClass: 'equity',
          currency: 'USD',
          supports24h: true,
          addedAt: 1000,
        },
      ],
      settings: {
        dataMode: 'worker',
        workerUrl: auditWorker,
        refreshSeconds: 0,
        theme: 'light',
        showExtendedBands: true,
        timezoneMode: 'et',
      },
      selectedSymbol: 'META',
    });
    await fileInput.setInputFiles({
      name: 'worker-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(workerBackupJson),
    });
    await expect(page.getByTestId('backup-provider-confirm')).toContainText(auditWorker);
    await page.getByRole('button', { name: 'Import & Use Backup Worker' }).click();
    await expect(page.getByTestId('backup-status')).toContainText('Restored 1 watchlist items');

    // AUD-016: Changing Theme while Test health check is in flight does NOT wedge Test button
    const dialog = page.getByRole('dialog');
    const testBtn = dialog.getByRole('button', { name: 'Test', exact: true });
    await testBtn.click();
    await expect(dialog.getByRole('button', { name: 'Testing…' })).toBeDisabled();
    await dialog.getByLabel('Theme').selectOption('dark');
    await expect(page.getByTestId('worker-test-status')).toContainText(
      'Connected to stock-tracker-24h-proxy',
    );
    await expect(dialog.getByRole('button', { name: 'Test', exact: true })).toBeEnabled();
    await dialog.getByLabel('Theme').selectOption('light');

    // AUD-003: Rejecting main storage write after rollback write succeeds aborts import and preserves state
    await page.evaluate(() => {
      const orig = Storage.prototype.setItem;
      (window as unknown as { __origSetItem?: typeof orig }).__origSetItem = orig;
      Storage.prototype.setItem = function (k: string, v: string) {
        if (k === 'stock-tracker:v1') throw new DOMException('Quota exceeded', 'QuotaExceededError');
        return orig.call(this, k, v);
      };
    });
    await fileInput.setInputFiles({
      name: 'tsla-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          app: 'stock-tracker',
          version: 1,
          watchlist: [
            {
              symbol: 'TSLA',
              name: 'Tesla Inc',
              exchange: 'NASDAQ',
              assetClass: 'equity',
              currency: 'USD',
              supports24h: true,
              addedAt: 2000,
            },
          ],
          settings: {
            dataMode: 'worker',
            workerUrl: auditWorker,
            refreshSeconds: 0,
            theme: 'light',
            showExtendedBands: true,
            timezoneMode: 'et',
          },
          selectedSymbol: 'TSLA',
        }),
      ),
    });
    await expect(page.getByTestId('backup-status')).toContainText(
      'Could not save changes to browser storage',
    );
    expect(page.url()).not.toContain('#/asset/TSLA');
    await page.evaluate(() => {
      const orig = (window as unknown as { __origSetItem?: typeof Storage.prototype.setItem }).__origSetItem;
      if (orig) Storage.prototype.setItem = orig;
    });

    await page.keyboard.press('Escape');

    // AUD-004 assertion: earlier closed Demo search was cleared and never sent to auditWorker
    expect(workerSearchQueries).toEqual([]);

    // AUD-012: Regular Only keeps the 15:55 + 16:00 ET closing print instead of showing empty state
    await page.getByRole('button', { name: '24h Sessions: On' }).click();
    await expect(page.getByTestId('chart-regular-empty')).toHaveCount(0);
    await expect(page.locator('svg.chart-svg')).toBeVisible();
    await page.getByRole('button', { name: 'Regular Only' }).click();

    // AUD-001: With live META quote + missing peers + 1Y chart HTTP 502, period return is withheld,
    // chart shows Sample chart badge, and alert banner surfaces the 502 chart error
    await page.getByRole('tab', { name: '1Y' }).click();
    await expect(page.getByTestId('hero-live-price')).toHaveText('110.00');
    await expect(page.getByTestId('hero-live-delta')).toContainText('1Y change unavailable');
    await expect(page.getByTestId('chart-fallback-badge')).toHaveText('Sample chart');
    await expect(page.getByTestId('data-issue-banner')).toContainText('HTTP 502');

    // AUD-002: When 1Y recovers and quote lags last bar (90 vs rising 100 -> 110 chart), headline
    // agrees (+10.00% green) with the chart and distinguishes the chart endpoint time
    fail1YChart = false;
    lagQuote = true;
    await page.getByRole('button', { name: 'Refresh prices' }).click();
    await expect(page.getByTestId('hero-live-price')).toHaveText('90.00');
    await expect(page.getByTestId('hero-live-pct')).toHaveClass(/pct-pill--up/);
    await expect(page.getByTestId('hero-live-pct')).toContainText('10.00%');
    await expect(page.getByTestId('hero-baseline')).toContainText('to 110.00');
    await expect(page.locator('svg.chart-svg path[stroke="var(--color-up)"]').first()).toBeVisible();

    // AUD-007: Fast Enter on "F" awaits live Worker search and opens F (never BZ=F)
    await search.click();
    await search.fill('F');
    await search.press('Enter');
    await expect(page.getByRole('heading', { name: 'Ford Motor Company' })).toBeVisible();
    expect(page.url()).toContain('#/asset/F');
    expect(workerSearchQueries).not.toContain('demo search example');

    expect(pageErrors).toEqual([]);
  });

  test('reorders Following tickers via drag-and-drop and keyboard handle, cancels on Escape, persists across reload, and removes in Edit mode', async ({
    page,
    isMobile,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Meta Platforms Inc' })).toBeVisible();

    if (isMobile) {
      await page.getByRole('button', { name: 'Following' }).last().click();
    }

    const followingList = page.getByTestId('following-list');
    await expect(followingList).toBeVisible();

    const readOrder = () => followingList.locator('.ticker-row__sym').allTextContents();
    const initialOrder = await readOrder();
    expect(initialOrder.slice(0, 3)).toEqual(['META', 'NVDA', 'AAPL']);

    // 1. Drag AAPL (index 2) to the top (index 0) using its drag handle without switching the active asset
    const aaplHandle = page.getByTestId('drag-handle-AAPL');
    const metaRow = followingList.locator('li').first();
    const aaplBox = await aaplHandle.boundingBox();
    const metaBox = await metaRow.boundingBox();
    expect(aaplBox).not.toBeNull();
    expect(metaBox).not.toBeNull();
    if (aaplBox && metaBox) {
      await page.mouse.move(aaplBox.x + aaplBox.width / 2, aaplBox.y + aaplBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(aaplBox.x + aaplBox.width / 2, metaBox.y + 8, { steps: 10 });
      await expect(followingList).toHaveClass(/ticker-list--dragging/);
      await page.mouse.up();
    }

    await expect.poll(readOrder).toEqual(['AAPL', 'META', 'NVDA', ...initialOrder.slice(3)]);
    // Active route stays on META (drag does not accidentally select the dragged row)
    expect(page.url()).not.toContain('#/asset/AAPL');

    // 2. Pressing Escape cancels an in-progress drag without changing order
    const nvdaHandle = page.getByTestId('drag-handle-NVDA');
    const nvdaBox = await nvdaHandle.boundingBox();
    const topBox = await followingList.locator('li').first().boundingBox();
    expect(nvdaBox).not.toBeNull();
    expect(topBox).not.toBeNull();
    if (nvdaBox && topBox) {
      await page.mouse.move(nvdaBox.x + nvdaBox.width / 2, nvdaBox.y + nvdaBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(nvdaBox.x + nvdaBox.width / 2, topBox.y + 6, { steps: 8 });
      await expect(followingList).toHaveClass(/ticker-list--dragging/);
      await page.keyboard.press('Escape');
      await expect(followingList).not.toHaveClass(/ticker-list--dragging/);
      await page.mouse.up();
    }
    expect(await readOrder()).toEqual(['AAPL', 'META', 'NVDA', ...initialOrder.slice(3)]);

    // 3. Keyboard reordering on the focused drag handle (ArrowUp moves NVDA above META)
    await nvdaHandle.focus();
    await page.keyboard.press('ArrowUp');
    await expect.poll(readOrder).toEqual(['AAPL', 'NVDA', 'META', ...initialOrder.slice(3)]);

    // 4. Reload verifies the reordered watchlist persisted to localStorage
    await page.reload();
    if (isMobile) {
      await page.getByRole('button', { name: 'Following' }).last().click();
    }
    await expect.poll(readOrder).toEqual(['AAPL', 'NVDA', 'META', ...initialOrder.slice(3)]);

    // 5. Edit mode shows Drag to reorder hint, exposes remove buttons without legacy arrow buttons
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByText('Drag to reorder')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Move .* up$/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Move .* down$/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Remove NVDA from watchlist' }).click();
    await expect.poll(readOrder).toEqual(['AAPL', 'META', ...initialOrder.slice(3)]);

    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.getByText('24h prices')).toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test('keeps mobile views free of horizontal overflow, prevents iOS auto-zoom font sizes, and keeps Follow controls inside the viewport', async ({
    page,
    isMobile,
  }) => {
    test.skip(!isMobile, 'Mobile-only layout & overflow regression test');

    const assertNoHorizontalOverflow = async (label: string) => {
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(metrics.scrollWidth, `${label}: scrollWidth should not exceed innerWidth`).toBeLessThanOrEqual(
        metrics.innerWidth,
      );
    };

    const assertInsideViewport = async (locator: ReturnType<typeof page.locator>, label: string) => {
      await expect(locator, `${label} should be visible`).toBeVisible();
      const [box, viewportWidth] = await Promise.all([
        locator.boundingBox(),
        page.evaluate(() => window.innerWidth),
      ]);
      expect(box, `${label} should have a bounding box`).not.toBeNull();
      if (box) {
        expect(box.x, `${label} should not start off-screen left`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${label} should stay within viewport width`).toBeLessThanOrEqual(
          viewportWidth + 1,
        );
      }
    };

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Meta Platforms Inc' })).toBeVisible();
    await assertNoHorizontalOverflow('initial 1D market view');
    await assertInsideViewport(page.locator('.follow-btn'), 'hero Follow button on META');

    // Search input must be >= 16px on mobile so iOS Safari does not auto-zoom on focus
    const search = page.getByRole('combobox', { name: 'Search tradables' });
    const searchFontSize = await search.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(searchFontSize).toBeGreaterThanOrEqual(16);

    // Chart scrubbing at far-left and far-right edges must not widen the viewport
    const svg = page.locator('svg.chart-svg');
    const svgBox = await svg.boundingBox();
    expect(svgBox).not.toBeNull();
    if (svgBox) {
      await page.mouse.move(svgBox.x + svgBox.width * 0.95, svgBox.y + svgBox.height * 0.45);
      await expect(page.getByTestId('chart-tooltip')).toBeVisible();
      await assertNoHorizontalOverflow('chart tooltip far right');
      await assertInsideViewport(page.getByTestId('chart-tooltip'), 'chart tooltip far right');

      await page.mouse.move(svgBox.x + svgBox.width * 0.05, svgBox.y + svgBox.height * 0.45);
      await assertNoHorizontalOverflow('chart tooltip far left');
      await assertInsideViewport(page.getByTestId('chart-tooltip'), 'chart tooltip far left');
    }

    // Search dropdown + Follow button stay inside viewport, Escape closes cleanly, and selecting a stock keeps hero Follow visible
    await search.click();
    await search.fill('TSLA');
    const results = page.getByTestId('search-results');
    await expect(results).toBeVisible();
    await assertNoHorizontalOverflow('search dropdown open');
    await assertInsideViewport(results.getByRole('button', { name: 'Follow TSLA' }), 'search Follow TSLA');

    // Pressing Escape on <input type="search"> closes dropdown without reopening
    await search.press('Escape');
    await expect(results).toBeHidden();

    // Reopen, clear via Clear search button, search again and select TSLA
    await search.click();
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(search).toHaveValue('');
    await search.fill('TSLA');
    await results.getByText('Tesla Inc').click();
    await expect(page.getByRole('heading', { name: 'Tesla Inc' })).toBeVisible();
    await assertNoHorizontalOverflow('after selecting TSLA from search');
    await assertInsideViewport(page.locator('.follow-btn'), 'hero Follow button on TSLA');

    // Multi-day range + high-price crypto view
    await page.getByRole('tab', { name: '1Y' }).click();
    await assertNoHorizontalOverflow('1Y market view');
    await page.goto('/#/asset/BTC-USD');
    await expect(page.getByRole('heading', { name: 'Bitcoin USD' })).toBeVisible();
    await assertNoHorizontalOverflow('BTC-USD market view');

    // Following & Related views
    await page.getByRole('button', { name: 'Following' }).last().click();
    await expect(page.getByTestId('following-list')).toBeVisible();
    await assertNoHorizontalOverflow('Following tab');

    await page.getByRole('button', { name: 'Related' }).last().click();
    const relatedList = page.getByTestId('related-list');
    await expect(relatedList).toBeVisible();
    await assertNoHorizontalOverflow('Related tab');
    await assertInsideViewport(
      relatedList.locator('.quick-follow-btn').first(),
      'Related first quick-follow button',
    );

    // Settings bottom sheet: zero overflow & >= 16px inputs/selects to prevent iOS auto-zoom
    await page.getByRole('button', { name: 'Open settings' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await assertNoHorizontalOverflow('Settings bottom sheet');
    const workerInputFontSize = await dialog
      .getByLabel('Cloudflare Worker URL')
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(workerInputFontSize).toBeGreaterThanOrEqual(16);
    const themeSelectFontSize = await dialog
      .getByLabel('Theme')
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(themeSelectFontSize).toBeGreaterThanOrEqual(16);
  });

  test('defaults to zero cloud sync calls without a token, migrates local state on first connection, and restores on a fresh device', async ({
    page,
    isMobile,
  }) => {
    const workerOrigin = 'https://sync-worker.test';
    const validToken = 'e2e-sync-token-secret';
    let remoteKv: { updatedAt: number; state: unknown } | null = null;
    let stateGetCount = 0;
    let statePutCount = 0;

    await page.route(`${workerOrigin}/**`, async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Content-Type': 'application/json',
      };

      if (req.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: corsHeaders });
        return;
      }

      if (url.pathname === '/api/quotes') {
        const syms = (url.searchParams.get('symbols') ?? '').split(',').filter(Boolean);
        await route.fulfill({
          status: 200,
          headers: corsHeaders,
          body: JSON.stringify({
            quotes: syms.map((symbol) => ({
              symbol,
              name: symbol === 'TSLA' ? 'Tesla Inc' : `${symbol} Corp`,
              exchange: 'NASDAQ',
              currency: 'USD',
              assetClass: 'equity',
              supports24h: true,
              regularPrice: 250,
              regularChange: 2.5,
              regularChangePercent: 1.01,
              regularTime: 1_766_005_200_000,
              previousClose: 247.5,
            })),
          }),
        });
        return;
      }

      if (url.pathname === '/api/chart') {
        const symbol = url.searchParams.get('symbol') ?? 'META';
        const range = url.searchParams.get('range') ?? '1D';
        await route.fulfill({
          status: 200,
          headers: corsHeaders,
          body: JSON.stringify({
            symbol,
            range,
            currency: 'USD',
            previousClose: 247.5,
            assetClass: 'equity',
            points: [
              { timestamp: 1_766_001_600_000, price: 248.0, session: 'regular' },
              { timestamp: 1_766_005_200_000, price: 250.0, session: 'regular' },
            ],
          }),
        });
        return;
      }

      if (url.pathname === '/api/state') {
        const auth = req.headers().authorization ?? '';
        if (auth !== `Bearer ${validToken}`) {
          await route.fulfill({
            status: 401,
            headers: corsHeaders,
            body: JSON.stringify({ error: 'Invalid sync token', code: 'UNAUTHORIZED' }),
          });
          return;
        }
        if (req.method() === 'GET') {
          stateGetCount += 1;
          await route.fulfill({
            status: 200,
            headers: corsHeaders,
            body: JSON.stringify(
              remoteKv
                ? { exists: true, updatedAt: remoteKv.updatedAt, state: remoteKv.state }
                : { exists: false, updatedAt: null, state: null },
            ),
          });
          return;
        }
        if (req.method() === 'PUT') {
          statePutCount += 1;
          const parsed = req.postDataJSON() as { state: unknown };
          remoteKv = { updatedAt: Date.now(), state: parsed.state };
          await route.fulfill({
            status: 200,
            headers: corsHeaders,
            body: JSON.stringify({ ok: true, updatedAt: remoteKv.updatedAt }),
          });
          return;
        }
      }

      await route.fulfill({
        status: 404,
        headers: corsHeaders,
        body: JSON.stringify({ error: 'Not found' }),
      });
    });

    // 1. User customizes watchlist locally (follows TSLA) and enables Worker mode WITHOUT a token
    await page.goto('/');
    const search = page.getByRole('combobox', { name: 'Search tradables' });
    await search.fill('TSLA');
    await page.getByTestId('search-results').getByRole('button', { name: 'Follow TSLA' }).click();

    await page.getByRole('button', { name: 'Open settings' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Cloudflare Worker URL').fill(workerOrigin);
    await dialog.getByRole('button', { name: 'Save', exact: true }).first().click();

    // Without a token, zero /api/state calls are made and sensible local-only status is shown
    await expect(dialog.getByTestId('sync-status')).toContainText('Local storage only');
    expect(stateGetCount).toBe(0);
    expect(statePutCount).toBe(0);

    // 2. Submitting an invalid token surfaces HTTP 401 clearly without wiping local state
    await dialog.getByLabel('Sync Token (optional)').fill('wrong-token');
    await dialog.getByRole('button', { name: 'Save & Sync' }).click();
    await expect(dialog.getByTestId('sync-status')).toContainText('401');

    // 3. Submitting the valid token on first connection migrates/uploads existing local watchlist (including TSLA) to KV
    await dialog.getByLabel('Sync Token (optional)').fill(validToken);
    await dialog.getByRole('button', { name: 'Save & Sync' }).click();
    await expect(dialog.getByTestId('sync-status')).toContainText('Initialized Cloudflare KV');
    expect(statePutCount).toBe(1);
    const kvSnapshot = remoteKv as {
      updatedAt: number;
      state: { watchlist: Array<{ symbol: string }> };
    } | null;
    expect(kvSnapshot).not.toBeNull();
    const syncedSymbols = (kvSnapshot?.state.watchlist ?? []).map((w) => w.symbol);
    expect(syncedSymbols).toContain('TSLA');

    // 4. Fresh browser storage (simulating a second device) pulls the synced watchlist automatically on connect
    await dialog.getByRole('button', { name: 'Close settings' }).click();
    await page.evaluate(() => {
      window.localStorage.clear();
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Meta Platforms Inc' })).toBeVisible();

    await page.getByRole('button', { name: 'Open settings' }).click();
    const secondDialog = page.getByRole('dialog');
    await secondDialog.getByLabel('Cloudflare Worker URL').fill(workerOrigin);
    await secondDialog.getByRole('button', { name: 'Save', exact: true }).first().click();
    await secondDialog.getByLabel('Sync Token (optional)').fill(validToken);
    await secondDialog.getByRole('button', { name: 'Save & Sync' }).click();
    await expect(secondDialog.getByTestId('sync-status')).toContainText('Loaded');
    await secondDialog.getByRole('button', { name: 'Close settings' }).click();

    if (isMobile) {
      await page.getByRole('button', { name: 'Following' }).last().click();
    }
    await expect(page.getByTestId('following-list')).toContainText('TSLA');
  });

  test('collapses weekend closure gaps on Sunday 1D overnight reopen and 5D charts with subtle closure dividers', async ({
    page,
  }) => {
    const workerOrigin = 'https://mock-worker-closures.example';

    // Friday Dec 18, 2026 4:00 AM -> 7:55 PM EST (15m bars) + Sunday Dec 20 11:20 PM EST overnight reopen
    const friStart = Date.parse('2026-12-18T09:00:00Z');
    const friPostEnd = Date.parse('2026-12-19T00:55:00Z');
    const sunOvn = Date.parse('2026-12-21T04:20:00Z');
    const monStart = Date.parse('2026-12-21T09:00:00Z');
    const monEnd = Date.parse('2026-12-22T00:45:00Z');

    const oneDayPoints: Array<{ timestamp: number; price: number }> = [];
    for (let t = friStart, i = 0; t <= friPostEnd; t += 5 * 60_000, i++) {
      oneDayPoints.push({ timestamp: t, price: Number((700 + i * 0.065).toFixed(2)) });
    }
    oneDayPoints.push({ timestamp: sunOvn, price: 720.5 });

    const fiveDayPoints: Array<{ timestamp: number; price: number }> = [];
    for (let t = friStart, i = 0; t <= friPostEnd; t += 15 * 60_000, i++) {
      fiveDayPoints.push({ timestamp: t, price: Number((700 + i * 0.15).toFixed(2)) });
    }
    for (let t = monStart, i = 0; t <= monEnd; t += 15 * 60_000, i++) {
      fiveDayPoints.push({ timestamp: t, price: Number((712 + i * 0.15).toFixed(2)) });
    }

    await page.route(`${workerOrigin}/**`, async (route) => {
      const url = new URL(route.request().url());
      const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': 'application/json',
      };

      if (url.pathname === '/api/quotes') {
        const syms = (url.searchParams.get('symbols') ?? '').split(',').filter(Boolean);
        await route.fulfill({
          status: 200,
          headers: corsHeaders,
          body: JSON.stringify({
            quotes: syms.map((symbol) => ({
              symbol,
              name: symbol === 'META' ? 'Meta Platforms Inc' : `${symbol} Corp`,
              exchange: 'NASDAQ',
              currency: 'USD',
              assetClass: 'equity',
              supports24h: true,
              regularPrice: 712.4,
              regularTime: Date.parse('2026-12-18T21:00:00Z'),
              previousClose: 700.0,
              postMarketPrice: 712.6,
              postMarketTime: friPostEnd,
              overnightPrice: 720.5,
              overnightTime: sunOvn,
            })),
          }),
        });
        return;
      }

      if (url.pathname === '/api/chart') {
        const symbol = url.searchParams.get('symbol') ?? 'META';
        const range = url.searchParams.get('range') ?? '1D';
        await route.fulfill({
          status: 200,
          headers: corsHeaders,
          body: JSON.stringify({
            symbol,
            range,
            currency: 'USD',
            previousClose: 700.0,
            assetClass: 'equity',
            points: range === '5D' ? fiveDayPoints : oneDayPoints,
          }),
        });
        return;
      }

      await route.fulfill({
        status: 404,
        headers: corsHeaders,
        body: JSON.stringify({ error: 'Not found' }),
      });
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Open settings' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Cloudflare Worker URL').fill(workerOrigin);
    await dialog.getByRole('button', { name: 'Save', exact: true }).first().click();
    await dialog.getByRole('button', { name: 'Close settings' }).click();

    const svg = page.locator('svg.chart-svg');
    await expect(svg).toBeVisible();

    // 1. Sunday 1D reopen collapses the 48h weekend, shows 1 closure divider near ~82% (not ~24%),
    // renders the OVERNIGHT 23/5 band cleanly, and labels cross-weekend 1D X-axis ticks with weekdays.
    const divider1D = svg.getByTestId('chart-closure-divider');
    await expect(divider1D).toHaveCount(1);
    const divider1DX = Number(await divider1D.getAttribute('x1'));
    const viewBox1D = (await svg.getAttribute('viewBox')) ?? '0 0 760 290';
    const svgWidth = Number(viewBox1D.split(' ')[2]);
    // With 48h collapsed, Friday takes ~82% of the plot width instead of being crushed into ~24%
    expect(divider1DX / svgWidth).toBeGreaterThan(0.7);
    expect(divider1DX / svgWidth).toBeLessThan(0.95);
    await expect(svg).toContainText('OVERNIGHT 23/5');
    await expect(svg).toContainText('Fri');
    await expect(svg).toContainText('Sun');

    // 2. Switching to 5D collapses the 56h Fri->Mon weekend so the closure divider sits centered (~50%)
    await page.getByRole('tab', { name: '5D' }).click();
    const divider5D = svg.getByTestId('chart-closure-divider');
    await expect(divider5D).toHaveCount(1);
    const divider5DX = Number(await divider5D.getAttribute('x1'));
    expect(divider5DX / svgWidth).toBeGreaterThan(0.42);
    expect(divider5DX / svgWidth).toBeLessThan(0.65);

    // Hovering a 5D bar shows minute precision in the floating tooltip (e.g. :15 / :30 / :45 / :00)
    const box = await svg.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.5);
      await expect(page.getByTestId('chart-tooltip')).toContainText(/:\d{2}\s[AP]M/);
    }
  });
});
