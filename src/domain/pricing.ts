import { classifyTradingSession, getEasternTimeParts } from './sessions';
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
  /** Optional trade timestamp for the regular session; omitted when upstream does not provide one. */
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
  hasKnownTime: boolean;
  venueLabel: string;
  priority: number;
}

function isExtendedCandidateEligibleWithoutRegularTime(
  candidate: SessionCandidate,
  nowMs: number,
  clockSession: TradingSession,
  hinted: TradingSession | undefined,
): boolean {
  if (hinted === 'regular') return false;
  const futureSlackMs = 5 * 60_000;
  if (candidate.hasKnownTime && candidate.timestamp > nowMs + futureSlackMs) {
    return false;
  }

  if (hinted === candidate.session) {
    if (!candidate.hasKnownTime) return true;
    const maxAgeMs = (clockSession === 'closed' ? 72 : 16) * 3600_000;
    return nowMs - candidate.timestamp <= maxAgeMs;
  }

  if (!candidate.hasKnownTime) return false;
  const ageMs = nowMs - candidate.timestamp;
  if (clockSession === 'regular') return false;
  if (clockSession === 'closed') {
    return (candidate.session === 'overnight' || candidate.session === 'post') && ageMs <= 72 * 3600_000;
  }
  if (clockSession === 'overnight') {
    return (candidate.session === 'overnight' || candidate.session === 'post') && ageMs <= 14 * 3600_000;
  }
  if (clockSession === 'post') {
    return candidate.session === 'post' && ageMs <= 6 * 3600_000;
  }
  if (clockSession === 'pre') {
    if (candidate.session === 'pre') return ageMs <= 6 * 3600_000;
    if (candidate.session === 'overnight') return ageMs <= 10 * 3600_000;
  }
  return false;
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

  const regularHasTime = finitePositive(input.regularTime);
  const resolvedRegularTime = regularHasTime ? input.regularTime! : input.fetchedAt;

  let livePrice = input.regularPrice;
  let liveTimestamp = resolvedRegularTime;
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
    const clockSession = classifyTradingSession(nowMs, input.assetClass);
    const regularCandidate: SessionCandidate = {
      session: 'regular',
      price: input.regularPrice,
      timestamp: resolvedRegularTime,
      hasKnownTime: regularHasTime,
      venueLabel: input.exchange,
      priority: 1,
    };

    const extendedCandidates: SessionCandidate[] = [];

    if (finitePositive(input.preMarketPrice)) {
      const hasTime = finitePositive(input.preMarketTime);
      if (hasTime || hinted === 'pre') {
        extendedCandidates.push({
          session: 'pre',
          price: input.preMarketPrice,
          timestamp: hasTime ? input.preMarketTime! : resolvedRegularTime,
          hasKnownTime: hasTime,
          venueLabel: `${input.exchange} Pre-market`,
          priority: 2,
        });
      }
    }

    if (finitePositive(input.postMarketPrice)) {
      const hasTime = finitePositive(input.postMarketTime);
      if (hasTime || hinted === 'post') {
        extendedCandidates.push({
          session: 'post',
          price: input.postMarketPrice,
          timestamp: hasTime ? input.postMarketTime! : resolvedRegularTime,
          hasKnownTime: hasTime,
          venueLabel: `${input.exchange} After-hours`,
          priority: 3,
        });
      }
    }

    if (finitePositive(input.overnightPrice)) {
      const hasTime = finitePositive(input.overnightTime);
      if (hasTime || hinted === 'overnight') {
        extendedCandidates.push({
          session: 'overnight',
          price: input.overnightPrice,
          timestamp: hasTime ? input.overnightTime! : (input.postMarketTime ?? resolvedRegularTime),
          hasKnownTime: hasTime,
          venueLabel: 'Blue Ocean ATS · 23/5',
          priority: 4,
        });
      }
    }

    const candidates = regularHasTime
      ? [regularCandidate, ...extendedCandidates]
      : extendedCandidates.filter((c) =>
          isExtendedCandidateEligibleWithoutRegularTime(c, nowMs, clockSession, hinted),
        );

    const winner =
      candidates.length > 0
        ? [...candidates].sort((a, b) => {
            if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
            return b.priority - a.priority;
          })[0]!
        : regularCandidate;

    livePrice = winner.price;
    liveTimestamp = winner.timestamp;
    venueLabel = winner.venueLabel;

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
    regularTime: resolvedRegularTime,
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
  endTimestamp?: number;
  /** True when the chart's final plotted bar is newer than the headline quote timestamp. */
  quoteLagsChart?: boolean;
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

function isEasternClosingMinute(timestampMs: number): boolean {
  if (!Number.isFinite(timestampMs)) return false;
  const et = getEasternTimeParts(timestampMs);
  return et.dayOfWeek >= 1 && et.dayOfWeek <= 5 && et.hour === 16 && et.minute === 0;
}

function isVerifiedClosingPrint(point: ChartPoint, series: ChartSeries, quote?: Quote): boolean {
  if (series.range !== '1D' || point.session !== 'post') return false;
  if (!isEasternClosingMinute(point.timestamp)) return false;
  if (
    series.regularCloseTime !== undefined &&
    Number.isFinite(series.regularCloseTime) &&
    Math.abs(point.timestamp - series.regularCloseTime) < 60_000
  ) {
    return true;
  }
  if (!quote || quote.symbol !== series.symbol || quote.source !== series.source) return false;
  if (quote.assetClass !== 'equity' && quote.assetClass !== 'etf') return false;
  if (!Number.isFinite(quote.regularTime)) return false;
  if (point.timestamp === quote.regularTime) return true;
  return (
    Math.abs(point.timestamp - quote.regularTime) < 60_000 &&
    Math.abs(point.price - quote.regularPrice) <= Math.max(1e-6, quote.regularPrice * 1e-6)
  );
}

/**
 * Align the final chart point with the active quote's live 24h price when both come from the same
 * source and the quote is at least as fresh as the last chart bar. Also preserves verified 16:00 ET
 * regular-session closing prints on 1D equity/ETF charts so Regular Only never drops the close.
 */
export function alignChartSeriesPoints(series: ChartSeries, quote?: Quote): ChartPoint[] {
  const rawBase = series.points;
  if (rawBase.length === 0) return [];

  let closingAdjusted = false;
  const base = rawBase.map((pt) => {
    if (isVerifiedClosingPrint(pt, series, quote)) {
      closingAdjusted = true;
      return { ...pt, session: 'regular' as const };
    }
    return pt;
  });
  const normalizedBase = closingAdjusted ? base : rawBase;

  if (!quote || quote.symbol !== series.symbol || quote.source !== series.source) {
    return normalizedBase;
  }

  const last = normalizedBase[normalizedBase.length - 1]!;
  if (
    finitePositive(quote.livePrice) &&
    Number.isFinite(quote.liveTimestamp) &&
    quote.liveTimestamp >= last.timestamp &&
    quote.livePrice !== last.price
  ) {
    if (quote.liveTimestamp === last.timestamp) {
      return [...normalizedBase.slice(0, -1), { ...last, price: quote.livePrice }];
    }
    return [
      ...normalizedBase,
      {
        timestamp: quote.liveTimestamp,
        price: quote.livePrice,
        session: quote.activeSession === 'closed' ? last.session : quote.activeSession,
      },
    ];
  }
  return normalizedBase;
}

/**
 * Compute headline performance metrics for the active chart range.
 * - `1D`: preserves the canonical 24h / intraday quote delta (`liveChange` / `liveChangePercent`).
 * - `5D`..`MAX`: computes change and percentage from the first point to the single resolved endpoint
 *   of `alignChartSeriesPoints()` when quote and chart come from the same source. Never mixes a
 *   fallback Demo chart's period return beside a live quote.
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
      endTimestamp: quote.liveTimestamp,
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

  if (quote.source !== chart.source || chart.points.length < 2) {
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
  const endPrice = last.price;
  const endTimestamp = last.timestamp;
  const quoteLagsChart = Number.isFinite(quote.liveTimestamp) && quote.liveTimestamp < last.timestamp;
  const delta = computeDelta(endPrice, baselinePrice);

  return {
    range,
    status: 'ready',
    change: delta.change,
    changePercent: delta.changePercent,
    baselinePrice,
    baselineTimestamp: first.timestamp,
    endPrice,
    endTimestamp,
    quoteLagsChart,
    isPositive: delta.change >= 0,
  };
}
