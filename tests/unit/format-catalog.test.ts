import { describe, expect, it } from 'vitest';
import {
  fallbackTradableInfo,
  getCatalogByAssetClass,
  getRelatedSymbols,
  inferAssetClassFromSymbol,
  searchCatalog,
} from '@/domain/catalog';
import {
  formatChartTime,
  formatCompactNumber,
  formatCompactPriceParts,
  formatDividendYield,
  formatPercent,
  formatPrice,
  formatRangeBaselineDate,
  formatRatio,
  formatSignedChange,
  rangePeriodLabel,
  symbolMonogram,
} from '@/domain/format';

describe('formatters and catalog', () => {
  it('formats equity, crypto, and FX prices with appropriate decimal precision', () => {
    expect(formatPrice(712.46, 'equity')).toBe('712.46');
    expect(formatPrice(1.0548, 'fx')).toBe('1.0548');
    expect(formatPrice(0.3715, 'crypto')).toBe('0.3715');
    expect(formatPrice(101640.5, 'crypto')).toBe('101,640.50');
    expect(formatPrice(undefined, 'equity')).toBe('—');

    expect(formatCompactPriceParts(718.4, 'equity', 'USD')).toEqual({
      prefix: '$',
      amount: '718.40',
      suffix: '',
    });
    expect(formatCompactPriceParts(3015.5, 'equity', 'INR')).toEqual({
      prefix: '₹',
      amount: '3,015.50',
      suffix: '',
    });
    expect(formatCompactPriceParts(172.1, 'equity', 'CAD')).toEqual({
      prefix: '',
      amount: '172.10',
      suffix: 'CAD',
    });
    expect(formatCompactPriceParts(2540, 'equity', 'GBp')).toEqual({
      prefix: '',
      amount: '2,540.00',
      suffix: 'GBp',
    });
    expect(formatCompactPriceParts(1.0548, 'fx', 'USD')).toEqual({
      prefix: '',
      amount: '1.0548',
      suffix: '',
    });
    expect(formatCompactPriceParts(6085.4, 'index', 'USD')).toEqual({
      prefix: '',
      amount: '6,085.40',
      suffix: '',
    });
    expect(formatCompactPriceParts(undefined, 'equity', 'USD')).toEqual({
      prefix: '',
      amount: '—',
      suffix: '',
    });
  });

  it('formats signed changes matching reference price precision, percentages, and compact numbers', () => {
    expect(formatSignedChange(8.66, 'equity', 712.46)).toBe('+8.66');
    expect(formatSignedChange(-2.1, 'equity', 150.0)).toBe('-2.10');
    // Sub-$1 crypto matches 4-decimal price precision instead of rounding -0.0056 to -0.006
    expect(formatSignedChange(-0.0056, 'crypto', 0.7864)).toBe('-0.0056');
    expect(formatSignedChange(-0.0105, 'crypto', 0.3715)).toBe('-0.0105');
    // High-price crypto keeps 2-decimal precision even on small moves
    expect(formatSignedChange(0.5, 'crypto', 101640.5)).toBe('+0.50');
    // Sub-$1 equity uses 4 decimals and never formats negative zero
    expect(formatSignedChange(-0.0125, 'equity', 0.52)).toBe('-0.0125');
    expect(formatSignedChange(-0.00001, 'crypto', 0.7864)).toBe('0.0000');

    expect(formatPercent(1.234)).toBe('1.23%');
    expect(formatPercent(-0.456, { signed: true })).toBe('-0.46%');
    expect(formatPercent(2.07, { signed: true })).toBe('+2.07%');
    expect(formatPercent(-0.001, { signed: true })).toBe('0.00%');
    expect(formatCompactNumber(1.85e12)).toBe('1.85T');
    expect(formatCompactNumber(64.6e9)).toBe('64.60B');
    expect(formatCompactNumber(16_420_000)).toBe('16.42M');
    expect(formatRatio(24.916)).toBe('24.92');
    expect(formatRatio(0.525)).toBe('0.53');
    expect(formatRatio(0)).toBe('—');
    expect(formatRatio(-1.5)).toBe('—');
    expect(formatDividendYield(0.3)).toBe('0.30%');
    expect(formatDividendYield(0)).toBe('—');
  });

  it('formats multi-day range period labels and baseline dates cleanly', () => {
    expect(rangePeriodLabel('5D')).toBe('past 5 days');
    expect(rangePeriodLabel('1M')).toBe('past month');
    expect(rangePeriodLabel('6M')).toBe('past 6 months');
    expect(rangePeriodLabel('YTD')).toBe('YTD');
    expect(rangePeriodLabel('1Y')).toBe('past year');
    expect(rangePeriodLabel('5Y')).toBe('past 5 years');
    expect(rangePeriodLabel('MAX')).toBe('all time');

    const dec18 = Date.parse('2026-12-18T04:20:00Z');
    const dec13 = Date.parse('2026-12-13T16:00:00Z');
    const dec18PrevYear = Date.parse('2025-12-18T21:00:00Z');
    const dec29PrevYear = Date.parse('2025-12-29T21:00:00Z');
    const jan2 = Date.parse('2026-01-02T21:00:00Z');

    expect(formatRangeBaselineDate(dec13, '5D', 'et', dec18)).toBe('Dec 13');
    expect(formatRangeBaselineDate(dec29PrevYear, '5D', 'et', jan2)).toBe('Dec 29, 2025');
    expect(formatRangeBaselineDate(dec18PrevYear, '1Y', 'et', dec18)).toBe('Dec 18, 2025');
    expect(formatRangeBaselineDate(jan2, 'YTD', 'et', dec18)).toBe('Jan 2, 2026');

    // Cross-weekend 1D weekday option and 5D minute-precision tooltip option
    const friPost = Date.parse('2026-12-19T00:55:00Z'); // Fri 7:55 PM EST
    expect(formatChartTime(friPost, '1D', 'et')).toBe('7:55 PM');
    expect(formatChartTime(friPost, '1D', 'et', { includeWeekday: true })).toContain('Fri');
    expect(formatChartTime(friPost, '1D', 'et', { includeWeekday: true })).toContain('7:55 PM');
    expect(formatChartTime(friPost, '5D', 'et')).toContain('Dec 18');
    expect(formatChartTime(friPost, '5D', 'et', { includeMinutes: true })).toContain('7:55 PM');
  });

  it('infers asset classes, filters categories, and ranks catalog searches cleanly', () => {
    expect(inferAssetClassFromSymbol('BTC-USD')).toBe('crypto');
    expect(inferAssetClassFromSymbol('^GSPC')).toBe('index');
    expect(inferAssetClassFromSymbol('EURUSD=X')).toBe('fx');
    expect(inferAssetClassFromSymbol('GC=F')).toBe('commodity');
    expect(inferAssetClassFromSymbol('ORCL')).toBe('equity');

    const results = searchCatalog('meta');
    expect(results[0]?.symbol).toBe('META');
    expect(searchCatalog('brent').map((item) => item.symbol)).toEqual(['BRN=F', 'BZ=F']);
    expect(searchCatalog('co1')[0]?.symbol).toBe('BRN=F');
    expect(searchCatalog('lco')[0]?.symbol).toBe('BRN=F');
    expect(searchCatalog('ukoil')[0]?.symbol).toBe('BRN=F');
    expect(searchCatalog('bz=f')[0]?.symbol).toBe('BZ=F');
    expect(searchCatalog('vanguard 500')[0]?.symbol).toBe('VOO');
    expect(searchCatalog('nonexistent company')).toEqual([]);
    expect(getRelatedSymbols('META').slice(0, 4)).toEqual(['AMZN', 'MSFT', 'NVDA', 'AAPL']);

    const cryptoList = getCatalogByAssetClass('crypto').map((item) => item.symbol);
    expect(cryptoList).toContain('XRP-USD');
    expect(cryptoList).toContain('DOGE-USD');

    const custom = fallbackTradableInfo('avgo');
    expect(custom.symbol).toBe('AVGO');
    expect(custom.supports24h).toBe(true);
    expect(symbolMonogram('BTC-USD')).toBe('BTC');
  });
});
