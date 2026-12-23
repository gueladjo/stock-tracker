import { beforeEach, describe, expect, it } from 'vitest';
import { handleWorkerRequest } from '../../worker/src/index';
import {
  fetchYahooChart,
  fetchYahooQuotes,
  normalizeYahooQuoteRecord,
  resetCrumbCache,
} from '../../worker/src/yahoo';

function jsonRes(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('Cloudflare Worker proxy', () => {
  beforeEach(() => {
    resetCrumbCache();
  });

  it('serves /api/health with CORS headers and enforces ALLOWED_ORIGINS', async () => {
    const openRes = await handleWorkerRequest(
      new Request('https://worker.test/api/health', { headers: { Origin: 'https://user.github.io' } }),
      { ALLOWED_ORIGINS: '*' },
    );
    expect(openRes.status).toBe(200);
    expect(openRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const blockedRes = await handleWorkerRequest(
      new Request('https://worker.test/api/health', { headers: { Origin: 'https://evil.example' } }),
      { ALLOWED_ORIGINS: 'https://user.github.io' },
    );
    expect(blockedRes.status).toBe(403);

    // Direct health checks with no Origin header succeed without emitting ACAO,
    // while data routes still require an allowed Origin when ALLOWED_ORIGINS is restricted.
    const directHealth = await handleWorkerRequest(new Request('https://worker.test/api/health'), {
      ALLOWED_ORIGINS: 'https://user.github.io',
    });
    expect(directHealth.status).toBe(200);
    expect(directHealth.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const directQuotes = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=META'),
      {
        ALLOWED_ORIGINS: 'https://user.github.io',
      },
    );
    expect(directQuotes.status).toBe(403);
  });

  it('normalizes Yahoo v7 quotes including overnightMarketPrice (Blue Ocean ATS)', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://fc.yahoo.com')) {
        return new Response('', { status: 404, headers: { 'set-cookie': 'A3=abc123; Path=/;' } });
      }
      if (url.includes('/v1/test/getcrumb')) {
        return new Response('test-crumb-token', { status: 200 });
      }
      if (url.includes('/v7/finance/quote')) {
        return jsonRes({
          quoteResponse: {
            result: [
              {
                symbol: 'META',
                longName: 'Meta Platforms, Inc.',
                exchange: 'NMS',
                currency: 'USD',
                quoteType: 'EQUITY',
                marketState: 'POSTPOST',
                regularMarketPrice: 712.46,
                regularMarketChange: 8.66,
                regularMarketChangePercent: 1.23,
                regularMarketTime: 1766005200,
                regularMarketPreviousClose: 703.8,
                postMarketPrice: 715.0,
                postMarketTime: 1766019600,
                overnightMarketPrice: 718.9,
                overnightMarketChange: 6.44,
                overnightMarketChangePercent: 0.9,
                overnightMarketTime: 1766031600,
                marketCap: 1.85e12,
                trailingPE: 24.29,
              },
            ],
          },
        });
      }
      return jsonRes({}, 404);
    };

    const res = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=META'),
      { ALLOWED_ORIGINS: '*' },
      mockFetch,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      quotes: Array<{ symbol: string; overnightPrice?: number; regularPrice: number }>;
    };
    expect(body.quotes[0]?.symbol).toBe('META');
    expect(body.quotes[0]?.regularPrice).toBe(712.46);
    expect(body.quotes[0]?.overnightPrice).toBe(718.9);
  });

  it('falls back to Yahoo v8 chart meta when crumb auth fails and stitches overnight ticks on 1D chart', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://fc.yahoo.com')) {
        return new Response('', { status: 500 });
      }
      if (url.includes('/v8/finance/chart/META')) {
        return jsonRes({
          chart: {
            result: [
              {
                meta: {
                  symbol: 'META',
                  shortName: 'Meta Platforms Inc',
                  exchangeName: 'NMS',
                  currency: 'USD',
                  instrumentType: 'EQUITY',
                  regularMarketPrice: 712.46,
                  regularMarketTime: 1766005200,
                  chartPreviousClose: 703.8,
                },
                timestamp: [1766004900, 1766005200, 1766008800],
                indicators: {
                  quote: [{ close: [711.9, 712.46, 714.8], volume: [100, 200, 50] }],
                },
              },
            ],
          },
        });
      }
      return jsonRes({}, 404);
    };

    const quoteRes = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=META'),
      undefined,
      mockFetch,
    );
    expect(quoteRes.status).toBe(200);
    const quoteBody = (await quoteRes.json()) as {
      quotes: Array<{ regularPrice: number; postMarketPrice?: number }>;
    };
    expect(quoteBody.quotes[0]?.regularPrice).toBe(712.46);
    expect(quoteBody.quotes[0]?.postMarketPrice).toBe(714.8);

    const chartRes = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=META&range=1D'),
      undefined,
      mockFetch,
    );
    expect(chartRes.status).toBe(200);
    const chartBody = (await chartRes.json()) as { points: Array<{ price: number }> };
    expect(chartBody.points.length).toBe(3);
  });

  it('validates parameters and methods cleanly', async () => {
    const badMethod = await handleWorkerRequest(
      new Request('https://worker.test/api/health', { method: 'POST' }),
    );
    expect(badMethod.status).toBe(405);

    const missingSymbols = await handleWorkerRequest(new Request('https://worker.test/api/quotes'));
    expect(missingSymbols.status).toBe(400);

    const badRange = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=META&range=99Y'),
    );
    expect(badRange.status).toBe(400);

    const badChartSymbol = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=..%2Fetc&range=1D'),
    );
    expect(badChartSymbol.status).toBe(400);

    const badQuoteSymbol = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=META,BAD%20TICKER!'),
    );
    expect(badQuoteSymbol.status).toBe(400);
  });

  it('returns HTTP 502 with CORS headers when upstream Yahoo fails and supports /api/health?probe=1', async () => {
    const downFetch: typeof fetch = async () => new Response('rate limited', { status: 429 });

    const quoteRes = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=META'),
      { ALLOWED_ORIGINS: '*' },
      downFetch,
    );
    expect(quoteRes.status).toBe(502);
    expect(quoteRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const quoteBody = (await quoteRes.json()) as { code: string; detail?: string };
    expect(quoteBody.code).toBe('UPSTREAM_ERROR');
    expect(quoteBody.detail).toContain('429');

    const probeRes = await handleWorkerRequest(
      new Request('https://worker.test/api/health?probe=1'),
      { ALLOWED_ORIGINS: '*' },
      downFetch,
    );
    expect(probeRes.status).toBe(200);
    const probeBody = (await probeRes.json()) as {
      ok: boolean;
      upstreamOk: boolean;
      upstreamDetail?: string;
    };
    expect(probeBody.ok).toBe(true);
    expect(probeBody.upstreamOk).toBe(false);
    expect(probeBody.upstreamDetail).toContain('429');
  });

  it('returns CORS-enabled JSON 500 on unexpected Worker exceptions', async () => {
    const brokenReq = {
      method: 'GET',
      url: 'not a valid url',
      headers: new Headers({ Origin: 'https://user.github.io' }),
    } as unknown as Request;
    const res = await handleWorkerRequest(brokenReq, { ALLOWED_ORIGINS: '*' });
    expect(res.status).toBe(500);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('INTERNAL_ERROR');
  });

  it('classifies v8 fallback ticks into pre-market, after-hours, and overnight by Eastern Time', async () => {
    const makeChartFetch = (tickEpochSec: number, price: number): typeof fetch => {
      return async (input) => {
        const url = String(input);
        if (url.startsWith('https://fc.yahoo.com')) return new Response('', { status: 500 });
        return jsonRes({
          chart: {
            result: [
              {
                meta: {
                  symbol: 'META',
                  shortName: 'Meta Platforms Inc',
                  exchangeName: 'NMS',
                  currency: 'USD',
                  instrumentType: 'EQUITY',
                  regularMarketPrice: 712.46,
                  regularMarketTime: Math.floor(Date.parse('2026-12-17T21:00:00Z') / 1000),
                  chartPreviousClose: 703.8,
                },
                timestamp: [Math.floor(Date.parse('2026-12-17T21:00:00Z') / 1000), tickEpochSec],
                indicators: { quote: [{ close: [712.46, price], volume: [100, 50] }] },
              },
            ],
          },
        });
      };
    };

    // 11:00 PM EST Thu Dec 17 -> overnight
    const ovnSec = Math.floor(Date.parse('2026-12-18T04:00:00Z') / 1000);
    const ovnRes = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=META'),
      undefined,
      makeChartFetch(ovnSec, 719.0),
    );
    const ovnBody = (await ovnRes.json()) as {
      quotes: Array<{ overnightPrice?: number; postMarketPrice?: number; preMarketPrice?: number }>;
    };
    expect(ovnBody.quotes[0]?.overnightPrice).toBe(719.0);
    expect(ovnBody.quotes[0]?.postMarketPrice).toBeUndefined();

    // 7:00 AM EST Fri Dec 18 -> pre-market
    const preSec = Math.floor(Date.parse('2026-12-18T12:00:00Z') / 1000);
    const preRes = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=META'),
      undefined,
      makeChartFetch(preSec, 716.25),
    );
    const preBody = (await preRes.json()) as {
      quotes: Array<{ overnightPrice?: number; postMarketPrice?: number; preMarketPrice?: number }>;
    };
    expect(preBody.quotes[0]?.preMarketPrice).toBe(716.25);
    expect(preBody.quotes[0]?.postMarketPrice).toBeUndefined();
  });

  it('returns HTTP 502 from /api/search when Yahoo search rate-limits (429)', async () => {
    const rateLimited: typeof fetch = async () => new Response('too many requests', { status: 429 });
    const res = await handleWorkerRequest(
      new Request('https://worker.test/api/search?q=META'),
      { ALLOWED_ORIGINS: '*' },
      rateLimited,
    );
    expect(res.status).toBe(502);
    const body = (await res.json()) as { code: string; detail?: string };
    expect(body.code).toBe('UPSTREAM_ERROR');
    expect(body.detail).toContain('429');
  });

  it('distinguishes unknown symbols (404 / empty quotes) from upstream 502 outages', async () => {
    const notFoundFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://fc.yahoo.com')) return new Response('', { status: 500 });
      return jsonRes(
        { chart: { result: null, error: { code: 'Not Found', description: 'No data found for APPLE' } } },
        404,
      );
    };

    const quoteRes = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=APPLE'),
      { ALLOWED_ORIGINS: '*' },
      notFoundFetch,
    );
    expect(quoteRes.status).toBe(200);
    const quoteBody = (await quoteRes.json()) as { quotes: unknown[] };
    expect(quoteBody.quotes).toEqual([]);

    const chartRes = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=APPLE&range=1D'),
      { ALLOWED_ORIGINS: '*' },
      notFoundFetch,
    );
    expect(chartRes.status).toBe(404);
    const chartBody = (await chartRes.json()) as { code: string };
    expect(chartBody.code).toBe('NOT_FOUND');
  });

  it('classifies upstream network errors and non-JSON HTML responses as HTTP 502 UPSTREAM_ERROR', async () => {
    const networkErrFetch: typeof fetch = async () => {
      throw new TypeError('fetch failed');
    };
    const chartNetRes = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=META&range=1D'),
      { ALLOWED_ORIGINS: '*' },
      networkErrFetch,
    );
    expect(chartNetRes.status).toBe(502);
    const chartNetBody = (await chartNetRes.json()) as { code: string; detail?: string };
    expect(chartNetBody.code).toBe('UPSTREAM_ERROR');
    expect(chartNetBody.detail).toContain('fetch failed');

    const htmlFetch: typeof fetch = async () => new Response('<html>Edge Error</html>', { status: 200 });
    const chartHtmlRes = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=META&range=1D'),
      { ALLOWED_ORIGINS: '*' },
      htmlFetch,
    );
    expect(chartHtmlRes.status).toBe(502);
    expect(((await chartHtmlRes.json()) as { code: string }).code).toBe('UPSTREAM_ERROR');

    const searchHtmlRes = await handleWorkerRequest(
      new Request('https://worker.test/api/search?q=META'),
      { ALLOWED_ORIGINS: '*' },
      htmlFetch,
    );
    expect(searchHtmlRes.status).toBe(502);
    expect(((await searchHtmlRes.json()) as { code: string }).code).toBe('UPSTREAM_ERROR');

    const quotesHtmlRes = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=META'),
      { ALLOWED_ORIGINS: '*' },
      htmlFetch,
    );
    expect(quotesHtmlRes.status).toBe(502);
    expect(((await quotesHtmlRes.json()) as { code: string }).code).toBe('UPSTREAM_ERROR');
  });

  it('normalizes Yahoo v7 percentage dividendYield and decimal trailingAnnualDividendYield without 100x distortion', () => {
    const nvda = normalizeYahooQuoteRecord({
      symbol: 'NVDA',
      quoteType: 'EQUITY',
      regularMarketPrice: 141.22,
      dividendYield: 0.03,
      trailingAnnualDividendYield: 0.0003,
    });
    expect(nvda?.dividendYield).toBeCloseTo(0.03, 4);

    const meta = normalizeYahooQuoteRecord({
      symbol: 'META',
      quoteType: 'EQUITY',
      regularMarketPrice: 712.46,
      trailingAnnualDividendYield: 0.0029,
    });
    expect(meta?.dividendYield).toBeCloseTo(0.29, 4);

    const highYieldEtf = normalizeYahooQuoteRecord({
      symbol: 'MSTY',
      quoteType: 'ETF',
      regularMarketPrice: 24.5,
      trailingAnnualDividendYield: 0.35,
    });
    expect(highYieldEtf?.dividendYield).toBeCloseTo(35, 4);
  });

  it('normalizes Yahoo v7 ETF netAssets, 10-day avg volume fallback, and annual dividend rates into quarterlyDividend', () => {
    const spy = normalizeYahooQuoteRecord({
      symbol: 'SPY',
      quoteType: 'ETF',
      regularMarketPrice: 731.34,
      netAssets: 783_604_780_000,
      averageDailyVolume10Day: 62_188_610,
      trailingPE: 22.15,
      dividendYield: 1.03,
      trailingAnnualDividendRate: 5.662,
    });
    expect(spy?.marketCap).toBe(783_604_780_000);
    expect(spy?.avgVolume).toBe(62_188_610);
    expect(spy?.peRatio).toBe(22.15);
    expect(spy?.quarterlyDividend).toBeCloseTo(1.4155, 4);

    const meta = normalizeYahooQuoteRecord({
      symbol: 'META',
      quoteType: 'EQUITY',
      regularMarketPrice: 728.01,
      dividendRate: 2.1,
      trailingAnnualDividendRate: 2.0,
    });
    expect(meta?.quarterlyDividend).toBeCloseTo(0.525, 4);

    // Zero dividend / zero volume (e.g., NFLX or FX) stays undefined rather than emitting misleading zeros
    const nflx = normalizeYahooQuoteRecord({
      symbol: 'NFLX',
      quoteType: 'EQUITY',
      regularMarketPrice: 62.62,
      dividendYield: 0,
      trailingAnnualDividendYield: 0,
      trailingAnnualDividendRate: 0,
    });
    expect(nflx?.dividendYield).toBeUndefined();
    expect(nflx?.quarterlyDividend).toBeUndefined();

    const fx = normalizeYahooQuoteRecord({
      symbol: 'EURUSD=X',
      quoteType: 'CURRENCY',
      regularMarketPrice: 1.07,
      regularMarketVolume: 0,
      averageDailyVolume3Month: 0,
    });
    expect(fx?.volume).toBeUndefined();
    expect(fx?.avgVolume).toBeUndefined();
  });

  it('fails over between query2 and query1 for Yahoo crumb/v7 and reports quoteSource on /api/health?probe=1', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://fc.yahoo.com')) {
        return new Response('', { status: 404, headers: { 'set-cookie': 'A3=abc123; Path=/;' } });
      }
      if (url.includes('query2.finance.yahoo.com/v1/test/getcrumb')) {
        return new Response('Too Many Requests', { status: 429 });
      }
      if (url.includes('query1.finance.yahoo.com/v1/test/getcrumb')) {
        return new Response('crumb-from-q1', { status: 200 });
      }
      if (url.includes('query2.finance.yahoo.com/v7/finance/quote')) {
        return new Response('Too Many Requests', { status: 429 });
      }
      if (url.includes('query1.finance.yahoo.com/v7/finance/quote')) {
        return jsonRes({
          quoteResponse: {
            result: [
              {
                symbol: 'AAPL',
                longName: 'Apple Inc.',
                exchange: 'NMS',
                currency: 'USD',
                quoteType: 'EQUITY',
                regularMarketPrice: 340.54,
                regularMarketOpen: 336.21,
                regularMarketPreviousClose: 337.76,
                marketCap: 4.94e12,
                trailingPE: 36.85,
                dividendRate: 1.08,
              },
            ],
          },
        });
      }
      return jsonRes({}, 404);
    };

    const probeRes = await handleWorkerRequest(
      new Request('https://worker.test/api/health?probe=1'),
      { ALLOWED_ORIGINS: '*' },
      mockFetch,
    );
    expect(probeRes.status).toBe(200);
    const probeBody = (await probeRes.json()) as {
      upstreamOk: boolean;
      upstreamSample?: {
        symbol: string;
        regularPrice: number;
        marketCap?: number;
        peRatio?: number;
        quoteSource?: string;
      };
    };
    expect(probeBody.upstreamOk).toBe(true);
    expect(probeBody.upstreamSample?.quoteSource).toBe('v7');
    expect(probeBody.upstreamSample?.marketCap).toBe(4.94e12);
    expect(probeBody.upstreamSample?.peRatio).toBe(36.85);
  });

  it('derives regular Open from v8 chart bars and enriches missing fundamentals via CNBC when Yahoo v7 fails', async () => {
    const regStartSec = Math.floor(Date.parse('2026-12-21T14:30:00Z') / 1000);
    const preBarSec = regStartSec - 1800;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://fc.yahoo.com')) {
        return new Response('', { status: 500 });
      }
      if (url.includes('/v8/finance/chart/META')) {
        return jsonRes({
          chart: {
            result: [
              {
                meta: {
                  symbol: 'META',
                  longName: 'Meta Platforms, Inc.',
                  exchangeName: 'NMS',
                  currency: 'USD',
                  instrumentType: 'EQUITY',
                  regularMarketPrice: 728.01,
                  regularMarketTime: regStartSec + 600,
                  chartPreviousClose: 712.46,
                  regularMarketDayHigh: 733.57,
                  regularMarketDayLow: 722.59,
                  regularMarketVolume: 2_470_000,
                  fiftyTwoWeekHigh: 779.82,
                  fiftyTwoWeekLow: 520.26,
                  currentTradingPeriod: {
                    regular: { start: regStartSec, end: regStartSec + 23_400 },
                  },
                },
                timestamp: [preBarSec, regStartSec, regStartSec + 300],
                indicators: {
                  quote: [
                    {
                      open: [724.1, 725.08, 727.5],
                      close: [724.9, 727.5, 728.01],
                    },
                  ],
                },
              },
            ],
          },
        });
      }
      if (url.includes('/v8/finance/chart/BRK-B')) {
        return jsonRes({
          chart: {
            result: [
              {
                meta: {
                  symbol: 'BRK-B',
                  longName: 'Berkshire Hathaway Inc.',
                  exchangeName: 'NYQ',
                  currency: 'USD',
                  instrumentType: 'EQUITY',
                  regularMarketPrice: 575.5,
                  regularMarketTime: regStartSec + 600,
                  chartPreviousClose: 572.0,
                },
                timestamp: [regStartSec],
                indicators: { quote: [{ close: [575.5] }] },
              },
            ],
          },
        });
      }
      if (url.startsWith('https://quote.cnbc.com/')) {
        expect(url).toContain('META');
        expect(url).toContain('BRK.B');
        return jsonRes({
          FormattedQuoteResult: {
            FormattedQuote: [
              {
                symbol: 'META',
                code: 0,
                open: '725.00',
                mktcapView: '1.896T',
                pe: '28.68',
                tendayavgvol: '16.06M',
                dividend: '2.10',
                dividendyield: '0.29%',
                EventData: { div_amount: '0.525' },
              },
              {
                symbol: 'BRK.B',
                code: 0,
                open: '575.04',
                mktcapView: '1.244T',
                pe: '16.10',
                tendayavgvol: '6.58M',
              },
            ],
          },
        });
      }
      return jsonRes({}, 404);
    };

    const res = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=META,BRK-B'),
      { ALLOWED_ORIGINS: '*' },
      mockFetch,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      quotes: Array<{
        symbol: string;
        open?: number;
        marketCap?: number;
        peRatio?: number;
        avgVolume?: number;
        dividendYield?: number;
        quarterlyDividend?: number;
      }>;
    };

    const meta = body.quotes.find((q) => q.symbol === 'META');
    // Uses regular-session bar open (725.08), NOT the pre-market bar (724.1) and NOT overwritten by CNBC (725.00)
    expect(meta?.open).toBe(725.08);
    expect(meta?.marketCap).toBeCloseTo(1.896e12, -8);
    expect(meta?.peRatio).toBe(28.68);
    expect(meta?.avgVolume).toBeCloseTo(16.06e6, -4);
    expect(meta?.dividendYield).toBe(0.29);
    expect(meta?.quarterlyDividend).toBe(0.525);

    const brkb = body.quotes.find((q) => q.symbol === 'BRK-B');
    // BRK-B had no open in v8 bars, so CNBC fills open + fundamentals via BRK.B mapping
    expect(brkb?.open).toBe(575.04);
    expect(brkb?.marketCap).toBeCloseTo(1.244e12, -8);
    expect(brkb?.peRatio).toBe(16.1);
    expect(brkb?.avgVolume).toBeCloseTo(6.58e6, -4);
    expect(brkb?.dividendYield).toBeUndefined();
    expect(brkb?.quarterlyDividend).toBeUndefined();
  });

  it('bounds stalled crumb bodies, two stalled v7 hosts before fast v8 fallback, and stalled 1D chart stitching within a shared deadline', async () => {
    const hanging = (signal?: AbortSignal | null) =>
      new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });

    // 1. Two stalled v7 hosts fall back to fast v8 within the shared request budget
    const v7StallFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith('https://fc.yahoo.com')) {
        return new Response('', { status: 404, headers: { 'set-cookie': 'A3=abc123; Path=/;' } });
      }
      if (url.includes('/v1/test/getcrumb')) {
        return new Response('fast-crumb', { status: 200 });
      }
      if (url.includes('/v7/finance/quote')) {
        return hanging(init?.signal);
      }
      if (url.includes('/v8/finance/chart/META')) {
        return jsonRes({
          chart: {
            result: [
              {
                meta: {
                  symbol: 'META',
                  shortName: 'Meta Platforms Inc',
                  exchangeName: 'NMS',
                  currency: 'USD',
                  instrumentType: 'EQUITY',
                  regularMarketPrice: 715.25,
                  regularMarketTime: Math.floor(Date.parse('2026-12-17T21:00:00Z') / 1000),
                  chartPreviousClose: 703.8,
                },
                timestamp: [Math.floor(Date.parse('2026-12-17T21:00:00Z') / 1000)],
                indicators: { quote: [{ close: [715.25] }] },
              },
            ],
          },
        });
      }
      return hanging(init?.signal);
    };

    const startQuotes = Date.now();
    const quotesOut = await fetchYahooQuotes(['META'], v7StallFetch, Date.now(), {
      enrichFundamentals: false,
      budgetMs: 900,
    });
    const elapsedQuotes = Date.now() - startQuotes;
    expect(quotesOut.quoteSource).toBe('v8');
    expect(quotesOut.quotes[0]?.regularPrice).toBe(715.25);
    expect(elapsedQuotes).toBeLessThan(1200);

    // 2. Stalled crumb text body aborts cleanly and falls back to v8
    resetCrumbCache();
    const stalledCrumbBodyFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith('https://fc.yahoo.com')) {
        return new Response('', { status: 404, headers: { 'set-cookie': 'A3=abc123; Path=/;' } });
      }
      if (url.includes('/v1/test/getcrumb')) {
        return {
          ok: true,
          status: 200,
          text: () => new Promise(() => {}),
        } as unknown as Response;
      }
      return v7StallFetch(input, init);
    };
    const crumbOut = await fetchYahooQuotes(['META'], stalledCrumbBodyFetch, Date.now(), {
      enrichFundamentals: false,
      budgetMs: 800,
    });
    expect(crumbOut.quotes[0]?.regularPrice).toBe(715.25);

    // 3. Usable 1D chart returns promptly even when optional overnight quote stitching stalls
    resetCrumbCache();
    const chartWithStalledStitch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/v8/finance/chart/META?range=1d&interval=5m&includePrePost=true')) {
        // First call is primary chart; later calls from quote stitch hang
        return jsonRes({
          chart: {
            result: [
              {
                meta: {
                  symbol: 'META',
                  currency: 'USD',
                  instrumentType: 'EQUITY',
                  chartPreviousClose: 700,
                },
                timestamp: [
                  Math.floor(Date.parse('2026-12-17T20:55:00Z') / 1000),
                  Math.floor(Date.parse('2026-12-17T21:00:00Z') / 1000),
                ],
                indicators: { quote: [{ close: [711.9, 712.46] }] },
              },
            ],
          },
        });
      }
      return hanging(init?.signal);
    };
    const startChart = Date.now();
    const chartOut = await fetchYahooChart('META', '1D', chartWithStalledStitch, Date.now(), {
      budgetMs: 900,
    });
    const elapsedChart = Date.now() - startChart;
    expect(chartOut.chart?.points.length).toBe(2);
    expect(elapsedChart).toBeLessThan(1200);
  });

  it('preserves missing regularTime and extended ticks across v7 and v8 fallback (AUD-006) and avoids pre-market open in EST/EDT (AUD-015)', async () => {
    // 1. v7 normalization leaves regularTime undefined when Yahoo omits regularMarketTime
    const v7NoRegTime = normalizeYahooQuoteRecord({
      symbol: 'META',
      quoteType: 'EQUITY',
      marketState: 'POSTPOST',
      regularMarketPrice: 100,
      regularMarketPreviousClose: 98,
      overnightMarketPrice: 112,
      overnightMarketTime: Math.floor(Date.parse('2026-12-18T04:19:00Z') / 1000),
    });
    expect(v7NoRegTime?.regularTime).toBeUndefined();
    expect(v7NoRegTime?.overnightPrice).toBe(112);

    // 2. v8 fallback without regularMarketTime keeps the timestamped overnight tick instead of discarding it
    const ovnSec = Math.floor(Date.parse('2026-12-18T04:19:00Z') / 1000); // 11:19 PM EST
    const v8NoRegTimeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://fc.yahoo.com')) return new Response('', { status: 500 });
      if (url.includes('/v8/finance/chart/META')) {
        return jsonRes({
          chart: {
            result: [
              {
                meta: {
                  symbol: 'META',
                  shortName: 'Meta Platforms Inc',
                  exchangeName: 'NMS',
                  currency: 'USD',
                  instrumentType: 'EQUITY',
                  regularMarketPrice: 100,
                  chartPreviousClose: 98,
                },
                timestamp: [ovnSec],
                indicators: { quote: [{ close: [112] }] },
              },
            ],
          },
        });
      }
      return jsonRes({}, 404);
    };
    const v8OvnOut = await fetchYahooQuotes(['META'], v8NoRegTimeFetch, Date.parse('2026-12-18T04:20:00Z'), {
      enrichFundamentals: false,
    });
    expect(v8OvnOut.quotes[0]?.regularTime).toBeUndefined();
    expect(v8OvnOut.quotes[0]?.regularPrice).toBe(100);
    expect(v8OvnOut.quotes[0]?.overnightPrice).toBe(112);
    expect(v8OvnOut.quotes[0]?.overnightTime).toBe(ovnSec * 1000);

    // 3. v8 fallback without currentTradingPeriod skips 08:00 ET pre-market open in both EST (winter) and EDT (summer)
    const testMissingPeriodOpen = async (preIso: string, regIso: string) => {
      const preSec = Math.floor(Date.parse(preIso) / 1000);
      const regSec = Math.floor(Date.parse(regIso) / 1000);
      const fetchMissingPeriod: typeof fetch = async (input) => {
        const url = String(input);
        if (url.startsWith('https://fc.yahoo.com')) return new Response('', { status: 500 });
        return jsonRes({
          chart: {
            result: [
              {
                meta: {
                  symbol: 'META',
                  shortName: 'Meta Platforms Inc',
                  exchangeName: 'NMS',
                  currency: 'USD',
                  instrumentType: 'EQUITY',
                  regularMarketPrice: 101,
                  chartPreviousClose: 95,
                },
                timestamp: [preSec, regSec],
                indicators: { quote: [{ open: [96, 99], close: [97, 101] }] },
              },
            ],
          },
        });
      };
      const out = await fetchYahooQuotes(['META'], fetchMissingPeriod, Date.parse(regIso) + 60_000, {
        enrichFundamentals: false,
      });
      expect(out.quotes[0]?.open).toBe(99);
    };

    // Winter EST: 08:00 EST = 13:00Z, 09:30 EST = 14:30Z
    await testMissingPeriodOpen('2026-12-17T13:00:00Z', '2026-12-17T14:30:00Z');
    // Summer EDT: 08:00 EDT = 12:00Z, 09:30 EDT = 13:30Z
    await testMissingPeriodOpen('2026-07-15T12:00:00Z', '2026-07-15T13:30:00Z');

    // 4. Pre-market-only bars without currentTradingPeriod leave open undefined
    const preOnlySec = Math.floor(Date.parse('2026-07-15T12:00:00Z') / 1000); // 08:00 EDT
    const preOnlyFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://fc.yahoo.com')) return new Response('', { status: 500 });
      return jsonRes({
        chart: {
          result: [
            {
              meta: {
                symbol: 'META',
                shortName: 'Meta Platforms Inc',
                exchangeName: 'NMS',
                currency: 'USD',
                instrumentType: 'EQUITY',
                regularMarketPrice: 100,
                chartPreviousClose: 99,
              },
              timestamp: [preOnlySec],
              indicators: { quote: [{ open: [96], close: [97] }] },
            },
          ],
        },
      });
    };
    const preOnlyOut = await fetchYahooQuotes(['META'], preOnlyFetch, preOnlySec * 1000 + 60_000, {
      enrichFundamentals: false,
    });
    expect(preOnlyOut.quotes[0]?.open).toBeUndefined();
  });

  it('routes BRN=F quotes, charts, and search directly to CNBC @LCO.1 while keeping BZ=F on Yahoo Finance', async () => {
    const yahooUrls: string[] = [];
    const cnbcUrls: string[] = [];
    const barBaseMs = Date.parse('2026-12-22T14:00:00Z');
    const cnbcQuotePayload = {
      FormattedQuoteResult: {
        FormattedQuote: [
          {
            symbol: '@LCO.1',
            code: 0,
            name: "ICE Brent Crude (Feb'27)",
            currencyCode: 'USD',
            last: '93.00',
            change: '+2.39',
            change_pct: '+2.64%',
            last_time: '2026-12-22T15:51:02.000+0100',
            previous_day_closing: '90.61',
            open: '90.70',
            high: '94.20',
            low: '90.12',
            volume: '146,065',
            yrhiprice: '126.41',
            yrloprice: '59.40',
          },
        ],
      },
    };

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://quote.cnbc.com/')) {
        cnbcUrls.push(url);
        expect(url).toContain('%40LCO.1');
        return jsonRes(cnbcQuotePayload);
      }
      if (url.startsWith('https://ts-api.cnbc.com/harmony/app/charts/1D.json')) {
        cnbcUrls.push(url);
        return jsonRes({
          barData: {
            priceBars: [
              // Older than 24h before final bar -> trimmed out of 1D
              { close: '89.50', tradeTimeinMills: barBaseMs - 30 * 3600_000, volume: 20 },
              { close: '90.80', tradeTimeinMills: barBaseMs, volume: 100 },
              { close: '91.00', tradeTimeinMills: barBaseMs + 60_000, volume: 80 },
              { close: '92.40', tradeTimeinMills: barBaseMs + 5 * 60_000, volume: 150 },
              { close: '92.91', tradeTimeinMills: barBaseMs + 10 * 60_000, volume: 200 },
            ],
          },
        });
      }
      if (url.startsWith('https://ts-api.cnbc.com/harmony/app/charts/ALL.json')) {
        cnbcUrls.push(url);
        return jsonRes({
          barData: {
            priceBars: [
              // Pre-Sep-2001 epoch ms (< 1e12) must remain in milliseconds and sort before 2026
              { close: '28.27', tradeTimeinMills: 654_753_600_000 },
              { close: '90.02', tradeTimeinMills: 1_790_827_200_000 },
            ],
          },
        });
      }
      if (url.startsWith('https://ts-api.cnbc.com/harmony/app/charts/1M.json')) {
        cnbcUrls.push(url);
        return jsonRes({
          barData: {
            priceBars: [
              { close: '70.00', tradeTimeinMills: Date.parse('2025-12-23T05:00:00Z') },
              { close: '75.50', tradeTimeinMills: Date.parse('2026-01-02T05:00:00Z') },
              { close: '83.17', tradeTimeinMills: Date.parse('2026-12-15T05:00:00Z') },
              { close: '86.18', tradeTimeinMills: Date.parse('2026-12-16T05:00:00Z') },
              { close: '89.66', tradeTimeinMills: Date.parse('2026-12-17T05:00:00Z') },
              { close: '90.02', tradeTimeinMills: Date.parse('2026-12-18T05:00:00Z') },
              { close: '90.61', tradeTimeinMills: Date.parse('2026-12-21T05:00:00Z') },
            ],
          },
        });
      }
      if (url.startsWith('https://fc.yahoo.com')) {
        yahooUrls.push(url);
        return new Response('', { status: 404, headers: { 'set-cookie': 'A3=abc123; Path=/;' } });
      }
      if (url.includes('/v1/test/getcrumb')) {
        yahooUrls.push(url);
        return new Response('test-crumb', { status: 200 });
      }
      if (url.includes('/v7/finance/quote')) {
        yahooUrls.push(url);
        expect(url).toContain('BZ%3DF');
        expect(url).not.toContain('BRN%3DF');
        return jsonRes({
          quoteResponse: {
            result: [
              {
                symbol: 'BZ=F',
                longName: 'Brent Crude Oil Last Day Financial Futures',
                exchange: 'NYM',
                currency: 'USD',
                quoteType: 'FUTURE',
                regularMarketPrice: 90.88,
                regularMarketChange: 2.29,
                regularMarketChangePercent: 2.585,
                regularMarketTime: Math.floor(Date.parse('2026-12-22T14:51:22Z') / 1000),
                regularMarketPreviousClose: 88.59,
                regularMarketVolume: 14_394,
              },
            ],
          },
        });
      }
      if (url.includes('/v1/finance/search')) {
        return jsonRes({
          quotes: [
            {
              symbol: 'BZ=F',
              longname: 'Brent Crude Oil Last Day Financial Futures',
              exchange: 'NYM',
              quoteType: 'FUTURE',
            },
          ],
        });
      }
      return jsonRes({}, 404);
    };

    // 1. Mixed batch fetches BZ=F from Yahoo and BRN=F from CNBC @LCO.1 in parallel
    const quotesRes = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=BZ=F,BRN=F'),
      { ALLOWED_ORIGINS: '*' },
      mockFetch,
    );
    expect(quotesRes.status).toBe(200);
    const quotesBody = (await quotesRes.json()) as {
      quotes: Array<{
        symbol: string;
        name: string;
        exchange: string;
        regularPrice: number;
        regularChange?: number;
        regularChangePercent?: number;
        regularTime?: number;
        previousClose: number;
        open?: number;
        dayHigh?: number;
        dayLow?: number;
        volume?: number;
        fiftyTwoWeekHigh?: number;
        fiftyTwoWeekLow?: number;
      }>;
    };
    const brn = quotesBody.quotes.find((q) => q.symbol === 'BRN=F');
    const bz = quotesBody.quotes.find((q) => q.symbol === 'BZ=F');
    expect(bz?.regularPrice).toBe(90.88);
    expect(bz?.exchange).toBe('NYM');
    expect(brn?.name).toBe("ICE Brent Crude (Feb'27)");
    expect(brn?.exchange).toBe('ICE');
    expect(brn?.regularPrice).toBe(93.0);
    expect(brn?.regularChange).toBe(2.39);
    expect(brn?.regularChangePercent).toBe(2.64);
    expect(brn?.regularTime).toBe(Date.parse('2026-12-22T14:51:02.000Z'));
    expect(brn?.previousClose).toBe(90.61);
    expect(brn?.open).toBe(90.7);
    expect(brn?.dayHigh).toBe(94.2);
    expect(brn?.dayLow).toBe(90.12);
    expect(brn?.volume).toBe(146_065);
    expect(brn?.fiftyTwoWeekHigh).toBe(126.41);
    expect(brn?.fiftyTwoWeekLow).toBe(59.4);

    // 2. Standalone BRN=F request does not call Yahoo Finance at all
    const yahooCountBefore = yahooUrls.length;
    const brnOnlyRes = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=BRN=F'),
      { ALLOWED_ORIGINS: '*' },
      mockFetch,
    );
    expect(brnOnlyRes.status).toBe(200);
    expect(yahooUrls.length).toBe(yahooCountBefore);

    // 3. BRN=F 1D chart trims >24h bars, downsamples to 5m, uses @LCO.1 previousClose, and appends newer live quote
    const chart1dRes = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=BRN=F&range=1D'),
      { ALLOWED_ORIGINS: '*' },
      mockFetch,
    );
    expect(chart1dRes.status).toBe(200);
    const chart1d = (await chart1dRes.json()) as {
      symbol: string;
      previousClose: number;
      points: Array<{ timestamp: number; price: number }>;
    };
    expect(chart1d.symbol).toBe('BRN=F');
    expect(chart1d.previousClose).toBe(90.61);
    expect(chart1d.points.map((p) => p.price)).toEqual([90.8, 92.4, 92.91, 93.0]);

    // 4. BRN=F 5D & YTD charts slice CNBC 1M bucket cleanly
    const chart5dRes = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=BRN=F&range=5D'),
      { ALLOWED_ORIGINS: '*' },
      mockFetch,
    );
    expect(chart5dRes.status).toBe(200);
    const chart5d = (await chart5dRes.json()) as { points: Array<{ price: number }> };
    expect(chart5d.points.map((p) => p.price)).toEqual([83.17, 86.18, 89.66, 90.02, 90.61]);

    const chartYtdRes = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=BRN=F&range=YTD'),
      { ALLOWED_ORIGINS: '*' },
      mockFetch,
    );
    expect(chartYtdRes.status).toBe(200);
    const chartYtd = (await chartYtdRes.json()) as { points: Array<{ price: number }> };
    expect(chartYtd.points[0]?.price).toBe(75.5);
    expect(chartYtd.points[chartYtd.points.length - 1]?.price).toBe(90.61);

    const chartMaxRes = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=BRN=F&range=MAX'),
      { ALLOWED_ORIGINS: '*' },
      mockFetch,
    );
    expect(chartMaxRes.status).toBe(200);
    const chartMax = (await chartMaxRes.json()) as { points: Array<{ timestamp: number; price: number }> };
    expect(chartMax.points).toEqual([
      { timestamp: 654_753_600_000, price: 28.27 },
      { timestamp: 1_790_827_200_000, price: 90.02 },
    ]);

    // 5. Worker /api/search surfaces BRN=F alongside Yahoo BZ=F for Brent queries
    const searchRes = await handleWorkerRequest(
      new Request('https://worker.test/api/search?q=brent'),
      { ALLOWED_ORIGINS: '*' },
      mockFetch,
    );
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as { results: Array<{ symbol: string }> };
    expect(searchBody.results.map((r) => r.symbol)).toEqual(['BRN=F', 'BZ=F']);
    expect(cnbcUrls.length).toBeGreaterThanOrEqual(4);
  });

  it('fails over across CNBC @LCO.1 / %40LCO.1 CDN keys, fallback buckets, and isolate cache on transient Harmony 503 payloads', async () => {
    const barBaseMs = Date.parse('2026-12-22T14:00:00Z');
    const cnbcErrorPayload = {
      status: 'ERROR',
      statusMessage: 'Error in getting bars for symbol: @LCO.1 and barType: ONE_MIN 503 Backend fetch failed',
    };

    // 1. 1D primary `?symbol=@LCO.1` returns CNBC's cached ERROR payload -> automatically fails over to `%40LCO.1`
    const failoverFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://quote.cnbc.com/')) {
        return jsonRes({
          FormattedQuoteResult: {
            FormattedQuote: [
              {
                symbol: '@LCO.1',
                code: 0,
                last: '93.08',
                previous_day_closing: '90.61',
                last_time: '2026-12-22T15:12:00.000+0100',
              },
            ],
          },
        });
      }
      if (url === 'https://ts-api.cnbc.com/harmony/app/charts/1D.json?symbol=@LCO.1') {
        return jsonRes(cnbcErrorPayload);
      }
      if (url === 'https://ts-api.cnbc.com/harmony/app/charts/1D.json?symbol=%40LCO.1') {
        return jsonRes({
          barData: {
            priceBars: [
              { close: '90.90', tradeTimeinMills: barBaseMs },
              { close: '93.00', tradeTimeinMills: barBaseMs + 5 * 60_000 },
            ],
          },
        });
      }
      if (url.includes('/charts/1M.json')) {
        return jsonRes(cnbcErrorPayload);
      }
      if (url === 'https://ts-api.cnbc.com/harmony/app/charts/YTD.json?symbol=@LCO.1') {
        return jsonRes({
          barData: {
            priceBars: [
              { close: '84.78', tradeTimeinMills: Date.parse('2026-12-16T05:00:00Z') },
              { close: '89.66', tradeTimeinMills: Date.parse('2026-12-17T05:00:00Z') },
              { close: '90.02', tradeTimeinMills: Date.parse('2026-12-18T05:00:00Z') },
              { close: '90.61', tradeTimeinMills: Date.parse('2026-12-21T05:00:00Z') },
            ],
          },
        });
      }
      return jsonRes(cnbcErrorPayload);
    };

    const res1d = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=BRN=F&range=1D'),
      { ALLOWED_ORIGINS: '*' },
      failoverFetch,
    );
    expect(res1d.status).toBe(200);
    const body1d = (await res1d.json()) as { previousClose: number; points: Array<{ price: number }> };
    expect(body1d.previousClose).toBe(90.61);
    expect(body1d.points.map((p) => p.price)).toEqual([90.9, 93.0, 93.08]);

    // 2. 5D falls back from failed 1M bucket to YTD bucket automatically
    const res5d = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=BRN=F&range=5D'),
      { ALLOWED_ORIGINS: '*' },
      failoverFetch,
    );
    expect(res5d.status).toBe(200);
    const body5d = (await res5d.json()) as { points: Array<{ price: number }> };
    expect(body5d.points.map((p) => p.price)).toEqual([84.78, 89.66, 90.02, 90.61]);

    // 3. When all CNBC 1D chart candidates transiently error, fall back to the last-known-good isolate cache
    const allChartErrFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://quote.cnbc.com/')) {
        return jsonRes({
          FormattedQuoteResult: {
            FormattedQuote: [
              {
                symbol: '@LCO.1',
                code: 0,
                last: '93.25',
                previous_day_closing: '90.61',
                last_time: '2026-12-22T15:18:00.000+0100',
              },
            ],
          },
        });
      }
      return jsonRes(cnbcErrorPayload);
    };
    const resCached = await handleWorkerRequest(
      new Request('https://worker.test/api/chart?symbol=BRN=F&range=1D'),
      { ALLOWED_ORIGINS: '*' },
      allChartErrFetch,
    );
    expect(resCached.status).toBe(200);
    const bodyCached = (await resCached.json()) as { points: Array<{ price: number }> };
    expect(bodyCached.points[bodyCached.points.length - 1]?.price).toBe(93.25);
  });

  it('serves token-authenticated GET/PUT /api/state backed by KV with CORS, validation, and health flag', async () => {
    const kvMap = new Map<string, string>();
    const kv = {
      get: async (k: string) => kvMap.get(k) ?? null,
      put: async (k: string, v: string) => {
        kvMap.set(k, v);
      },
    };
    const token = 'test-sync-secret-token-123';
    const env = {
      ALLOWED_ORIGINS: 'https://user.github.io',
      SYNC_TOKEN: token,
      STATE_KV: kv,
    };

    // 1. Health reports syncConfigured: true when STATE_KV + SYNC_TOKEN are present, false otherwise
    const healthConfigured = await handleWorkerRequest(
      new Request('https://worker.test/api/health', { headers: { Origin: 'https://user.github.io' } }),
      env,
    );
    expect(healthConfigured.status).toBe(200);
    expect(((await healthConfigured.json()) as { syncConfigured?: boolean }).syncConfigured).toBe(true);

    const healthUnconfigured = await handleWorkerRequest(
      new Request('https://worker.test/api/health', { headers: { Origin: 'https://user.github.io' } }),
      { ALLOWED_ORIGINS: 'https://user.github.io' },
    );
    expect(((await healthUnconfigured.json()) as { syncConfigured?: boolean }).syncConfigured).toBe(false);

    // 2. Unconfigured Worker returns 501 SYNC_NOT_CONFIGURED
    const unconfiguredRes = await handleWorkerRequest(
      new Request('https://worker.test/api/state', {
        headers: { Origin: 'https://user.github.io', Authorization: `Bearer ${token}` },
      }),
      { ALLOWED_ORIGINS: 'https://user.github.io' },
    );
    expect(unconfiguredRes.status).toBe(501);
    expect(((await unconfiguredRes.json()) as { code?: string }).code).toBe('SYNC_NOT_CONFIGURED');

    // 3. Disallowed Origin returns 403 CORS_FORBIDDEN even with valid token; OPTIONS advertises PUT & Authorization
    const badOrigin = await handleWorkerRequest(
      new Request('https://worker.test/api/state', {
        headers: { Origin: 'https://evil.example', Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(badOrigin.status).toBe(403);

    const preflight = await handleWorkerRequest(
      new Request('https://worker.test/api/state', {
        method: 'OPTIONS',
        headers: { Origin: 'https://user.github.io' },
      }),
      env,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Methods')).toContain('PUT');
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');

    // 4. Missing or wrong token returns 401 UNAUTHORIZED (also for direct no-Origin requests)
    const noAuth = await handleWorkerRequest(
      new Request('https://worker.test/api/state', {
        headers: { Origin: 'https://user.github.io' },
      }),
      env,
    );
    expect(noAuth.status).toBe(401);

    const wrongAuth = await handleWorkerRequest(
      new Request('https://worker.test/api/state', {
        headers: { Origin: 'https://user.github.io', Authorization: 'Bearer wrong-token' },
      }),
      env,
    );
    expect(wrongAuth.status).toBe(401);

    // 5. First-time GET on empty KV returns 200 { exists: false } (no-store)
    const emptyGet = await handleWorkerRequest(
      new Request('https://worker.test/api/state', {
        headers: { Origin: 'https://user.github.io', Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(emptyGet.status).toBe(200);
    expect(emptyGet.headers.get('Cache-Control')).toBe('no-store');
    expect(await emptyGet.json()).toEqual({ exists: false, updatedAt: null, state: null });

    // 6. PUT validates JSON & schema (400) and size limit (413)
    const invalidPut = await handleWorkerRequest(
      new Request('https://worker.test/api/state', {
        method: 'PUT',
        headers: {
          Origin: 'https://user.github.io',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ state: { app: 'other', version: 1 } }),
      }),
      env,
    );
    expect(invalidPut.status).toBe(400);

    const oversizedPut = await handleWorkerRequest(
      new Request('https://worker.test/api/state', {
        method: 'PUT',
        headers: {
          Origin: 'https://user.github.io',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ state: { app: 'stock-tracker', pad: 'x'.repeat(70_000) } }),
      }),
      env,
    );
    expect(oversizedPut.status).toBe(413);

    // 7. Valid PUT stores state in KV and subsequent GET (including direct no-Origin CLI call) returns it
    const payload = {
      app: 'stock-tracker',
      version: 1,
      exportedAt: '2026-12-23T15:00:00.000Z',
      watchlist: [{ symbol: 'TSLA', name: 'Tesla Inc' }],
      settings: { theme: 'dark', timezoneMode: 'local', refreshSeconds: 60, showExtendedBands: true },
      selectedSymbol: 'TSLA',
    };
    const putRes = await handleWorkerRequest(
      new Request('https://worker.test/api/state', {
        method: 'PUT',
        headers: {
          Origin: 'https://user.github.io',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ state: payload }),
      }),
      env,
    );
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as { ok: boolean; updatedAt: number };
    expect(putBody.ok).toBe(true);
    expect(typeof putBody.updatedAt).toBe('number');

    const getRes = await handleWorkerRequest(
      new Request('https://worker.test/api/state', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const getBody = (await getRes.json()) as {
      exists: boolean;
      updatedAt: number;
      state: typeof payload;
    };
    expect(getBody.exists).toBe(true);
    expect(getBody.updatedAt).toBe(putBody.updatedAt);
    expect(getBody.state.selectedSymbol).toBe('TSLA');

    // 8. PUT on non-state endpoints is rejected with 405
    const putQuotes = await handleWorkerRequest(
      new Request('https://worker.test/api/quotes?symbols=META', {
        method: 'PUT',
        headers: { Origin: 'https://user.github.io' },
      }),
      env,
    );
    expect(putQuotes.status).toBe(405);
  });
});
