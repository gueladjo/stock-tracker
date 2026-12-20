import { useMemo, useState } from 'react';
import { getCatalogByAssetClass, getRelatedSymbols, lookupCatalogItem } from '@/domain/catalog';
import { formatPercent, formatPrice } from '@/domain/format';
import type { AssetClass, Quote, TradableInfo, WatchlistItem } from '@/domain/types';

export type DiscoverFilter = 'related' | AssetClass;

interface WatchlistPanelProps {
  watchlist: readonly WatchlistItem[];
  selectedSymbol: string;
  quotes: Record<string, Quote>;
  quotesLoading?: boolean;
  activeTab: 'following' | 'related';
  discoverFilter: DiscoverFilter;
  onTabChange: (tab: 'following' | 'related') => void;
  onDiscoverFilterChange: (filter: DiscoverFilter) => void;
  onSelectSymbol: (symbol: string) => void;
  onToggleFollow: (info: TradableInfo) => void;
  onReorder: (symbol: string, direction: 'up' | 'down') => void;
  onRequestAdd: () => void;
}

const DISCOVER_FILTERS: readonly { id: DiscoverFilter; label: string }[] = [
  { id: 'related', label: 'Related' },
  { id: 'equity', label: 'US 23/5' },
  { id: 'etf', label: 'ETFs' },
  { id: 'crypto', label: 'Crypto' },
  { id: 'commodity', label: 'Commodities' },
  { id: 'fx', label: 'FX' },
  { id: 'index', label: 'Indices' },
];

export function WatchlistPanel({
  watchlist,
  selectedSymbol,
  quotes,
  quotesLoading = false,
  activeTab,
  discoverFilter,
  onTabChange,
  onDiscoverFilterChange,
  onSelectSymbol,
  onToggleFollow,
  onReorder,
  onRequestAdd,
}: WatchlistPanelProps) {
  const [editMode, setEditMode] = useState(false);

  const followedSet = useMemo(() => new Set(watchlist.map((w) => w.symbol)), [watchlist]);

  const discoverList = useMemo<TradableInfo[]>(() => {
    if (discoverFilter === 'related') {
      const syms = getRelatedSymbols(selectedSymbol);
      return syms.map((s) => lookupCatalogItem(s)).filter((item): item is TradableInfo => item !== undefined);
    }
    return getCatalogByAssetClass(discoverFilter, 10);
  }, [discoverFilter, selectedSymbol]);

  const renderSessionTag = (quote: Quote | undefined) => {
    if (!quote) return null;
    if (quote.activeSession === 'overnight') {
      return <span className="mini-session mini-session--overnight">OVN</span>;
    }
    if (quote.activeSession === 'pre') {
      return <span className="mini-session mini-session--ext">PRE</span>;
    }
    if (quote.activeSession === 'post') {
      return <span className="mini-session mini-session--ext">AH</span>;
    }
    if (quote.assetClass === 'crypto') {
      return <span className="mini-session mini-session--crypto">24/7</span>;
    }
    return null;
  };

  return (
    <aside className="watchlist-card" aria-label="Watchlist and related tradables">
      <div className="watchlist-card__tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'following'}
          className={`card-tab ${activeTab === 'following' ? 'card-tab--active' : ''}`}
          onClick={() => onTabChange('following')}
        >
          Following ({watchlist.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'related'}
          className={`card-tab ${activeTab === 'related' ? 'card-tab--active' : ''}`}
          onClick={() => onTabChange('related')}
        >
          Related
        </button>
      </div>

      {activeTab === 'following' ? (
        <div className="watchlist-card__body">
          <div className="watchlist-card__actions">
            <span className="watchlist-card__hint">24h prices</span>
            {watchlist.length > 0 && (
              <button
                type="button"
                className="text-btn"
                onClick={() => setEditMode((v) => !v)}
                aria-pressed={editMode}
              >
                {editMode ? 'Done' : 'Edit'}
              </button>
            )}
          </div>

          {watchlist.length === 0 ? (
            <div className="empty-watchlist">
              <p>Your watchlist is empty.</p>
              <button type="button" className="primary-btn" onClick={onRequestAdd}>
                + Add tradable
              </button>
            </div>
          ) : (
            <ul className="ticker-list" data-testid="following-list">
              {watchlist.map((item, idx) => {
                const quote = quotes[item.symbol];
                const isSelected = item.symbol === selectedSymbol;
                const isUp = (quote?.liveChange ?? 0) >= 0;

                return (
                  <li key={item.symbol} className={`ticker-row ${isSelected ? 'ticker-row--selected' : ''}`}>
                    <button
                      type="button"
                      className="ticker-row__main"
                      onClick={() => onSelectSymbol(item.symbol)}
                    >
                      <div className="ticker-row__info">
                        <div className="ticker-row__name-line">
                          <span className="ticker-row__name">{item.name}</span>
                          {renderSessionTag(quote)}
                        </div>
                        <div className="ticker-row__price-line">
                          <span className="ticker-row__sym">{item.symbol}</span>
                          <span className="dot-sep" aria-hidden="true">
                            ·
                          </span>
                          {quote ? (
                            <span className="ticker-row__price">
                              {formatPrice(quote.livePrice, item.assetClass)} {quote.currency}
                            </span>
                          ) : quotesLoading ? (
                            <span className="ticker-row__loading" data-testid="ticker-loading">
                              Loading…
                            </span>
                          ) : (
                            <span className="ticker-row__price ticker-row__price--unavailable">—</span>
                          )}
                        </div>
                      </div>

                      {!editMode &&
                        (quote ? (
                          <span
                            className={`pct-pill pct-pill--sm ${isUp ? 'pct-pill--up' : 'pct-pill--down'}`}
                          >
                            <span aria-hidden="true">{isUp ? '↑' : '↓'}</span>
                            {formatPercent(quote.liveChangePercent)}
                          </span>
                        ) : quotesLoading ? (
                          <span className="pct-pill pct-pill--sm pct-pill--skeleton" aria-hidden="true">
                            …
                          </span>
                        ) : null)}
                    </button>

                    {editMode && (
                      <div className="ticker-row__edit-controls">
                        <button
                          type="button"
                          className="icon-btn icon-btn--xs"
                          aria-label={`Move ${item.symbol} up`}
                          disabled={idx === 0}
                          onClick={() => onReorder(item.symbol, 'up')}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn--xs"
                          aria-label={`Move ${item.symbol} down`}
                          disabled={idx === watchlist.length - 1}
                          onClick={() => onReorder(item.symbol, 'down')}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn--xs icon-btn--danger"
                          aria-label={`Remove ${item.symbol} from watchlist`}
                          onClick={() => onToggleFollow(item)}
                        >
                          ×
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <div className="watchlist-card__footer">
            <button type="button" className="add-watchlist-btn" onClick={onRequestAdd}>
              + Add stock, ETF, crypto or FX
            </button>
          </div>
        </div>
      ) : (
        <div className="watchlist-card__body">
          <div className="filter-chips" role="group" aria-label="Filter tradables by category">
            {DISCOVER_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`filter-chip ${discoverFilter === f.id ? 'filter-chip--active' : ''}`}
                onClick={() => onDiscoverFilterChange(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>

          <ul className="ticker-list" data-testid="related-list">
            {discoverList.map((item) => {
              const quote = quotes[item.symbol];
              const isFollowed = followedSet.has(item.symbol);
              const isUp = (quote?.liveChange ?? 0) >= 0;

              return (
                <li
                  key={item.symbol}
                  className={`ticker-row ${item.symbol === selectedSymbol ? 'ticker-row--selected' : ''}`}
                >
                  <button
                    type="button"
                    className="ticker-row__main"
                    onClick={() => onSelectSymbol(item.symbol)}
                  >
                    <div className="ticker-row__info">
                      <div className="ticker-row__name-line">
                        <span className="ticker-row__name">{item.name}</span>
                        {renderSessionTag(quote)}
                      </div>
                      <div className="ticker-row__price-line">
                        <span className="ticker-row__sym">{item.symbol}</span>
                        <span className="dot-sep" aria-hidden="true">
                          ·
                        </span>
                        {quote ? (
                          <span className="ticker-row__price">
                            {formatPrice(quote.livePrice, item.assetClass)} {quote.currency}
                          </span>
                        ) : quotesLoading ? (
                          <span className="ticker-row__loading" data-testid="ticker-loading">
                            Loading…
                          </span>
                        ) : (
                          <span className="ticker-row__price ticker-row__price--unavailable">—</span>
                        )}
                      </div>
                    </div>

                    {quote ? (
                      <span className={`pct-pill pct-pill--sm ${isUp ? 'pct-pill--up' : 'pct-pill--down'}`}>
                        <span aria-hidden="true">{isUp ? '↑' : '↓'}</span>
                        {formatPercent(quote.liveChangePercent)}
                      </span>
                    ) : quotesLoading ? (
                      <span className="pct-pill pct-pill--sm pct-pill--skeleton" aria-hidden="true">
                        …
                      </span>
                    ) : null}
                  </button>

                  <button
                    type="button"
                    className={`quick-follow-btn ${isFollowed ? 'quick-follow-btn--active' : ''}`}
                    aria-label={isFollowed ? `Unfollow ${item.symbol}` : `Follow ${item.symbol}`}
                    onClick={() => onToggleFollow(item)}
                  >
                    {isFollowed ? '✓' : '+'}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </aside>
  );
}
