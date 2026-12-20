import { fallbackTradableInfo, normalizeSymbol } from '@/domain/catalog';
import { resolveQuote, type RawQuoteInput } from '@/domain/pricing';
import { classifyTradingSession, computeSessionBands } from '@/domain/sessions';
import type {
  AssetClass,
  ChartPoint,
  ChartRange,
  ChartSeries,
  Quote,
  TradableInfo,
  TradingSession,
} from '@/domain/types';

export interface WorkerHealthResponse {
  ok: boolean;
  service: string;
  version: string;
}

interface WorkerQuotePayload {
  symbol: string;
  name?: string;
  exchange?: string;
  currency?: string;
  assetClass?: AssetClass;
  supports24h?: boolean;
  regularPrice: number;
  regularChange?: number;
  regularChangePercent?: number;
  regularTime?: number;
  previousClose?: number;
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

interface WorkerChartPayload {
  symbol: string;
  range: ChartRange;
  currency?: string;
  previousClose?: number;
  assetClass?: AssetClass;
  points: { timestamp: number; price: number; volume?: number; session?: TradingSession }[];
}

function cleanBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export async function checkWorkerHealth(
  workerUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<WorkerHealthResponse> {
  const base = cleanBaseUrl(workerUrl);
  const res = await fetchFn(`${base}/api/health`);
  if (!res.ok) throw new Error(`Worker health check failed (HTTP ${res.status})`);
  const data = (await res.json()) as Partial<WorkerHealthResponse>;
  if (!data.ok) throw new Error('Worker returned unhealthy status');
  return {
    ok: true,
    service: typeof data.service === 'string' ? data.service : 'stock-tracker-worker',
    version: typeof data.version === 'string' ? data.version : 'unknown',
  };
}

export async function fetchWorkerQuotes(
  workerUrl: string,
  symbols: readonly string[],
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<Record<string, Quote>> {
  const cleaned = [...new Set(symbols.map(normalizeSymbol).filter(Boolean))];
  if (cleaned.length === 0) return {};

  const base = cleanBaseUrl(workerUrl);
  const res = await fetchFn(`${base}/api/quotes?symbols=${encodeURIComponent(cleaned.join(','))}`);
  if (!res.ok) {
    throw new Error(`Worker quotes failed (HTTP ${res.status})`);
  }
  const body = (await res.json()) as { quotes?: WorkerQuotePayload[]; error?: string };
  if (!Array.isArray(body.quotes)) {
    throw new Error(body.error ?? 'Malformed worker quotes response');
  }

  const out: Record<string, Quote> = {};
  for (const item of body.quotes) {
    if (!item || typeof item.symbol !== 'string' || typeof item.regularPrice !== 'number') continue;
    const symbol = normalizeSymbol(item.symbol);
    const fallback = fallbackTradableInfo(symbol);

    const rawInput: RawQuoteInput = {
      symbol,
      name: item.name || fallback.name,
      exchange: item.exchange || fallback.exchange,
      currency: item.currency || fallback.currency,
      assetClass: item.assetClass ?? fallback.assetClass,
      supports24h: item.supports24h ?? fallback.supports24h,

      regularPrice: item.regularPrice,
      regularChange: item.regularChange,
      regularChangePercent: item.regularChangePercent,
      regularTime: item.regularTime ?? nowMs,
      previousClose: item.previousClose ?? item.regularPrice,

      preMarketPrice: item.preMarketPrice,
      preMarketChange: item.preMarketChange,
      preMarketChangePercent: item.preMarketChangePercent,
      preMarketTime: item.preMarketTime,

      postMarketPrice: item.postMarketPrice,
      postMarketChange: item.postMarketChange,
      postMarketChangePercent: item.postMarketChangePercent,
      postMarketTime: item.postMarketTime,

      overnightPrice: item.overnightPrice,
      overnightChange: item.overnightChange,
      overnightChangePercent: item.overnightChangePercent,
      overnightTime: item.overnightTime,

      marketStateHint: item.marketState,
      open: item.open,
      dayHigh: item.dayHigh,
      dayLow: item.dayLow,
      volume: item.volume,
      avgVolume: item.avgVolume,
      marketCap: item.marketCap,
      peRatio: item.peRatio,
      fiftyTwoWeekHigh: item.fiftyTwoWeekHigh,
      fiftyTwoWeekLow: item.fiftyTwoWeekLow,
      dividendYield: item.dividendYield,
      quarterlyDividend: item.quarterlyDividend,

      source: 'worker',
      fetchedAt: nowMs,
    };
    out[symbol] = resolveQuote(rawInput, nowMs);
  }
  return out;
}

export async function fetchWorkerChart(
  workerUrl: string,
  symbol: string,
  range: ChartRange,
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<ChartSeries> {
  const normalized = normalizeSymbol(symbol);
  const base = cleanBaseUrl(workerUrl);
  const res = await fetchFn(
    `${base}/api/chart?symbol=${encodeURIComponent(normalized)}&range=${encodeURIComponent(range)}`,
  );
  if (!res.ok) {
    throw new Error(`Worker chart failed (HTTP ${res.status})`);
  }
  const body = (await res.json()) as WorkerChartPayload;
  if (!Array.isArray(body.points) || body.points.length === 0) {
    throw new Error(`Worker returned no chart points for ${normalized}`);
  }

  const fallback = fallbackTradableInfo(normalized);
  const assetClass = body.assetClass ?? fallback.assetClass;

  const points: ChartPoint[] = body.points
    .filter((pt) => Number.isFinite(pt.timestamp) && Number.isFinite(pt.price) && pt.price > 0)
    .map((pt) => ({
      timestamp: pt.timestamp,
      price: pt.price,
      volume: pt.volume,
      session: pt.session ?? classifyTradingSession(pt.timestamp, assetClass),
    }));

  return {
    symbol: normalized,
    range,
    currency: body.currency || fallback.currency,
    previousClose: body.previousClose ?? points[0]?.price ?? 0,
    points,
    sessionBands: range === '1D' ? computeSessionBands(points) : [],
    source: 'worker',
    fetchedAt: nowMs,
  };
}

export async function searchWorkerTradables(
  workerUrl: string,
  query: string,
  fetchFn: typeof fetch = fetch,
): Promise<TradableInfo[]> {
  const base = cleanBaseUrl(workerUrl);
  const res = await fetchFn(`${base}/api/search?q=${encodeURIComponent(query)}`);
  if (!res.ok) throw new Error(`Worker search failed (HTTP ${res.status})`);
  const body = (await res.json()) as { results?: TradableInfo[] };
  if (!Array.isArray(body.results)) return [];
  return body.results
    .filter((item) => item && typeof item.symbol === 'string')
    .map((item) => {
      const sym = normalizeSymbol(item.symbol);
      const fb = fallbackTradableInfo(sym);
      return {
        symbol: sym,
        name: item.name || fb.name,
        exchange: item.exchange || fb.exchange,
        assetClass: item.assetClass ?? fb.assetClass,
        currency: item.currency || fb.currency,
        supports24h: item.supports24h ?? fb.supports24h,
      };
    });
}
