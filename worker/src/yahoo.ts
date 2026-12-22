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
  regularTime?: number;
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
  regularCloseTime?: number;
  points: {
    timestamp: number;
    price: number;
    volume?: number;
    session?: 'overnight' | 'pre' | 'regular' | 'post' | 'continuous' | 'closed';
  }[];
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
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const YAHOO_JSON_HEADERS: Record<string, string> = {
  'User-Agent': YAHOO_UA,
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
};

const YAHOO_AUTH_HEADERS: Record<string, string> = {
  'User-Agent': YAHOO_UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

const YAHOO_HOSTS = ['query2.finance.yahoo.com', 'query1.finance.yahoo.com'] as const;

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
  'averageDailyVolume10Day',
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
  'netAssets',
  'trailingPE',
  'fiftyTwoWeekHigh',
  'fiftyTwoWeekLow',
  'trailingAnnualDividendYield',
  'dividendYield',
  'dividendRate',
  'trailingAnnualDividendRate',
  'lastDividendValue',
].join(',');

let crumbCache: { cookie: string; crumb: string; expiresAt: number } | null = null;
const cnbcChartFallbackCache = new Map<string, { chart: NormalizedWorkerChart; fetchedAt: number }>();
const CNBC_CHART_FALLBACK_TTL_MS = 15 * 60_000;

export function resetCrumbCache(): void {
  crumbCache = null;
  cnbcChartFallbackCache.clear();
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

export const WORKER_REQUEST_BUDGET_MS = 8_500;
export const V8_FALLBACK_RESERVE_MS = 3_500;
export const YAHOO_AUTH_TIMEOUT_MS = 2_000;
export const YAHOO_V7_HOST_TIMEOUT_MS = 2_200;
export const YAHOO_DATA_TIMEOUT_MS = 6_500;
export const CNBC_ENRICH_TIMEOUT_MS = 2_500;
export const CHART_STITCH_MIN_BUDGET_MS = 1_500;

class RequestBudget {
  private readonly deadlineMs: number;

  constructor(budgetMs: number) {
    this.deadlineMs = Date.now() + budgetMs;
  }

  remaining(): number {
    return Math.max(0, this.deadlineMs - Date.now());
  }

  cap(maxMs: number, reserveMs = 0): number {
    return Math.max(0, Math.min(maxMs, this.remaining() - reserveMs));
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

async function withTimeout<T>(timeoutMs: number, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (timeoutMs <= 0) {
    throw new Error('Upstream request budget exhausted');
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await raceWithAbort(task(controller.signal), controller.signal);
  } catch (err) {
    if (timedOut) {
      throw new Error(`Upstream request timed out after ${Math.max(1, Math.round(timeoutMs / 1000))}s`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function positiveNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

async function parseJsonBody<T>(
  res: Response,
  context: string,
  signal: AbortSignal,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    return { ok: true, data: (await raceWithAbort(res.json(), signal)) as T };
  } catch (err) {
    if (signal.aborted) {
      throw err;
    }
    return { ok: false, error: `${context} returned invalid JSON` };
  }
}

export function normalizeYahooQuoteRecord(
  raw: Record<string, unknown>,
  _nowMs = Date.now(),
): NormalizedWorkerQuote | null {
  const symbol = typeof raw.symbol === 'string' ? raw.symbol.trim().toUpperCase() : '';
  const regularPrice = num(raw.regularMarketPrice);
  if (!symbol || regularPrice === undefined || regularPrice <= 0) return null;

  const assetClass = mapYahooAssetClass(
    typeof raw.quoteType === 'string' ? raw.quoteType : undefined,
    symbol,
  );
  const rawDivYield = positiveNum(raw.dividendYield);
  const rawTrailingYield = positiveNum(raw.trailingAnnualDividendYield);
  // Yahoo v7 `dividendYield` is reported in percent (e.g., 0.03 = 0.03%), whereas
  // `trailingAnnualDividendYield` is reported as a decimal fraction (0.0029 -> 0.29%).
  const dividendYield =
    rawDivYield !== undefined
      ? rawDivYield
      : rawTrailingYield !== undefined
        ? rawTrailingYield * 100
        : undefined;

  // Yahoo v7 rarely returns `lastDividendValue`, but exposes indicated/trailing annual dividend rates.
  const lastDiv = positiveNum(raw.lastDividendValue);
  const annualDivRate = positiveNum(raw.dividendRate) ?? positiveNum(raw.trailingAnnualDividendRate);
  const quarterlyDividend =
    lastDiv ?? (annualDivRate !== undefined ? Number((annualDivRate / 4).toFixed(4)) : undefined);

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
    regularTime: toMs(raw.regularMarketTime),
    previousClose: positiveNum(raw.regularMarketPreviousClose) ?? regularPrice,
    preMarketPrice: positiveNum(raw.preMarketPrice),
    preMarketChange: num(raw.preMarketChange),
    preMarketChangePercent: num(raw.preMarketChangePercent),
    preMarketTime: toMs(raw.preMarketTime),
    postMarketPrice: positiveNum(raw.postMarketPrice),
    postMarketChange: num(raw.postMarketChange),
    postMarketChangePercent: num(raw.postMarketChangePercent),
    postMarketTime: toMs(raw.postMarketTime),
    overnightPrice: positiveNum(raw.overnightMarketPrice),
    overnightChange: num(raw.overnightMarketChange),
    overnightChangePercent: num(raw.overnightMarketChangePercent),
    overnightTime: toMs(raw.overnightMarketTime),
    marketState: typeof raw.marketState === 'string' ? raw.marketState : undefined,
    open: positiveNum(raw.regularMarketOpen),
    dayHigh: positiveNum(raw.regularMarketDayHigh),
    dayLow: positiveNum(raw.regularMarketDayLow),
    volume: positiveNum(raw.regularMarketVolume),
    avgVolume: positiveNum(raw.averageDailyVolume3Month) ?? positiveNum(raw.averageDailyVolume10Day),
    marketCap: positiveNum(raw.marketCap) ?? positiveNum(raw.netAssets),
    peRatio: positiveNum(raw.trailingPE),
    fiftyTwoWeekHigh: positiveNum(raw.fiftyTwoWeekHigh),
    fiftyTwoWeekLow: positiveNum(raw.fiftyTwoWeekLow),
    dividendYield,
    quarterlyDividend,
  };
}

function extractCookieHeader(headers: Headers): string {
  const rawList =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : headers.get('set-cookie')
        ? [headers.get('set-cookie')!]
        : [];
  const pairs: string[] = [];
  for (const raw of rawList) {
    const pair = raw.split(';')[0]?.trim();
    if (pair && pair.includes('=')) pairs.push(pair);
  }
  return pairs.join('; ');
}

async function getYahooAuth(
  fetchFn: typeof fetch,
  nowMs = Date.now(),
  budget?: RequestBudget,
  reserveMs = 0,
): Promise<{ cookie: string; crumb: string; cached: boolean } | null> {
  if (crumbCache && crumbCache.expiresAt > nowMs) {
    return { cookie: crumbCache.cookie, crumb: crumbCache.crumb, cached: true };
  }
  const cookieTimeout = budget ? budget.cap(YAHOO_AUTH_TIMEOUT_MS, reserveMs) : YAHOO_AUTH_TIMEOUT_MS;
  if (cookieTimeout < 150) return null;
  try {
    const cookie = await withTimeout(cookieTimeout, async (signal) => {
      const cookieRes = await fetchFn('https://fc.yahoo.com', {
        headers: YAHOO_AUTH_HEADERS,
        redirect: 'manual',
        signal,
      });
      return extractCookieHeader(cookieRes.headers);
    });
    if (!cookie) return null;

    for (let i = 0; i < YAHOO_HOSTS.length; i++) {
      const host = YAHOO_HOSTS[i]!;
      const hostsLeft = YAHOO_HOSTS.length - i;
      const avail = budget ? budget.cap(YAHOO_AUTH_TIMEOUT_MS, reserveMs) : YAHOO_AUTH_TIMEOUT_MS;
      const crumbTimeout = Math.floor(avail / hostsLeft);
      if (crumbTimeout < 150) break;
      try {
        const crumb = await withTimeout(crumbTimeout, async (signal) => {
          const crumbRes = await fetchFn(`https://${host}/v1/test/getcrumb`, {
            headers: {
              'User-Agent': YAHOO_UA,
              Accept: '*/*',
              'Accept-Language': 'en-US,en;q=0.9',
              Cookie: cookie,
            },
            signal,
          });
          if (!crumbRes.ok) return '';
          return (await raceWithAbort(crumbRes.text(), signal)).trim();
        });
        if (!crumb || crumb.startsWith('<')) continue;

        crumbCache = { cookie, crumb, expiresAt: nowMs + 30 * 60_000 };
        return { cookie, crumb, cached: false };
      } catch {
        // Try alternate Yahoo host
      }
    }
    return null;
  } catch {
    return null;
  }
}

export interface YahooQuotesOutcome {
  quotes: NormalizedWorkerQuote[];
  quoteSource?: 'v7' | 'v8' | 'cnbc';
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

function isWorkerEasternClosingMinute(timestampMs: number): boolean {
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
  return day >= 1 && day <= 5 && hour === 16 && minute === 0;
}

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

interface FundamentalStats {
  open?: number;
  marketCap?: number;
  peRatio?: number;
  avgVolume?: number;
  dividendYield?: number;
  quarterlyDividend?: number;
}

const US_CNBC_SYMBOL_RE = /^[A-Z0-9]{1,6}(?:-[A-Z])?$/;
const COMPACT_NUMBER_RE = /^\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*([KMBT])?$/i;
const COMPACT_MULTIPLIERS: Record<string, number> = {
  K: 1e3,
  M: 1e6,
  B: 1e9,
  T: 1e12,
};

function parsePositiveStringNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return positiveNum(v);
  if (typeof v !== 'string') return undefined;
  const cleaned = v.replace(/[$,%\s,]/g, '').trim();
  if (!cleaned) return undefined;
  const parsed = Number(cleaned);
  return positiveNum(parsed);
}

function parseSignedStringNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return num(v);
  if (typeof v !== 'string') return undefined;
  const cleaned = v.replace(/[$,%\s,+]/g, '').trim();
  if (!cleaned) return undefined;
  const parsed = Number(cleaned);
  return num(parsed);
}

function parseCnbcTimestampMs(lastTime: unknown, lastTimeMsec?: unknown): number | undefined {
  if (typeof lastTimeMsec === 'number' && Number.isFinite(lastTimeMsec) && lastTimeMsec > 1e12) {
    return lastTimeMsec;
  }
  if (typeof lastTimeMsec === 'string' && lastTimeMsec.trim()) {
    const parsedMsec = Number(lastTimeMsec.trim());
    if (Number.isFinite(parsedMsec) && parsedMsec > 1e12) return parsedMsec;
  }
  if (typeof lastTime !== 'string' || !lastTime.trim()) return undefined;
  const normalized = lastTime.trim().replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

interface CnbcDirectSymbolSpec {
  symbol: string;
  cnbcSymbol: string;
  defaultName: string;
  exchange: string;
  assetClass: WorkerAssetClass;
  currency: string;
  supports24h: boolean;
  searchKeywords: readonly string[];
}

/**
 * Benchmarks sourced directly from CNBC's public quote & Harmony chart services because Yahoo
 * Finance lacks a native continuous contract for them (e.g., native ICE Futures Europe front-month
 * Brent Crude `@LCO.1`, kept distinct from Yahoo's NYMEX cash-settled `BZ=F`).
 */
const CNBC_DIRECT_SYMBOLS: Record<string, CnbcDirectSymbolSpec> = {
  'BRN=F': {
    symbol: 'BRN=F',
    cnbcSymbol: '@LCO.1',
    defaultName: 'ICE Brent Crude Oil Futures',
    exchange: 'ICE',
    assetClass: 'commodity',
    currency: 'USD',
    supports24h: true,
    searchKeywords: ['BRN=F', 'BRN', 'BRENT', 'ICE BRENT', 'CO1', 'LCO', 'UKOIL', 'OILPRICE', 'OIL'],
  },
};

function matchCnbcDirectSearch(query: string): NormalizedSearchItem[] {
  const q = query.trim().toUpperCase();
  if (!q) return [];
  const out: NormalizedSearchItem[] = [];
  for (const spec of Object.values(CNBC_DIRECT_SYMBOLS)) {
    const matched =
      spec.symbol.includes(q) ||
      spec.defaultName.toUpperCase().includes(q) ||
      spec.searchKeywords.some((kw) => kw === q || kw.startsWith(q) || (q.length >= 3 && kw.includes(q)));
    if (matched) {
      out.push({
        symbol: spec.symbol,
        name: spec.defaultName,
        exchange: spec.exchange,
        assetClass: spec.assetClass,
        currency: spec.currency,
        supports24h: spec.supports24h,
      });
    }
  }
  return out;
}

function normalizeCnbcDirectQuoteRecord(
  item: Record<string, unknown>,
  spec: CnbcDirectSymbolSpec,
): NormalizedWorkerQuote | null {
  if (item.code !== 0 && item.code !== '0') return null;
  const regularPrice = parsePositiveStringNumber(item.last);
  if (regularPrice === undefined) return null;

  const previousClose =
    parsePositiveStringNumber(item.previous_day_closing) ??
    parsePositiveStringNumber(item.settlePrice) ??
    regularPrice;

  return {
    symbol: spec.symbol,
    name: (typeof item.name === 'string' && item.name.trim()) || spec.defaultName,
    exchange: spec.exchange,
    currency:
      typeof item.currencyCode === 'string' && item.currencyCode.trim()
        ? item.currencyCode.trim().toUpperCase()
        : spec.currency,
    assetClass: spec.assetClass,
    supports24h: spec.supports24h,
    regularPrice,
    regularChange: parseSignedStringNumber(item.change),
    regularChangePercent: parseSignedStringNumber(item.change_pct),
    regularTime: parseCnbcTimestampMs(item.last_time, item.last_time_msec),
    previousClose,
    open: parsePositiveStringNumber(item.open),
    dayHigh: parsePositiveStringNumber(item.high),
    dayLow: parsePositiveStringNumber(item.low),
    volume: parseCompactStat(item.volume),
    fiftyTwoWeekHigh: parsePositiveStringNumber(item.yrhiprice),
    fiftyTwoWeekLow: parsePositiveStringNumber(item.yrloprice),
  };
}

async function fetchCnbcDirectQuotes(
  specs: readonly CnbcDirectSymbolSpec[],
  fetchFn: typeof fetch,
  timeoutMs = YAHOO_DATA_TIMEOUT_MS,
): Promise<{ quotes: NormalizedWorkerQuote[]; error?: string }> {
  if (specs.length === 0) return { quotes: [] };
  const cnbcToSpec = new Map<string, CnbcDirectSymbolSpec>();
  const cnbcSymbols: string[] = [];
  for (const spec of specs) {
    const key = spec.cnbcSymbol.toUpperCase();
    if (!cnbcToSpec.has(key)) {
      cnbcToSpec.set(key, spec);
      cnbcSymbols.push(spec.cnbcSymbol);
    }
  }
  const url = `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${encodeURIComponent(cnbcSymbols.join('|'))}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&events=1`;
  try {
    return await withTimeout(timeoutMs, async (signal) => {
      const res = await fetchFn(url, { headers: YAHOO_JSON_HEADERS, signal });
      if (!res.ok) {
        return { quotes: [], error: `CNBC quote endpoint returned HTTP ${res.status}` };
      }
      const parsed = await parseJsonBody<{
        FormattedQuoteResult?: {
          FormattedQuote?: Record<string, unknown> | Record<string, unknown>[];
        };
      }>(res, 'CNBC quote endpoint', signal);
      if (!parsed.ok) {
        return { quotes: [], error: parsed.error };
      }
      const rawItems = parsed.data.FormattedQuoteResult?.FormattedQuote;
      const items = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];
      const quotes: NormalizedWorkerQuote[] = [];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const cnbcSym = typeof item.symbol === 'string' ? item.symbol.trim().toUpperCase() : '';
        const spec = cnbcToSpec.get(cnbcSym);
        if (!spec) continue;
        const normalized = normalizeCnbcDirectQuoteRecord(item, spec);
        if (normalized) quotes.push(normalized);
      }
      if (quotes.length === 0) {
        return { quotes: [], error: 'CNBC quote endpoint returned no quote data' };
      }
      return { quotes };
    });
  } catch (err) {
    return { quotes: [], error: err instanceof Error ? err.message : 'CNBC quote request failed' };
  }
}

type CnbcChartBucket = '1D' | '1M' | '6M' | 'YTD' | '5Y' | 'ALL';

const CNBC_CHART_BUCKETS: Record<WorkerChartRange, readonly CnbcChartBucket[]> = {
  '1D': ['1D'],
  '5D': ['1M', 'YTD', '6M'],
  '1M': ['1M', 'YTD', '6M'],
  '6M': ['1M', '6M', 'YTD'],
  YTD: ['1M', 'YTD', '6M'],
  '1Y': ['1M', '6M', 'YTD'],
  '5Y': ['5Y'],
  MAX: ['ALL'],
};

function buildCnbcChartCandidateUrls(cnbcSymbol: string, range: WorkerChartRange): string[] {
  const buckets = CNBC_CHART_BUCKETS[range] ?? ['1D'];
  const encoded = encodeURIComponent(cnbcSymbol);
  // CNBC's Harmony CDN caches separately by raw query string (e.g., `?symbol=@LCO.1` vs `%40LCO.1`)
  // and occasionally caches a transient backend 503 under one key while the alternate key is healthy.
  const rawAt = encoded.replace(/%40/g, '@');
  const variants = rawAt !== encoded ? [rawAt, encoded] : [encoded];
  const urls: string[] = [];
  for (const bucket of buckets) {
    for (const symParam of variants) {
      urls.push(`https://ts-api.cnbc.com/harmony/app/charts/${bucket}.json?symbol=${symParam}`);
    }
  }
  return urls;
}

function downsamplePoints(
  points: { timestamp: number; price: number; volume?: number }[],
  minStepMs: number,
): { timestamp: number; price: number; volume?: number }[] {
  if (points.length <= 2) return points;
  const out = [points[0]!];
  let lastTs = points[0]!.timestamp;
  for (let i = 1; i < points.length - 1; i++) {
    const pt = points[i]!;
    if (pt.timestamp - lastTs >= minStepMs) {
      out.push(pt);
      lastTs = pt.timestamp;
    }
  }
  const finalPt = points[points.length - 1]!;
  if (out[out.length - 1]!.timestamp !== finalPt.timestamp) {
    out.push(finalPt);
  }
  return out;
}

async function fetchCnbcDirectChart(
  spec: CnbcDirectSymbolSpec,
  range: WorkerChartRange,
  fetchFn: typeof fetch,
  nowMs: number,
  budget: RequestBudget,
): Promise<YahooChartOutcome> {
  const candidateUrls = buildCnbcChartCandidateUrls(spec.cnbcSymbol, range);

  type CnbcChartBody = {
    status?: unknown;
    statusMessage?: unknown;
    barData?: {
      priceBars?: Array<{
        close?: unknown;
        tradeTimeinMills?: unknown;
        volume?: unknown;
      }>;
    };
  };

  const quoteTimeout = range === '1D' ? budget.cap(CNBC_ENRICH_TIMEOUT_MS) : 0;
  const quotePromise =
    quoteTimeout >= 200
      ? fetchCnbcDirectQuotes([spec], fetchFn, quoteTimeout).catch(() => ({ quotes: [] }))
      : Promise.resolve({ quotes: [] as NormalizedWorkerQuote[] });

  const barsPromise = (async (): Promise<
    { ok: true; bars: { timestamp: number; price: number; volume?: number }[] } | { ok: false; error: string }
  > => {
    let lastError = `No CNBC chart bars returned for ${spec.symbol}`;
    for (let i = 0; i < candidateUrls.length; i++) {
      const url = candidateUrls[i]!;
      const remainingCandidates = candidateUrls.length - i;
      const avail = budget.cap(YAHOO_DATA_TIMEOUT_MS);
      if (avail < 200) break;
      const attemptTimeout = Math.max(
        600,
        Math.min(3_000, Math.floor(avail / Math.min(remainingCandidates, 2))),
      );
      try {
        const res = await withTimeout(attemptTimeout, async (signal) => {
          const httpRes = await fetchFn(url, { headers: YAHOO_JSON_HEADERS, signal });
          if (!httpRes.ok) {
            return { ok: false as const, error: `CNBC chart returned HTTP ${httpRes.status}` };
          }
          const parsed = await parseJsonBody<CnbcChartBody>(httpRes, 'CNBC chart', signal);
          if (!parsed.ok) {
            return { ok: false as const, error: parsed.error };
          }
          const rawBars = parsed.data.barData?.priceBars ?? [];
          const deduped = new Map<number, { timestamp: number; price: number; volume?: number }>();
          for (const bar of rawBars) {
            const ts = positiveNum(bar.tradeTimeinMills);
            const price = parsePositiveStringNumber(bar.close);
            if (ts === undefined || price === undefined) continue;
            const volume = parseCompactStat(bar.volume);
            deduped.set(ts, { timestamp: ts, price, ...(volume !== undefined ? { volume } : {}) });
          }
          const sorted = [...deduped.values()].sort((a, b) => a.timestamp - b.timestamp);
          if (sorted.length > 0) {
            return { ok: true as const, bars: sorted };
          }
          const statusMsg =
            typeof parsed.data.statusMessage === 'string' && parsed.data.statusMessage.trim()
              ? parsed.data.statusMessage.trim().slice(0, 120)
              : `No CNBC chart bars returned for ${spec.symbol}`;
          return { ok: false as const, error: statusMsg };
        });
        if (res.ok) return res;
        lastError = res.error;
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'CNBC chart network error';
      }
    }
    return { ok: false, error: lastError };
  })();

  const [fetched, quoteRes] = await Promise.all([barsPromise, quotePromise]);
  const liveQuote = quoteRes.quotes[0];
  const cacheKey = `${spec.symbol}:${range}`;

  if (!fetched.ok) {
    const cached = cnbcChartFallbackCache.get(cacheKey);
    if (cached && nowMs - cached.fetchedAt <= CNBC_CHART_FALLBACK_TTL_MS) {
      let cachedPoints = cached.chart.points;
      if (
        range === '1D' &&
        liveQuote?.regularTime &&
        cachedPoints.length > 0 &&
        liveQuote.regularTime > cachedPoints[cachedPoints.length - 1]!.timestamp
      ) {
        cachedPoints = [...cachedPoints, { timestamp: liveQuote.regularTime, price: liveQuote.regularPrice }];
      }
      return {
        chart: {
          ...cached.chart,
          previousClose:
            range === '1D'
              ? (liveQuote?.previousClose ?? cached.chart.previousClose)
              : cached.chart.previousClose,
          points: cachedPoints,
        },
      };
    }
    return { chart: null, upstreamError: fetched.error };
  }

  const sorted = fetched.bars;
  const latestTs = sorted[sorted.length - 1]!.timestamp;
  let points = sorted;

  if (range === '1D') {
    const cutoff = latestTs - 24 * 3600_000;
    const recent = sorted.filter((pt) => pt.timestamp >= cutoff);
    points = downsamplePoints(recent.length >= 2 ? recent : sorted, 5 * 60_000);
  } else if (range === '5D') {
    const cutoff = latestTs - 7 * 86_400_000;
    const recent = sorted.filter((pt) => pt.timestamp >= cutoff);
    points = recent.length >= 5 ? recent : sorted.slice(-Math.min(5, sorted.length));
  } else if (range === '1M') {
    const cutoff = latestTs - 31 * 86_400_000;
    const recent = sorted.filter((pt) => pt.timestamp >= cutoff);
    points = recent.length >= 2 ? recent : sorted;
  } else if (range === '6M') {
    const cutoff = latestTs - 183 * 86_400_000;
    const recent = sorted.filter((pt) => pt.timestamp >= cutoff);
    points = recent.length >= 2 ? recent : sorted;
  } else if (range === 'YTD') {
    const startOfYear = Date.UTC(new Date(latestTs).getUTCFullYear(), 0, 1);
    const ytd = sorted.filter((pt) => pt.timestamp >= startOfYear);
    points = ytd.length >= 2 ? ytd : sorted;
  } else if (range === '5Y') {
    const cutoff = latestTs - 5 * 365 * 86_400_000;
    const recent = sorted.filter((pt) => pt.timestamp >= cutoff);
    points = recent.length >= 2 ? recent : sorted;
  }

  if (
    range === '1D' &&
    liveQuote?.regularTime &&
    liveQuote.regularTime > points[points.length - 1]!.timestamp
  ) {
    points = [...points, { timestamp: liveQuote.regularTime, price: liveQuote.regularPrice }];
  }

  const previousClose = range === '1D' ? (liveQuote?.previousClose ?? points[0]!.price) : points[0]!.price;
  const chart: NormalizedWorkerChart = {
    symbol: spec.symbol,
    range,
    currency: liveQuote?.currency ?? spec.currency,
    previousClose,
    assetClass: spec.assetClass,
    points,
  };
  cnbcChartFallbackCache.set(cacheKey, { chart, fetchedAt: nowMs });

  return { chart };
}

function parseCompactStat(v: unknown): number | undefined {
  if (typeof v === 'number') return positiveNum(v);
  if (typeof v !== 'string') return undefined;
  const match = COMPACT_NUMBER_RE.exec(v.trim());
  if (!match) return undefined;
  const base = Number((match[1] ?? '').replace(/,/g, ''));
  if (!Number.isFinite(base) || base <= 0) return undefined;
  const unit = (match[2] ?? '').toUpperCase();
  const mult = unit ? (COMPACT_MULTIPLIERS[unit] ?? 1) : 1;
  return base * mult;
}

/**
 * Best-effort batched fundamental stats fallback (Open, Market Cap, P/E, Avg Vol, Dividend Yield,
 * Quarterly Dividend) via CNBC's public quote service when Yahoo v7 auth is unavailable.
 */
async function fetchCnbcFundamentals(
  symbols: readonly string[],
  fetchFn: typeof fetch,
  timeoutMs = CNBC_ENRICH_TIMEOUT_MS,
): Promise<Record<string, FundamentalStats>> {
  if (timeoutMs < 200) return {};
  const cnbcToYahoo = new Map<string, string>();
  const cnbcSymbols: string[] = [];
  for (const sym of symbols) {
    if (!US_CNBC_SYMBOL_RE.test(sym)) continue;
    const mapped = sym.replace(/-/g, '.');
    if (!cnbcToYahoo.has(mapped)) {
      cnbcToYahoo.set(mapped, sym);
      cnbcSymbols.push(mapped);
    }
  }
  if (cnbcSymbols.length === 0) return {};

  const url = `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${encodeURIComponent(cnbcSymbols.join('|'))}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&events=1`;
  try {
    return await withTimeout(timeoutMs, async (signal) => {
      const res = await fetchFn(url, { headers: YAHOO_JSON_HEADERS, signal });
      if (!res.ok) return {};
      const parsed = await parseJsonBody<{
        FormattedQuoteResult?: {
          FormattedQuote?: Record<string, unknown> | Record<string, unknown>[];
        };
      }>(res, 'CNBC quote fundamentals', signal);
      if (!parsed.ok) return {};
      const rawItems = parsed.data.FormattedQuoteResult?.FormattedQuote;
      const items = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];

      const out: Record<string, FundamentalStats> = {};
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        if (item.code !== 0 && item.code !== '0') continue;
        const cnbcSym = typeof item.symbol === 'string' ? item.symbol.trim().toUpperCase() : '';
        const yahooSym = cnbcToYahoo.get(cnbcSym);
        if (!yahooSym) continue;

        const eventData =
          item.EventData && typeof item.EventData === 'object'
            ? (item.EventData as Record<string, unknown>)
            : undefined;
        const annualDiv = parsePositiveStringNumber(item.dividend);
        const divAmount = parsePositiveStringNumber(eventData?.div_amount);
        const quarterlyDividend =
          divAmount ?? (annualDiv !== undefined ? Number((annualDiv / 4).toFixed(4)) : undefined);

        out[yahooSym] = {
          open: parsePositiveStringNumber(item.open),
          marketCap: parseCompactStat(item.mktcapView),
          peRatio: parsePositiveStringNumber(item.pe),
          avgVolume: parseCompactStat(item.tendayavgvol),
          dividendYield: parsePositiveStringNumber(item.dividendyield),
          quarterlyDividend,
        };
      }
      return out;
    });
  } catch {
    return {};
  }
}

async function fetchQuoteFromChartFallback(
  symbol: string,
  fetchFn: typeof fetch,
  _nowMs: number,
  timeoutMs = YAHOO_DATA_TIMEOUT_MS,
): Promise<{ quote: NormalizedWorkerQuote | null; error?: string; notFound?: boolean }> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m&includePrePost=true`;
  let outcome:
    | {
        ok: true;
        body: {
          chart?: {
            error?: { description?: string; code?: string };
            result?: Array<{
              meta?: Record<string, unknown>;
              timestamp?: number[];
              indicators?: { quote?: Array<{ open?: (number | null)[]; close?: (number | null)[] }> };
            }>;
          };
        };
      }
    | { ok: false; error: string; notFound?: boolean };

  try {
    outcome = await withTimeout(timeoutMs, async (signal) => {
      const res = await fetchFn(url, { headers: YAHOO_JSON_HEADERS, signal });
      if (res.status === 404) {
        return { ok: false as const, notFound: true, error: `Symbol ${symbol} not found on Yahoo Finance` };
      }
      if (!res.ok) {
        return { ok: false as const, error: `Yahoo Finance returned HTTP ${res.status}` };
      }
      const parsed = await parseJsonBody<{
        chart?: {
          error?: { description?: string; code?: string };
          result?: Array<{
            meta?: Record<string, unknown>;
            timestamp?: number[];
            indicators?: { quote?: Array<{ open?: (number | null)[]; close?: (number | null)[] }> };
          }>;
        };
      }>(res, 'Yahoo Finance chart fallback', signal);
      if (!parsed.ok) {
        return { ok: false as const, error: parsed.error };
      }
      return { ok: true as const, body: parsed.data };
    });
  } catch (err) {
    return { quote: null, error: err instanceof Error ? err.message : 'Upstream network error' };
  }
  if (!outcome.ok) {
    return { quote: null, error: outcome.error, notFound: outcome.notFound };
  }
  const body = outcome.body;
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
  const previousClose =
    positiveNum(meta.chartPreviousClose) ?? positiveNum(meta.previousClose) ?? regularPrice;

  // Check if the latest chart tick is newer than regularMarketTime (e.g., extended hours).
  const timestamps = first.timestamp ?? [];
  const opens = first.indicators?.quote?.[0]?.open ?? [];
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

  // Yahoo v8 chart meta omits `regularMarketOpen`; derive regular Open from the first regular bar.
  // When `currentTradingPeriod` bounds are missing, fall back to the DST-aware Eastern Time classifier
  // so pre-market bars are never misreported as the regular open.
  const isEquityLike = assetClass === 'equity' || assetClass === 'etf';
  const currentPeriod =
    meta.currentTradingPeriod && typeof meta.currentTradingPeriod === 'object'
      ? (meta.currentTradingPeriod as { regular?: { start?: unknown; end?: unknown } })
      : undefined;
  const regularStartSec = num(currentPeriod?.regular?.start);
  const regularEndSec = num(currentPeriod?.regular?.end);

  const isRegularBarSec = (epochSec: number): boolean => {
    if (!isEquityLike) return true;
    if (regularStartSec !== undefined) {
      if (epochSec < regularStartSec) return false;
      if (regularEndSec !== undefined && epochSec >= regularEndSec) return false;
      return true;
    }
    const barMs = toMs(epochSec);
    return barMs !== undefined && classifyWorkerEquitySession(barMs) === 'regular';
  };

  let derivedOpen = positiveNum(meta.regularMarketOpen);
  let latestRegularBarTime: number | undefined;
  for (let i = 0; i < timestamps.length; i++) {
    const t = timestamps[i];
    if (typeof t !== 'number' || !isRegularBarSec(t)) continue;
    const o = opens[i];
    if (derivedOpen === undefined && typeof o === 'number' && Number.isFinite(o) && o > 0) {
      derivedOpen = o;
    }
    const c = closes[i];
    if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
      latestRegularBarTime = toMs(t);
    }
  }

  const regTime = toMs(meta.regularMarketTime);
  const effectiveRegTime = regTime ?? latestRegularBarTime;
  const latestSession =
    isEquityLike && latestTime !== undefined ? classifyWorkerEquitySession(latestTime) : null;
  const hasNewerTick =
    isEquityLike &&
    latestPrice !== undefined &&
    latestTime !== undefined &&
    (effectiveRegTime !== undefined
      ? latestTime > effectiveRegTime
      : latestSession === 'pre' || latestSession === 'post' || latestSession === 'overnight');

  let resolvedRegularPrice = regularPrice;
  let resolvedRegularTime = effectiveRegTime;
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
      open: derivedOpen,
      dayHigh: positiveNum(meta.regularMarketDayHigh),
      dayLow: positiveNum(meta.regularMarketDayLow),
      volume: positiveNum(meta.regularMarketVolume),
      fiftyTwoWeekHigh: positiveNum(meta.fiftyTwoWeekHigh),
      fiftyTwoWeekLow: positiveNum(meta.fiftyTwoWeekLow),
    },
  };
}

async function fetchYahooV7Batch(
  unique: readonly string[],
  auth: { cookie: string; crumb: string },
  fetchFn: typeof fetch,
  nowMs: number,
  budget: RequestBudget,
  v8ReserveMs: number,
): Promise<{ quotes?: NormalizedWorkerQuote[]; error?: string; authRejected?: boolean }> {
  let lastError: string | undefined;
  for (let i = 0; i < YAHOO_HOSTS.length; i++) {
    const host = YAHOO_HOSTS[i]!;
    const hostsLeft = YAHOO_HOSTS.length - i;
    const availForV7 = budget.remaining() - v8ReserveMs;
    if (availForV7 < 150) break;
    const hostTimeout = Math.min(YAHOO_V7_HOST_TIMEOUT_MS, Math.floor(availForV7 / hostsLeft));
    const url = `https://${host}/v7/finance/quote?symbols=${encodeURIComponent(unique.join(','))}&fields=${encodeURIComponent(QUOTE_FIELDS)}&crumb=${encodeURIComponent(auth.crumb)}`;
    try {
      const outcome = await withTimeout(hostTimeout, async (signal) => {
        const res = await fetchFn(url, {
          headers: {
            ...YAHOO_JSON_HEADERS,
            Cookie: auth.cookie,
          },
          signal,
        });
        if (res.ok) {
          const parsed = await parseJsonBody<{
            quoteResponse?: { result?: Record<string, unknown>[] };
          }>(res, 'Yahoo v7 quote endpoint', signal);
          if (parsed.ok) {
            const results = parsed.data.quoteResponse?.result ?? [];
            const normalized = results
              .map((item) => normalizeYahooQuoteRecord(item, nowMs))
              .filter((item): item is NormalizedWorkerQuote => item !== null);
            if (normalized.length > 0) return { kind: 'ok' as const, quotes: normalized };
            return { kind: 'empty' as const, error: 'Yahoo v7 quote endpoint returned no results' };
          }
          return { kind: 'retry' as const, error: parsed.error };
        }
        if (res.status === 401 || res.status === 403) {
          return { kind: 'auth' as const, error: `Yahoo v7 quote endpoint returned HTTP ${res.status}` };
        }
        return { kind: 'retry' as const, error: `Yahoo v7 quote endpoint returned HTTP ${res.status}` };
      });
      if (outcome.kind === 'ok') return { quotes: outcome.quotes };
      if (outcome.kind === 'empty') return { error: outcome.error };
      if (outcome.kind === 'auth') {
        resetCrumbCache();
        return { error: outcome.error, authRejected: true };
      }
      lastError = outcome.error;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Yahoo v7 request failed';
    }
  }
  return { error: lastError };
}

export async function fetchYahooQuotes(
  symbols: readonly string[],
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
  options: { enrichFundamentals?: boolean; budgetMs?: number } = {},
): Promise<YahooQuotesOutcome> {
  const { enrichFundamentals = true, budgetMs = WORKER_REQUEST_BUDGET_MS } = options;
  const unique = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, 40);
  if (unique.length === 0) return { quotes: [] };

  const budget = new RequestBudget(budgetMs);
  const cnbcDirectSpecs: CnbcDirectSymbolSpec[] = [];
  const yahooSymbols: string[] = [];
  for (const sym of unique) {
    const direct = CNBC_DIRECT_SYMBOLS[sym];
    if (direct) cnbcDirectSpecs.push(direct);
    else yahooSymbols.push(sym);
  }

  if (yahooSymbols.length === 0) {
    const cnbcRes = await fetchCnbcDirectQuotes(cnbcDirectSpecs, fetchFn, budget.cap(YAHOO_DATA_TIMEOUT_MS));
    if (cnbcRes.quotes.length === 0) {
      return {
        quotes: [],
        upstreamError: cnbcRes.error ?? 'CNBC returned no quote data',
      };
    }
    return { quotes: cnbcRes.quotes, quoteSource: 'cnbc' };
  }

  const cnbcDirectPromise: Promise<{ quotes: NormalizedWorkerQuote[]; error?: string }> =
    cnbcDirectSpecs.length > 0
      ? fetchCnbcDirectQuotes(cnbcDirectSpecs, fetchFn, budget.cap(YAHOO_DATA_TIMEOUT_MS))
      : Promise.resolve({ quotes: [] });

  const yahooPromise = (async (): Promise<YahooQuotesOutcome> => {
    const v8ReserveMs = Math.min(V8_FALLBACK_RESERVE_MS, Math.floor(budgetMs * 0.45));

    let lastError: string | undefined;
    let auth = await getYahooAuth(fetchFn, nowMs, budget, v8ReserveMs);
    if (auth) {
      let v7 = await fetchYahooV7Batch(yahooSymbols, auth, fetchFn, nowMs, budget, v8ReserveMs);
      if (v7.authRejected && auth.cached && budget.remaining() - v8ReserveMs >= 400) {
        auth = await getYahooAuth(fetchFn, nowMs, budget, v8ReserveMs);
        if (auth) {
          v7 = await fetchYahooV7Batch(yahooSymbols, auth, fetchFn, nowMs, budget, v8ReserveMs);
        }
      }
      if (v7.quotes && v7.quotes.length > 0) {
        return { quotes: v7.quotes, quoteSource: 'v7' };
      }
      lastError = v7.error;
    }

    const v8Timeout = budget.cap(YAHOO_DATA_TIMEOUT_MS);
    const cnbcTimeout =
      enrichFundamentals && budget.remaining() >= 1_200 ? budget.cap(CNBC_ENRICH_TIMEOUT_MS, 300) : 0;

    const [settled, cnbcExtras] = await Promise.all([
      Promise.all(yahooSymbols.map((sym) => fetchQuoteFromChartFallback(sym, fetchFn, nowMs, v8Timeout))),
      cnbcTimeout >= 200
        ? fetchCnbcFundamentals(yahooSymbols, fetchFn, cnbcTimeout)
        : Promise.resolve({} as Record<string, FundamentalStats>),
    ]);

    const quotes = settled
      .map((r) => r.quote)
      .filter((item): item is NormalizedWorkerQuote => item !== null)
      .map((quote) => {
        if (quote.assetClass !== 'equity' && quote.assetClass !== 'etf') return quote;
        const extra = cnbcExtras[quote.symbol];
        if (!extra) return quote;
        return {
          ...quote,
          open: quote.open ?? extra.open,
          marketCap: quote.marketCap ?? extra.marketCap,
          peRatio: quote.peRatio ?? extra.peRatio,
          avgVolume: quote.avgVolume ?? extra.avgVolume,
          dividendYield: quote.dividendYield ?? extra.dividendYield,
          quarterlyDividend: quote.quarterlyDividend ?? extra.quarterlyDividend,
        };
      });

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
    return { quotes, quoteSource: 'v8' };
  })();

  const [yahooRes, cnbcRes] = await Promise.all([yahooPromise, cnbcDirectPromise]);
  const combined = [...yahooRes.quotes, ...cnbcRes.quotes];
  if (combined.length === 0) {
    if (yahooRes.notFound && cnbcDirectSpecs.length === 0) {
      return { quotes: [], notFound: true };
    }
    return {
      quotes: [],
      upstreamError: yahooRes.upstreamError ?? cnbcRes.error ?? 'Upstream quote providers returned no data',
    };
  }
  return { quotes: combined, quoteSource: yahooRes.quoteSource ?? 'cnbc' };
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
  options: { budgetMs?: number } = {},
): Promise<YahooChartOutcome> {
  const sym = symbol.trim().toUpperCase();
  const budget = new RequestBudget(options.budgetMs ?? WORKER_REQUEST_BUDGET_MS);
  const directSpec = CNBC_DIRECT_SYMBOLS[sym];
  if (directSpec) {
    return fetchCnbcDirectChart(directSpec, range, fetchFn, nowMs, budget);
  }

  const cfg = YAHOO_RANGE_PARAMS[range] ?? YAHOO_RANGE_PARAMS['1D'];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${cfg.range}&interval=${cfg.interval}&includePrePost=${cfg.prePost}`;

  type ChartBody = {
    chart?: {
      error?: { description?: string; code?: string };
      result?: Array<{
        meta?: Record<string, unknown>;
        timestamp?: number[];
        indicators?: { quote?: Array<{ close?: (number | null)[]; volume?: (number | null)[] }> };
      }>;
    };
  };

  let fetched: { ok: true; body: ChartBody } | { ok: false; error: string; notFound?: boolean };

  try {
    fetched = await withTimeout(budget.cap(YAHOO_DATA_TIMEOUT_MS), async (signal) => {
      const res = await fetchFn(url, { headers: YAHOO_JSON_HEADERS, signal });
      if (res.status === 404) {
        let detail: string | undefined;
        try {
          const errBody = (await raceWithAbort(res.json(), signal)) as {
            chart?: { error?: { description?: string } };
          };
          detail = errBody.chart?.error?.description;
        } catch (err) {
          if (signal.aborted) throw err;
        }
        return {
          ok: false as const,
          notFound: true,
          error: detail ?? `Symbol ${sym} not found on Yahoo Finance`,
        };
      }
      if (!res.ok) {
        return { ok: false as const, error: `Yahoo Finance chart returned HTTP ${res.status}` };
      }
      const parsed = await parseJsonBody<ChartBody>(res, 'Yahoo Finance chart', signal);
      if (!parsed.ok) {
        return { ok: false as const, error: parsed.error };
      }
      return { ok: true as const, body: parsed.data };
    });
  } catch (err) {
    return { chart: null, upstreamError: err instanceof Error ? err.message : 'Upstream network error' };
  }
  if (!fetched.ok) {
    return { chart: null, notFound: fetched.notFound, upstreamError: fetched.error };
  }
  const body = fetched.body;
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
  const isEquityLike = assetClass === 'equity' || assetClass === 'etf';
  const currentPeriod =
    meta.currentTradingPeriod && typeof meta.currentTradingPeriod === 'object'
      ? (meta.currentTradingPeriod as { regular?: { end?: unknown } })
      : undefined;
  const regPeriodEndMs = toMs(currentPeriod?.regular?.end);
  const regMarketTimeMs = toMs(meta.regularMarketTime);
  const regularCloseTime =
    range === '1D' && isEquityLike
      ? regPeriodEndMs !== undefined && isWorkerEasternClosingMinute(regPeriodEndMs)
        ? regPeriodEndMs
        : regMarketTimeMs !== undefined && isWorkerEasternClosingMinute(regMarketTimeMs)
          ? regMarketTimeMs
          : undefined
      : undefined;

  const timestamps = first.timestamp ?? [];
  const closes = first.indicators?.quote?.[0]?.close ?? [];
  const volumes = first.indicators?.quote?.[0]?.volume ?? [];

  const points: {
    timestamp: number;
    price: number;
    volume?: number;
    session?: 'overnight' | 'pre' | 'regular' | 'post' | 'continuous' | 'closed';
  }[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const t = toMs(timestamps[i]);
    const c = closes[i];
    if (t === undefined || typeof c !== 'number' || !Number.isFinite(c) || c <= 0) continue;
    const v = volumes[i];
    const isClosingPrint =
      regularCloseTime !== undefined &&
      isWorkerEasternClosingMinute(t) &&
      Math.abs(t - regularCloseTime) < 60_000;
    points.push({
      timestamp: t,
      price: c,
      volume: typeof v === 'number' && Number.isFinite(v) ? v : undefined,
      ...(isClosingPrint ? { session: 'regular' as const } : {}),
    });
  }

  // On 1D equity/ETF charts, stitch the latest Blue Ocean overnight quote if it is newer than the last bar
  // and sufficient request budget remains.
  if (range === '1D' && isEquityLike && budget.remaining() >= CHART_STITCH_MIN_BUDGET_MS) {
    const stitchBudget = budget.cap(2_000, 250);
    if (stitchBudget >= 400) {
      try {
        const outcome = await fetchYahooQuotes([sym], fetchFn, nowMs, {
          enrichFundamentals: false,
          budgetMs: stitchBudget,
        });
        const quote = outcome.quotes[0];
        const lastTs = points[points.length - 1]?.timestamp ?? 0;
        if (quote?.overnightPrice && quote.overnightTime && quote.overnightTime > lastTs) {
          points.push({ timestamp: quote.overnightTime, price: quote.overnightPrice });
        }
      } catch {
        // Optional enhancement; never fail chart if quote stitch fails or runs out of budget
      }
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
      ...(regularCloseTime !== undefined ? { regularCloseTime } : {}),
      points,
    },
  };
}

export async function fetchYahooSearch(
  query: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = YAHOO_DATA_TIMEOUT_MS,
): Promise<YahooSearchOutcome> {
  const q = query.trim();
  if (!q) return { results: [] };
  const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0`;
  let fetched: { ok: true; body: { quotes?: Array<Record<string, unknown>> } } | { ok: false; error: string };
  try {
    fetched = await withTimeout(timeoutMs, async (signal) => {
      const res = await fetchFn(url, { headers: YAHOO_JSON_HEADERS, signal });
      if (!res.ok) {
        return { ok: false as const, error: `Yahoo Finance search returned HTTP ${res.status}` };
      }
      const parsed = await parseJsonBody<{ quotes?: Array<Record<string, unknown>> }>(
        res,
        'Yahoo Finance search',
        signal,
      );
      if (!parsed.ok) {
        return { ok: false as const, error: parsed.error };
      }
      return { ok: true as const, body: parsed.data };
    });
  } catch (err) {
    return {
      results: [],
      upstreamError: err instanceof Error ? err.message : 'Upstream network error',
    };
  }
  if (!fetched.ok) {
    return { results: [], upstreamError: fetched.error };
  }
  const body = fetched.body;
  const items = body.quotes ?? [];
  const allowedTypes = new Set(['EQUITY', 'ETF', 'CRYPTOCURRENCY', 'INDEX', 'CURRENCY', 'FUTURE']);

  const out: NormalizedSearchItem[] = matchCnbcDirectSearch(q);
  const seen = new Set(out.map((item) => item.symbol));
  for (const item of items) {
    const sym = typeof item.symbol === 'string' ? item.symbol.trim().toUpperCase() : '';
    const qt = typeof item.quoteType === 'string' ? item.quoteType.toUpperCase() : '';
    if (!sym || seen.has(sym) || (qt && !allowedTypes.has(qt))) continue;
    seen.add(sym);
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
