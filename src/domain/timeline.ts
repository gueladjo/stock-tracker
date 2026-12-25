import { classifyTradingSession } from './sessions';
import type { AssetClass, ChartPoint, ChartRange } from './types';

export interface TimelineBreak {
  /** Normalized x position in (0, 1) where the collapsed closure sits. */
  position: number;
  /** Index of the point immediately before the collapsed gap. */
  beforeIndex: number;
  /** Index of the point immediately after the collapsed gap. */
  afterIndex: number;
  /** Timestamp (ms) of the point immediately before the collapsed gap. */
  beforeTimestamp: number;
  /** Timestamp (ms) of the point immediately after the collapsed gap. */
  afterTimestamp: number;
  /** Original wall-clock gap duration (ms). */
  gapMs: number;
  /** Collapsed duration removed from the time axis (ms). */
  removedMs: number;
}

export interface ChartTimeline {
  /** Total compressed span (> 0) used to normalize positions into [0, 1]. */
  totalSpan: number;
  /** Compressed position for each input point in [0, totalSpan]. */
  positions: readonly number[];
  /** Locations where market closures or multi-session gaps were collapsed. */
  breaks: readonly TimelineBreak[];
  /** Map any timestamp onto [0, 1] along the compressed time axis. */
  toNormalized: (timestampMs: number) => number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const SLICE_STEP_MS = 30 * MINUTE_MS;

/**
 * Shortest scheduled closure across all asset classes is ~16.5h (index overnight during spring-forward DST).
 * Any interval shorter than 12h with open endpoints is guaranteed to contain zero scheduled closed time.
 */
const FAST_PATH_MAX_MS = 12 * HOUR_MS;

/** Maximum interval scanned slice-by-slice in 30-minute increments (7 days = 336 slices). */
const MAX_EXACT_SCAN_MS = 7 * DAY_MS;

/** On 1D charts, an empty weekday stretch >= 16h indicates a market holiday / multi-day closure. */
const HOLIDAY_OPEN_GAP_MS = 16 * HOUR_MS;

/** Minimum removed duration (ms) before showing a visual closure divider on 1D. */
const MIN_1D_BREAK_REMOVED_MS = 30 * MINUTE_MS;

/** Threshold for emitting a visual day/closure divider on 5D intraday charts. */
const MIN_5D_DIVIDER_GAP_MS = 6 * HOUR_MS;

interface OpenIntervalMeasurement {
  openMs: number;
  closedMs: number;
  firstClosedOpenOffsetMs: number;
}

/**
 * Measure exact open vs. closed duration inside `[startMs, endMs]` using DST-aware Eastern Time
 * session boundaries. Every boundary in `classifyTradingSession` falls on a 30-minute UTC mark
 * (`:00` or `:30`), so stepping aligned 30-minute slices is exact to the millisecond.
 */
export function measureOpenInterval(
  startMs: number,
  endMs: number,
  assetClass: AssetClass,
): OpenIntervalMeasurement {
  const dt = endMs - startMs;
  if (dt <= 0 || assetClass === 'crypto') {
    return { openMs: Math.max(0, dt), closedMs: 0, firstClosedOpenOffsetMs: 0 };
  }

  if (
    dt < FAST_PATH_MAX_MS &&
    classifyTradingSession(startMs, assetClass) !== 'closed' &&
    classifyTradingSession(endMs, assetClass) !== 'closed'
  ) {
    return { openMs: dt, closedMs: 0, firstClosedOpenOffsetMs: 0 };
  }

  if (dt > MAX_EXACT_SCAN_MS) {
    return { openMs: 0, closedMs: dt, firstClosedOpenOffsetMs: 0 };
  }

  let openMs = 0;
  let closedMs = 0;
  let sawClosed = false;
  let firstClosedOpenOffsetMs = 0;

  let cursor = startMs;
  while (cursor < endMs) {
    const nextBoundary = (Math.floor(cursor / SLICE_STEP_MS) + 1) * SLICE_STEP_MS;
    const sliceEnd = Math.min(endMs, nextBoundary);
    const sliceLen = sliceEnd - cursor;
    const mid = cursor + sliceLen / 2;
    if (classifyTradingSession(mid, assetClass) === 'closed') {
      if (!sawClosed) {
        sawClosed = true;
        firstClosedOpenOffsetMs = openMs;
      }
      closedMs += sliceLen;
    } else {
      openMs += sliceLen;
    }
    cursor = sliceEnd;
  }

  return { openMs, closedMs, firstClosedOpenOffsetMs };
}

function computeMedianStepMs(points: readonly ChartPoint[], fallbackMs: number): number {
  const deltas: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const dt = points[i]!.timestamp - points[i - 1]!.timestamp;
    if (dt > 0) deltas.push(dt);
  }
  if (deltas.length === 0) return fallbackMs;
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)]!;
}

function createNormalizedMapper(
  points: readonly ChartPoint[],
  positions: readonly number[],
  totalSpan: number,
): (timestampMs: number) => number {
  if (points.length <= 1 || totalSpan <= 0) {
    return () => 0;
  }
  const firstTs = points[0]!.timestamp;
  const lastTs = points[points.length - 1]!.timestamp;
  const lastIdx = points.length - 1;

  return (timestampMs: number): number => {
    if (timestampMs <= firstTs) return 0;
    if (timestampMs >= lastTs) return 1;

    let lo = 0;
    let hi = lastIdx;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid]!.timestamp <= timestampMs) lo = mid;
      else hi = mid;
    }

    const t0 = points[lo]!.timestamp;
    const t1 = points[hi]!.timestamp;
    const u0 = positions[lo]!;
    const u1 = positions[hi]!;
    if (t1 <= t0) return u0 / totalSpan;
    const frac = (timestampMs - t0) / (t1 - t0);
    return (u0 + frac * (u1 - u0)) / totalSpan;
  };
}

/**
 * Build a piecewise-linear compressed X-axis timeline that collapses market closure gaps
 * (weekends, holidays, and multi-session overnight gaps on 5D) without distorting proportional
 * open-session timing on 1D charts or 24/7 crypto feeds.
 */
export function buildChartTimeline(
  points: readonly ChartPoint[],
  range: ChartRange,
  assetClass: AssetClass,
): ChartTimeline {
  const n = points.length;
  if (n === 0) {
    return { totalSpan: 1, positions: [], breaks: [], toNormalized: () => 0 };
  }
  if (n === 1) {
    return { totalSpan: 1, positions: [0], breaks: [], toNormalized: () => 0 };
  }

  // Crypto trades 24/7, and weekly/monthly multi-year ranges (5Y, MAX) have no weekend artifacts.
  if (assetClass === 'crypto' || range === '5Y' || range === 'MAX') {
    const startTs = points[0]!.timestamp;
    const positions: number[] = new Array<number>(n);
    let maxPos = 0;
    for (let i = 0; i < n; i++) {
      const pos = Math.max(maxPos, points[i]!.timestamp - startTs);
      positions[i] = pos;
      maxPos = pos;
    }
    const totalSpan = Math.max(1, maxPos);
    return {
      totalSpan,
      positions,
      breaks: [],
      toNormalized: createNormalizedMapper(points, positions, totalSpan),
    };
  }

  const positions: number[] = new Array<number>(n);
  positions[0] = 0;
  const rawBreaks: Array<Omit<TimelineBreak, 'position'> & { rawU: number }> = [];

  if (range === '1D') {
    const medianStep = computeMedianStepMs(points, 15 * MINUTE_MS);
    const minBreakMs = Math.min(Math.max(medianStep, 5 * MINUTE_MS), 15 * MINUTE_MS);
    let u = 0;

    for (let i = 0; i < n - 1; i++) {
      const t0 = points[i]!.timestamp;
      const t1 = points[i + 1]!.timestamp;
      const dt = t1 - t0;
      if (dt <= 0) {
        positions[i + 1] = u;
        continue;
      }

      const { openMs, closedMs, firstClosedOpenOffsetMs } = measureOpenInterval(t0, t1, assetClass);
      const isHolidayGap = n >= 3 && openMs >= HOLIDAY_OPEN_GAP_MS;

      if (closedMs > 0 || isHolidayGap) {
        const du = isHolidayGap ? minBreakMs : Math.max(openMs, minBreakMs);
        const removedMs = Math.max(0, dt - du);
        if (removedMs >= MIN_1D_BREAK_REMOVED_MS) {
          const breakOffset = isHolidayGap || openMs <= 0 ? du * 0.5 : firstClosedOpenOffsetMs;
          rawBreaks.push({
            rawU: u + Math.min(du, Math.max(0, breakOffset)),
            beforeIndex: i,
            afterIndex: i + 1,
            beforeTimestamp: t0,
            afterTimestamp: t1,
            gapMs: dt,
            removedMs,
          });
        }
        u += du;
      } else {
        u += dt;
      }
      positions[i + 1] = u;
    }
  } else if (range === '5D') {
    const medianStep = computeMedianStepMs(points, 15 * MINUTE_MS);
    const gapThresholdMs = Math.max(medianStep * 4, 2 * HOUR_MS);
    const breakStepMs = medianStep;
    let u = 0;

    for (let i = 0; i < n - 1; i++) {
      const t0 = points[i]!.timestamp;
      const t1 = points[i + 1]!.timestamp;
      const dt = t1 - t0;
      if (dt <= 0) {
        positions[i + 1] = u;
        continue;
      }

      if (dt >= gapThresholdMs) {
        const du = Math.min(dt, breakStepMs);
        const removedMs = Math.max(0, dt - du);
        const isTrailing = i === n - 2;
        const crossesClosure = measureOpenInterval(t0, t1, assetClass).closedMs > 0;
        const shouldDrawDivider = crossesClosure || (!isTrailing && dt >= MIN_5D_DIVIDER_GAP_MS);
        if (shouldDrawDivider && removedMs > 0) {
          rawBreaks.push({
            rawU: u + du * 0.5,
            beforeIndex: i,
            afterIndex: i + 1,
            beforeTimestamp: t0,
            afterTimestamp: t1,
            gapMs: dt,
            removedMs,
          });
        }
        u += du;
      } else {
        u += dt;
      }
      positions[i + 1] = u;
    }
  } else {
    // 1M, 6M, YTD, 1Y: smoothly collapse weekends/holidays without drawing noisy vertical dividers
    const medianStep = computeMedianStepMs(points, DAY_MS);
    const isDaily = medianStep >= 18 * HOUR_MS && medianStep <= 36 * HOUR_MS;
    const gapThresholdMs = isDaily ? medianStep * 1.5 : Math.max(medianStep * 4, 2 * HOUR_MS);
    let u = 0;

    for (let i = 0; i < n - 1; i++) {
      const t0 = points[i]!.timestamp;
      const t1 = points[i + 1]!.timestamp;
      const dt = t1 - t0;
      if (dt <= 0) {
        positions[i + 1] = u;
        continue;
      }

      u += dt >= gapThresholdMs ? Math.min(dt, medianStep) : dt;
      positions[i + 1] = u;
    }
  }

  const totalSpan = Math.max(1, positions[n - 1]!);
  const breaks: TimelineBreak[] = rawBreaks.map(({ rawU, ...rest }) => ({
    ...rest,
    position: rawU / totalSpan,
  }));

  return {
    totalSpan,
    positions,
    breaks,
    toNormalized: createNormalizedMapper(points, positions, totalSpan),
  };
}
