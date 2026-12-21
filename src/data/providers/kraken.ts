import { fallbackTradableInfo, normalizeSymbol } from '@/domain/catalog';
import { resolveQuote } from '@/domain/pricing';
import { computeSessionBands } from '@/domain/sessions';
import type { ChartPoint, ChartRange, ChartSeries, Quote } from '@/domain/types';

/**
 * Kraken Public REST API sends `Access-Control-Allow-Origin: *` and requires no API key,
 * enabling real-time 24/7 crypto quotes and OHLC charts directly from GitHub Pages.
 */
const KRAKEN_BASE = 'https://api.kraken.com/0/public';
export const DEFAULT_KRAKEN_TIMEOUT_MS = 10_000;

export const KRAKEN_PAIR_MAP: Record<string, string> = {
  'BTC-USD': 'XXBTZUSD',
  'ETH-USD': 'XETHZUSD',
  'SOL-USD': 'SOLUSD',
  'XRP-USD': 'XXRPZUSD',
  'DOGE-USD': 'XDGUSD',
  'ADA-USD': 'ADAUSD',
  'AVAX-USD': 'AVAXUSD',
  'LINK-USD': 'LINKUSD',
};

/**
 * Verified Kraken response keys per symbol (Kraken may return legacy X/Z prefixed keys or modern
 * keys depending on the pair). Never fall back to an unrelated entry in a batch response.
 */
const KRAKEN_PAIR_ALIASES: Record<string, readonly string[]> = {
  'BTC-USD': ['XXBTZUSD', 'XBTUSD', 'XBT/USD'],
  'ETH-USD': ['XETHZUSD', 'ETHUSD', 'ETH/USD'],
  'SOL-USD': ['SOLUSD', 'SOL/USD'],
  'XRP-USD': ['XXRPZUSD', 'XRPUSD', 'XRP/USD'],
  'DOGE-USD': ['XDGUSD', 'XXDGZUSD', 'DOGEUSD', 'DOGE/USD'],
  'ADA-USD': ['ADAUSD', 'ADA/USD'],
  'AVAX-USD': ['AVAXUSD', 'AVAX/USD'],
  'LINK-USD': ['LINKUSD', 'LINK/USD'],
};

export function isKrakenSupported(symbol: string): boolean {
  return normalizeSymbol(symbol) in KRAKEN_PAIR_MAP;
}

interface KrakenTickerEntry {
  c: [string, string]; // last trade closed [price, lot volume]
  o: string; // today's opening price (00:00 UTC)
  h: [string, string]; // high [today, last 24h]
  l: [string, string]; // low [today, last 24h]
  v: [string, string]; // volume [today, last 24h]
}

interface KrakenResponse<T> {
  error: string[];
  result?: T;
}

function matchKrakenEntry<T>(result: Record<string, T>, symbol: string): T | undefined {
  const aliases = KRAKEN_PAIR_ALIASES[symbol];
  if (!aliases) return undefined;
  for (const key of aliases) {
    if (key in result) return result[key];
  }
  return undefined;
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

async function fetchKrakenJson<T>(
  url: string,
  label: string,
  fetchFn: typeof fetch,
  timeoutMs = DEFAULT_KRAKEN_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<KrakenResponse<T>> {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const res = await raceWithAbort(fetchFn(url, { signal: controller.signal }), controller.signal);
    if (!res.ok) {
      throw new Error(`Kraken ${label} request failed (${res.status})`);
    }
    return (await raceWithAbort(res.json(), controller.signal)) as KrakenResponse<T>;
  } catch (err) {
    if (signal?.aborted && !timedOut) {
      throw err;
    }
    if (timedOut || controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new Error(`Kraken ${label} request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function fetchKrakenQuotes(
  symbols: readonly string[],
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
  timeoutMs = DEFAULT_KRAKEN_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<Record<string, Quote>> {
  const supported = [...new Set(symbols.map((s) => normalizeSymbol(s)).filter((s) => s in KRAKEN_PAIR_MAP))];
  if (supported.length === 0) return {};

  const pairs = supported.map((s) => KRAKEN_PAIR_MAP[s]!).join(',');
  const body = await fetchKrakenJson<Record<string, KrakenTickerEntry>>(
    `${KRAKEN_BASE}/Ticker?pair=${encodeURIComponent(pairs)}`,
    'ticker',
    fetchFn,
    timeoutMs,
    signal,
  );
  if (body.error?.length || !body.result) {
    throw new Error(`Kraken API error: ${body.error?.join(', ') || 'empty result'}`);
  }

  const out: Record<string, Quote> = {};
  for (const symbol of supported) {
    const entry = matchKrakenEntry(body.result, symbol);
    if (!entry) continue;

    const lastPrice = Number(entry.c[0]);
    const openUtcDay = Number(entry.o);
    if (!Number.isFinite(lastPrice) || lastPrice <= 0) continue;

    const info = fallbackTradableInfo(symbol);
    const high24h = Number(entry.h[1]);
    const low24h = Number(entry.l[1]);
    const vol24h = Number(entry.v[1]);

    out[symbol] = resolveQuote(
      {
        symbol: info.symbol,
        name: info.name,
        exchange: 'KRAKEN',
        currency: 'USD',
        assetClass: 'crypto',
        supports24h: true,
        regularPrice: lastPrice,
        regularTime: nowMs,
        previousClose: Number.isFinite(openUtcDay) && openUtcDay > 0 ? openUtcDay : lastPrice,
        open: Number.isFinite(openUtcDay) ? openUtcDay : undefined,
        dayHigh: Number.isFinite(high24h) ? high24h : undefined,
        dayLow: Number.isFinite(low24h) ? low24h : undefined,
        volume: Number.isFinite(vol24h) ? vol24h * lastPrice : undefined,
        source: 'kraken',
        fetchedAt: nowMs,
      },
      nowMs,
    );
  }
  return out;
}

export function startOfUtcYearMs(nowMs: number): number {
  const year = new Date(nowMs).getUTCFullYear();
  return Date.UTC(year, 0, 1, 0, 0, 0, 0);
}

function krakenRangeQuery(range: ChartRange, nowMs: number): { intervalMin: number; sinceMs: number } {
  if (range === 'YTD') {
    const jan1 = startOfUtcYearMs(nowMs);
    const daysElapsed = Math.max(1, (nowMs - jan1) / (24 * 3600_000));
    const intervalMin = daysElapsed <= 3 ? 15 : daysElapsed <= 20 ? 60 : daysElapsed <= 60 ? 240 : 1440;
    return { intervalMin, sinceMs: jan1 };
  }

  const staticRanges: Record<Exclude<ChartRange, 'YTD'>, { intervalMin: number; lookbackMs: number }> = {
    '1D': { intervalMin: 15, lookbackMs: 24 * 3600_000 },
    '5D': { intervalMin: 60, lookbackMs: 5 * 24 * 3600_000 },
    '1M': { intervalMin: 240, lookbackMs: 30 * 24 * 3600_000 },
    '6M': { intervalMin: 1440, lookbackMs: 180 * 24 * 3600_000 },
    '1Y': { intervalMin: 1440, lookbackMs: 365 * 24 * 3600_000 },
    '5Y': { intervalMin: 10080, lookbackMs: 5 * 365 * 24 * 3600_000 },
    MAX: { intervalMin: 21600, lookbackMs: 10 * 365 * 24 * 3600_000 },
  };
  const cfg = staticRanges[range];
  return { intervalMin: cfg.intervalMin, sinceMs: nowMs - cfg.lookbackMs };
}

type KrakenOhlcRow = [number, string, string, string, string, string, string, number];

export async function fetchKrakenChart(
  symbol: string,
  range: ChartRange,
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
  timeoutMs = DEFAULT_KRAKEN_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<ChartSeries> {
  const normalized = normalizeSymbol(symbol);
  const pairKey = KRAKEN_PAIR_MAP[normalized];
  if (!pairKey) {
    throw new Error(`${normalized} is not mapped for direct Kraken fetch.`);
  }

  const { intervalMin, sinceMs } = krakenRangeQuery(range, nowMs);
  const sinceSec = Math.floor(sinceMs / 1000);
  const url = `${KRAKEN_BASE}/OHLC?pair=${encodeURIComponent(pairKey)}&interval=${intervalMin}&since=${sinceSec}`;
  const body = await fetchKrakenJson<Record<string, KrakenOhlcRow[] | number>>(
    url,
    'OHLC',
    fetchFn,
    timeoutMs,
    signal,
  );
  if (body.error?.length || !body.result) {
    throw new Error(`Kraken OHLC error: ${body.error?.join(', ') || 'empty result'}`);
  }

  const rawRows = matchKrakenEntry(body.result, normalized);
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    throw new Error(`No Kraken OHLC rows returned for ${normalized}`);
  }

  const points: ChartPoint[] = [];
  for (const row of rawRows) {
    const ts = Number(row[0]) * 1000;
    const close = Number(row[4]);
    const vol = Number(row[6]);
    if (!Number.isFinite(ts) || !Number.isFinite(close) || close <= 0) continue;
    if (range === 'YTD' && ts < sinceMs) continue;
    points.push({
      timestamp: ts,
      price: close,
      volume: Number.isFinite(vol) ? vol : undefined,
      session: 'continuous',
    });
  }

  if (points.length === 0) {
    throw new Error(`No Kraken OHLC rows in requested ${range} window for ${normalized}`);
  }

  const previousClose = points[0]?.price ?? 0;
  return {
    symbol: normalized,
    range,
    currency: 'USD',
    previousClose,
    points,
    sessionBands: range === '1D' ? computeSessionBands(points) : [],
    source: 'kraken',
    fetchedAt: nowMs,
  };
}
