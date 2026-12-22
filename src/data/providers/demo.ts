import { fallbackTradableInfo, normalizeSymbol } from '@/domain/catalog';
import { resolveQuote } from '@/domain/pricing';
import { classifyTradingSession, computeSessionBands } from '@/domain/sessions';
import type { ChartPoint, ChartRange, ChartSeries, Quote } from '@/domain/types';

/**
 * Deterministic reference clock for Demo mode: Thursday, Dec 17, 2026 at 11:20 PM EST
 * (2026-12-18T04:20:00Z), right inside the live US 23/5 Overnight Blue Ocean session.
 * Keeping this constant makes unit tests, Playwright E2E, and screenshots 100% deterministic.
 */
export const DEMO_NOW_MS = Date.parse('2026-12-18T04:20:00Z');
const DEMO_REGULAR_CLOSE_MS = Date.parse('2026-12-17T21:00:00Z'); // 4:00 PM EST
const DEMO_POST_CLOSE_MS = Date.parse('2026-12-18T01:00:00Z'); // 8:00 PM EST
const DEMO_PRE_TIME_MS = Date.parse('2026-12-17T14:25:00Z'); // 9:25 AM EST

interface DemoSeed {
  previousClose: number;
  regularPrice: number;
  preMarketPrice?: number;
  postMarketPrice?: number;
  overnightPrice?: number;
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

const DEMO_SEEDS: Record<string, DemoSeed> = {
  META: {
    previousClose: 703.8,
    regularPrice: 712.46,
    preMarketPrice: 708.9,
    postMarketPrice: 715.0,
    overnightPrice: 718.4,
    open: 710.76,
    dayHigh: 716.38,
    dayLow: 706.7,
    volume: 16_420_000,
    avgVolume: 18_910_000,
    marketCap: 1.85e12,
    peRatio: 24.29,
    fiftyTwoWeekHigh: 779.82,
    fiftyTwoWeekLow: 520.26,
    dividendYield: 0.29,
    quarterlyDividend: 0.52,
  },
  AMZN: {
    previousClose: 259.42,
    regularPrice: 264.38,
    preMarketPrice: 261.2,
    postMarketPrice: 265.15,
    overnightPrice: 266.05,
    open: 261.1,
    dayHigh: 266.2,
    dayLow: 259.85,
    volume: 42_180_000,
    avgVolume: 46_500_000,
    marketCap: 2.79e12,
    peRatio: 38.4,
    fiftyTwoWeekHigh: 274.9,
    fiftyTwoWeekLow: 178.4,
  },
  MSFT: {
    previousClose: 439.19,
    regularPrice: 452.15,
    preMarketPrice: 444.8,
    postMarketPrice: 453.4,
    overnightPrice: 454.9,
    open: 445.3,
    dayHigh: 454.2,
    dayLow: 444.1,
    volume: 21_840_000,
    avgVolume: 23_100_000,
    marketCap: 3.36e12,
    peRatio: 33.8,
    fiftyTwoWeekHigh: 478.0,
    fiftyTwoWeekLow: 382.5,
    dividendYield: 0.74,
    quarterlyDividend: 0.83,
  },
  NVDA: {
    previousClose: 137.78,
    regularPrice: 141.22,
    preMarketPrice: 139.5,
    postMarketPrice: 142.3,
    overnightPrice: 144.15,
    open: 139.9,
    dayHigh: 142.8,
    dayLow: 138.6,
    volume: 248_900_000,
    avgVolume: 276_000_000,
    marketCap: 3.46e12,
    peRatio: 48.2,
    fiftyTwoWeekHigh: 158.4,
    fiftyTwoWeekLow: 92.15,
    dividendYield: 0.03,
    quarterlyDividend: 0.01,
  },
  AAPL: {
    previousClose: 328.72,
    regularPrice: 337.76,
    preMarketPrice: 331.4,
    postMarketPrice: 338.2,
    overnightPrice: 339.05,
    open: 331.8,
    dayHigh: 339.12,
    dayLow: 330.4,
    volume: 51_300_000,
    avgVolume: 55_200_000,
    marketCap: 5.06e12,
    peRatio: 36.1,
    fiftyTwoWeekHigh: 344.8,
    fiftyTwoWeekLow: 224.6,
    dividendYield: 0.31,
    quarterlyDividend: 0.26,
  },
  GOOGL: {
    previousClose: 212.4,
    regularPrice: 215.85,
    preMarketPrice: 213.5,
    postMarketPrice: 216.1,
    overnightPrice: 215.2,
    open: 213.9,
    dayHigh: 217.4,
    dayLow: 212.9,
    volume: 24_600_000,
    avgVolume: 26_100_000,
    marketCap: 2.65e12,
    peRatio: 22.9,
    fiftyTwoWeekHigh: 226.5,
    fiftyTwoWeekLow: 154.2,
    dividendYield: 0.37,
    quarterlyDividend: 0.2,
  },
  TSLA: {
    previousClose: 418.2,
    regularPrice: 409.65,
    preMarketPrice: 415.0,
    postMarketPrice: 407.9,
    overnightPrice: 405.4,
    open: 414.5,
    dayHigh: 419.8,
    dayLow: 406.1,
    volume: 88_400_000,
    avgVolume: 92_300_000,
    marketCap: 1.31e12,
    peRatio: 112.4,
    fiftyTwoWeekHigh: 488.5,
    fiftyTwoWeekLow: 214.0,
  },
  AMD: {
    previousClose: 162.8,
    regularPrice: 165.4,
    preMarketPrice: 163.9,
    postMarketPrice: 166.05,
    overnightPrice: 167.2,
    open: 164.1,
    dayHigh: 166.9,
    dayLow: 162.2,
    volume: 39_100_000,
    avgVolume: 44_200_000,
    marketCap: 2.68e11,
    peRatio: 41.5,
    fiftyTwoWeekHigh: 211.0,
    fiftyTwoWeekLow: 121.4,
  },
  NFLX: {
    previousClose: 912.5,
    regularPrice: 924.1,
    postMarketPrice: 926.4,
    overnightPrice: 928.8,
    open: 915.0,
    dayHigh: 929.5,
    dayLow: 911.2,
    volume: 3_840_000,
    avgVolume: 4_120_000,
    marketCap: 3.96e11,
    peRatio: 44.8,
    fiftyTwoWeekHigh: 952.0,
    fiftyTwoWeekLow: 618.0,
  },
  PLTR: {
    previousClose: 74.1,
    regularPrice: 76.85,
    postMarketPrice: 77.4,
    overnightPrice: 78.6,
    open: 75.0,
    dayHigh: 77.9,
    dayLow: 74.3,
    volume: 67_200_000,
    avgVolume: 71_000_000,
    marketCap: 1.75e11,
    peRatio: 185.0,
    fiftyTwoWeekHigh: 84.8,
    fiftyTwoWeekLow: 24.1,
  },
  COIN: {
    previousClose: 288.4,
    regularPrice: 294.2,
    postMarketPrice: 296.8,
    overnightPrice: 301.5,
    open: 290.1,
    dayHigh: 298.4,
    dayLow: 286.0,
    volume: 9_850_000,
    avgVolume: 11_200_000,
    marketCap: 7.36e10,
    peRatio: 39.2,
    fiftyTwoWeekHigh: 349.75,
    fiftyTwoWeekLow: 146.1,
  },
  MSTR: {
    previousClose: 392.1,
    regularPrice: 404.8,
    postMarketPrice: 408.2,
    overnightPrice: 414.6,
    open: 397.4,
    dayHigh: 411.0,
    dayLow: 391.2,
    volume: 26_400_000,
    avgVolume: 29_100_000,
    marketCap: 9.85e10,
    fiftyTwoWeekHigh: 543.0,
    fiftyTwoWeekLow: 102.4,
  },
  JPM: {
    previousClose: 248.6,
    regularPrice: 251.15,
    postMarketPrice: 251.4,
    overnightPrice: 251.9,
    open: 249.2,
    dayHigh: 252.4,
    dayLow: 248.1,
    volume: 8_420_000,
    avgVolume: 9_100_000,
    marketCap: 7.08e11,
    peRatio: 13.8,
    fiftyTwoWeekHigh: 259.8,
    fiftyTwoWeekLow: 188.2,
    dividendYield: 2.0,
    quarterlyDividend: 1.25,
  },
  'BRK-B': {
    previousClose: 468.9,
    regularPrice: 471.4,
    postMarketPrice: 471.8,
    overnightPrice: 472.2,
    open: 469.5,
    dayHigh: 473.1,
    dayLow: 468.4,
    volume: 3_950_000,
    avgVolume: 4_200_000,
    marketCap: 1.02e12,
    peRatio: 21.4,
    fiftyTwoWeekHigh: 491.67,
    fiftyTwoWeekLow: 398.1,
  },
  SPY: {
    previousClose: 604.2,
    regularPrice: 609.45,
    preMarketPrice: 606.1,
    postMarketPrice: 610.2,
    overnightPrice: 611.35,
    open: 606.4,
    dayHigh: 610.8,
    dayLow: 605.1,
    volume: 58_400_000,
    avgVolume: 64_100_000,
    marketCap: 6.32e11,
    peRatio: 26.4,
    fiftyTwoWeekHigh: 618.9,
    fiftyTwoWeekLow: 498.3,
    dividendYield: 1.19,
    quarterlyDividend: 1.82,
  },
  QQQ: {
    previousClose: 522.1,
    regularPrice: 528.9,
    preMarketPrice: 524.8,
    postMarketPrice: 529.8,
    overnightPrice: 531.25,
    open: 525.2,
    dayHigh: 530.4,
    dayLow: 524.0,
    volume: 34_800_000,
    avgVolume: 38_900_000,
    marketCap: 3.19e11,
    peRatio: 32.1,
    fiftyTwoWeekHigh: 539.4,
    fiftyTwoWeekLow: 424.8,
    dividendYield: 0.56,
    quarterlyDividend: 0.74,
  },
  VOO: {
    previousClose: 554.3,
    regularPrice: 559.1,
    postMarketPrice: 559.7,
    overnightPrice: 560.6,
    open: 556.4,
    dayHigh: 560.2,
    dayLow: 555.0,
    volume: 5_120_000,
    avgVolume: 5_800_000,
    marketCap: 5.89e11,
    fiftyTwoWeekHigh: 567.8,
    fiftyTwoWeekLow: 457.2,
    dividendYield: 1.24,
    quarterlyDividend: 1.73,
  },
  IWM: {
    previousClose: 234.5,
    regularPrice: 233.1,
    postMarketPrice: 232.7,
    overnightPrice: 232.2,
    open: 234.8,
    dayHigh: 235.6,
    dayLow: 231.9,
    volume: 27_900_000,
    avgVolume: 30_400_000,
    marketCap: 7.42e10,
    fiftyTwoWeekHigh: 244.98,
    fiftyTwoWeekLow: 192.4,
    dividendYield: 1.12,
  },
  GLD: {
    previousClose: 249.8,
    regularPrice: 251.9,
    postMarketPrice: 252.3,
    overnightPrice: 253.45,
    open: 250.4,
    dayHigh: 252.6,
    dayLow: 249.5,
    volume: 6_840_000,
    avgVolume: 7_400_000,
    marketCap: 7.82e10,
    fiftyTwoWeekHigh: 258.1,
    fiftyTwoWeekLow: 187.4,
  },
  IBIT: {
    previousClose: 56.4,
    regularPrice: 57.95,
    postMarketPrice: 58.35,
    overnightPrice: 59.1,
    open: 57.1,
    dayHigh: 58.6,
    dayLow: 56.2,
    volume: 42_500_000,
    avgVolume: 48_000_000,
    marketCap: 5.41e10,
    fiftyTwoWeekHigh: 63.2,
    fiftyTwoWeekLow: 28.4,
  },
  TLT: {
    previousClose: 90.4,
    regularPrice: 89.75,
    postMarketPrice: 89.6,
    overnightPrice: 89.45,
    open: 90.2,
    dayHigh: 90.6,
    dayLow: 89.4,
    volume: 33_100_000,
    avgVolume: 36_400_000,
    marketCap: 5.2e10,
    fiftyTwoWeekHigh: 101.6,
    fiftyTwoWeekLow: 85.2,
    dividendYield: 4.18,
  },
  'BTC-USD': {
    previousClose: 98_420.0,
    regularPrice: 101_640.5,
    open: 98_420.0,
    dayHigh: 102_350.0,
    dayLow: 97_980.0,
    volume: 48_200_000_000,
    marketCap: 2.01e12,
    fiftyTwoWeekHigh: 109_800.0,
    fiftyTwoWeekLow: 53_200.0,
  },
  'ETH-USD': {
    previousClose: 3_412.0,
    regularPrice: 3_528.4,
    open: 3_412.0,
    dayHigh: 3_580.0,
    dayLow: 3_385.0,
    volume: 21_400_000_000,
    marketCap: 4.25e11,
    fiftyTwoWeekHigh: 4_120.0,
    fiftyTwoWeekLow: 2_140.0,
  },
  'SOL-USD': {
    previousClose: 218.5,
    regularPrice: 229.8,
    open: 218.5,
    dayHigh: 234.1,
    dayLow: 215.2,
    volume: 6_850_000_000,
    marketCap: 1.09e11,
    fiftyTwoWeekHigh: 264.5,
    fiftyTwoWeekLow: 112.0,
  },
  'XRP-USD': {
    previousClose: 2.34,
    regularPrice: 2.482,
    open: 2.34,
    dayHigh: 2.54,
    dayLow: 2.29,
    volume: 9_100_000_000,
    marketCap: 1.42e11,
    fiftyTwoWeekHigh: 2.91,
    fiftyTwoWeekLow: 0.43,
  },
  'DOGE-USD': {
    previousClose: 0.382,
    regularPrice: 0.3715,
    open: 0.382,
    dayHigh: 0.391,
    dayLow: 0.365,
    volume: 4_300_000_000,
    marketCap: 5.47e10,
    fiftyTwoWeekHigh: 0.48,
    fiftyTwoWeekLow: 0.089,
  },
  '^GSPC': {
    previousClose: 6_042.18,
    regularPrice: 6_094.82,
    open: 6_061.4,
    dayHigh: 6_108.5,
    dayLow: 6_049.2,
    volume: 3_920_000_000,
    fiftyTwoWeekHigh: 6_189.0,
    fiftyTwoWeekLow: 4_983.1,
  },
  '^IXIC': {
    previousClose: 19_842.6,
    regularPrice: 20_114.3,
    open: 19_920.0,
    dayHigh: 20_180.5,
    dayLow: 19_880.1,
    volume: 5_840_000_000,
    fiftyTwoWeekHigh: 20_420.0,
    fiftyTwoWeekLow: 15_708.0,
  },
  '^DJI': {
    previousClose: 43_820.4,
    regularPrice: 44_092.15,
    open: 43_890.0,
    dayHigh: 44_190.0,
    dayLow: 43_780.0,
    volume: 420_000_000,
    fiftyTwoWeekHigh: 45_073.6,
    fiftyTwoWeekLow: 37_611.5,
  },
  'GC=F': {
    previousClose: 2_714.2,
    regularPrice: 2_748.6,
    open: 2_719.0,
    dayHigh: 2_756.4,
    dayLow: 2_710.8,
    volume: 184_200,
    fiftyTwoWeekHigh: 2_801.8,
    fiftyTwoWeekLow: 2_015.4,
  },
  'BRN=F': {
    previousClose: 74.48,
    regularPrice: 73.82,
    open: 74.52,
    dayHigh: 75.04,
    dayLow: 73.3,
    volume: 312_400,
    fiftyTwoWeekHigh: 91.85,
    fiftyTwoWeekLow: 69.1,
  },
  'BZ=F': {
    previousClose: 74.12,
    regularPrice: 73.45,
    open: 74.18,
    dayHigh: 74.68,
    dayLow: 72.95,
    volume: 248_500,
    fiftyTwoWeekHigh: 91.18,
    fiftyTwoWeekLow: 68.68,
  },
  'CL=F': {
    previousClose: 70.85,
    regularPrice: 69.92,
    open: 70.9,
    dayHigh: 71.45,
    dayLow: 69.4,
    volume: 312_000,
    fiftyTwoWeekHigh: 87.67,
    fiftyTwoWeekLow: 65.27,
  },
  'SI=F': {
    previousClose: 31.42,
    regularPrice: 31.94,
    open: 31.5,
    dayHigh: 32.18,
    dayLow: 31.22,
    volume: 68_400,
    fiftyTwoWeekHigh: 35.07,
    fiftyTwoWeekLow: 22.05,
  },
  'EURUSD=X': {
    previousClose: 1.0512,
    regularPrice: 1.0548,
    open: 1.0512,
    dayHigh: 1.0564,
    dayLow: 1.0496,
    fiftyTwoWeekHigh: 1.1214,
    fiftyTwoWeekLow: 1.0332,
  },
  'USDJPY=X': {
    previousClose: 153.84,
    regularPrice: 153.22,
    open: 153.84,
    dayHigh: 154.18,
    dayLow: 152.9,
    fiftyTwoWeekHigh: 161.95,
    fiftyTwoWeekLow: 139.58,
  },
};

/** Deterministic FNV-1a hash + xorshift PRNG so every symbol produces stable demo data. */
function hashSymbol(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seed: number): () => number {
  let s = seed || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 10000) / 10000;
  };
}

function getOrSynthesizeSeed(symbol: string): DemoSeed {
  const normalized = normalizeSymbol(symbol);
  const existing = DEMO_SEEDS[normalized];
  if (existing) return existing;

  const rng = createRng(hashSymbol(normalized));
  const base = Number((25 + rng() * 380).toFixed(2));
  const regMove = (rng() - 0.46) * 0.04;
  const regularPrice = Number((base * (1 + regMove)).toFixed(2));
  const postPrice = Number((regularPrice * (1 + (rng() - 0.48) * 0.01)).toFixed(2));
  const overnightPrice = Number((postPrice * (1 + (rng() - 0.46) * 0.012)).toFixed(2));
  const info = fallbackTradableInfo(normalized);

  return {
    previousClose: base,
    regularPrice,
    preMarketPrice:
      info.assetClass === 'equity' || info.assetClass === 'etf'
        ? Number((base * 1.003).toFixed(2))
        : undefined,
    postMarketPrice: info.assetClass === 'equity' || info.assetClass === 'etf' ? postPrice : undefined,
    overnightPrice: info.assetClass === 'equity' || info.assetClass === 'etf' ? overnightPrice : undefined,
    open: Number(((base + regularPrice) / 2).toFixed(2)),
    dayHigh: Number((Math.max(base, regularPrice) * 1.014).toFixed(2)),
    dayLow: Number((Math.min(base, regularPrice) * 0.986).toFixed(2)),
    volume: Math.round(2_000_000 + rng() * 25_000_000),
    avgVolume: Math.round(2_500_000 + rng() * 25_000_000),
    marketCap: Math.round((5e9 + rng() * 3e11) / 1e8) * 1e8,
    peRatio: Number((12 + rng() * 32).toFixed(2)),
    fiftyTwoWeekHigh: Number((regularPrice * 1.24).toFixed(2)),
    fiftyTwoWeekLow: Number((regularPrice * 0.72).toFixed(2)),
  };
}

export function getDemoQuote(symbol: string, nowMs = DEMO_NOW_MS): Quote {
  const normalized = normalizeSymbol(symbol);
  const info = fallbackTradableInfo(normalized);
  const seed = getOrSynthesizeSeed(normalized);

  const isEquityLike = info.assetClass === 'equity' || info.assetClass === 'etf';
  return resolveQuote(
    {
      symbol: info.symbol,
      name: info.name,
      exchange: info.exchange,
      currency: info.currency,
      assetClass: info.assetClass,
      supports24h: info.supports24h,

      regularPrice: seed.regularPrice,
      regularTime: isEquityLike ? DEMO_REGULAR_CLOSE_MS : nowMs,
      previousClose: seed.previousClose,

      preMarketPrice: isEquityLike ? seed.preMarketPrice : undefined,
      preMarketTime: isEquityLike && seed.preMarketPrice ? DEMO_PRE_TIME_MS : undefined,

      postMarketPrice: isEquityLike ? seed.postMarketPrice : undefined,
      postMarketTime: isEquityLike && seed.postMarketPrice ? DEMO_POST_CLOSE_MS : undefined,

      overnightPrice: isEquityLike ? seed.overnightPrice : undefined,
      overnightTime: isEquityLike && seed.overnightPrice ? nowMs : undefined,

      open: seed.open,
      dayHigh: seed.dayHigh,
      dayLow: seed.dayLow,
      volume: seed.volume,
      avgVolume: seed.avgVolume,
      marketCap: seed.marketCap,
      peRatio: seed.peRatio,
      fiftyTwoWeekHigh: seed.fiftyTwoWeekHigh,
      fiftyTwoWeekLow: seed.fiftyTwoWeekLow,
      dividendYield: seed.dividendYield,
      quarterlyDividend: seed.quarterlyDividend,

      source: 'demo',
      fetchedAt: nowMs,
    },
    nowMs,
  );
}

export function getDemoQuotes(symbols: readonly string[], nowMs = DEMO_NOW_MS): Record<string, Quote> {
  const out: Record<string, Quote> = {};
  for (const sym of symbols) {
    const normalized = normalizeSymbol(sym);
    if (!normalized) continue;
    out[normalized] = getDemoQuote(normalized, nowMs);
  }
  return out;
}

/**
 * Generate a smooth Brownian-bridge style path from `startPrice` to `endPrice` across `timestamps`.
 */
function buildBridgeSegment(
  timestamps: readonly number[],
  startPrice: number,
  endPrice: number,
  volatility: number,
  rng: () => number,
  assetClass: Quote['assetClass'],
): ChartPoint[] {
  const n = timestamps.length;
  if (n === 0) return [];
  if (n === 1) {
    return [
      {
        timestamp: timestamps[0]!,
        price: endPrice,
        session: classifyTradingSession(timestamps[0]!, assetClass),
      },
    ];
  }

  // Raw random walk, then bridge back to exact endpoints so chart matches headline numbers cleanly.
  const walk: number[] = [0];
  for (let i = 1; i < n; i++) {
    const step = (rng() - 0.5) * 2 * volatility;
    walk.push(walk[i - 1]! + step);
  }
  const walkEnd = walk[n - 1]!;

  const points: ChartPoint[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const bridgeOffset = walk[i]! - t * walkEnd;
    const linear = startPrice + (endPrice - startPrice) * t;
    const price = Math.max(linear * 0.2, linear + bridgeOffset);
    points.push({
      timestamp: timestamps[i]!,
      price: Number(price.toFixed(assetClass === 'fx' || price < 2 ? 4 : 2)),
      session: classifyTradingSession(timestamps[i]!, assetClass),
    });
  }
  points[0]!.price = startPrice;
  points[n - 1]!.price = endPrice;
  return points;
}

function rangeTimestamps(startMs: number, endMs: number, stepMs: number): number[] {
  const out: number[] = [];
  for (let t = startMs; t <= endMs; t += stepMs) {
    out.push(t);
  }
  if (out[out.length - 1] !== endMs) out.push(endMs);
  return out;
}

export function getDemoChart(symbol: string, range: ChartRange, nowMs = DEMO_NOW_MS): ChartSeries {
  const quote = getDemoQuote(symbol, nowMs);
  const rng = createRng(hashSymbol(`${quote.symbol}:${range}`));
  const isEquity24h = (quote.assetClass === 'equity' || quote.assetClass === 'etf') && quote.supports24h;

  if (range === '1D' && isEquity24h) {
    // Full 24h cycle: Pre (4:00 AM ET) -> Regular (9:30 AM–4:00 PM ET) -> After (4:00–8:00 PM ET) -> Overnight (8:00–11:20 PM ET)
    const preStart = Date.parse('2026-12-17T09:00:00Z'); // 4:00 AM EST
    const regStart = Date.parse('2026-12-17T14:30:00Z'); // 9:30 AM EST
    const regEnd = DEMO_REGULAR_CLOSE_MS; // 4:00 PM EST
    const postEnd = DEMO_POST_CLOSE_MS; // 8:00 PM EST
    const ovnEnd = nowMs; // 11:20 PM EST

    const openPrice = quote.open ?? quote.previousClose;
    const prePrice = quote.preMarketPrice ?? openPrice;
    const postPrice = quote.postMarketPrice ?? quote.regularPrice;
    const ovnPrice = quote.overnightPrice ?? postPrice;

    const prePts = buildBridgeSegment(
      rangeTimestamps(preStart, regStart, 15 * 60_000),
      quote.previousClose,
      prePrice,
      quote.previousClose * 0.0022,
      rng,
      quote.assetClass,
    );
    const regPts = buildBridgeSegment(
      rangeTimestamps(regStart, regEnd, 10 * 60_000),
      openPrice,
      quote.regularPrice,
      quote.regularPrice * 0.0038,
      rng,
      quote.assetClass,
    );
    const postPts = buildBridgeSegment(
      rangeTimestamps(regEnd, postEnd, 15 * 60_000),
      quote.regularPrice,
      postPrice,
      quote.regularPrice * 0.0018,
      rng,
      quote.assetClass,
    );
    const ovnPts = buildBridgeSegment(
      rangeTimestamps(postEnd, ovnEnd, 10 * 60_000),
      postPrice,
      ovnPrice,
      quote.regularPrice * 0.002,
      rng,
      quote.assetClass,
    );

    // Preserve the 4:00 PM EST regular closing print inside the 'regular' session so Regular Only
    // displays the exact regular close (e.g., 712.46) instead of stopping at 3:50 PM.
    if (regPts.length > 0) {
      regPts[regPts.length - 1]!.session = 'regular';
    }
    const points = [...prePts.slice(0, -1), ...regPts, ...postPts.slice(1, -1), ...ovnPts];
    return {
      symbol: quote.symbol,
      range,
      currency: quote.currency,
      previousClose: quote.previousClose,
      points,
      sessionBands: computeSessionBands(points),
      source: 'demo',
      fetchedAt: nowMs,
    };
  }

  const startOfYearMs = Date.UTC(new Date(nowMs).getUTCFullYear(), 0, 1, 0, 0, 0, 0);
  const ytdSpanMs = Math.max(24 * 3600_000, nowMs - startOfYearMs);

  // Non-equity 1D or multi-day ranges (5D..MAX)
  const rangeConfig: Record<ChartRange, { spanMs: number; count: number; drift: number; vol: number }> = {
    '1D': { spanMs: 24 * 3600_000, count: 72, drift: 0, vol: 0.0045 },
    '5D': { spanMs: 5 * 24 * 3600_000, count: 80, drift: -0.025, vol: 0.009 },
    '1M': { spanMs: 30 * 24 * 3600_000, count: 60, drift: -0.06, vol: 0.016 },
    '6M': { spanMs: 180 * 24 * 3600_000, count: 90, drift: -0.14, vol: 0.024 },
    YTD: { spanMs: ytdSpanMs, count: 100, drift: -0.22, vol: 0.028 },
    '1Y': { spanMs: 365 * 24 * 3600_000, count: 100, drift: -0.25, vol: 0.03 },
    '5Y': { spanMs: 5 * 365 * 24 * 3600_000, count: 110, drift: -0.52, vol: 0.045 },
    MAX: { spanMs: 10 * 365 * 24 * 3600_000, count: 120, drift: -0.68, vol: 0.055 },
  };

  const cfg = rangeConfig[range];
  const startMs = nowMs - cfg.spanMs;
  const stepMs = Math.max(60_000, Math.floor(cfg.spanMs / (cfg.count - 1)));
  const timestamps = rangeTimestamps(startMs, nowMs, stepMs);
  const startPrice =
    range === '1D'
      ? quote.previousClose
      : Number((quote.livePrice * (1 + cfg.drift * (0.65 + rng() * 0.7))).toFixed(2));

  const points = buildBridgeSegment(
    timestamps,
    startPrice,
    quote.livePrice,
    quote.livePrice * cfg.vol,
    rng,
    quote.assetClass,
  );

  return {
    symbol: quote.symbol,
    range,
    currency: quote.currency,
    previousClose: range === '1D' ? quote.previousClose : startPrice,
    points,
    sessionBands: range === '1D' ? computeSessionBands(points) : [],
    source: 'demo',
    fetchedAt: nowMs,
  };
}
