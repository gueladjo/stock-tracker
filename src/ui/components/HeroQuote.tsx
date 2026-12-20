import {
  formatPercent,
  formatPrice,
  formatSignedChange,
  formatTimestamp,
  symbolBadgeColor,
  symbolMonogram,
} from '@/domain/format';
import { assetClassLabel, isSessionActive, sessionDisplayLabel } from '@/domain/sessions';
import type { Quote, TimezoneMode, TradableInfo } from '@/domain/types';

interface HeroQuoteProps {
  quote: Quote;
  isFollowing: boolean;
  timezoneMode: TimezoneMode;
  onToggleFollow: (info: TradableInfo) => void;
}

export function HeroQuote({ quote, isFollowing, timezoneMode, onToggleFollow }: HeroQuoteProps) {
  const isUp = quote.liveChange >= 0;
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

  const baselinePriceText = formatPrice(quote.previousClose, quote.assetClass);
  const baselineLabel =
    quote.source === 'kraken'
      ? `vs UTC open (${baselinePriceText})`
      : quote.assetClass === 'crypto'
        ? `vs 24h ref (${baselinePriceText})`
        : `vs prev close (${baselinePriceText})`;
  const baselineTooltip =
    quote.source === 'kraken'
      ? `Headline change is measured from 00:00 UTC open (${baselinePriceText} ${quote.currency})`
      : quote.assetClass === 'crypto'
        ? `Headline change is measured from the 24h reference baseline (${baselinePriceText} ${quote.currency})`
        : `Headline change is measured from the previous regular close (${baselinePriceText} ${quote.currency})`;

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
          <span
            className={`pct-pill ${isUp ? 'pct-pill--up' : 'pct-pill--down'}`}
            data-testid="hero-live-pct"
          >
            <span aria-hidden="true">{isUp ? '↑' : '↓'}</span>
            {formatPercent(quote.liveChangePercent)}
          </span>
          <span
            className={`hero__delta-text ${isUp ? 'text-up' : 'text-down'}`}
            data-testid="hero-live-delta"
          >
            {formatSignedChange(quote.liveChange, quote.assetClass, quote.livePrice)}{' '}
            {quote.source === 'kraken'
              ? 'today'
              : quote.assetClass === 'crypto'
                ? '24h'
                : isExtendedHeadline
                  ? '24h'
                  : 'today'}
          </span>
          <span className="hero__baseline" data-testid="hero-baseline" title={baselineTooltip}>
            {baselineLabel}
          </span>
        </div>
      </div>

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
        <span className="hero__venue">{quote.venueLabel}</span>
        <span className="dot-sep" aria-hidden="true">
          ·
        </span>
        <time className="hero__time">{formatTimestamp(quote.liveTimestamp, timezoneMode)}</time>
        {quote.source === 'demo' && <span className="source-tag source-tag--demo">Sample data</span>}
        {quote.source === 'kraken' && <span className="source-tag source-tag--live">Kraken Live</span>}
        {quote.source === 'worker' && <span className="source-tag source-tag--live">Live Feed</span>}
        {quote.cached && <span className="source-tag source-tag--cached">Cached</span>}
      </div>

      {showSessionStrip && (
        <div className="session-strip" aria-label="Session price breakdown">
          <div className="session-chip">
            <span className="session-chip__label">Regular close</span>
            <span className="session-chip__val">
              {formatPrice(quote.regularPrice, quote.assetClass)} {quote.currency}
            </span>
            <span className={`session-chip__delta ${regUp ? 'text-up' : 'text-down'}`}>
              {formatSignedChange(quote.regularChange, quote.assetClass, quote.regularPrice)} (
              {formatPercent(quote.regularChangePercent, { signed: true })})
            </span>
          </div>

          {quote.preMarketPrice !== undefined && (
            <div className="session-chip">
              <span className="session-chip__label">Pre-market</span>
              <span className="session-chip__val">{formatPrice(quote.preMarketPrice, quote.assetClass)}</span>
            </div>
          )}

          {quote.postMarketPrice !== undefined && (
            <div
              className="session-chip"
              title={`After-hours delta vs regular close (${formatPrice(quote.regularPrice, quote.assetClass)})`}
            >
              <span className="session-chip__label">After-hours</span>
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
            </div>
          )}

          {quote.overnightPrice !== undefined && (
            <div
              className="session-chip session-chip--overnight"
              title={`Overnight delta vs regular close (${formatPrice(quote.regularPrice, quote.assetClass)})`}
            >
              <span className="session-chip__label">Overnight 23/5</span>
              <span className="session-chip__val">{formatPrice(quote.overnightPrice, quote.assetClass)}</span>
              {quote.overnightChangePercent !== undefined && (
                <span
                  className={`session-chip__delta ${quote.overnightChangePercent >= 0 ? 'text-up' : 'text-down'}`}
                >
                  {formatPercent(quote.overnightChangePercent, { signed: true })}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
