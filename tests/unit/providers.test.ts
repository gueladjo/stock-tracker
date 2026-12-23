import { describe, expect, it } from 'vitest';
import { loadChart, loadQuotes, searchAssets, searchLocalAssets } from '@/data/marketService';
import { DEMO_NOW_MS, getDemoChart, getDemoQuote } from '@/data/providers/demo';
import { fetchKrakenChart, fetchKrakenQuotes } from '@/data/providers/kraken';
import {
  checkWorkerHealth,
  fetchWorkerChart,
  fetchWorkerQuotes,
  fetchWorkerState,
  saveWorkerState,
} from '@/data/providers/worker';
import { createDefaultState, defaultSettings } from '@/storage/store';
import { createSyncablePayload } from '@/storage/sync';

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

    // Regular session must include the 4:00 PM EST closing print (712.46)
    const regularPts = chart.points.filter((p) => p.session === 'regular');
    expect(regularPts[regularPts.length - 1]?.price).toBe(712.46);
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

  it('never assigns another coin price when Kraken omits a pair in a multi-pair batch', async () => {
    const partialKrakenFetch: typeof fetch = async () =>
      mockJsonResponse({
        error: [],
        result: {
          XXBTZUSD: {
            c: ['55000.00', '0.1'],
            o: '54000.00',
            h: ['56000.00', '56000.00'],
            l: ['53500.00', '53500.00'],
            v: ['10', '20'],
          },
        },
      });

    const directQuotes = await fetchKrakenQuotes(['BTC-USD', 'ETH-USD'], partialKrakenFetch, DEMO_NOW_MS);
    expect(directQuotes['BTC-USD']?.livePrice).toBe(55000);
    expect(directQuotes['ETH-USD']).toBeUndefined();

    const settings = { ...defaultSettings(), dataMode: 'browser-direct' as const };
    const result = await loadQuotes(['BTC-USD', 'ETH-USD'], settings, partialKrakenFetch);
    expect(result.quotes['BTC-USD']?.livePrice).toBe(55000);
    expect(result.quotes['ETH-USD']?.livePrice).not.toBe(55000);
    expect(result.quotes['ETH-USD']?.source).toBe('demo');
    expect(result.freshLiveQuotes['ETH-USD']).toBeUndefined();
    expect(result.issue?.severity).toBe('warning');
    expect(result.issue?.message).toContain('ETH-USD');
  });

  it('calculates YTD from January 1 of the current year for Kraken and Demo', async () => {
    const march10 = Date.parse('2026-03-10T12:00:00Z');
    const jan1Sec = Math.floor(Date.parse('2026-01-01T00:00:00Z') / 1000);
    let requestedUrl = '';

    const mockFetch: typeof fetch = async (input) => {
      requestedUrl = String(input);
      return mockJsonResponse({
        error: [],
        result: {
          XXBTZUSD: [
            [jan1Sec - 86400, '90000', '91000', '89000', '90500', '90200', '10', 20], // prior year (must be filtered)
            [jan1Sec, '90500', '92000', '90000', '91500', '91000', '12', 30],
            [jan1Sec + 86400 * 30, '91500', '95000', '91000', '94000', '93000', '15', 40],
          ],
          last: jan1Sec + 86400 * 30,
        },
      });
    };

    const krakenYtd = await fetchKrakenChart('BTC-USD', 'YTD', mockFetch, march10);
    expect(requestedUrl).toContain(`since=${jan1Sec}`);
    expect(krakenYtd.points.length).toBe(2);
    expect(krakenYtd.points[0]?.timestamp).toBe(jan1Sec * 1000);

    const demoYtd = getDemoChart('BTC-USD', 'YTD', march10);
    expect(demoYtd.points[0]?.timestamp).toBe(Date.parse('2026-01-01T00:00:00Z'));
  });

  it('preserves cached live quotes when offline or Worker fails instead of overwriting with samples', async () => {
    const cachedAapl = {
      ...getDemoQuote('AAPL', DEMO_NOW_MS),
      livePrice: 120.0,
      regularPrice: 120.0,
      source: 'worker' as const,
      cached: true,
    };
    const offlineFetch: typeof fetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    const settings = { ...defaultSettings('https://proxy.example.workers.dev'), dataMode: 'worker' as const };

    const res = await loadQuotes(['AAPL', 'META'], settings, offlineFetch, { AAPL: cachedAapl });
    expect(res.quotes.AAPL?.livePrice).toBe(120.0);
    expect(res.quotes.AAPL?.cached).toBe(true);
    expect(res.quotes.AAPL?.source).toBe('worker');
    // Uncached META falls back to demo
    expect(res.quotes.META?.source).toBe('demo');
    expect(res.issue?.severity).toBe('error');
    expect(res.issue?.message).toContain('cached live prices');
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

  it('allows searching arbitrary custom symbols offline, suppresses company-name fabrication, and reports remote search failures', async () => {
    const res = await searchAssets('ORCL', defaultSettings());
    expect(res.results.some((r) => r.symbol === 'ORCL' && r.isCustomFallback)).toBe(true);
    expect(res.remoteError).toBeUndefined();

    // Whole-word company name queries must not synthesize fake equities beside verified catalog hits
    const localApple = searchLocalAssets('apple');
    expect(localApple.map((r) => r.symbol)).toEqual(['AAPL']);
    expect(searchLocalAssets('tesla').map((r) => r.symbol)).toEqual(['TSLA']);

    // Worker mode search returns verified local + remote matches only (no fake APPLE)
    const workerSettings = {
      ...defaultSettings('https://proxy.example.workers.dev'),
      dataMode: 'worker' as const,
    };
    const appleSearchFetch: typeof fetch = async () =>
      mockJsonResponse({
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
      });
    const liveApple = await searchAssets('apple', workerSettings, appleSearchFetch);
    expect(liveApple.results.map((r) => r.symbol)).toEqual(['AAPL', 'APLE']);
    expect(liveApple.results.some((r) => r.symbol === 'APPLE')).toBe(false);

    // Exact remote ticker match (e.g. "F") is promoted ahead of local substring matches like BZ=F
    const fordSearchFetch: typeof fetch = async () =>
      mockJsonResponse({
        results: [
          {
            symbol: 'F',
            name: 'Ford Motor Company',
            exchange: 'NYQ',
            assetClass: 'equity',
            currency: 'USD',
            supports24h: true,
          },
        ],
      });
    const liveFord = await searchAssets('F', workerSettings, fordSearchFetch);
    expect(liveFord.results[0]?.symbol).toBe('F');

    // Unmatched multiword query returns empty results cleanly
    const emptySearchFetch: typeof fetch = async () => mockJsonResponse({ results: [] });
    const unmatched = await searchAssets('nonexistent company', workerSettings, emptySearchFetch);
    expect(unmatched.results).toEqual([]);
    expect(unmatched.remoteError).toBeUndefined();

    const rateLimitedFetch: typeof fetch = async () =>
      mockJsonResponse({ error: 'Upstream Yahoo Finance search failed', code: 'UPSTREAM_ERROR' }, 502);
    const degraded = await searchAssets('META', workerSettings, rateLimitedFetch);
    expect(degraded.results[0]?.symbol).toBe('META');
    expect(degraded.remoteError).toContain('HTTP 502');

    // Degraded remote search keeps custom fallback strictly at the end for unknown single-word tickers
    const degradedCustom = await searchAssets('ORCL', workerSettings, rateLimitedFetch);
    expect(degradedCustom.results[degradedCustom.results.length - 1]?.symbol).toBe('ORCL');
    expect(degradedCustom.results[degradedCustom.results.length - 1]?.isCustomFallback).toBe(true);
  });

  it('never fabricates synthetic demo quotes or charts for unknown symbols in live Worker mode', async () => {
    const workerSettings = {
      ...defaultSettings('https://proxy.example.workers.dev'),
      dataMode: 'worker' as const,
    };

    // Partial response: Worker is healthy, returns META, omits bogus APPLE
    const partialFetch: typeof fetch = async () =>
      mockJsonResponse({
        quotes: [
          {
            symbol: 'META',
            name: 'Meta Platforms Inc',
            exchange: 'NASDAQ',
            currency: 'USD',
            assetClass: 'equity',
            supports24h: true,
            regularPrice: 712.46,
            regularTime: DEMO_NOW_MS,
            previousClose: 703.8,
          },
        ],
      });
    const partial = await loadQuotes(['APPLE', 'META'], workerSettings, partialFetch);
    expect(partial.quotes.META?.source).toBe('worker');
    expect(partial.quotes.APPLE).toBeUndefined();
    expect(partial.unavailableSymbols).toEqual(['APPLE']);
    expect(partial.issue?.severity).toBe('warning');

    // Empty response for a single unknown non-catalog symbol reports NOT_FOUND without demo synthesis
    const emptyFetch: typeof fetch = async () => mockJsonResponse({ quotes: [] });
    const notFoundQuote = await loadQuotes(['APPLE'], workerSettings, emptyFetch);
    expect(notFoundQuote.quotes.APPLE).toBeUndefined();
    expect(notFoundQuote.unavailableSymbols).toEqual(['APPLE']);
    expect(notFoundQuote.issue?.code).toBe('NOT_FOUND');

    // 404 chart for unknown symbol returns empty series instead of a synthetic demo chart
    const notFoundChartFetch: typeof fetch = async () =>
      mockJsonResponse({ error: 'Symbol APPLE not found', code: 'NOT_FOUND' }, 404);
    const notFoundChart = await loadChart('APPLE', '1D', workerSettings, notFoundChartFetch);
    expect(notFoundChart.series.points).toEqual([]);
    expect(notFoundChart.issue?.code).toBe('NOT_FOUND');
  });

  it('chunks Worker quote requests into batches of 40 so large watchlists never drop symbols', async () => {
    const requestedBatches: string[][] = [];
    const batchedFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      const syms = (url.searchParams.get('symbols') ?? '').split(',').filter(Boolean);
      requestedBatches.push(syms);
      return mockJsonResponse({
        quotes: syms.slice(0, 40).map((symbol, idx) => ({
          symbol,
          name: `${symbol} Corp`,
          exchange: 'NASDAQ',
          currency: 'USD',
          assetClass: 'equity',
          supports24h: true,
          regularPrice: 100 + idx,
          regularTime: DEMO_NOW_MS,
          previousClose: 99 + idx,
        })),
      });
    };

    const symbols = Array.from({ length: 55 }, (_, i) => `SYM${i + 1}`);
    const settings = { ...defaultSettings('https://proxy.example.workers.dev'), dataMode: 'worker' as const };
    const res = await loadQuotes(symbols, settings, batchedFetch);

    expect(requestedBatches.length).toBe(2);
    expect(requestedBatches[0]?.length).toBe(40);
    expect(requestedBatches[1]?.length).toBe(15);
    expect(Object.keys(res.quotes).length).toBe(55);
    expect(res.unavailableSymbols).toEqual([]);
    expect(res.issue).toBeUndefined();
  });

  it('aborts hung Kraken requests after timeout and respects caller AbortSignal cancellation', async () => {
    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });

    await expect(fetchKrakenQuotes(['BTC-USD'], hangingFetch, DEMO_NOW_MS, 25)).rejects.toThrow(/timed out/i);

    const controller = new AbortController();
    const pending = loadQuotes(
      ['META'],
      { ...defaultSettings('https://proxy.example.workers.dev'), dataMode: 'worker' },
      hangingFetch,
      {},
      controller.signal,
    );
    controller.abort();
    const aborted = await pending;
    expect(aborted.issue).toBeUndefined();
    expect(aborted.quotes).toEqual({});
  });

  it('enforces timeouts and caller cancellation while reading stalled response bodies after headers arrive', async () => {
    const stalledBodyResponse = (status = 200): Response =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json: () => new Promise(() => {}),
      }) as unknown as Response;

    const stalledWorkerOk: typeof fetch = async () => stalledBodyResponse(200);
    await expect(
      fetchWorkerQuotes('https://proxy.example.workers.dev', ['META'], stalledWorkerOk, DEMO_NOW_MS, 25),
    ).rejects.toThrow(/did not finish sending/i);

    const stalledWorkerErr: typeof fetch = async () => stalledBodyResponse(502);
    await expect(
      fetchWorkerQuotes('https://proxy.example.workers.dev', ['META'], stalledWorkerErr, DEMO_NOW_MS, 25),
    ).rejects.toThrow(/did not finish sending/i);

    const stalledKrakenOk: typeof fetch = async () => stalledBodyResponse(200);
    await expect(fetchKrakenQuotes(['BTC-USD'], stalledKrakenOk, DEMO_NOW_MS, 25)).rejects.toThrow(
      /timed out/i,
    );

    // Caller cancellation while body is stalled rejects with AbortError, not timeout
    const caller = new AbortController();
    const pending = fetchWorkerQuotes(
      'https://proxy.example.workers.dev',
      ['META'],
      stalledWorkerOk,
      DEMO_NOW_MS,
      5_000,
      caller.signal,
    );
    setTimeout(() => caller.abort(), 10);
    await expect(pending).rejects.toThrow(/aborted/i);
  });

  it('sanitizes malformed remote quote fields and rejects mismatched or unusable Worker charts', async () => {
    const weirdQuoteFetch: typeof fetch = async () =>
      mockJsonResponse({
        quotes: [
          {
            symbol: 'META',
            name: 42,
            exchange: null,
            currency: 123,
            assetClass: 'bogus',
            regularPrice: 710,
            regularTime: 9e16,
            previousClose: 700,
          },
          { symbol: 'BAD', regularPrice: -5 },
        ],
      });
    const quotes = await fetchWorkerQuotes(
      'https://proxy.example.workers.dev',
      ['META'],
      weirdQuoteFetch,
      DEMO_NOW_MS,
    );
    expect(quotes.META?.currency).toBe('USD');
    expect(quotes.META?.name).toBe('Meta Platforms Inc');
    expect(quotes.META?.liveTimestamp).toBe(DEMO_NOW_MS);
    expect(quotes.BAD).toBeUndefined();

    // Wrong symbol in chart response
    const wrongSymFetch: typeof fetch = async () =>
      mockJsonResponse({
        symbol: 'AAPL',
        range: '1Y',
        points: [{ timestamp: DEMO_NOW_MS, price: 200 }],
      });
    await expect(
      fetchWorkerChart('https://proxy.example.workers.dev', 'META', '1Y', wrongSymFetch, DEMO_NOW_MS),
    ).rejects.toThrow(/Mismatched|Requested META/i);

    // Wrong range in chart response
    const wrongRangeFetch: typeof fetch = async () =>
      mockJsonResponse({
        symbol: 'META',
        range: '5D',
        points: [{ timestamp: DEMO_NOW_MS, price: 700 }],
      });
    await expect(
      fetchWorkerChart('https://proxy.example.workers.dev', 'META', '1Y', wrongRangeFetch, DEMO_NOW_MS),
    ).rejects.toThrow(/Requested META/i);

    // Points that all fail validation
    const invalidPointsFetch: typeof fetch = async () =>
      mockJsonResponse({
        symbol: 'META',
        range: '1Y',
        points: [
          { timestamp: 9e16, price: 700 },
          { timestamp: DEMO_NOW_MS, price: -10 },
        ],
      });
    await expect(
      fetchWorkerChart('https://proxy.example.workers.dev', 'META', '1Y', invalidPointsFetch, DEMO_NOW_MS),
    ).rejects.toThrow(/no usable price points/i);

    // Valid normalized response succeeds
    const okChartFetch: typeof fetch = async () =>
      mockJsonResponse({
        symbol: 'meta',
        range: '1y',
        points: [
          { timestamp: DEMO_NOW_MS - 86_400_000, price: 690 },
          { timestamp: DEMO_NOW_MS, price: 710 },
        ],
      });
    const okSeries = await fetchWorkerChart(
      'https://proxy.example.workers.dev',
      'META',
      '1Y',
      okChartFetch,
      DEMO_NOW_MS,
    );
    expect(okSeries.symbol).toBe('META');
    expect(okSeries.range).toBe('1Y');
    expect(okSeries.points.length).toBe(2);
  });

  it('preserves successful batch quotes when another batch fails in either completion order', async () => {
    const symbols = Array.from({ length: 41 }, (_, i) => `SYM${i + 1}`);
    const settings = { ...defaultSettings('https://proxy.example.workers.dev'), dataMode: 'worker' as const };

    for (const failFirst of [false, true]) {
      const mixedFetch: typeof fetch = async (input) => {
        const url = new URL(String(input));
        const syms = (url.searchParams.get('symbols') ?? '').split(',').filter(Boolean);
        const isSmallBatch = syms.length === 1;
        if (isSmallBatch) {
          if (!failFirst) await new Promise((r) => setTimeout(r, 10));
          return mockJsonResponse({ error: 'Upstream failed', code: 'UPSTREAM_ERROR' }, 502);
        }
        if (failFirst) await new Promise((r) => setTimeout(r, 10));
        return mockJsonResponse({
          quotes: syms.map((symbol, idx) => ({
            symbol,
            name: `${symbol} Corp`,
            exchange: 'NASDAQ',
            currency: 'USD',
            assetClass: 'equity',
            supports24h: true,
            regularPrice: 100 + idx,
            regularTime: DEMO_NOW_MS,
            previousClose: 99 + idx,
          })),
        });
      };

      const res = await loadQuotes(symbols, settings, mixedFetch);
      expect(Object.keys(res.freshLiveQuotes).length).toBe(40);
      expect(Object.keys(res.quotes).length).toBe(40);
      expect(res.unavailableSymbols).toEqual(['SYM41']);
      expect(res.issue?.severity).toBe('warning');
      expect(res.issue?.message).toContain('SYM41');
    }
  });

  it('fetches and saves Worker KV state with Bearer auth and classifies 401/501 errors', async () => {
    const payload = createSyncablePayload(createDefaultState());
    let seenAuth = '';
    let seenPutBody = '';

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seenAuth = headers.get('Authorization') ?? '';

      if (url.endsWith('/api/state') && init?.method === 'GET') {
        if (seenAuth === 'Bearer bad') {
          return mockJsonResponse({ error: 'Invalid sync token', code: 'UNAUTHORIZED' }, 401);
        }
        if (seenAuth === 'Bearer unconfigured') {
          return mockJsonResponse({ error: 'Not configured', code: 'SYNC_NOT_CONFIGURED' }, 501);
        }
        return mockJsonResponse({ exists: false, updatedAt: null, state: null });
      }
      if (url.endsWith('/api/state') && init?.method === 'PUT') {
        seenPutBody = String(init.body ?? '');
        return mockJsonResponse({ ok: true, updatedAt: 1_766_500_000_000 });
      }
      return mockJsonResponse({}, 404);
    };

    const empty = await fetchWorkerState('https://worker.test/', 'good-token', mockFetch);
    expect(empty).toEqual({ exists: false, updatedAt: null, state: null });
    expect(seenAuth).toBe('Bearer good-token');

    const saved = await saveWorkerState('https://worker.test/', 'good-token', payload, mockFetch);
    expect(saved).toEqual({ ok: true, updatedAt: 1_766_500_000_000 });
    expect(JSON.parse(seenPutBody)).toEqual({ state: payload });

    await expect(fetchWorkerState('https://worker.test', 'bad', mockFetch)).rejects.toMatchObject({
      name: 'WorkerRequestError',
      code: 'UNAUTHORIZED',
      httpStatus: 401,
    });
    await expect(fetchWorkerState('https://worker.test', 'unconfigured', mockFetch)).rejects.toMatchObject({
      name: 'WorkerRequestError',
      code: 'SYNC_NOT_CONFIGURED',
      httpStatus: 501,
    });
  });
});
