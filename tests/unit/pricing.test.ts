import { describe, expect, it } from 'vitest';
import { resolveQuote } from '@/domain/pricing';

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
