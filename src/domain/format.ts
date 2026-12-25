import type { AssetClass, ChartRange, TimezoneMode } from './types';

/**
 * Determine sensible decimal precision for a price given its asset class and magnitude.
 */
export function priceDecimals(price: number, assetClass: AssetClass): number {
  const abs = Math.abs(price);
  if (assetClass === 'fx') return abs < 10 ? 4 : 2;
  if (assetClass === 'crypto') {
    if (abs >= 100) return 2;
    if (abs >= 1) return 3;
    return 4;
  }
  return abs > 0 && abs < 1 ? 4 : 2;
}

export function formatPrice(price: number | undefined, assetClass: AssetClass = 'equity'): string {
  if (price === undefined || !Number.isFinite(price)) return '—';
  const decimals = priceDecimals(price, assetClass);
  return price.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

const COMPACT_CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  CNY: '¥',
  INR: '₹',
  KRW: '₩',
};

export interface CompactPriceParts {
  prefix: string;
  amount: string;
  suffix: string;
}

/**
 * Split a quote price into a compact currency prefix/suffix and formatted tabular amount
 * for dense list rows (e.g., `$718.40`, `₹3,015.50`, `172.10 CAD`, `1.0548` for FX, `6,085.40` for indices).
 */
export function formatCompactPriceParts(
  price: number | undefined,
  assetClass: AssetClass = 'equity',
  currency?: string,
): CompactPriceParts {
  const amount = formatPrice(price, assetClass);
  if (amount === '—' || assetClass === 'index' || assetClass === 'fx' || typeof currency !== 'string') {
    return { prefix: '', amount, suffix: '' };
  }
  const trimmed = currency.trim();
  if (!trimmed) return { prefix: '', amount, suffix: '' };
  const sym = COMPACT_CURRENCY_SYMBOLS[trimmed];
  if (sym) {
    return { prefix: sym, amount, suffix: '' };
  }
  return { prefix: '', amount, suffix: trimmed };
}

export function formatSignedChange(
  change: number | undefined,
  assetClass: AssetClass = 'equity',
  referencePrice?: number,
): string {
  if (change === undefined || !Number.isFinite(change)) return '—';
  const decimals =
    referencePrice !== undefined && Number.isFinite(referencePrice) && referencePrice > 0
      ? priceDecimals(referencePrice, assetClass)
      : priceDecimals(Math.abs(change) < 1 ? 1 : Math.abs(change), assetClass);
  const absFormatted = Math.abs(change).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  if (Number(absFormatted.replace(/,/g, '')) === 0) return absFormatted;
  if (change > 0) return `+${absFormatted}`;
  if (change < 0) return `-${absFormatted}`;
  return absFormatted;
}

export function formatPercent(percent: number | undefined, options: { signed?: boolean } = {}): string {
  if (percent === undefined || !Number.isFinite(percent)) return '—';
  const abs = Math.abs(percent).toFixed(2);
  if (options.signed) {
    if (Number(abs) === 0) return `${abs}%`;
    if (percent > 0) return `+${abs}%`;
    if (percent < 0) return `-${abs}%`;
  }
  return `${abs}%`;
}

export function formatCompactNumber(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1e12) return `${(value / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export function formatRatio(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return '—';
  return value.toFixed(2);
}

export function formatDividendYield(yieldPercent: number | undefined): string {
  if (yieldPercent === undefined || !Number.isFinite(yieldPercent) || yieldPercent <= 0) return '—';
  return `${yieldPercent.toFixed(2)}%`;
}

function isValidDateMs(timestampMs: number): boolean {
  return (
    typeof timestampMs === 'number' &&
    Number.isFinite(timestampMs) &&
    !Number.isNaN(new Date(timestampMs).getTime())
  );
}

export function formatTimestamp(timestampMs: number, tzMode: TimezoneMode = 'et'): string {
  if (!isValidDateMs(timestampMs)) return '—';
  const timeZone = tzMode === 'et' ? 'America/New_York' : undefined;
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(timestampMs));
}

export interface ChartTimeFormatOptions {
  /** Include short weekday on 1D charts that span a closure boundary (e.g. Fri -> Sun overnight). */
  includeWeekday?: boolean;
  /** Include minutes on 5D tooltips so 15-minute bars show exact timestamps. */
  includeMinutes?: boolean;
}

export function formatChartTime(
  timestampMs: number,
  range: ChartRange,
  tzMode: TimezoneMode = 'et',
  options: ChartTimeFormatOptions = {},
): string {
  if (!isValidDateMs(timestampMs)) return '—';
  const timeZone = tzMode === 'et' ? 'America/New_York' : undefined;
  if (range === '1D') {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      ...(options.includeWeekday ? { weekday: 'short' as const } : {}),
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(timestampMs));
  }
  if (range === '5D') {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      ...(options.includeMinutes ? { minute: '2-digit' as const } : {}),
    }).format(new Date(timestampMs));
  }
  if (range === '5Y' || range === 'MAX') {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      month: 'short',
      year: 'numeric',
    }).format(new Date(timestampMs));
  }
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
  }).format(new Date(timestampMs));
}

export function rangePeriodLabel(range: Exclude<ChartRange, '1D'>): string {
  switch (range) {
    case '5D':
      return 'past 5 days';
    case '1M':
      return 'past month';
    case '6M':
      return 'past 6 months';
    case 'YTD':
      return 'YTD';
    case '1Y':
      return 'past year';
    case '5Y':
      return 'past 5 years';
    case 'MAX':
      return 'all time';
  }
}

/**
 * Format the starting date of a multi-day chart baseline (e.g. `Dec 13` for 5D, `Dec 18, 2025` for 1Y).
 */
export function formatRangeBaselineDate(
  timestampMs: number,
  range: Exclude<ChartRange, '1D'>,
  tzMode: TimezoneMode = 'et',
  referenceMs?: number,
): string {
  if (!isValidDateMs(timestampMs)) return '—';
  const timeZone = tzMode === 'et' ? 'America/New_York' : undefined;
  const yearFmt = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric' });
  const sameYear =
    referenceMs !== undefined &&
    isValidDateMs(referenceMs) &&
    yearFmt.format(new Date(timestampMs)) === yearFmt.format(new Date(referenceMs));
  const includeYear =
    range === '6M' || range === 'YTD' || range === '1Y' || range === '5Y' || range === 'MAX' || !sameYear;

  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    ...(includeYear ? { year: 'numeric' as const } : {}),
  }).format(new Date(timestampMs));
}

export function formatRelativeAge(timestampMs: number, nowMs: number): string {
  if (!isValidDateMs(timestampMs) || !isValidDateMs(nowMs)) return '—';
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 15) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

const BADGE_PALETTE = [
  '#1a73e8',
  '#137333',
  '#7c3aed',
  '#d93025',
  '#e37400',
  '#007b83',
  '#c5221f',
  '#3949ab',
] as const;

export function symbolBadgeColor(symbol: string): string {
  let hash = 0;
  for (let i = 0; i < symbol.length; i++) {
    hash = (hash * 31 + symbol.charCodeAt(i)) >>> 0;
  }
  return BADGE_PALETTE[hash % BADGE_PALETTE.length]!;
}

export function symbolMonogram(symbol: string): string {
  const cleaned = symbol.replace(/^\^/, '').replace(/-USD$|=F$|=X$/i, '');
  return cleaned.slice(0, 4).toUpperCase();
}
