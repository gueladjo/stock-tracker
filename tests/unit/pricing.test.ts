import { describe, expect, it } from 'vitest';
import {
  alignChartSeriesPoints,
  isChartSeriesStale,
  resolveQuote,
  resolveRangePerformance,
} from '@/domain/pricing';
import type { ChartSeries } from '@/domain/types';

describe('resolveQuote headline 24h pricing', () => {
  const regTime = Date.parse('2026-12-17T21:00:00Z'); // 4:00 PM EST
  const postTime = Date.parse('2026-12-18T00:59:00Z'); // 7:59 PM EST
  const ovnTime = Date.parse('2026-12-18T04:20:00Z'); // 11:20 PM EST

  it('prioritizes overnight 23/5 price as headline when it is freshest while keeping regular close', () => {
    const q = resolveQuote(
      {
        symbol: 'META',
        name: 'Meta Platforms Inc',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 703.8,
        regularPrice: 712.46,
        regularTime: regTime,
        postMarketPrice: 715.0,
        postMarketTime: postTime,
        overnightPrice: 718.4,
        overnightTime: ovnTime,
        source: 'worker',
        fetchedAt: ovnTime,
      },
      ovnTime,
    );

    expect(q.livePrice).toBe(718.4);
    expect(q.activeSession).toBe('overnight');
    expect(q.venueLabel).toBe('Blue Ocean ATS · 23/5');
    expect(q.liveChange).toBeCloseTo(14.6, 2);
    expect(q.liveChangePercent).toBeCloseTo((14.6 / 703.8) * 100, 2);

    // Regular close remains intact for the secondary breakdown strip
    expect(q.regularPrice).toBe(712.46);
    expect(q.regularChange).toBeCloseTo(8.66, 2);
    expect(q.postMarketPrice).toBe(715.0);
  });

  it('uses after-hours price when overnight is absent', () => {
    const q = resolveQuote(
      {
        symbol: 'AAPL',
        name: 'Apple Inc',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 328.72,
        regularPrice: 337.76,
        regularTime: regTime,
        postMarketPrice: 339.1,
        postMarketTime: postTime,
        source: 'worker',
        fetchedAt: postTime,
      },
      postTime,
    );

    expect(q.livePrice).toBe(339.1);
    expect(q.activeSession).toBe('post');
  });

  it('keeps regular session price when it is newer than an older pre-market quote', () => {
    const preTime = Date.parse('2026-12-17T13:30:00Z');
    const midday = Date.parse('2026-12-17T18:00:00Z');
    const q = resolveQuote(
      {
        symbol: 'NVDA',
        name: 'NVIDIA Corp',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 137.78,
        regularPrice: 141.22,
        regularTime: midday,
        preMarketPrice: 139.5,
        preMarketTime: preTime,
        source: 'worker',
        fetchedAt: midday,
      },
      midday,
    );

    expect(q.livePrice).toBe(141.22);
    expect(q.activeSession).toBe('regular');
  });

  it('marks crypto quotes as continuous 24/7', () => {
    const q = resolveQuote(
      {
        symbol: 'BTC-USD',
        name: 'Bitcoin USD',
        exchange: 'KRAKEN',
        currency: 'USD',
        assetClass: 'crypto',
        supports24h: true,
        previousClose: 98000,
        regularPrice: 101000,
        regularTime: ovnTime,
        source: 'kraken',
        fetchedAt: ovnTime,
      },
      ovnTime,
    );

    expect(q.activeSession).toBe('continuous');
    expect(q.venueLabel).toBe('Kraken · 24/7');
    expect(q.livePrice).toBe(101000);
    expect(q.liveChange).toBe(3000);
  });

  it('marks equities as closed on Saturday even when upstream omits marketStateHint', () => {
    const fridayPost = Date.parse('2026-12-19T00:50:00Z'); // Fri Dec 18, 7:50 PM EST
    const saturdayNoon = Date.parse('2026-12-19T17:00:00Z'); // Sat Dec 19, 12:00 PM EST
    const q = resolveQuote(
      {
        symbol: 'META',
        name: 'Meta Platforms Inc',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 703.8,
        regularPrice: 712.46,
        regularTime: Date.parse('2026-12-18T21:00:00Z'),
        postMarketPrice: 715.0,
        postMarketTime: fridayPost,
        source: 'worker',
        fetchedAt: saturdayNoon,
      },
      saturdayNoon,
    );

    expect(q.livePrice).toBe(715.0);
    expect(q.activeSession).toBe('closed');
    expect(q.venueLabel).toContain('Last trade: After-hours');
  });

  it('aligns crypto 24h reference baseline with upstream rolling 24h change while preserving UTC day open', () => {
    const q = resolveQuote(
      {
        symbol: 'XRP-USD',
        name: 'XRP USD',
        exchange: 'CCC',
        currency: 'USD',
        assetClass: 'crypto',
        supports24h: true,
        open: 0.7936,
        previousClose: 0.7936,
        regularPrice: 0.7864,
        regularChange: -0.0056,
        regularChangePercent: -0.70707,
        regularTime: ovnTime,
        source: 'worker',
        fetchedAt: ovnTime,
      },
      ovnTime,
    );

    expect(q.livePrice).toBe(0.7864);
    expect(q.liveChange).toBeCloseTo(-0.0056, 6);
    expect(q.previousClose).toBeCloseTo(0.792, 6);
    expect(q.livePrice - q.previousClose).toBeCloseTo(q.liveChange, 6);
    expect(q.open).toBe(0.7936);
  });

  it('does not promote stale extended prices lacking timestamps over regular hours, unless marketStateHint matches', () => {
    const midday = Date.parse('2026-12-17T16:30:00Z'); // Thu 11:30 AM EST
    const regularQuote = resolveQuote(
      {
        symbol: 'META',
        name: 'Meta Platforms Inc',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 703.8,
        regularPrice: 720.0,
        regularTime: midday,
        overnightPrice: 705.0,
        overnightTime: undefined,
        postMarketPrice: 710.0,
        postMarketTime: undefined,
        marketStateHint: 'REGULAR',
        source: 'worker',
        fetchedAt: midday,
      },
      midday,
    );
    expect(regularQuote.livePrice).toBe(720.0);
    expect(regularQuote.activeSession).toBe('regular');
    expect(regularQuote.overnightPrice).toBe(705.0);

    const hintedOvernight = resolveQuote(
      {
        symbol: 'META',
        name: 'Meta Platforms Inc',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 703.8,
        regularPrice: 712.46,
        regularTime: regTime,
        overnightPrice: 718.4,
        overnightTime: undefined,
        marketStateHint: 'POSTPOST',
        source: 'worker',
        fetchedAt: ovnTime,
      },
      ovnTime,
    );
    expect(hintedOvernight.livePrice).toBe(718.4);
    expect(hintedOvernight.activeSession).toBe('overnight');
  });

  it('keeps unknown regular trade time distinct from fetch time so timestamped overnight trades win without promoting stale extended ticks', () => {
    const fetchNow = Date.parse('2026-12-18T04:20:00Z'); // Thu 11:20 PM EST (overnight)

    // Missing regularTime + timestamped overnight trade 1 minute earlier -> overnight wins while preserving regularPrice/previousClose
    const freshOvernight = resolveQuote(
      {
        symbol: 'META',
        name: 'Meta Platforms Inc',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 98,
        regularPrice: 100,
        regularTime: undefined,
        overnightPrice: 112,
        overnightTime: fetchNow - 60_000,
        marketStateHint: 'POSTPOST',
        source: 'worker',
        fetchedAt: fetchNow,
      },
      fetchNow,
    );
    expect(freshOvernight.livePrice).toBe(112);
    expect(freshOvernight.activeSession).toBe('overnight');
    expect(freshOvernight.regularPrice).toBe(100);
    expect(freshOvernight.previousClose).toBe(98);

    // Same case without marketStateHint during overnight session -> timestamped overnight still wins
    const unhintedOvernight = resolveQuote(
      {
        symbol: 'META',
        name: 'Meta Platforms Inc',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 98,
        regularPrice: 100,
        regularTime: undefined,
        overnightPrice: 112,
        overnightTime: fetchNow - 60_000,
        source: 'worker',
        fetchedAt: fetchNow,
      },
      fetchNow,
    );
    expect(unhintedOvernight.livePrice).toBe(112);
    expect(unhintedOvernight.activeSession).toBe('overnight');

    // Stale prior-day overnight trade (24h old) does NOT override regularPrice when regularTime is missing
    const stalePriorDay = resolveQuote(
      {
        symbol: 'META',
        name: 'Meta Platforms Inc',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 98,
        regularPrice: 100,
        regularTime: undefined,
        overnightPrice: 112,
        overnightTime: fetchNow - 24 * 3600_000,
        source: 'worker',
        fetchedAt: fetchNow,
      },
      fetchNow,
    );
    expect(stalePriorDay.livePrice).toBe(100);
    expect(stalePriorDay.activeSession).toBe('regular');

    // During regular hours, a prior overnight trade does NOT beat un-timestamped regular
    const middayNow = Date.parse('2026-12-17T16:30:00Z'); // Thu 11:30 AM EST
    const regularHours = resolveQuote(
      {
        symbol: 'META',
        name: 'Meta Platforms Inc',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 98,
        regularPrice: 105,
        regularTime: undefined,
        overnightPrice: 112,
        overnightTime: Date.parse('2026-12-17T07:00:00Z'), // 2:00 AM EST earlier today
        source: 'worker',
        fetchedAt: middayNow,
      },
      middayNow,
    );
    expect(regularHours.livePrice).toBe(105);
    expect(regularHours.activeSession).toBe('regular');

    // When regularTime IS known and genuinely newer than overnightTime, regular wins
    const newerRegular = resolveQuote(
      {
        symbol: 'META',
        name: 'Meta Platforms Inc',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 98,
        regularPrice: 105,
        regularTime: middayNow,
        overnightPrice: 112,
        overnightTime: middayNow - 3 * 3600_000,
        source: 'worker',
        fetchedAt: middayNow,
      },
      middayNow,
    );
    expect(newerRegular.livePrice).toBe(105);
    expect(newerRegular.activeSession).toBe('regular');
  });
});

describe('resolveRangePerformance and chart series alignment', () => {
  const regTime = Date.parse('2026-12-17T21:00:00Z');
  const ovnTime = Date.parse('2026-12-18T04:20:00Z');

  const metaQuote = resolveQuote(
    {
      symbol: 'META',
      name: 'Meta Platforms Inc',
      exchange: 'NASDAQ',
      currency: 'USD',
      assetClass: 'equity',
      supports24h: true,
      previousClose: 703.8,
      regularPrice: 712.46,
      regularTime: regTime,
      overnightPrice: 718.4,
      overnightTime: ovnTime,
      source: 'worker',
      fetchedAt: ovnTime,
    },
    ovnTime,
  );

  const oneYearSeries: ChartSeries = {
    symbol: 'META',
    range: '1Y',
    currency: 'USD',
    previousClose: 550.0,
    points: [
      { timestamp: Date.parse('2025-12-18T21:00:00Z'), price: 550.0, session: 'regular' },
      { timestamp: Date.parse('2026-06-18T20:00:00Z'), price: 640.0, session: 'regular' },
      { timestamp: regTime, price: 712.46, session: 'regular' },
    ],
    sessionBands: [],
    source: 'worker',
    fetchedAt: ovnTime,
  };

  it('keeps 1D bound to liveChange and previousClose regardless of chart series', () => {
    const perf = resolveRangePerformance(metaQuote, '1D', oneYearSeries, true);
    expect(perf.status).toBe('ready');
    expect(perf.range).toBe('1D');
    expect(perf.change).toBeCloseTo(14.6, 4);
    expect(perf.changePercent).toBeCloseTo((14.6 / 703.8) * 100, 4);
    expect(perf.baselinePrice).toBe(703.8);
    expect(perf.endPrice).toBe(718.4);
    expect(perf.isPositive).toBe(true);
  });

  it('computes multi-day period change from chart start price to same-source livePrice', () => {
    const perf = resolveRangePerformance(metaQuote, '1Y', oneYearSeries, false);
    expect(perf.status).toBe('ready');
    expect(perf.baselinePrice).toBe(550.0);
    expect(perf.baselineTimestamp).toBe(Date.parse('2025-12-18T21:00:00Z'));
    expect(perf.endPrice).toBe(718.4);
    expect(perf.change).toBeCloseTo(168.4, 4);
    expect(perf.changePercent).toBeCloseTo((168.4 / 550.0) * 100, 4);
    expect(perf.isPositive).toBe(true);

    // Negative multi-day period while 1D is positive
    const downSeries: ChartSeries = {
      ...oneYearSeries,
      range: '5D',
      points: [
        { timestamp: Date.parse('2026-12-12T21:00:00Z'), price: 750.0, session: 'regular' },
        { timestamp: regTime, price: 712.46, session: 'regular' },
      ],
    };
    const downPerf = resolveRangePerformance(metaQuote, '5D', downSeries, false);
    expect(downPerf.status).toBe('ready');
    expect(downPerf.change).toBeCloseTo(-31.6, 4);
    expect(downPerf.changePercent).toBeCloseTo((-31.6 / 750.0) * 100, 4);
    expect(downPerf.isPositive).toBe(false);
  });

  it('reports loading for stale/mismatched multi-day series and unavailable for sparse series', () => {
    expect(resolveRangePerformance(metaQuote, '1Y', oneYearSeries, true).status).toBe('loading');
    expect(resolveRangePerformance(metaQuote, '5D', oneYearSeries, false).status).toBe('loading');
    expect(resolveRangePerformance(metaQuote, '1Y', { ...oneYearSeries, symbol: 'AAPL' }, false).status).toBe(
      'loading',
    );
    expect(resolveRangePerformance(metaQuote, '1Y', { ...oneYearSeries, points: [] }, false).status).toBe(
      'unavailable',
    );
    expect(isChartSeriesStale(oneYearSeries, 'META', '1Y', false, 'worker')).toBe(false);
    expect(isChartSeriesStale(oneYearSeries, 'META', '1M', false, 'worker')).toBe(true);
    expect(isChartSeriesStale({ ...oneYearSeries, source: 'demo' }, 'META', '1Y', true, 'worker')).toBe(true);
  });

  it('withholds multi-day period return when quote and fallback chart come from mismatched sources', () => {
    const demoFallbackSeries: ChartSeries = {
      ...oneYearSeries,
      source: 'demo',
      points: [
        { timestamp: Date.parse('2025-12-18T21:00:00Z'), price: 500.0, session: 'regular' },
        { timestamp: regTime, price: 600.0, session: 'regular' },
      ],
    };
    const perf = resolveRangePerformance(metaQuote, '1Y', demoFallbackSeries, false);
    expect(perf.status).toBe('unavailable');

    // Same-source Demo quote + Demo chart continues to compute period return normally
    const demoQuote = { ...metaQuote, source: 'demo' as const };
    const demoPerf = resolveRangePerformance(demoQuote, '1Y', demoFallbackSeries, false);
    expect(demoPerf.status).toBe('ready');
    expect(demoPerf.endPrice).toBe(718.4);
    expect(demoPerf.change).toBeCloseTo(218.4, 4);
  });

  it('reconciles a single chart/headline endpoint when quote timestamp is older, equal, or newer than the last bar', () => {
    const barEnd = Date.parse('2026-12-17T21:00:00Z');
    const risingSeries: ChartSeries = {
      symbol: 'META',
      range: '1Y',
      currency: 'USD',
      previousClose: 100,
      points: [
        { timestamp: Date.parse('2025-12-18T21:00:00Z'), price: 100, session: 'regular' },
        { timestamp: barEnd, price: 110, session: 'regular' },
      ],
      sessionBands: [],
      source: 'worker',
      fetchedAt: barEnd,
    };

    // Older / cached quote (5 minutes before last bar) must NOT invert rising chart (+10%) to -10%
    const olderQuote = resolveQuote(
      {
        symbol: 'META',
        name: 'Meta Platforms Inc',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 95,
        regularPrice: 90,
        regularTime: barEnd - 5 * 60_000,
        source: 'worker',
        fetchedAt: barEnd - 5 * 60_000,
        cached: true,
      },
      barEnd - 5 * 60_000,
    );
    const alignedOlder = alignChartSeriesPoints(risingSeries, olderQuote);
    const perfOlder = resolveRangePerformance(olderQuote, '1Y', risingSeries, false);
    expect(alignedOlder[alignedOlder.length - 1]!.price).toBe(110);
    expect(perfOlder.status).toBe('ready');
    expect(perfOlder.endPrice).toBe(110);
    expect(perfOlder.endTimestamp).toBe(barEnd);
    expect(perfOlder.change).toBeCloseTo(10, 4);
    expect(perfOlder.changePercent).toBeCloseTo(10, 4);
    expect(perfOlder.isPositive).toBe(true);
    expect(perfOlder.quoteLagsChart).toBe(true);

    // Equal timestamp replaces last bar price and does not flag quoteLagsChart
    const equalQuote = { ...olderQuote, livePrice: 112, liveTimestamp: barEnd, cached: false };
    const alignedEqual = alignChartSeriesPoints(risingSeries, equalQuote);
    const perfEqual = resolveRangePerformance(equalQuote, '1Y', risingSeries, false);
    expect(alignedEqual.length).toBe(2);
    expect(alignedEqual[1]!.price).toBe(112);
    expect(perfEqual.endPrice).toBe(112);
    expect(perfEqual.changePercent).toBeCloseTo(12, 4);
    expect(perfEqual.quoteLagsChart).toBe(false);

    // Newer timestamp appends live point and uses it for both chart and headline
    const newerQuote = { ...olderQuote, livePrice: 115, liveTimestamp: barEnd + 60_000, cached: false };
    const alignedNewer = alignChartSeriesPoints(risingSeries, newerQuote);
    const perfNewer = resolveRangePerformance(newerQuote, '1Y', risingSeries, false);
    expect(alignedNewer.length).toBe(3);
    expect(alignedNewer[2]!.price).toBe(115);
    expect(perfNewer.endPrice).toBe(115);
    expect(perfNewer.endTimestamp).toBe(barEnd + 60_000);
    expect(perfNewer.changePercent).toBeCloseTo(15, 4);
    expect(perfNewer.quoteLagsChart).toBe(false);
  });

  it('preserves verified 16:00 ET regular closing prints in winter (EST) and summer (EDT) while keeping after-hours post', () => {
    // Winter EST: 15:55 EST = 20:55Z, 16:00 EST = 21:00Z, 16:05 EST = 21:05Z
    const estClose = Date.parse('2026-12-17T21:00:00Z');
    const winterSeries: ChartSeries = {
      symbol: 'META',
      range: '1D',
      currency: 'USD',
      previousClose: 703.8,
      points: [
        { timestamp: estClose - 5 * 60_000, price: 711.9, session: 'regular' },
        { timestamp: estClose, price: 712.46, session: 'post' },
        { timestamp: estClose + 5 * 60_000, price: 713.1, session: 'post' },
      ],
      sessionBands: [],
      source: 'worker',
      fetchedAt: estClose + 5 * 60_000,
    };
    const alignedWinter = alignChartSeriesPoints(winterSeries, metaQuote);
    expect(alignedWinter.filter((p) => p.session === 'regular').map((p) => p.price)).toEqual([711.9, 712.46]);
    expect(alignedWinter[2]!.session).toBe('post');

    // Summer EDT: 15:55 EDT = 19:55Z, 16:00 EDT = 20:00Z, 16:05 EDT = 20:05Z
    const edtClose = Date.parse('2026-07-15T20:00:00Z');
    const summerQuote = resolveQuote(
      {
        symbol: 'AAPL',
        name: 'Apple Inc',
        exchange: 'NASDAQ',
        currency: 'USD',
        assetClass: 'equity',
        supports24h: true,
        previousClose: 220,
        regularPrice: 225,
        regularTime: edtClose,
        postMarketPrice: 226,
        postMarketTime: edtClose + 5 * 60_000,
        source: 'worker',
        fetchedAt: edtClose + 5 * 60_000,
      },
      edtClose + 5 * 60_000,
    );
    const summerSeries: ChartSeries = {
      symbol: 'AAPL',
      range: '1D',
      currency: 'USD',
      previousClose: 220,
      points: [
        { timestamp: edtClose - 5 * 60_000, price: 224.5, session: 'regular' },
        { timestamp: edtClose, price: 225, session: 'post' },
        { timestamp: edtClose + 5 * 60_000, price: 226, session: 'post' },
      ],
      sessionBands: [],
      source: 'worker',
      fetchedAt: edtClose + 5 * 60_000,
    };
    const alignedSummer = alignChartSeriesPoints(summerSeries, summerQuote);
    expect(alignedSummer.filter((p) => p.session === 'regular').map((p) => p.price)).toEqual([224.5, 225]);
    expect(alignedSummer[2]!.session).toBe('post');

    // Extended-only series (no 16:00 closing print) remains 0 regular points
    const extOnlySeries: ChartSeries = {
      ...summerSeries,
      points: [
        { timestamp: edtClose + 5 * 60_000, price: 225.5, session: 'post' },
        { timestamp: edtClose + 10 * 60_000, price: 226.0, session: 'post' },
      ],
    };
    expect(alignChartSeriesPoints(extOnlySeries, summerQuote).filter((p) => p.session === 'regular')).toEqual(
      [],
    );
  });

  it('aligns final chart point to newer same-source livePrice across multi-day ranges', () => {
    const aligned = alignChartSeriesPoints(oneYearSeries, metaQuote);
    expect(aligned.length).toBe(4);
    expect(aligned[aligned.length - 1]).toEqual({
      timestamp: ovnTime,
      price: 718.4,
      session: 'overnight',
    });

    // Does not append when sources differ
    const demoSeries: ChartSeries = { ...oneYearSeries, source: 'demo' };
    expect(alignChartSeriesPoints(demoSeries, metaQuote)).toBe(demoSeries.points);
  });
});
