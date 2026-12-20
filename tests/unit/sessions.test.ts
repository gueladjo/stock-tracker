import { describe, expect, it } from 'vitest';
import {
  classifyTradingSession,
  computeSessionBands,
  getEasternTimeParts,
  sessionDisplayLabel,
} from '@/domain/sessions';
import type { ChartPoint } from '@/domain/types';

describe('US 23/5 and multi-asset trading sessions', () => {
  it('classifies US equity sessions across a full 24h EST weekday cycle', () => {
    // Thursday Dec 17, 2026 in EST (UTC-5)
    expect(classifyTradingSession(Date.parse('2026-12-17T07:30:00Z'), 'equity')).toBe('overnight'); // 2:30 AM EST
    expect(classifyTradingSession(Date.parse('2026-12-17T09:00:00Z'), 'equity')).toBe('pre'); // 4:00 AM EST
    expect(classifyTradingSession(Date.parse('2026-12-17T14:29:00Z'), 'equity')).toBe('pre'); // 9:29 AM EST
    expect(classifyTradingSession(Date.parse('2026-12-17T14:30:00Z'), 'equity')).toBe('regular'); // 9:30 AM EST
    expect(classifyTradingSession(Date.parse('2026-12-17T20:59:00Z'), 'equity')).toBe('regular'); // 3:59 PM EST
    expect(classifyTradingSession(Date.parse('2026-12-17T21:00:00Z'), 'equity')).toBe('post'); // 4:00 PM EST
    expect(classifyTradingSession(Date.parse('2026-12-18T00:59:00Z'), 'equity')).toBe('post'); // 7:59 PM EST
    expect(classifyTradingSession(Date.parse('2026-12-18T01:00:00Z'), 'equity')).toBe('overnight'); // 8:00 PM EST Thu
  });

  it('handles DST (EDT UTC-4) accurately in summer', () => {
    // Wednesday July 15, 2026 9:30 AM EDT = 13:30 UTC
    const openEdt = Date.parse('2026-07-15T13:30:00Z');
    const parts = getEasternTimeParts(openEdt);
    expect(parts.hour).toBe(9);
    expect(parts.minute).toBe(30);
    expect(classifyTradingSession(openEdt, 'equity')).toBe('regular');
    expect(classifyTradingSession(Date.parse('2026-07-15T13:25:00Z'), 'equity')).toBe('pre');
  });

  it('closes equities from Friday 8:00 PM ET until Sunday 8:00 PM ET', () => {
    // Friday Dec 18, 2026 7:55 PM EST -> post
    expect(classifyTradingSession(Date.parse('2026-12-19T00:55:00Z'), 'equity')).toBe('post');
    // Friday Dec 18, 2026 8:05 PM EST -> closed
    expect(classifyTradingSession(Date.parse('2026-12-19T01:05:00Z'), 'equity')).toBe('closed');
    // Saturday noon EST -> closed
    expect(classifyTradingSession(Date.parse('2026-12-19T17:00:00Z'), 'equity')).toBe('closed');
    // Sunday Dec 20, 2026 7:30 PM EST -> closed
    expect(classifyTradingSession(Date.parse('2026-12-21T00:30:00Z'), 'equity')).toBe('closed');
    // Sunday Dec 20, 2026 8:05 PM EST -> overnight opens
    expect(classifyTradingSession(Date.parse('2026-12-21T01:05:00Z'), 'equity')).toBe('overnight');
  });

  it('classifies crypto as continuous 24/7, FX/commodities as 24/5, and indices as regular-only', () => {
    const saturdayUtc = Date.parse('2026-12-19T17:00:00Z');
    const sundayEveningUtc = Date.parse('2026-12-20T23:30:00Z'); // Sun 6:30 PM EST
    const weekdayNightUtc = Date.parse('2026-12-18T03:00:00Z'); // Thu 10:00 PM EST

    expect(classifyTradingSession(saturdayUtc, 'crypto')).toBe('continuous');
    expect(classifyTradingSession(saturdayUtc, 'fx')).toBe('closed');
    expect(classifyTradingSession(sundayEveningUtc, 'fx')).toBe('continuous');
    expect(classifyTradingSession(weekdayNightUtc, 'commodity')).toBe('continuous');
    expect(classifyTradingSession(weekdayNightUtc, 'index')).toBe('closed');
  });

  it('merges contiguous session points into bands and gives stitched overnight ticks visible width', () => {
    const points: ChartPoint[] = [
      { timestamp: 100, price: 10, session: 'pre' },
      { timestamp: 200, price: 11, session: 'pre' },
      { timestamp: 300, price: 12, session: 'regular' },
      { timestamp: 400, price: 13, session: 'regular' },
      { timestamp: 500, price: 14, session: 'overnight' },
    ];
    const bands = computeSessionBands(points);
    expect(bands).toEqual([
      { session: 'pre', startTime: 100, endTime: 300 },
      { session: 'regular', startTime: 300, endTime: 400 },
      { session: 'overnight', startTime: 400, endTime: 500 },
    ]);

    // Live Yahoo 1D feed: post bars end at 19:55 ET and overnight ticks arrive hours later
    const post1 = Date.parse('2026-12-17T21:00:00Z');
    const post2 = Date.parse('2026-12-18T00:55:00Z');
    const ovn1 = Date.parse('2026-12-18T04:20:00Z');
    const ovn2 = Date.parse('2026-12-18T04:30:00Z');
    expect(
      computeSessionBands([
        { timestamp: post1, price: 713, session: 'post' },
        { timestamp: post2, price: 715, session: 'post' },
        { timestamp: ovn1, price: 718.4, session: 'overnight' },
      ]),
    ).toEqual([
      { session: 'post', startTime: post1, endTime: post2 },
      { session: 'overnight', startTime: post2, endTime: ovn1 },
    ]);
    expect(
      computeSessionBands([
        { timestamp: post1, price: 713, session: 'post' },
        { timestamp: post2, price: 715, session: 'post' },
        { timestamp: ovn1, price: 718.4, session: 'overnight' },
        { timestamp: ovn2, price: 718.9, session: 'overnight' },
      ]),
    ).toEqual([
      { session: 'post', startTime: post1, endTime: post2 },
      { session: 'overnight', startTime: post2, endTime: ovn2 },
    ]);
  });

  it('produces readable display labels', () => {
    expect(sessionDisplayLabel('overnight', 'equity')).toBe('Overnight · 23/5');
    expect(sessionDisplayLabel('continuous', 'crypto')).toBe('24/7 Live');
  });
});
