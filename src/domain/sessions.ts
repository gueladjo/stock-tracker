import type { AssetClass, ChartPoint, SessionBand, TradingSession } from './types';

export interface EasternTimeParts {
  /** 0 = Sun, 1 = Mon, ..., 6 = Sat */
  dayOfWeek: number;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  minutesSinceMidnight: number;
  tzShort: string;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const etFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZoneName: 'short',
});

/**
 * Convert a UTC epoch timestamp (ms) into DST-aware US Eastern Time components.
 */
export function getEasternTimeParts(timestampMs: number): EasternTimeParts {
  const parts = etFormatter.formatToParts(new Date(timestampMs));
  let weekday = 'Mon';
  let year = 2026;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let tzShort = 'ET';

  for (const part of parts) {
    if (part.type === 'weekday') weekday = part.value;
    else if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'minute') minute = Number(part.value);
    else if (part.type === 'timeZoneName') tzShort = part.value;
  }

  return {
    dayOfWeek: WEEKDAY_MAP[weekday] ?? 1,
    year,
    month,
    day,
    hour,
    minute,
    minutesSinceMidnight: hour * 60 + minute,
    tzShort,
  };
}

/**
 * Classify a UTC timestamp (ms) into its market session based on asset class and US Eastern Time.
 *
 * US 23/5 Equity / ETF schedule (ET):
 * - Overnight (Blue Ocean ATS / 23h NMS): Sun 20:00 -> Mon 04:00, and Mon–Thu 20:00 -> next day 04:00
 * - Pre-market: Mon–Fri 04:00 -> 09:30
 * - Regular: Mon–Fri 09:30 -> 16:00
 * - After-hours: Mon–Fri 16:00 -> 20:00
 * - Closed: Fri 20:00 -> Sun 20:00
 */
export function classifyTradingSession(timestampMs: number, assetClass: AssetClass): TradingSession {
  if (assetClass === 'crypto') return 'continuous';

  const et = getEasternTimeParts(timestampMs);
  const { dayOfWeek, minutesSinceMidnight: mins } = et;

  if (assetClass === 'fx' || assetClass === 'commodity') {
    if (dayOfWeek === 6) return 'closed';
    if (dayOfWeek === 0) return mins >= 18 * 60 ? 'continuous' : 'closed';
    if (dayOfWeek === 5) return mins < 17 * 60 ? 'continuous' : 'closed';
    return 'continuous';
  }

  if (assetClass === 'index') {
    if (dayOfWeek === 0 || dayOfWeek === 6) return 'closed';
    return mins >= 9 * 60 + 30 && mins < 16 * 60 ? 'regular' : 'closed';
  }

  // US Equity & ETF 23/5 schedule
  if (dayOfWeek === 6) return 'closed';
  if (dayOfWeek === 0) return mins >= 20 * 60 ? 'overnight' : 'closed';

  if (mins < 4 * 60) return 'overnight';
  if (mins < 9 * 60 + 30) return 'pre';
  if (mins < 16 * 60) return 'regular';
  if (mins < 20 * 60) return 'post';

  // >= 20:00 ET: Friday closes for weekend; Mon-Thu roll into overnight session
  return dayOfWeek === 5 ? 'closed' : 'overnight';
}

export function isSessionActive(session: TradingSession): boolean {
  return session !== 'closed';
}

export function sessionDisplayLabel(session: TradingSession, assetClass: AssetClass): string {
  switch (session) {
    case 'overnight':
      return 'Overnight · 23/5';
    case 'pre':
      return 'Pre-market';
    case 'regular':
      return 'Regular hours';
    case 'post':
      return 'After-hours';
    case 'continuous':
      return assetClass === 'crypto' ? '24/7 Live' : '24/5 Globex';
    case 'closed':
      return 'Market closed';
  }
}

export function sessionShortLabel(session: TradingSession): string {
  switch (session) {
    case 'overnight':
      return 'Overnight';
    case 'pre':
      return 'Pre-market';
    case 'regular':
      return 'Regular';
    case 'post':
      return 'After-hours';
    case 'continuous':
      return '24h';
    case 'closed':
      return 'Closed';
  }
}

export function assetClassLabel(assetClass: AssetClass, supports24h: boolean): string {
  switch (assetClass) {
    case 'equity':
      return supports24h ? 'US Equity · 23/5' : 'Equity';
    case 'etf':
      return supports24h ? 'ETF · 23/5' : 'ETF';
    case 'crypto':
      return 'Crypto · 24/7';
    case 'index':
      return 'Index';
    case 'fx':
      return 'FX · 24/5';
    case 'commodity':
      return 'Commodity · 24/5';
  }
}

/** Threshold above which a jump into overnight (e.g., 19:55 post -> 23:20 stitched overnight) attributes the gap to overnight. */
const OVERNIGHT_LEAD_GAP_MS = 20 * 60_000;

/**
 * Determine whether the transition interval `[prevPt, nextPt]` belongs to the incoming session run
 * rather than extending the outgoing session (single-point trailing/isolated runs, or a multi-bar
 * gap jumping from after-hours into a stitched overnight tick).
 */
export function shouldAttributeTransitionToNextSession(
  points: readonly ChartPoint[],
  nextStartIdx: number,
): boolean {
  if (nextStartIdx <= 0 || nextStartIdx >= points.length) return false;
  const prev = points[nextStartIdx - 1]!;
  const next = points[nextStartIdx]!;
  const isNextSinglePoint =
    nextStartIdx + 1 >= points.length || points[nextStartIdx + 1]!.session !== next.session;
  if (isNextSinglePoint) return true;
  if (next.session === 'overnight' && next.timestamp - prev.timestamp > OVERNIGHT_LEAD_GAP_MS) {
    return true;
  }
  return false;
}

/**
 * Merge consecutive chart points sharing the same session into contiguous background bands.
 */
export function computeSessionBands(points: readonly ChartPoint[]): SessionBand[] {
  if (points.length === 0) return [];
  const bands: SessionBand[] = [];
  let current: SessionBand = {
    session: points[0]!.session,
    startTime: points[0]!.timestamp,
    endTime: points[0]!.timestamp,
  };

  for (let i = 1; i < points.length; i++) {
    const pt = points[i]!;
    if (pt.session === current.session) {
      current.endTime = pt.timestamp;
    } else {
      const prev = points[i - 1]!;
      const leadIntoNext = shouldAttributeTransitionToNextSession(points, i);
      const boundaryTime = leadIntoNext ? prev.timestamp : pt.timestamp;
      current.endTime = boundaryTime;
      bands.push(current);
      current = {
        session: pt.session,
        startTime: boundaryTime,
        endTime: pt.timestamp,
      };
    }
  }
  bands.push(current);
  return bands;
}
