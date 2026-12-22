import {
  formatPercent,
  formatPrice,
  formatRangeBaselineDate,
  formatSignedChange,
  formatTimestamp,
  rangePeriodLabel,
  symbolBadgeColor,
  symbolMonogram,
} from '@/domain/format';
import { resolveRangePerformance } from '@/domain/pricing';
import { assetClassLabel, isSessionActive, sessionDisplayLabel } from '@/domain/sessions';
import type { ChartRange, ChartSeries, Quote, TimezoneMode, TradableInfo } from '@/domain/types';

interface HeroQuoteProps {
  quote: Quote;
  activeRange: ChartRange;
  chart?: ChartSeries;
  chartStale?: boolean;
  isFollowing: boolean;
  timezoneMode: TimezoneMode;
  onToggleFollow: (info: TradableInfo) => void;
  onSelectRange?: (range: ChartRange) => void;
}

export function HeroQuote({
  quote,
  activeRange,
  chart,
  chartStale = false,
  isFollowing,
  timezoneMode,
  onToggleFollow,
  onSelectRange,
}: HeroQuoteProps) {
  const dayUp = quote.liveChange >= 0;
  const regUp = quote.regularChange >= 0;
  const badgeColor = symbolBadgeColor(quote.symbol);
  const monogram = symbolMonogram(quote.symbol);

  const showSessionStrip =
    (quote.assetClass === 'equity' || quote.assetClass === 'etf') &&
    (quote.overnightPrice !== undefined ||
      quote.postMarketPrice !== undefined ||
      quote.preMarketPrice !== undefined);

  const isExtendedHeadline =
    quote.activeSession === 'overnight' || quote.activeSession === 'post' || quote.activeSession === 'pre';

  const dayPeriodLabel =
    quote.source === 'kraken'
      ? 'today'
      : quote.assetClass === 'crypto'
        ? '24h'
        : isExtendedHeadline
          ? '24h'
          : 'today';

  const dayBaselinePriceText = formatPrice(quote.previousClose, quote.assetClass);
  const dayBaselineLabel =
    quote.source === 'kraken'
      ? `vs UTC open (${dayBaselinePriceText})`
      : quote.assetClass === 'crypto'
        ? `vs 24h ref (${dayBaselinePriceText})`
        : `vs prev close (${dayBaselinePriceText})`;
  const dayBaselineTooltip =
    quote.source === 'kraken'
      ? `1D change is measured from 00:00 UTC open (${dayBaselinePriceText} ${quote.currency})`
      : quote.assetClass === 'crypto'
        ? `24h change is measured from the 24h reference baseline (${dayBaselinePriceText} ${quote.currency})`
        : `1D change is measured from the previous regular close (${dayBaselinePriceText} ${quote.currency})`;

  const isMultiDayRange = activeRange !== '1D';
  const rangePerf = resolveRangePerformance(quote, activeRange, chart, chartStale);
  const periodLabel = isMultiDayRange ? rangePeriodLabel(activeRange) : dayPeriodLabel;

  let baselineLabel = dayBaselineLabel;
  let baselineTooltip = dayBaselineTooltip;
  if (isMultiDayRange && rangePerf.status === 'ready') {
    const startPriceText = formatPrice(rangePerf.baselinePrice, quote.assetClass);
    const startDateText =
      rangePerf.baselineTimestamp !== undefined
        ? formatRangeBaselineDate(
            rangePerf.baselineTimestamp,
            activeRange,
            timezoneMode,
            rangePerf.endTimestamp ?? quote.liveTimestamp,
          )
        : undefined;
    if (rangePerf.quoteLagsChart && rangePerf.endTimestamp !== undefined) {
      const endPriceText = formatPrice(rangePerf.endPrice, quote.assetClass);
      const endTimeText = formatTimestamp(rangePerf.endTimestamp, timezoneMode);
      baselineLabel = startDateText
        ? `from ${startDateText} (${startPriceText}) to ${endPriceText} (${endTimeText})`
        : `from ${startPriceText} to ${endPriceText} (${endTimeText})`;
      baselineTooltip = `${activeRange} change reflects the latest chart bar at ${endTimeText} (${endPriceText} ${quote.currency}), newer than the headline quote time.`;
    } else {
      baselineLabel = startDateText ? `from ${startDateText} (${startPriceText})` : `from ${startPriceText}`;
      baselineTooltip = startDateText
        ? `${activeRange} change is measured from ${startDateText} (${startPriceText} ${quote.currency})`
        : `${activeRange} change is measured from ${startPriceText} ${quote.currency}`;
    }
  }

  const handleFollow = () => {
    onToggleFollow({
      symbol: quote.symbol,
      name: quote.name,
      exchange: quote.exchange,
      assetClass: quote.assetClass,
      currency: quote.currency,
      supports24h: quote.supports24h,
    });
  };

  return (
    <section className="hero" aria-label={`${quote.name} quote summary`}>
      <div className="hero__header">
        <div className="hero__identity">
          <div className="asset-badge" style={{ backgroundColor: badgeColor }} aria-hidden="true">
            {monogram}
          </div>
          <div className="hero__titles">
            <h1 className="hero__name">{quote.name}</h1>
            <div className="hero__subtitle">
              <span className="hero__ticker">
                {quote.exchange}: {quote.symbol}
              </span>
              <span className="dot-sep" aria-hidden="true">
                ·
              </span>
              <span className="asset-kind-chip">{assetClassLabel(quote.assetClass, quote.supports24h)}</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          className={`follow-btn ${isFollowing ? 'follow-btn--active' : ''}`}
          onClick={handleFollow}
          aria-pressed={isFollowing}
        >
          <span aria-hidden="true">{isFollowing ? '✓' : '+'}</span>
          <span>{isFollowing ? 'Following' : 'Follow'}</span>
        </button>
      </div>

      <div className="hero__price-row">
        <div className="hero__price-group">
          <span className="hero__price" data-testid="hero-live-price">
            {formatPrice(quote.livePrice, quote.assetClass)}
          </span>
          <span className="hero__currency">{quote.currency}</span>
        </div>

        <div className="hero__delta-group">
          {rangePerf.status === 'ready' ? (
            <>
              <span
                className={`pct-pill ${rangePerf.isPositive ? 'pct-pill--up' : 'pct-pill--down'}`}
                data-testid="hero-live-pct"
              >
                <span aria-hidden="true">{rangePerf.isPositive ? '↑' : '↓'}</span>
                {formatPercent(rangePerf.changePercent)}
              </span>
              <span
                className={`hero__delta-text ${rangePerf.isPositive ? 'text-up' : 'text-down'}`}
                data-testid="hero-live-delta"
              >
                {formatSignedChange(rangePerf.change, quote.assetClass, rangePerf.endPrice)} {periodLabel}
              </span>
              <span className="hero__baseline" data-testid="hero-baseline" title={baselineTooltip}>
                {baselineLabel}
              </span>
            </>
          ) : rangePerf.status === 'loading' ? (
            <>
              <span className="pct-pill pct-pill--neutral" data-testid="hero-live-pct">
                {activeRange}
              </span>
              <span className="hero__delta-text hero__delta-text--muted" data-testid="hero-live-delta">
                Loading {periodLabel}…
              </span>
            </>
          ) : (
            <>
              <span className="pct-pill pct-pill--neutral" data-testid="hero-live-pct">
                —
              </span>
              <span className="hero__delta-text hero__delta-text--muted" data-testid="hero-live-delta">
                {activeRange} change unavailable
              </span>
            </>
          )}
        </div>
      </div>

      {isMultiDayRange && (
        <div className="hero__day-context">
          <button
            type="button"
            className="day-delta-pill"
            data-testid="hero-day-delta"
            onClick={() => onSelectRange?.('1D')}
            title={`Switch back to 1D view · ${dayBaselineTooltip}`}
          >
            <span className="day-delta-pill__tag">1D</span>
            <span className={`day-delta-pill__pct ${dayUp ? 'text-up' : 'text-down'}`}>
              <span aria-hidden="true">{dayUp ? '↑' : '↓'}</span>
              {formatPercent(quote.liveChangePercent)}
            </span>
            <span className={`day-delta-pill__change ${dayUp ? 'text-up' : 'text-down'}`}>
              ({formatSignedChange(quote.liveChange, quote.assetClass, quote.livePrice)} {dayPeriodLabel})
            </span>
            <span className="day-delta-pill__baseline">{dayBaselineLabel}</span>
          </button>
        </div>
      )}

      <div className="hero__session-meta">
        <span
          className={`session-pill session-pill--${quote.activeSession}`}
          data-testid="hero-session-badge"
        >
          <span
            className={`session-dot ${isSessionActive(quote.activeSession) ? 'session-dot--live' : ''}`}
            aria-hidden="true"
          />
          {sessionDisplayLabel(quote.activeSession, quote.assetClass)}
        </span>
        <span className="hero__meta-group">
          <span className="hero__venue">{quote.venueLabel}</span>
          <span className="dot-sep" aria-hidden="true">
            ·
          </span>
          <time className="hero__time">{formatTimestamp(quote.liveTimestamp, timezoneMode)}</time>
        </span>
        {quote.source === 'demo' && <span className="source-tag source-tag--demo">Sample data</span>}
        {quote.source === 'kraken' && <span className="source-tag source-tag--live">Kraken Live</span>}
        {quote.source === 'worker' && <span className="source-tag source-tag--live">Live Feed</span>}
        {quote.cached && <span className="source-tag source-tag--cached">Cached</span>}
      </div>

      {showSessionStrip && (
        <div className="session-strip" aria-label="Session price breakdown">
          <div className="session-chip">
            <span className="session-chip__label">Regular close</span>
            <span className="session-chip__vals">
              <span className="session-chip__val">
                {formatPrice(quote.regularPrice, quote.assetClass)} {quote.currency}
              </span>
              <span className={`session-chip__delta ${regUp ? 'text-up' : 'text-down'}`}>
                {formatSignedChange(quote.regularChange, quote.assetClass, quote.regularPrice)} (
                {formatPercent(quote.regularChangePercent, { signed: true })})
              </span>
            </span>
          </div>

          {quote.preMarketPrice !== undefined && (
            <div className="session-chip">
              <span className="session-chip__label">Pre-market</span>
              <span className="session-chip__vals">
                <span className="session-chip__val">
                  {formatPrice(quote.preMarketPrice, quote.assetClass)}
                </span>
              </span>
            </div>
          )}

          {quote.postMarketPrice !== undefined && (
            <div
              className="session-chip"
              title={`After-hours delta vs regular close (${formatPrice(quote.regularPrice, quote.assetClass)})`}
            >
              <span className="session-chip__label">After-hours</span>
              <span className="session-chip__vals">
                <span className="session-chip__val">
                  {formatPrice(quote.postMarketPrice, quote.assetClass)}
                </span>
                {quote.postMarketChangePercent !== undefined && (
                  <span
                    className={`session-chip__delta ${quote.postMarketChangePercent >= 0 ? 'text-up' : 'text-down'}`}
                  >
                    {formatPercent(quote.postMarketChangePercent, { signed: true })}
                  </span>
                )}
              </span>
            </div>
          )}

          {quote.overnightPrice !== undefined && (
            <div
              className="session-chip session-chip--overnight"
              title={`Overnight delta vs regular close (${formatPrice(quote.regularPrice, quote.assetClass)})`}
            >
              <span className="session-chip__label">Overnight 23/5</span>
              <span className="session-chip__vals">
                <span className="session-chip__val">
                  {formatPrice(quote.overnightPrice, quote.assetClass)}
                </span>
                {quote.overnightChangePercent !== undefined && (
                  <span
                    className={`session-chip__delta ${quote.overnightChangePercent >= 0 ? 'text-up' : 'text-down'}`}
                  >
                    {formatPercent(quote.overnightChangePercent, { signed: true })}
                  </span>
                )}
              </span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
