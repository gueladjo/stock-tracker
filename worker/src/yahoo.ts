/**
 * Yahoo Finance normalization & upstream fetch helpers for the Cloudflare Worker proxy.
 * Kept dependency-free so Wrangler bundles it directly and Vitest can unit-test it in Node.
 */

export type WorkerAssetClass = 'equity' | 'etf' | 'crypto' | 'index' | 'fx' | 'commodity';
export type WorkerChartRange = '1D' | '5D' | '1M' | '6M' | 'YTD' | '1Y' | '5Y' | 'MAX';

export interface NormalizedWorkerQuote {
  symbol: string;
  name: string;
  exchange: string;
  currency: string;
  assetClass: WorkerAssetClass;
  supports24h: boolean;
  regularPrice: number;
  regularChange?: number;
  regularChangePercent?: number;
  regularTime: number;
  previousClose: number;
  preMarketPrice?: number;
  preMarketChange?: number;
  preMarketChangePercent?: number;
  preMarketTime?: number;
  postMarketPrice?: number;
  postMarketChange?: number;
  postMarketChangePercent?: number;
  postMarketTime?: number;
  overnightPrice?: number;
  overnightChange?: number;
  overnightChangePercent?: number;
  overnightTime?: number;
  marketState?: string;
  open?: number;
  dayHigh?: number;
  dayLow?: number;
  volume?: number;
  avgVolume?: number;
  marketCap?: number;
  peRatio?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  dividendYield?: number;
  quarterlyDividend?: number;
}

export interface NormalizedWorkerChart {
  symbol: string;
  range: WorkerChartRange;
  currency: string;
  previousClose: number;
  assetClass: WorkerAssetClass;
  points: { timestamp: number; price: number; volume?: number }[];
}

export interface NormalizedSearchItem {
  symbol: string;
  name: string;
  exchange: string;
  assetClass: WorkerAssetClass;
  currency: string;
  supports24h: boolean;
}

const YAHOO_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const QUOTE_FIELDS = [
  'symbol',
  'shortName',
  'longName',
  'fullExchangeName',
  'exchange',
  'currency',
  'quoteType',
  'marketState',
  'regularMarketPrice',
  'regularMarketChange',
  'regularMarketChangePercent',
  'regularMarketTime',
  'regularMarketPreviousClose',
  'regularMarketOpen',
  'regularMarketDayHigh',
  'regularMarketDayLow',
  'regularMarketVolume',
  'averageDailyVolume3Month',
  'preMarketPrice',
  'preMarketChange',
  'preMarketChangePercent',
  'preMarketTime',
  'postMarketPrice',
  'postMarketChange',
  'postMarketChangePercent',
  'postMarketTime',
  'overnightMarketPrice',
  'overnightMarketChange',
  'overnightMarketChangePercent',
  'overnightMarketTime',
  'marketCap',
  'trailingPE',
  'fiftyTwoWeekHigh',
  'fiftyTwoWeekLow',
  'trailingAnnualDividendYield',
  'dividendYield',
  'lastDividendValue',
].join(',');

let crumbCache: { cookie: string; crumb: string; expiresAt: number } | null = null;

export function resetCrumbCache(): void {
  crumbCache = null;
}

export function mapYahooAssetClass(quoteType: string | undefined, symbol: string): WorkerAssetClass {
  const qt = (quoteType ?? '').toUpperCase();
  if (qt === 'ETF') return 'etf';
  if (qt === 'CRYPTOCURRENCY') return 'crypto';
  if (qt === 'INDEX') return 'index';
  if (qt === 'CURRENCY') return 'fx';
  if (qt === 'FUTURE') return 'commodity';
  if (qt === 'EQUITY') return 'equity';

  const s = symbol.toUpperCase();
  if (s.endsWith('-USD') || s.endsWith('-USDT')) return 'crypto';
  if (s.startsWith('^')) return 'index';
  if (s.endsWith('=X')) return 'fx';
  if (s.endsWith('=F')) return 'commodity';
  return 'equity';
}

function toMs(epochSec: unknown): number | undefined {
  if (typeof epochSec !== 'number' || !Number.isFinite(epochSec) || epochSec <= 0) return undefined;
  return epochSec > 1e12 ? epochSec : epochSec * 1000;
}

export const YAHOO_AUTH_TIMEOUT_MS = 3_500;
export const YAHOO_DATA_TIMEOUT_MS = 6_500;

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

async function parseJsonBody<T>(
  res: Response,
  context: string,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, error: `${context} returned invalid JSON` };
  }
}

export function normalizeYahooQuoteRecord(
  raw: Record<string, unknown>,
  nowMs = Date.now(),
): NormalizedWorkerQuote | null {
  const symbol = typeof raw.symbol === 'string' ? raw.symbol.trim().toUpperCase() : '';
  const regularPrice = num(raw.regularMarketPrice);
  if (!symbol || regularPrice === undefined || regularPrice <= 0) return null;

  const assetClass = mapYahooAssetClass(
    typeof raw.quoteType === 'string' ? raw.quoteType : undefined,
    symbol,
  );
  const rawDivYield = num(raw.dividendYield);
  const rawTrailingYield = num(raw.trailingAnnualDividendYield);
  // Yahoo v7 `dividendYield` is reported in percent (e.g., 0.03 = 0.03%), whereas
  // `trailingAnnualDividendYield` is reported as a decimal fraction (0.0029 -> 0.29%).
  const dividendYield =
    rawDivYield !== undefined && rawDivYield > 0
      ? rawDivYield
      : rawTrailingYield !== undefined && rawTrailingYield > 0
        ? rawTrailingYield * 100
        : undefined;

  return {
    symbol,
    name:
      (typeof raw.longName === 'string' && raw.longName.trim()) ||
      (typeof raw.shortName === 'string' && raw.shortName.trim()) ||
      symbol,
    exchange:
      (typeof raw.exchange === 'string' && raw.exchange.trim().toUpperCase()) ||
      (typeof raw.fullExchangeName === 'string' && raw.fullExchangeName.trim().toUpperCase()) ||
      'US',
    currency:
      typeof raw.currency === 'string' && raw.currency.trim() ? raw.currency.trim().toUpperCase() : 'USD',
    assetClass,
    supports24h: assetClass !== 'index',
    regularPrice,
    regularChange: num(raw.regularMarketChange),
    regularChangePercent: num(raw.regularMarketChangePercent),
    regularTime: toMs(raw.regularMarketTime) ?? nowMs,
    previousClose: num(raw.regularMarketPreviousClose) ?? regularPrice,
    preMarketPrice: num(raw.preMarketPrice),
    preMarketChange: num(raw.preMarketChange),
    preMarketChangePercent: num(raw.preMarketChangePercent),
    preMarketTime: toMs(raw.preMarketTime),
    postMarketPrice: num(raw.postMarketPrice),
    postMarketChange: num(raw.postMarketChange),
    postMarketChangePercent: num(raw.postMarketChangePercent),
    postMarketTime: toMs(raw.postMarketTime),
    overnightPrice: num(raw.overnightMarketPrice),
    overnightChange: num(raw.overnightMarketChange),
    overnightChangePercent: num(raw.overnightMarketChangePercent),
    overnightTime: toMs(raw.overnightMarketTime),
    marketState: typeof raw.marketState === 'string' ? raw.marketState : undefined,
    open: num(raw.regularMarketOpen),
    dayHigh: num(raw.regularMarketDayHigh),
    dayLow: num(raw.regularMarketDayLow),
    volume: num(raw.regularMarketVolume),
    avgVolume: num(raw.averageDailyVolume3Month),
    marketCap: num(raw.marketCap),
    peRatio: num(raw.trailingPE),
    fiftyTwoWeekHigh: num(raw.fiftyTwoWeekHigh),
    fiftyTwoWeekLow: num(raw.fiftyTwoWeekLow),
    dividendYield,
    quarterlyDividend: num(raw.lastDividendValue),
  };
}

async function getYahooAuth(
  fetchFn: typeof fetch,
  nowMs = Date.now(),
): Promise<{ cookie: string; crumb: string } | null> {
  if (crumbCache && crumbCache.expiresAt > nowMs) {
    return { cookie: crumbCache.cookie, crumb: crumbCache.crumb };
  }
  try {
    const cookieRes = await fetchWithTimeout(
      fetchFn,
      'https://fc.yahoo.com',
      { headers: { 'User-Agent': YAHOO_UA } },
      YAHOO_AUTH_TIMEOUT_MS,
    );
    const setCookie = cookieRes.headers.get('set-cookie');
    const cookie = setCookie ? (setCookie.split(';')[0] ?? '') : '';
    if (!cookie) return null;

    const crumbRes = await fetchWithTimeout(
      fetchFn,
      'https://query1.finance.yahoo.com/v1/test/getcrumb',
      {
        headers: {
          'User-Agent': YAHOO_UA,
          Cookie: cookie,
        },
      },
      YAHOO_AUTH_TIMEOUT_MS,
    );
    if (!crumbRes.ok) return null;
    const crumb = (await crumbRes.text()).trim();
    if (!crumb || crumb.startsWith('<')) return null;

    crumbCache = { cookie, crumb, expiresAt: nowMs + 30 * 60_000 };
    return { cookie, crumb };
  } catch {
    return null;
  }
}

export interface YahooQuotesOutcome {
  quotes: NormalizedWorkerQuote[];
  upstreamError?: string;
  notFound?: boolean;
}

export interface YahooChartOutcome {
  chart: NormalizedWorkerChart | null;
  upstreamError?: string;
  notFound?: boolean;
}

export interface YahooSearchOutcome {
  results: NormalizedSearchItem[];
  upstreamError?: string;
}

const workerEtFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const WORKER_WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * Standalone DST-aware US Eastern Time session classifier for equity/ETF fallback ticks
 * (mirrors src/domain/sessions.ts without importing root aliases so worker/ stays standalone).
 */
export function classifyWorkerEquitySession(
  timestampMs: number,
): 'overnight' | 'pre' | 'regular' | 'post' | 'closed' {
  const parts = workerEtFormatter.formatToParts(new Date(timestampMs));
  let weekday = 'Mon';
  let hour = 0;
  let minute = 0;
  for (const p of parts) {
    if (p.type === 'weekday') weekday = p.value;
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
  }
  const day = WORKER_WEEKDAYS[weekday] ?? 1;
  const mins = hour * 60 + minute;
  if (day === 6) return 'closed';
  if (day === 0) return mins >= 20 * 60 ? 'overnight' : 'closed';
  if (mins < 4 * 60) return 'overnight';
  if (mins < 9 * 60 + 30) return 'pre';
  if (mins < 16 * 60) return 'regular';
  if (mins < 20 * 60) return 'post';
  return day === 5 ? 'closed' : 'overnight';
}

async function fetchQuoteFromChartFallback(
  symbol: string,
  fetchFn: typeof fetch,
  nowMs: number,
): Promise<{ quote: NormalizedWorkerQuote | null; error?: string; notFound?: boolean }> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m&includePrePost=true`;
  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      url,
      { headers: { 'User-Agent': YAHOO_UA } },
      YAHOO_DATA_TIMEOUT_MS,
    );
  } catch (err) {
    return { quote: null, error: err instanceof Error ? err.message : 'Upstream network error' };
  }
  if (res.status === 404) {
    return { quote: null, notFound: true, error: `Symbol ${symbol} not found on Yahoo Finance` };
  }
  if (!res.ok) {
    return { quote: null, error: `Yahoo Finance returned HTTP ${res.status}` };
  }
  const parsed = await parseJsonBody<{
    chart?: {
      error?: { description?: string; code?: string };
      result?: Array<{
        meta?: Record<string, unknown>;
        timestamp?: number[];
        indicators?: { quote?: Array<{ close?: (number | null)[] }> };
      }>;
    };
  }>(res, 'Yahoo Finance chart fallback');
  if (!parsed.ok) {
    return { quote: null, error: parsed.error };
  }
  const body = parsed.data;
  if (body.chart?.error) {
    const code = (body.chart.error.code ?? '').toLowerCase();
    return {
      quote: null,
      notFound: code === 'not found',
      error: body.chart.error.description ?? body.chart.error.code ?? 'Yahoo chart error',
    };
  }
  const first = body.chart?.result?.[0];
  const meta = first?.meta;
  if (!meta) return { quote: null, notFound: true, error: `No Yahoo quote data returned for ${symbol}` };

  const regularPrice = num(meta.regularMarketPrice);
  if (regularPrice === undefined || regularPrice <= 0) {
    return { quote: null, error: `Invalid regular price for ${symbol}` };
  }

  const assetClass = mapYahooAssetClass(
    typeof meta.instrumentType === 'string' ? meta.instrumentType : undefined,
    symbol,
  );
  const previousClose = num(meta.chartPreviousClose) ?? num(meta.previousClose) ?? regularPrice;

  // Check if the latest chart tick is newer than regularMarketTime (e.g., extended hours).
  const timestamps = first.timestamp ?? [];
  const closes = first.indicators?.quote?.[0]?.close ?? [];
  let latestPrice: number | undefined;
  let latestTime: number | undefined;
  for (let i = timestamps.length - 1; i >= 0; i--) {
    const c = closes[i];
    const t = timestamps[i];
    if (typeof c === 'number' && Number.isFinite(c) && c > 0 && typeof t === 'number') {
      latestPrice = c;
      latestTime = toMs(t);
      break;
    }
  }

  const regTime = toMs(meta.regularMarketTime) ?? nowMs;
  const isEquityLike = assetClass === 'equity' || assetClass === 'etf';
  const hasNewerTick =
    isEquityLike && latestPrice !== undefined && latestTime !== undefined && latestTime > regTime;
  const latestSession =
    hasNewerTick && latestTime !== undefined ? classifyWorkerEquitySession(latestTime) : null;

  let resolvedRegularPrice = regularPrice;
  let resolvedRegularTime = regTime;
  let preMarketPrice: number | undefined;
  let preMarketTime: number | undefined;
  let postMarketPrice: number | undefined;
  let postMarketTime: number | undefined;
  let overnightPrice: number | undefined;
  let overnightTime: number | undefined;

  if (hasNewerTick && latestPrice !== undefined && latestTime !== undefined) {
    if (latestSession === 'pre') {
      preMarketPrice = latestPrice;
      preMarketTime = latestTime;
    } else if (latestSession === 'overnight') {
      overnightPrice = latestPrice;
      overnightTime = latestTime;
    } else if (latestSession === 'post') {
      postMarketPrice = latestPrice;
      postMarketTime = latestTime;
    } else if (latestSession === 'regular') {
      resolvedRegularPrice = latestPrice;
      resolvedRegularTime = latestTime;
    } else {
      // Closed timestamp edge case (e.g., 20:00:01 Fri print): treat as after-hours print
      postMarketPrice = latestPrice;
      postMarketTime = latestTime;
    }
  }

  return {
    quote: {
      symbol: symbol.toUpperCase(),
      name:
        (typeof meta.longName === 'string' && meta.longName) ||
        (typeof meta.shortName === 'string' && meta.shortName) ||
        symbol.toUpperCase(),
      exchange: (typeof meta.exchangeName === 'string' && meta.exchangeName.toUpperCase()) || 'US',
      currency: typeof meta.currency === 'string' ? meta.currency.toUpperCase() : 'USD',
      assetClass,
      supports24h: assetClass !== 'index',
      regularPrice: resolvedRegularPrice,
      regularTime: resolvedRegularTime,
      previousClose,
      preMarketPrice,
      preMarketTime,
      postMarketPrice,
      postMarketTime,
      overnightPrice,
      overnightTime,
      open: num(meta.regularMarketOpen),
      dayHigh: num(meta.regularMarketDayHigh),
      dayLow: num(meta.regularMarketDayLow),
      volume: num(meta.regularMarketVolume),
      fiftyTwoWeekHigh: num(meta.fiftyTwoWeekHigh),
      fiftyTwoWeekLow: num(meta.fiftyTwoWeekLow),
    },
  };
}

export async function fetchYahooQuotes(
  symbols: readonly string[],
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<YahooQuotesOutcome> {
  const unique = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, 40);
  if (unique.length === 0) return { quotes: [] };

  let lastError: string | undefined;
  const auth = await getYahooAuth(fetchFn, nowMs);
  if (auth) {
    const url = `https://query2.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(unique.join(','))}&fields=${encodeURIComponent(QUOTE_FIELDS)}&crumb=${encodeURIComponent(auth.crumb)}`;
    try {
      const res = await fetchWithTimeout(
        fetchFn,
        url,
        {
          headers: {
            'User-Agent': YAHOO_UA,
            Cookie: auth.cookie,
          },
        },
        YAHOO_DATA_TIMEOUT_MS,
      );
      if (res.ok) {
        const parsed = await parseJsonBody<{
          quoteResponse?: { result?: Record<string, unknown>[] };
        }>(res, 'Yahoo v7 quote endpoint');
        if (parsed.ok) {
          const results = parsed.data.quoteResponse?.result ?? [];
          const normalized = results
            .map((item) => normalizeYahooQuoteRecord(item, nowMs))
            .filter((item): item is NormalizedWorkerQuote => item !== null);
          if (normalized.length > 0) return { quotes: normalized };
          lastError = 'Yahoo v7 quote endpoint returned no results';
        } else {
          lastError = parsed.error;
        }
      } else {
        lastError = `Yahoo v7 quote endpoint returned HTTP ${res.status}`;
        if (res.status === 401 || res.status === 403) {
          resetCrumbCache();
        }
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Yahoo v7 request failed';
    }
  }

  const settled = await Promise.all(unique.map((sym) => fetchQuoteFromChartFallback(sym, fetchFn, nowMs)));
  const quotes = settled.map((r) => r.quote).filter((item): item is NormalizedWorkerQuote => item !== null);
  const firstFallbackError = settled.find((r) => r.error)?.error;
  const allNotFound = settled.length > 0 && settled.every((r) => r.notFound === true);

  if (quotes.length === 0) {
    if (allNotFound) {
      return { quotes: [], notFound: true };
    }
    return {
      quotes: [],
      upstreamError: firstFallbackError ?? lastError ?? 'Yahoo Finance returned no quote data',
    };
  }
  return { quotes };
}

const YAHOO_RANGE_PARAMS: Record<WorkerChartRange, { range: string; interval: string; prePost: boolean }> = {
  '1D': { range: '1d', interval: '5m', prePost: true },
  '5D': { range: '5d', interval: '15m', prePost: true },
  '1M': { range: '1mo', interval: '1d', prePost: false },
  '6M': { range: '6mo', interval: '1d', prePost: false },
  YTD: { range: 'ytd', interval: '1d', prePost: false },
  '1Y': { range: '1y', interval: '1d', prePost: false },
  '5Y': { range: '5y', interval: '1wk', prePost: false },
  MAX: { range: 'max', interval: '1mo', prePost: false },
};

export async function fetchYahooChart(
  symbol: string,
  range: WorkerChartRange,
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<YahooChartOutcome> {
  const sym = symbol.trim().toUpperCase();
  const cfg = YAHOO_RANGE_PARAMS[range] ?? YAHOO_RANGE_PARAMS['1D'];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${cfg.range}&interval=${cfg.interval}&includePrePost=${cfg.prePost}`;

  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      url,
      { headers: { 'User-Agent': YAHOO_UA } },
      YAHOO_DATA_TIMEOUT_MS,
    );
  } catch (err) {
    return { chart: null, upstreamError: err instanceof Error ? err.message : 'Upstream network error' };
  }
  if (res.status === 404) {
    let detail: string | undefined;
    try {
      const errBody = (await res.json()) as { chart?: { error?: { description?: string } } };
      detail = errBody.chart?.error?.description;
    } catch {
      // ignore non-JSON 404 body
    }
    return {
      chart: null,
      notFound: true,
      upstreamError: detail ?? `Symbol ${sym} not found on Yahoo Finance`,
    };
  }
  if (!res.ok) {
    return { chart: null, upstreamError: `Yahoo Finance chart returned HTTP ${res.status}` };
  }

  const parsed = await parseJsonBody<{
    chart?: {
      error?: { description?: string; code?: string };
      result?: Array<{
        meta?: Record<string, unknown>;
        timestamp?: number[];
        indicators?: { quote?: Array<{ close?: (number | null)[]; volume?: (number | null)[] }> };
      }>;
    };
  }>(res, 'Yahoo Finance chart');
  if (!parsed.ok) {
    return { chart: null, upstreamError: parsed.error };
  }
  const body = parsed.data;
  if (body.chart?.error) {
    const code = (body.chart.error.code ?? '').toLowerCase();
    return {
      chart: null,
      notFound: code === 'not found',
      upstreamError: body.chart.error.description ?? body.chart.error.code ?? 'Yahoo chart error',
    };
  }
  const first = body.chart?.result?.[0];
  if (!first) return { chart: null, notFound: true, upstreamError: `No chart data returned for ${sym}` };

  const meta = first.meta ?? {};
  const assetClass = mapYahooAssetClass(
    typeof meta.instrumentType === 'string' ? meta.instrumentType : undefined,
    sym,
  );
  const timestamps = first.timestamp ?? [];
  const closes = first.indicators?.quote?.[0]?.close ?? [];
  const volumes = first.indicators?.quote?.[0]?.volume ?? [];

  const points: { timestamp: number; price: number; volume?: number }[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const t = toMs(timestamps[i]);
    const c = closes[i];
    if (t === undefined || typeof c !== 'number' || !Number.isFinite(c) || c <= 0) continue;
    const v = volumes[i];
    points.push({
      timestamp: t,
      price: c,
      volume: typeof v === 'number' && Number.isFinite(v) ? v : undefined,
    });
  }

  // On 1D equity/ETF charts, stitch the latest Blue Ocean overnight quote if it is newer than the last bar.
  if (range === '1D' && (assetClass === 'equity' || assetClass === 'etf')) {
    try {
      const outcome = await fetchYahooQuotes([sym], fetchFn, nowMs);
      const quote = outcome.quotes[0];
      const lastTs = points[points.length - 1]?.timestamp ?? 0;
      if (quote?.overnightPrice && quote.overnightTime && quote.overnightTime > lastTs) {
        points.push({ timestamp: quote.overnightTime, price: quote.overnightPrice });
      }
    } catch {
      // Optional enhancement; never fail chart if quote stitch fails
    }
  }

  if (points.length === 0) return { chart: null, upstreamError: `No price points returned for ${sym}` };

  return {
    chart: {
      symbol: sym,
      range,
      currency: typeof meta.currency === 'string' ? meta.currency.toUpperCase() : 'USD',
      previousClose: num(meta.chartPreviousClose) ?? num(meta.previousClose) ?? points[0]!.price,
      assetClass,
      points,
    },
  };
}

export async function fetchYahooSearch(
  query: string,
  fetchFn: typeof fetch = fetch,
): Promise<YahooSearchOutcome> {
  const q = query.trim();
  if (!q) return { results: [] };
  const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0`;
  let res: Response;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      url,
      { headers: { 'User-Agent': YAHOO_UA } },
      YAHOO_DATA_TIMEOUT_MS,
    );
  } catch (err) {
    return {
      results: [],
      upstreamError: err instanceof Error ? err.message : 'Upstream network error',
    };
  }
  if (!res.ok) {
    return {
      results: [],
      upstreamError: `Yahoo Finance search returned HTTP ${res.status}`,
    };
  }

  const parsed = await parseJsonBody<{
    quotes?: Array<Record<string, unknown>>;
  }>(res, 'Yahoo Finance search');
  if (!parsed.ok) {
    return { results: [], upstreamError: parsed.error };
  }
  const body = parsed.data;
  const items = body.quotes ?? [];
  const allowedTypes = new Set(['EQUITY', 'ETF', 'CRYPTOCURRENCY', 'INDEX', 'CURRENCY', 'FUTURE']);

  const out: NormalizedSearchItem[] = [];
  for (const item of items) {
    const sym = typeof item.symbol === 'string' ? item.symbol.trim().toUpperCase() : '';
    const qt = typeof item.quoteType === 'string' ? item.quoteType.toUpperCase() : '';
    if (!sym || (qt && !allowedTypes.has(qt))) continue;
    const assetClass = mapYahooAssetClass(qt, sym);
    out.push({
      symbol: sym,
      name:
        (typeof item.longname === 'string' && item.longname) ||
        (typeof item.shortname === 'string' && item.shortname) ||
        sym,
      exchange: (typeof item.exchange === 'string' && item.exchange.toUpperCase()) || 'US',
      assetClass,
      currency: 'USD',
      supports24h: assetClass !== 'index',
    });
  }
  return { results: out };
}
