import { describe, expect, it } from 'vitest';
import { loadChart, loadQuotes, searchAssets } from '@/data/marketService';
import { DEMO_NOW_MS, getDemoChart, getDemoQuote } from '@/data/providers/demo';
import { fetchKrakenChart, fetchKrakenQuotes } from '@/data/providers/kraken';
import { checkWorkerHealth, fetchWorkerQuotes } from '@/data/providers/worker';
import { defaultSettings } from '@/storage/store';

function mockJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('market data providers and orchestrator', () => {
  it('serves deterministic 24h overnight demo quotes and multi-session 1D chart for META', () => {
    const quote = getDemoQuote('META', DEMO_NOW_MS);
    expect(quote.livePrice).toBe(718.4);
    expect(quote.regularPrice).toBe(712.46);
    expect(quote.postMarketPrice).toBe(715.0);
    expect(quote.activeSession).toBe('overnight');

    const chart = getDemoChart('META', '1D', DEMO_NOW_MS);
    const sessions = new Set(chart.points.map((p) => p.session));
    expect(sessions.has('pre')).toBe(true);
    expect(sessions.has('regular')).toBe(true);
    expect(sessions.has('post')).toBe(true);
    expect(sessions.has('overnight')).toBe(true);
    expect(chart.points[chart.points.length - 1]?.price).toBe(718.4);
  });

  it('parses Kraken direct browser crypto ticker and OHLC responses', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/Ticker')) {
        return mockJsonResponse({
          error: [],
          result: {
            XXBTZUSD: {
              c: ['102500.50', '0.1'],
              o: '100000.00',
              h: ['103000.00', '103200.00'],
              l: ['99500.00', '99100.00'],
              v: ['100', '500'],
            },
          },
        });
      }
      return mockJsonResponse({
        error: [],
        result: {
          XXBTZUSD: [
            [1766000000, '100000', '101000', '99500', '100800', '100400', '12.5', 40],
            [1766000900, '100800', '102600', '100700', '102500.5', '101900', '18.2', 55],
          ],
          last: 1766000900,
        },
      });
    };

    const quotes = await fetchKrakenQuotes(['BTC-USD'], mockFetch, DEMO_NOW_MS);
    expect(quotes['BTC-USD']?.livePrice).toBe(102500.5);
    expect(quotes['BTC-USD']?.source).toBe('kraken');
    expect(quotes['BTC-USD']?.activeSession).toBe('continuous');

    const chart = await fetchKrakenChart('BTC-USD', '1D', mockFetch, DEMO_NOW_MS);
    expect(chart.points.length).toBe(2);
    expect(chart.points[1]?.price).toBe(102500.5);
  });

  it('calls Worker endpoints and gracefully falls back with a warning on error', async () => {
    const okFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/health')) {
        return mockJsonResponse({
          ok: true,
          service: 'stock-tracker-24h-proxy',
          version: '1.0.0',
          upstreamOk: true,
          upstreamSample: { symbol: 'AAPL', regularPrice: 337.76 },
        });
      }
      return mockJsonResponse({
        quotes: [
          {
            symbol: 'META',
            name: 'Meta Platforms Inc',
            exchange: 'NASDAQ',
            currency: 'USD',
            assetClass: 'equity',
            supports24h: true,
            regularPrice: 712.46,
            regularTime: DEMO_NOW_MS - 10_000,
            previousClose: 703.8,
            overnightPrice: 719.25,
            overnightTime: DEMO_NOW_MS,
          },
        ],
      });
    };

    const health = await checkWorkerHealth('https://proxy.example.workers.dev', okFetch);
    expect(health.ok).toBe(true);
    expect(health.upstreamOk).toBe(true);

    const quotes = await fetchWorkerQuotes(
      'https://proxy.example.workers.dev',
      ['META'],
      okFetch,
      DEMO_NOW_MS,
    );
    expect(quotes.META?.livePrice).toBe(719.25);
    expect(quotes.META?.activeSession).toBe('overnight');

    // Failing worker returns structured actionable DataIssue with fallback data
    const failingFetch: typeof fetch = async () =>
      mockJsonResponse(
        { error: 'Upstream Yahoo Finance quotes failed', code: 'UPSTREAM_ERROR', detail: 'HTTP 429' },
        502,
      );
    const settings = { ...defaultSettings('https://proxy.example.workers.dev'), dataMode: 'worker' as const };
    const fallbackQuotes = await loadQuotes(['META'], settings, failingFetch);
    expect(fallbackQuotes.issue?.severity).toBe('error');
    expect(fallbackQuotes.issue?.code).toBe('UPSTREAM_ERROR');
    expect(fallbackQuotes.issue?.title).toContain('HTTP 502');
    expect(fallbackQuotes.quotes.META?.source).toBe('demo');

    // CORS 403 error maps to ALLOWED_ORIGINS hint
    const forbiddenFetch: typeof fetch = async () =>
      mockJsonResponse({ error: 'Origin not allowed', code: 'CORS_FORBIDDEN' }, 403);
    const forbidden = await loadQuotes(['META'], settings, forbiddenFetch);
    expect(forbidden.issue?.code).toBe('CORS_FORBIDDEN');
    expect(forbidden.issue?.hint).toContain('ALLOWED_ORIGINS');

    // Network/CORS TypeError maps cleanly to NETWORK_OR_CORS
    const networkFetch: typeof fetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    const netFail = await loadQuotes(['META'], settings, networkFetch);
    expect(netFail.issue?.code).toBe('NETWORK_OR_CORS');
    expect(netFail.issue?.title).toContain('Could not reach Cloudflare Worker');

    const fallbackChart = await loadChart('META', '1D', settings, failingFetch);
    expect(fallbackChart.issue?.severity).toBe('error');
    expect(fallbackChart.series.points.length).toBeGreaterThan(10);
  });

  it('allows searching and adding arbitrary custom symbols offline', async () => {
    const results = await searchAssets('ORCL', defaultSettings());
    expect(results.some((r) => r.symbol === 'ORCL')).toBe(true);
  });
});
