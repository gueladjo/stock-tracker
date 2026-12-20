import { beforeEach, describe, expect, it } from 'vitest';
import { handleWorkerRequest } from '../../worker/src/index';
import { normalizeYahooQuoteRecord, resetCrumbCache } from '../../worker/src/yahoo';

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
});
