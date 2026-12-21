import { classifyTradingSession } from './sessions';
import type {
  AssetClass,
  ChartPoint,
  ChartRange,
  ChartSeries,
  DataMode,
  DataSourceKind,
  Quote,
  TradingSession,
} from './types';

export interface RawQuoteInput {
  symbol: string;
  name: string;
  exchange: string;
  currency: string;
  assetClass: AssetClass;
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

  /** Optional upstream state hint such as Yahoo's marketState ('REGULAR', 'PRE', 'POST', 'POSTPOST', 'CLOSED'). */
  marketStateHint?: string;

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

  source: DataSourceKind;
  fetchedAt: number;
  cached?: boolean;
}

interface SessionCandidate {
  session: TradingSession;
  price: number;
  timestamp: number;
  venueLabel: string;
  priority: number;
}

function finitePositive(v: number | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function computeDelta(price: number, reference: number): { change: number; changePercent: number } {
  if (!Number.isFinite(reference) || reference === 0) return { change: 0, changePercent: 0 };
  const change = price - reference;
  return {
    change,
    changePercent: (change / reference) * 100,
  };
}

function normalizeMarketStateHint(hint: string | undefined): TradingSession | undefined {
  if (!hint) return undefined;
  const upper = hint.toUpperCase();
  if (upper === 'REGULAR') return 'regular';
  if (upper === 'PRE' || upper === 'PREPRE') return 'pre';
  if (upper === 'POST') return 'post';
  if (upper === 'POSTPOST' || upper === 'OVERNIGHT') return 'overnight';
  if (upper === 'CLOSED') return 'closed';
  return undefined;
}

/**
 * Resolve a raw multi-session quote into a canonical Quote whose headline (`livePrice`) prioritizes
 * the latest 24-hour / overnight / extended-hours trade while preserving regular-session close details.
 */
export function resolveQuote(input: RawQuoteInput, nowMs: number = input.fetchedAt): Quote {
  const rawPrevClose = finitePositive(input.previousClose) ? input.previousClose : input.regularPrice;
  // For continuous crypto feeds that report an upstream rolling 24h change (e.g., Yahoo v7),
  // align `previousClose` to the exact reference price implied by `regularPrice - regularChange`
  // so headline delta, stats baseline, and the 1D chart reference line never disagree.
  const impliedCryptoRef =
    input.assetClass === 'crypto' &&
    input.regularChange !== undefined &&
    input.regularChangePercent !== undefined &&
    Number.isFinite(input.regularChange) &&
    Number.isFinite(input.regularChangePercent)
      ? input.regularPrice - input.regularChange
      : undefined;
  const prevClose =
    impliedCryptoRef !== undefined && finitePositive(impliedCryptoRef) ? impliedCryptoRef : rawPrevClose;

  const regDelta =
    input.regularChange !== undefined && input.regularChangePercent !== undefined
      ? { change: input.regularChange, changePercent: input.regularChangePercent }
      : computeDelta(input.regularPrice, prevClose);

  const preDelta = finitePositive(input.preMarketPrice)
    ? input.preMarketChange !== undefined && input.preMarketChangePercent !== undefined
      ? { change: input.preMarketChange, changePercent: input.preMarketChangePercent }
      : computeDelta(input.preMarketPrice, input.regularPrice)
    : undefined;

  const postDelta = finitePositive(input.postMarketPrice)
    ? input.postMarketChange !== undefined && input.postMarketChangePercent !== undefined
      ? { change: input.postMarketChange, changePercent: input.postMarketChangePercent }
      : computeDelta(input.postMarketPrice, input.regularPrice)
    : undefined;

  const overnightDelta = finitePositive(input.overnightPrice)
    ? input.overnightChange !== undefined && input.overnightChangePercent !== undefined
      ? { change: input.overnightChange, changePercent: input.overnightChangePercent }
      : computeDelta(input.overnightPrice, input.regularPrice)
    : undefined;

  let livePrice = input.regularPrice;
  let liveTimestamp = input.regularTime;
  let activeSession: TradingSession;
  let venueLabel = input.exchange;

  if (input.assetClass === 'crypto') {
    activeSession = 'continuous';
    venueLabel = input.source === 'kraken' ? 'Kraken · 24/7' : `${input.exchange} · 24/7`;
  } else if (input.assetClass === 'fx' || input.assetClass === 'commodity') {
    activeSession = classifyTradingSession(nowMs, input.assetClass);
    venueLabel = activeSession === 'continuous' ? `${input.exchange} · 24/5` : input.exchange;
  } else if (input.assetClass === 'index') {
    activeSession = normalizeMarketStateHint(input.marketStateHint) ?? classifyTradingSession(nowMs, 'index');
    venueLabel = input.exchange;
  } else {
    // US Equity / ETF: pick the freshest session quote across overnight, post, pre, and regular.
    const hinted = normalizeMarketStateHint(input.marketStateHint);
    const candidates: SessionCandidate[] = [
      {
        session: 'regular',
        price: input.regularPrice,
        timestamp: input.regularTime,
        venueLabel: input.exchange,
        priority: 1,
      },
    ];

    if (finitePositive(input.preMarketPrice)) {
      const hasTime = finitePositive(input.preMarketTime);
      if (hasTime || hinted === 'pre') {
        candidates.push({
          session: 'pre',
          price: input.preMarketPrice,
          timestamp: hasTime ? input.preMarketTime! : input.regularTime,
          venueLabel: `${input.exchange} Pre-market`,
          priority: 2,
        });
      }
    }

    if (finitePositive(input.postMarketPrice)) {
      const hasTime = finitePositive(input.postMarketTime);
      if (hasTime || hinted === 'post') {
        candidates.push({
          session: 'post',
          price: input.postMarketPrice,
          timestamp: hasTime ? input.postMarketTime! : input.regularTime,
          venueLabel: `${input.exchange} After-hours`,
          priority: 3,
        });
      }
    }

    if (finitePositive(input.overnightPrice)) {
      const hasTime = finitePositive(input.overnightTime);
      if (hasTime || hinted === 'overnight') {
        candidates.push({
          session: 'overnight',
          price: input.overnightPrice,
          timestamp: hasTime ? input.overnightTime! : (input.postMarketTime ?? input.regularTime),
          venueLabel: 'Blue Ocean ATS · 23/5',
          priority: 4,
        });
      }
    }

    candidates.sort((a, b) => {
      if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
      return b.priority - a.priority;
    });

    const winner = candidates[0]!;
    livePrice = winner.price;
    liveTimestamp = winner.timestamp;
    venueLabel = winner.venueLabel;

    const clockSession = classifyTradingSession(nowMs, input.assetClass);

    // On weekends / closed windows, distinguish current market status ('closed') from the last trade's venue
    // even when upstream omits an explicit marketStateHint (such as Yahoo's v8 fallback).
    if (clockSession === 'closed' && (!hinted || hinted === 'closed')) {
      activeSession = 'closed';
      if (winner.session !== 'regular') {
        const lastSessionLabel =
          winner.session === 'overnight'
            ? 'Overnight'
            : winner.session === 'pre'
              ? 'Pre-market'
              : 'After-hours';
        venueLabel = `Last trade: ${lastSessionLabel} · ${input.exchange}`;
      }
    } else if (winner.session === 'regular' && hinted === 'closed') {
      activeSession = 'closed';
    } else {
      activeSession = winner.session;
    }
  }

  // Headline 24h delta is always measured against previousClose (or regularChange for continuous assets).
  const liveDelta =
    livePrice === input.regularPrice && activeSession === 'regular'
      ? regDelta
      : input.assetClass === 'crypto'
        ? regDelta
        : computeDelta(livePrice, prevClose);

  return {
    symbol: input.symbol,
    name: input.name,
    exchange: input.exchange,
    currency: input.currency,
    assetClass: input.assetClass,
    supports24h: input.supports24h,

    livePrice,
    liveChange: liveDelta.change,
    liveChangePercent: liveDelta.changePercent,
    liveTimestamp,
    activeSession,
    venueLabel,

    regularPrice: input.regularPrice,
    regularChange: regDelta.change,
    regularChangePercent: regDelta.changePercent,
    regularTime: input.regularTime,
    previousClose: prevClose,

    preMarketPrice: input.preMarketPrice,
    preMarketChange: preDelta?.change,
    preMarketChangePercent: preDelta?.changePercent,
    preMarketTime: input.preMarketTime,

    postMarketPrice: input.postMarketPrice,
    postMarketChange: postDelta?.change,
    postMarketChangePercent: postDelta?.changePercent,
    postMarketTime: input.postMarketTime,

    overnightPrice: input.overnightPrice,
    overnightChange: overnightDelta?.change,
    overnightChangePercent: overnightDelta?.changePercent,
    overnightTime: input.overnightTime,

    open: input.open,
    dayHigh: input.dayHigh,
    dayLow: input.dayLow,
    volume: input.volume,
    avgVolume: input.avgVolume,
    marketCap: input.marketCap,
    peRatio: input.peRatio,
    fiftyTwoWeekHigh: input.fiftyTwoWeekHigh,
    fiftyTwoWeekLow: input.fiftyTwoWeekLow,
    dividendYield: input.dividendYield,
    quarterlyDividend: input.quarterlyDividend,

    source: input.source,
    fetchedAt: input.fetchedAt,
    cached: input.cached,
  };
}

export interface RangePerformance {
  range: ChartRange;
  status: 'ready' | 'loading' | 'unavailable';
  change: number;
  changePercent: number;
  baselinePrice: number;
  baselineTimestamp?: number;
  endPrice: number;
  isPositive: boolean;
}

/**
 * Determine whether a loaded ChartSeries still belongs to a previous symbol/range or is a
 * placeholder demo series while a live Worker chart fetch is in flight.
 */
export function isChartSeriesStale(
  series: ChartSeries,
  expectedSymbol: string,
  activeRange: ChartRange,
  loading: boolean,
  dataMode?: DataMode,
): boolean {
  return (
    series.symbol !== expectedSymbol ||
    series.range !== activeRange ||
    (loading && dataMode === 'worker' && series.source === 'demo')
  );
}

/**
 * Align the final chart point with the active quote's live 24h price when both come from the same
 * source and the quote is at least as fresh as the last chart bar. Keeps headline price, period
 * delta, and chart endpoint mathematically consistent across 1D and multi-day ranges.
 */
export function alignChartSeriesPoints(series: ChartSeries, quote?: Quote): ChartPoint[] {
  const base = series.points;
  if (base.length === 0) return [];
  if (!quote || quote.symbol !== series.symbol || quote.source !== series.source) return base;

  const last = base[base.length - 1]!;
  if (
    finitePositive(quote.livePrice) &&
    quote.liveTimestamp >= last.timestamp &&
    quote.livePrice !== last.price
  ) {
    if (quote.liveTimestamp === last.timestamp) {
      return [...base.slice(0, -1), { ...last, price: quote.livePrice }];
    }
    return [
      ...base,
      {
        timestamp: quote.liveTimestamp,
        price: quote.livePrice,
        session: quote.activeSession === 'closed' ? last.session : quote.activeSession,
      },
    ];
  }
  return base;
}

/**
 * Compute headline performance metrics for the active chart range.
 * - `1D`: preserves the canonical 24h / intraday quote delta (`liveChange` / `liveChangePercent`).
 * - `5D`..`MAX`: computes change and percentage from the first point of the matching chart series
 *   to the current live price (when quote and chart share the same data source) or the last bar.
 */
export function resolveRangePerformance(
  quote: Quote,
  range: ChartRange,
  chart?: ChartSeries,
  isStale = false,
): RangePerformance {
  if (range === '1D') {
    return {
      range: '1D',
      status: 'ready',
      change: quote.liveChange,
      changePercent: quote.liveChangePercent,
      baselinePrice: quote.previousClose,
      endPrice: quote.livePrice,
      isPositive: quote.liveChange >= 0,
    };
  }

  if (isStale || !chart || chart.symbol !== quote.symbol || chart.range !== range) {
    return {
      range,
      status: 'loading',
      change: 0,
      changePercent: 0,
      baselinePrice: 0,
      endPrice: quote.livePrice,
      isPositive: true,
    };
  }

  if (chart.points.length < 2) {
    return {
      range,
      status: 'unavailable',
      change: 0,
      changePercent: 0,
      baselinePrice: 0,
      endPrice: quote.livePrice,
      isPositive: true,
    };
  }

  const aligned = alignChartSeriesPoints(chart, quote);
  const first = aligned[0]!;
  const last = aligned[aligned.length - 1]!;
  const baselinePrice = first.price;
  const endPrice =
    quote.source === chart.source && finitePositive(quote.livePrice) ? quote.livePrice : last.price;
  const delta = computeDelta(endPrice, baselinePrice);

  return {
    range,
    status: 'ready',
    change: delta.change,
    changePercent: delta.changePercent,
    baselinePrice,
    baselineTimestamp: first.timestamp,
    endPrice,
    isPositive: delta.change >= 0,
  };
}
