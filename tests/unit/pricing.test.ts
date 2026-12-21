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

  it('avoids mixing prices across mismatched quote and fallback chart sources', () => {
    const demoFallbackSeries: ChartSeries = {
      ...oneYearSeries,
      source: 'demo',
      points: [
        { timestamp: Date.parse('2025-12-18T21:00:00Z'), price: 500.0, session: 'regular' },
        { timestamp: regTime, price: 600.0, session: 'regular' },
      ],
    };
    const perf = resolveRangePerformance(metaQuote, '1Y', demoFallbackSeries, false);
    expect(perf.status).toBe('ready');
    expect(perf.endPrice).toBe(600.0);
    expect(perf.change).toBeCloseTo(100.0, 4);
    expect(perf.changePercent).toBeCloseTo(20.0, 4);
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
