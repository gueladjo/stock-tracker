import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { getCatalogByAssetClass, getRelatedSymbols, lookupCatalogItem } from '@/domain/catalog';
import { formatCompactPriceParts, formatPercent, formatSignedChange } from '@/domain/format';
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
  onReorder: (fromIndex: number, toIndex: number) => void;
  onRequestAdd: () => void;
}

interface RowMetric {
  relTop: number;
  height: number;
}

interface DragVisualState {
  symbol: string;
  originIndex: number;
  targetIndex: number;
  deltaY: number;
  rowHeight: number;
}

interface ActiveDragSession {
  pointerId: number;
  symbol: string;
  originIndex: number;
  targetIndex: number;
  totalCount: number;
  startRelY: number;
  startListTop: number;
  threshold: number;
  active: boolean;
  minDeltaY: number;
  maxDeltaY: number;
  metrics: readonly RowMetric[];
  cleanup: () => void;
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

function GripIcon() {
  return (
    <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true">
      <circle cx="2.5" cy="2.5" r="1.25" />
      <circle cx="7.5" cy="2.5" r="1.25" />
      <circle cx="2.5" cy="7" r="1.25" />
      <circle cx="7.5" cy="7" r="1.25" />
      <circle cx="2.5" cy="11.5" r="1.25" />
      <circle cx="7.5" cy="11.5" r="1.25" />
    </svg>
  );
}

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
  const [dragVisual, setDragVisual] = useState<DragVisualState | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const listRef = useRef<HTMLUListElement | null>(null);
  const rowElsRef = useRef<Map<string, HTMLLIElement>>(new Map());
  const handleElsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const dragSessionRef = useRef<ActiveDragSession | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);

  const isEditing = editMode && watchlist.length > 0;
  const canReorder = watchlist.length > 1;
  const watchlistKey = useMemo(() => watchlist.map((w) => w.symbol).join(','), [watchlist]);

  const cancelActiveDrag = useCallback(() => {
    const session = dragSessionRef.current;
    if (session) {
      session.cleanup();
      dragSessionRef.current = null;
    }
    setDragVisual(null);
  }, []);

  // Cancel any in-flight drag if the watchlist changes externally or the user switches tabs.
  useEffect(() => {
    cancelActiveDrag();
  }, [watchlistKey, activeTab, cancelActiveDrag]);

  useEffect(() => {
    return () => {
      cancelActiveDrag();
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
    };
  }, [cancelActiveDrag]);

  const startPointerDrag = useCallback(
    (e: ReactPointerEvent<HTMLElement>, symbol: string, originIndex: number, fromHandle: boolean) => {
      if (!canReorder) return;
      const listEl = listRef.current;
      if (!listEl) return;

      cancelActiveDrag();

      const listRect = listEl.getBoundingClientRect();
      const metrics: RowMetric[] = [];
      for (const item of watchlist) {
        const el = rowElsRef.current.get(item.symbol);
        if (!el) return;
        const rect = el.getBoundingClientRect();
        metrics.push({
          relTop: rect.top - listRect.top,
          height: rect.height,
        });
      }

      const originMetric = metrics[originIndex];
      const lastMetric = metrics[metrics.length - 1];
      if (!originMetric || !lastMetric) return;

      const startListTop = listRect.top;
      const startRelY = e.clientY - startListTop;
      const listBottom = lastMetric.relTop + lastMetric.height;
      const minDeltaY = -originMetric.relTop - 6;
      const maxDeltaY = listBottom - (originMetric.relTop + originMetric.height) + 6;
      const threshold = fromHandle ? 3 : 6;
      const pointerId = e.pointerId;

      const onPointerMove = (moveEvent: PointerEvent) => {
        const session = dragSessionRef.current;
        if (!session || moveEvent.pointerId !== session.pointerId) return;

        const currentListTop = listRef.current?.getBoundingClientRect().top ?? session.startListTop;
        const rawDeltaY = moveEvent.clientY - currentListTop - session.startRelY;

        if (!session.active) {
          if (Math.abs(rawDeltaY) < session.threshold) return;
          session.active = true;
          suppressClickRef.current = true;
          if (suppressClickTimerRef.current !== null) {
            window.clearTimeout(suppressClickTimerRef.current);
            suppressClickTimerRef.current = null;
          }
          window.getSelection()?.removeAllRanges();
        }

        const clampedDeltaY = Math.max(session.minDeltaY, Math.min(session.maxDeltaY, rawDeltaY));
        const draggedCenterY = originMetric.relTop + originMetric.height / 2 + clampedDeltaY;

        let targetIndex = session.originIndex;
        if (clampedDeltaY > 0) {
          for (let i = session.originIndex + 1; i < session.metrics.length; i++) {
            const metric = session.metrics[i]!;
            if (draggedCenterY > metric.relTop + metric.height / 2) {
              targetIndex = i;
            } else {
              break;
            }
          }
        } else if (clampedDeltaY < 0) {
          for (let i = session.originIndex - 1; i >= 0; i--) {
            const metric = session.metrics[i]!;
            if (draggedCenterY < metric.relTop + metric.height / 2) {
              targetIndex = i;
            } else {
              break;
            }
          }
        }

        session.targetIndex = targetIndex;
        setDragVisual({
          symbol: session.symbol,
          originIndex: session.originIndex,
          targetIndex,
          deltaY: clampedDeltaY,
          rowHeight: originMetric.height,
        });
      };

      const finishDrag = (commit: boolean) => {
        const session = dragSessionRef.current;
        if (!session) return;
        const wasActive = session.active;
        const fromIdx = session.originIndex;
        const toIdx = session.targetIndex;
        const movedSymbol = session.symbol;
        const total = session.totalCount;

        session.cleanup();
        dragSessionRef.current = null;
        setDragVisual(null);

        if (wasActive) {
          suppressClickRef.current = true;
          suppressClickTimerRef.current = window.setTimeout(() => {
            suppressClickRef.current = false;
            suppressClickTimerRef.current = null;
          }, 0);
        }

        if (commit && wasActive && toIdx !== fromIdx) {
          onReorder(fromIdx, toIdx);
          setAnnouncement(`Moved ${movedSymbol} to position ${toIdx + 1} of ${total}.`);
        }
      };

      const onPointerUp = (upEvent: PointerEvent) => {
        const session = dragSessionRef.current;
        if (!session || upEvent.pointerId !== session.pointerId) return;
        finishDrag(true);
      };

      const onPointerCancel = (cancelEvent: PointerEvent) => {
        const session = dragSessionRef.current;
        if (!session || cancelEvent.pointerId !== session.pointerId) return;
        finishDrag(false);
      };

      const onKeyDown = (keyEvent: globalThis.KeyboardEvent) => {
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault();
          finishDrag(false);
        }
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('keydown', onKeyDown);
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('keydown', onKeyDown);

      dragSessionRef.current = {
        pointerId,
        symbol,
        originIndex,
        targetIndex: originIndex,
        totalCount: watchlist.length,
        startRelY,
        startListTop,
        threshold,
        active: false,
        minDeltaY,
        maxDeltaY,
        metrics,
        cleanup,
      };
    },
    [canReorder, watchlist, cancelActiveDrag, onReorder],
  );

  const handleGripKeyDown = useCallback(
    (e: KeyboardEvent<HTMLButtonElement>, symbol: string, idx: number) => {
      if (!canReorder) return;
      let targetIdx = idx;
      if (e.key === 'ArrowUp' && idx > 0) {
        targetIdx = idx - 1;
      } else if (e.key === 'ArrowDown' && idx < watchlist.length - 1) {
        targetIdx = idx + 1;
      } else if (e.key === 'Home' && idx > 0) {
        targetIdx = 0;
      } else if (e.key === 'End' && idx < watchlist.length - 1) {
        targetIdx = watchlist.length - 1;
      } else {
        return;
      }

      e.preventDefault();
      onReorder(idx, targetIdx);
      setAnnouncement(`Moved ${symbol} to position ${targetIdx + 1} of ${watchlist.length}.`);
      window.requestAnimationFrame(() => {
        handleElsRef.current.get(symbol)?.focus();
      });
    },
    [canReorder, watchlist.length, onReorder],
  );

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

  const renderRowContent = (item: TradableInfo, quote: Quote | undefined, hideQuote = false) => {
    const isUp = (quote?.liveChange ?? 0) >= 0;
    const priceParts = quote
      ? formatCompactPriceParts(quote.livePrice, item.assetClass, quote.currency)
      : undefined;
    const changeText = quote ? formatPercent(quote.liveChangePercent, { signed: true }) : undefined;
    const isFlat = changeText === '0.00%';
    const quoteTooltip =
      quote && priceParts && changeText
        ? `${priceParts.amount} ${quote.currency} (${formatSignedChange(quote.liveChange, item.assetClass, quote.livePrice)} / ${changeText})`
        : undefined;

    return (
      <>
        <div className="ticker-row__info">
          <div className="ticker-row__sym-line">
            <span className="ticker-row__sym">{item.symbol}</span>
            {renderSessionTag(quote)}
          </div>
          <span className="ticker-row__name">{item.name}</span>
        </div>

        {!hideQuote && (
          <div className="ticker-row__quote" title={quoteTooltip}>
            {quote && priceParts && changeText ? (
              <>
                <span className="ticker-row__price" data-testid="ticker-price">
                  {priceParts.prefix && (
                    <span className="ticker-row__currency-prefix">{priceParts.prefix}</span>
                  )}
                  {priceParts.amount}
                  {priceParts.suffix && (
                    <span className="ticker-row__currency-suffix">{priceParts.suffix}</span>
                  )}
                </span>
                <span
                  className={`ticker-row__change ${
                    isFlat
                      ? 'ticker-row__change--flat'
                      : isUp
                        ? 'ticker-row__change--up'
                        : 'ticker-row__change--down'
                  }`}
                  data-testid="ticker-change"
                >
                  {changeText}
                </span>
              </>
            ) : quotesLoading ? (
              <>
                <span className="ticker-row__loading" data-testid="ticker-loading">
                  Loading…
                </span>
                <span className="ticker-row__change ticker-row__change--skeleton" aria-hidden="true">
                  …
                </span>
              </>
            ) : (
              <span className="ticker-row__price ticker-row__price--unavailable" data-testid="ticker-price">
                —
              </span>
            )}
          </div>
        )}
      </>
    );
  };

  const renderRowMain = (item: TradableInfo, quote: Quote | undefined, staticRow = false) => {
    if (staticRow) {
      return (
        <div className="ticker-row__main ticker-row__main--static">{renderRowContent(item, quote, true)}</div>
      );
    }

    return (
      <button
        type="button"
        className="ticker-row__main"
        onClick={() => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          onSelectSymbol(item.symbol);
        }}
      >
        {renderRowContent(item, quote, false)}
      </button>
    );
  };

  const getRowDragStyle = (symbol: string, idx: number): CSSProperties | undefined => {
    if (!dragVisual) return undefined;
    if (dragVisual.symbol === symbol) {
      return {
        transform: `translate3d(0, ${dragVisual.deltaY}px, 0) scale(1.015)`,
      };
    }
    const { originIndex, targetIndex, rowHeight } = dragVisual;
    if (originIndex < targetIndex && idx > originIndex && idx <= targetIndex) {
      return { transform: `translate3d(0, ${-rowHeight}px, 0)` };
    }
    if (originIndex > targetIndex && idx >= targetIndex && idx < originIndex) {
      return { transform: `translate3d(0, ${rowHeight}px, 0)` };
    }
    return undefined;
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
            <span className="watchlist-card__hint">
              {isEditing ? (canReorder ? 'Drag to reorder' : 'Edit watchlist') : '24h prices'}
            </span>
            {watchlist.length > 0 && (
              <button
                type="button"
                className="text-btn"
                onClick={() => setEditMode((v) => !v)}
                aria-pressed={isEditing}
              >
                {isEditing ? 'Done' : 'Edit'}
              </button>
            )}
          </div>

          <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {announcement}
          </span>

          {watchlist.length === 0 ? (
            <div className="empty-watchlist">
              <p>Your watchlist is empty.</p>
              <button type="button" className="primary-btn" onClick={onRequestAdd}>
                + Add tradable
              </button>
            </div>
          ) : (
            <ul
              ref={listRef}
              className={`ticker-list ${dragVisual ? 'ticker-list--dragging' : ''}`}
              data-testid="following-list"
            >
              {watchlist.map((item, idx) => {
                const quote = quotes[item.symbol];
                const isSelected = item.symbol === selectedSymbol;
                const isDragging = dragVisual?.symbol === item.symbol;
                const isSortingSibling = dragVisual !== null && !isDragging;

                return (
                  <li
                    key={item.symbol}
                    ref={(el) => {
                      if (el) rowElsRef.current.set(item.symbol, el);
                      else rowElsRef.current.delete(item.symbol);
                    }}
                    className={`ticker-row ${canReorder ? 'ticker-row--draggable' : ''} ${
                      isSelected ? 'ticker-row--selected' : ''
                    } ${isEditing ? 'ticker-row--editing' : ''} ${
                      isDragging ? 'ticker-row--dragging' : ''
                    } ${isSortingSibling ? 'ticker-row--sorting' : ''}`}
                    style={getRowDragStyle(item.symbol, idx)}
                    onPointerDown={(e) => {
                      if (!canReorder || e.pointerType !== 'mouse' || e.button !== 0) return;
                      const target = e.target as HTMLElement | null;
                      if (target?.closest('.ticker-row__edit-controls, .ticker-row__drag-handle')) return;
                      startPointerDrag(e, item.symbol, idx, false);
                    }}
                  >
                    {canReorder && (
                      <button
                        ref={(el) => {
                          if (el) handleElsRef.current.set(item.symbol, el);
                          else handleElsRef.current.delete(item.symbol);
                        }}
                        type="button"
                        className="ticker-row__drag-handle"
                        aria-label={`Reorder ${item.symbol}. Drag or use Arrow Up and Arrow Down keys.`}
                        title="Drag to reorder (or focus and use ↑ / ↓)"
                        data-testid={`drag-handle-${item.symbol}`}
                        onPointerDown={(e) => {
                          if (e.pointerType === 'mouse' && e.button !== 0) return;
                          e.stopPropagation();
                          startPointerDrag(e, item.symbol, idx, true);
                        }}
                        onKeyDown={(e) => handleGripKeyDown(e, item.symbol, idx)}
                      >
                        <GripIcon />
                      </button>
                    )}

                    {renderRowMain(item, quote, isEditing)}

                    {isEditing && (
                      <div className="ticker-row__edit-controls">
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

              return (
                <li
                  key={item.symbol}
                  className={`ticker-row ${item.symbol === selectedSymbol ? 'ticker-row--selected' : ''}`}
                >
                  {renderRowMain(item, quote)}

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
