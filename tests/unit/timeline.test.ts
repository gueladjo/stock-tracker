import { describe, expect, it } from 'vitest';
import { classifyTradingSession } from '@/domain/sessions';
import { buildChartTimeline, measureOpenInterval } from '@/domain/timeline';
import type { AssetClass, ChartPoint } from '@/domain/types';

function makePoints(timestamps: readonly number[], assetClass: AssetClass, basePrice = 100): ChartPoint[] {
  return timestamps.map((timestamp, idx) => ({
    timestamp,
    price: basePrice + idx * 0.25,
    session: classifyTradingSession(timestamp, assetClass),
  }));
}

function stepRange(startMs: number, endMs: number, stepMs: number): number[] {
  const out: number[] = [];
  for (let t = startMs; t <= endMs; t += stepMs) {
    out.push(t);
  }
  return out;
}

describe('compressed chart timeline', () => {
  it('measures exact open vs closed durations across weekends, DST transitions, and asset classes', () => {
    // US equity weekend (EST): Fri Dec 18, 2026 7:55 PM EST -> Sun Dec 20, 2026 11:20 PM EST
    const friPost = Date.parse('2026-12-19T00:55:00Z');
    const sunOvn = Date.parse('2026-12-21T04:20:00Z');
    const eqWeekend = measureOpenInterval(friPost, sunOvn, 'equity');
    expect(eqWeekend.closedMs).toBe(48 * 3600_000);
    expect(eqWeekend.openMs).toBe((5 + 200) * 60_000);
    expect(eqWeekend.firstClosedOpenOffsetMs).toBe(5 * 60_000);

    // US DST spring-forward weekend (Mar 8, 2026): Fri 20:00 EST -> Sun 20:00 EDT is 47 real hours
    const dstFri = Date.parse('2026-03-07T00:45:00Z'); // Fri 7:45 PM EST
    const dstSun = Date.parse('2026-03-09T00:30:00Z'); // Sun 8:30 PM EDT
    const dstWeekend = measureOpenInterval(dstFri, dstSun, 'equity');
    expect(dstWeekend.closedMs).toBe(47 * 3600_000);
    expect(dstWeekend.openMs).toBe(45 * 60_000);
    expect(dstWeekend.firstClosedOpenOffsetMs).toBe(15 * 60_000);

    // FX / Commodity weekend: Fri 17:00 EST -> Sun 18:00 EST is 49 hours closed
    const fxFri = Date.parse('2026-12-18T21:50:00Z'); // Fri 4:50 PM EST
    const fxSun = Date.parse('2026-12-20T23:30:00Z'); // Sun 6:30 PM EST
    const fxWeekend = measureOpenInterval(fxFri, fxSun, 'commodity');
    expect(fxWeekend.closedMs).toBe(49 * 3600_000);
    expect(fxWeekend.openMs).toBe(40 * 60_000);
    expect(fxWeekend.firstClosedOpenOffsetMs).toBe(10 * 60_000);

    // Index overnight closure: 4:00 PM EST -> 9:30 AM EST next day = 17.5 hours closed
    const idxClose = Date.parse('2026-12-17T20:55:00Z'); // Thu 3:55 PM EST
    const idxOpen = Date.parse('2026-12-18T14:35:00Z'); // Fri 9:35 AM EST
    const idxNight = measureOpenInterval(idxClose, idxOpen, 'index');
    expect(idxNight.closedMs).toBe(17.5 * 3600_000);
    expect(idxNight.openMs).toBe(10 * 60_000);

    // Crypto is always open 24/7
    const cryptoRes = measureOpenInterval(friPost, sunOvn, 'crypto');
    expect(cryptoRes.closedMs).toBe(0);
    expect(cryptoRes.openMs).toBe(sunOvn - friPost);
  });

  it('keeps weekday 1D equity charts (including stitched overnight tick) proportional with zero breaks', () => {
    const preStart = Date.parse('2026-12-17T09:00:00Z'); // Thu 4:00 AM EST
    const postEnd = Date.parse('2026-12-18T00:55:00Z'); // Thu 7:55 PM EST
    const ovnTick = Date.parse('2026-12-18T04:20:00Z'); // Thu 11:20 PM EST (3h25m after postEnd)

    const timestamps = [...stepRange(preStart, postEnd, 5 * 60_000), ovnTick];
    const points = makePoints(timestamps, 'equity');
    const timeline = buildChartTimeline(points, '1D', 'equity');

    expect(timeline.breaks).toEqual([]);
    expect(timeline.totalSpan).toBe(ovnTick - preStart);
    // Overnight tick keeps its real ~17.7% width rather than collapsing to 1/65th of the chart
    const postNorm = timeline.toNormalized(postEnd);
    expect(1 - postNorm).toBeCloseTo((ovnTick - postEnd) / (ovnTick - preStart), 5);
  });

  it('collapses the 48h weekend closure on Sunday evening 1D reopen while keeping Friday uncrushed', () => {
    const friPre = Date.parse('2026-12-18T09:00:00Z'); // Fri 4:00 AM EST
    const friPost = Date.parse('2026-12-19T00:55:00Z'); // Fri 7:55 PM EST
    const sunOvn = Date.parse('2026-12-21T04:20:00Z'); // Sun 11:20 PM EST

    const timestamps = [...stepRange(friPre, friPost, 5 * 60_000), sunOvn];
    const points = makePoints(timestamps, 'equity');
    const timeline = buildChartTimeline(points, '1D', 'equity');

    expect(timeline.breaks).toHaveLength(1);
    const brk = timeline.breaks[0]!;
    expect(brk.beforeTimestamp).toBe(friPost);
    expect(brk.afterTimestamp).toBe(sunOvn);
    expect(brk.removedMs).toBe(48 * 3600_000);

    // Total active time: 15h55m (Fri) + 5m (Fri 19:55-20:00) + 3h20m (Sun 20:00-23:20) = 19h20m
    expect(timeline.totalSpan).toBe((19 * 60 + 20) * 60_000);
    // Friday occupies ~82% (instead of ~24% on a raw linear axis), divider sits right at ~82.8%
    expect(timeline.toNormalized(friPost)).toBeCloseTo((15 * 60 + 55) / (19 * 60 + 20), 4);
    expect(brk.position).toBeCloseTo((16 * 60) / (19 * 60 + 20), 4);
    expect(timeline.toNormalized(sunOvn)).toBe(1);
  });

  it('collapses weekday market holiday closures on 1D charts', () => {
    // Wed Dec 24 half-day ends 5:00 PM EST, market closed Thu Dec 25 (Christmas), reopens Thu 8:20 PM EST
    const wedStart = Date.parse('2026-12-24T14:30:00Z'); // Wed 9:30 AM EST
    const wedEnd = Date.parse('2026-12-24T22:00:00Z'); // Wed 5:00 PM EST
    const thuOvn = Date.parse('2026-12-26T01:20:00Z'); // Thu 8:20 PM EST (27h20m later)

    const points = makePoints([...stepRange(wedStart, wedEnd, 15 * 60_000), thuOvn], 'equity');
    const timeline = buildChartTimeline(points, '1D', 'equity');

    expect(timeline.breaks).toHaveLength(1);
    expect(timeline.totalSpan).toBeLessThan(8 * 3600_000);
    expect(timeline.toNormalized(wedEnd)).toBeGreaterThan(0.9);
  });

  it('collapses 49h FX/commodity weekend closure on Sunday evening 1D reopen', () => {
    const friStart = Date.parse('2026-12-18T14:00:00Z'); // Fri 9:00 AM EST
    const friClose = Date.parse('2026-12-18T21:45:00Z'); // Fri 4:45 PM EST
    const sunReopen = Date.parse('2026-12-20T23:30:00Z'); // Sun 6:30 PM EST
    const sunLater = Date.parse('2026-12-21T01:00:00Z'); // Sun 8:00 PM EST

    const points = makePoints(
      [...stepRange(friStart, friClose, 15 * 60_000), sunReopen, sunLater],
      'commodity',
    );
    const timeline = buildChartTimeline(points, '1D', 'commodity');

    expect(timeline.breaks).toHaveLength(1);
    expect(timeline.breaks[0]!.removedMs).toBe(49 * 3600_000);
    // 8h (Fri 9a-5p) + 2h (Sun 6p-8p) = 10h compressed span
    expect(timeline.totalSpan).toBe(10 * 3600_000);
  });

  it('keeps 24/7 crypto linear with zero breaks even when feed gaps occur', () => {
    const t0 = Date.parse('2026-12-19T00:00:00Z');
    const t1 = Date.parse('2026-12-19T01:00:00Z');
    const t2 = Date.parse('2026-12-21T01:00:00Z'); // 48h gap
    const points = makePoints([t0, t1, t2], 'crypto');

    const timeline = buildChartTimeline(points, '5D', 'crypto');
    expect(timeline.breaks).toEqual([]);
    expect(timeline.totalSpan).toBe(t2 - t0);
    expect(timeline.toNormalized(t1)).toBeCloseTo((t1 - t0) / (t2 - t0), 6);
  });

  it('collapses nightly and weekend gaps on 5D intraday equity charts with clean day dividers', () => {
    // Thu 4:00a-8:00p, Fri 4:00a-8:00p, Mon 4:00a-8:00p (15m bars)
    const thuBars = stepRange(
      Date.parse('2026-12-17T09:00:00Z'),
      Date.parse('2026-12-18T00:45:00Z'),
      15 * 60_000,
    );
    const friBars = stepRange(
      Date.parse('2026-12-18T09:00:00Z'),
      Date.parse('2026-12-19T00:45:00Z'),
      15 * 60_000,
    );
    const monBars = stepRange(
      Date.parse('2026-12-21T09:00:00Z'),
      Date.parse('2026-12-22T00:45:00Z'),
      15 * 60_000,
    );
    const points = makePoints([...thuBars, ...friBars, ...monBars], 'equity');
    const timeline = buildChartTimeline(points, '5D', 'equity');

    // Two collapsed gaps: Thu->Fri night and Fri->Mon weekend
    expect(timeline.breaks).toHaveLength(2);
    // Each of the 3 trading days should occupy ~1/3 of the X-axis (no 40% weekend void)
    expect(timeline.breaks[0]!.position).toBeCloseTo(1 / 3, 2);
    expect(timeline.breaks[1]!.position).toBeCloseTo(2 / 3, 2);

    // Trailing 3h live weekday overnight tick on 5D compresses gap without adding a closure divider
    const monLateOvn = Date.parse('2026-12-22T03:45:00Z'); // Mon 10:45 PM EST (3h after Mon 7:45 PM)
    const withTail = makePoints([...thuBars, ...friBars, ...monBars, monLateOvn], 'equity');
    const tailTimeline = buildChartTimeline(withTail, '5D', 'equity');
    expect(tailTimeline.breaks).toHaveLength(2);
  });

  it('leaves uniform Demo-style 5D series untouched with zero breaks', () => {
    const start = Date.parse('2026-12-13T04:20:00Z');
    const end = Date.parse('2026-12-18T04:20:00Z');
    const step = Math.floor((end - start) / 79);
    const points = makePoints(stepRange(start, end, step), 'equity');

    const timeline = buildChartTimeline(points, '5D', 'equity');
    expect(timeline.breaks).toEqual([]);
  });

  it('smooths weekend and holiday gaps on 1M-1Y daily charts without cluttering with dividers', () => {
    // Mon Dec 14..Fri Dec 18, skip Sat/Sun, Mon Dec 21..Wed Dec 23, skip Thu Dec 24/Fri Dec 25, Mon Dec 28
    const dailyTimestamps = [
      Date.parse('2026-12-14T21:00:00Z'),
      Date.parse('2026-12-15T21:00:00Z'),
      Date.parse('2026-12-16T21:00:00Z'),
      Date.parse('2026-12-17T21:00:00Z'),
      Date.parse('2026-12-18T21:00:00Z'),
      Date.parse('2026-12-21T21:00:00Z'), // 3d weekend gap
      Date.parse('2026-12-22T21:00:00Z'),
      Date.parse('2026-12-23T21:00:00Z'),
      Date.parse('2026-12-28T21:00:00Z'), // 5d holiday+weekend gap
    ];
    const points = makePoints(dailyTimestamps, 'equity');
    const timeline = buildChartTimeline(points, '1M', 'equity');

    expect(timeline.breaks).toEqual([]);
    // All 8 consecutive trading-day steps become equal (1 day each)
    for (let i = 1; i < points.length; i++) {
      expect(timeline.positions[i]! - timeline.positions[i - 1]!).toBe(24 * 3600_000);
    }
  });

  it('keeps 5Y and MAX ranges linear and handles degenerate 0/1-point inputs safely', () => {
    const pts = makePoints(
      [Date.parse('2021-01-01T00:00:00Z'), Date.parse('2026-01-01T00:00:00Z')],
      'equity',
    );
    const fiveY = buildChartTimeline(pts, '5Y', 'equity');
    expect(fiveY.breaks).toEqual([]);
    expect(fiveY.toNormalized(pts[0]!.timestamp - 1000)).toBe(0);
    expect(fiveY.toNormalized(pts[1]!.timestamp + 1000)).toBe(1);

    expect(buildChartTimeline([], '1D', 'equity').toNormalized(123)).toBe(0);
    expect(buildChartTimeline([pts[0]!], '1D', 'equity').positions).toEqual([0]);
  });
});
