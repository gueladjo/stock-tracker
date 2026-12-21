import { formatCompactNumber, formatDividendYield, formatPrice, formatRatio } from '@/domain/format';
import type { Quote } from '@/domain/types';

interface StatsGridProps {
  quote: Quote;
}

interface StatCell {
  label: string;
  value: string;
}

export function StatsGrid({ quote }: StatsGridProps) {
  const isCrypto = quote.assetClass === 'crypto';
  const isKraken = quote.source === 'kraken';
  const isEquityLike = quote.assetClass === 'equity' || quote.assetClass === 'etf';

  const cells: StatCell[] = [
    {
      label: isKraken ? 'Open (UTC)' : isCrypto ? 'Day open (UTC)' : 'Open',
      value: formatPrice(quote.open, quote.assetClass),
    },
    { label: isCrypto ? '24h High' : 'High', value: formatPrice(quote.dayHigh, quote.assetClass) },
    { label: isCrypto ? '24h Low' : 'Low', value: formatPrice(quote.dayLow, quote.assetClass) },
    {
      label: isKraken ? 'UTC open' : isCrypto ? '24h ref' : 'Prev close',
      value: formatPrice(quote.previousClose, quote.assetClass),
    },
    {
      label: quote.assetClass === 'etf' ? 'Net assets' : 'Mkt cap',
      value: formatCompactNumber(quote.marketCap),
    },
    {
      label: isEquityLike ? 'P/E ratio' : '24h Volume',
      value: isEquityLike ? formatRatio(quote.peRatio) : formatCompactNumber(quote.volume),
    },
    { label: '52-wk high', value: formatPrice(quote.fiftyTwoWeekHigh, quote.assetClass) },
    { label: '52-wk low', value: formatPrice(quote.fiftyTwoWeekLow, quote.assetClass) },
    {
      label: isEquityLike ? 'Volume' : 'Currency',
      value: isEquityLike ? formatCompactNumber(quote.volume) : quote.currency,
    },
  ];

  if (isEquityLike) {
    cells.push(
      { label: 'Avg vol', value: formatCompactNumber(quote.avgVolume) },
      { label: 'Div yield', value: formatDividendYield(quote.dividendYield) },
      {
        label: 'Qtrly div',
        value: formatRatio(quote.quarterlyDividend),
      },
    );
  }

  return (
    <section className="stats-grid" aria-label="Key market statistics">
      {cells.map((cell) => (
        <div key={cell.label} className="stat-row">
          <span className="stat-row__label">{cell.label}</span>
          <span className="stat-row__value">{cell.value}</span>
        </div>
      ))}
    </section>
  );
}
