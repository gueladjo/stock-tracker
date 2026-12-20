import { fallbackTradableInfo, normalizeSymbol } from '@/domain/catalog';
import { resolveQuote } from '@/domain/pricing';
import { computeSessionBands } from '@/domain/sessions';
import type { ChartPoint, ChartRange, ChartSeries, Quote } from '@/domain/types';

/**
 * Kraken Public REST API sends `Access-Control-Allow-Origin: *` and requires no API key,
 * enabling real-time 24/7 crypto quotes and OHLC charts directly from GitHub Pages.
 */
const KRAKEN_BASE = 'https://api.kraken.com/0/public';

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

export function isKrakenSupported(symbol: string): boolean {
  return normalizeSymbol(symbol) in KRAKEN_PAIR_MAP;
}

interface KrakenTickerEntry {
  c: [string, string]; // last trade closed [price, lot volume]
  o: string; // today's opening price
  h: [string, string]; // high [today, last 24h]
  l: [string, string]; // low [today, last 24h]
  v: [string, string]; // volume [today, last 24h]
}

interface KrakenResponse<T> {
  error: string[];
  result?: T;
}

function pickKrakenEntry<T>(result: Record<string, T>, pairKey: string): T | undefined {
  if (pairKey in result) return result[pairKey];
  const entries = Object.entries(result).filter(([k]) => k !== 'last');
  return entries[0]?.[1];
}

export async function fetchKrakenQuotes(
  symbols: readonly string[],
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<Record<string, Quote>> {
  const supported = symbols.map((s) => normalizeSymbol(s)).filter((s) => s in KRAKEN_PAIR_MAP);
  if (supported.length === 0) return {};

  const pairs = supported.map((s) => KRAKEN_PAIR_MAP[s]!).join(',');
  const res = await fetchFn(`${KRAKEN_BASE}/Ticker?pair=${encodeURIComponent(pairs)}`);
  if (!res.ok) {
    throw new Error(`Kraken ticker request failed (${res.status})`);
  }
  const body = (await res.json()) as KrakenResponse<Record<string, KrakenTickerEntry>>;
  if (body.error?.length || !body.result) {
    throw new Error(`Kraken API error: ${body.error?.join(', ') || 'empty result'}`);
  }

  const out: Record<string, Quote> = {};
  for (const symbol of supported) {
    const pairKey = KRAKEN_PAIR_MAP[symbol]!;
    const entry = pickKrakenEntry(body.result, pairKey);
    if (!entry) continue;

    const lastPrice = Number(entry.c[0]);
    const open24h = Number(entry.o);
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
        previousClose: Number.isFinite(open24h) && open24h > 0 ? open24h : lastPrice,
        open: Number.isFinite(open24h) ? open24h : undefined,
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

const KRAKEN_RANGE_CONFIG: Record<ChartRange, { intervalMin: number; lookbackSec: number }> = {
  '1D': { intervalMin: 15, lookbackSec: 24 * 3600 },
  '5D': { intervalMin: 60, lookbackSec: 5 * 24 * 3600 },
  '1M': { intervalMin: 240, lookbackSec: 30 * 24 * 3600 },
  '6M': { intervalMin: 1440, lookbackSec: 180 * 24 * 3600 },
  YTD: { intervalMin: 1440, lookbackSec: 365 * 24 * 3600 },
  '1Y': { intervalMin: 1440, lookbackSec: 365 * 24 * 3600 },
  '5Y': { intervalMin: 10080, lookbackSec: 5 * 365 * 24 * 3600 },
  MAX: { intervalMin: 21600, lookbackSec: 10 * 365 * 24 * 3600 },
};

type KrakenOhlcRow = [number, string, string, string, string, string, string, number];

export async function fetchKrakenChart(
  symbol: string,
  range: ChartRange,
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<ChartSeries> {
  const normalized = normalizeSymbol(symbol);
  const pairKey = KRAKEN_PAIR_MAP[normalized];
  if (!pairKey) {
    throw new Error(`${normalized} is not mapped for direct Kraken fetch.`);
  }

  const cfg = KRAKEN_RANGE_CONFIG[range];
  const sinceSec = Math.floor(nowMs / 1000) - cfg.lookbackSec;
  const url = `${KRAKEN_BASE}/OHLC?pair=${encodeURIComponent(pairKey)}&interval=${cfg.intervalMin}&since=${sinceSec}`;
  const res = await fetchFn(url);
  if (!res.ok) {
    throw new Error(`Kraken OHLC request failed (${res.status})`);
  }
  const body = (await res.json()) as KrakenResponse<Record<string, KrakenOhlcRow[] | number>>;
  if (body.error?.length || !body.result) {
    throw new Error(`Kraken OHLC error: ${body.error?.join(', ') || 'empty result'}`);
  }

  const rawRows = pickKrakenEntry(body.result, pairKey);
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    throw new Error(`No Kraken OHLC rows returned for ${normalized}`);
  }

  const points: ChartPoint[] = [];
  for (const row of rawRows) {
    const ts = Number(row[0]) * 1000;
    const close = Number(row[4]);
    const vol = Number(row[6]);
    if (!Number.isFinite(ts) || !Number.isFinite(close) || close <= 0) continue;
    points.push({
      timestamp: ts,
      price: close,
      volume: Number.isFinite(vol) ? vol : undefined,
      session: 'continuous',
    });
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
