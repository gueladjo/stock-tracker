import { useEffect, useMemo, useRef, useState } from 'react';
import { searchAssets, searchLocalAssets } from '@/data/marketService';
import { normalizeSymbol } from '@/domain/catalog';
import { assetClassLabel } from '@/domain/sessions';
import type { AppSettings, TradableInfo } from '@/domain/types';

interface SearchBarProps {
  settings: AppSettings;
  followedSymbols: ReadonlySet<string>;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  onSelect: (info: TradableInfo) => void;
  onToggleFollow: (info: TradableInfo) => void;
}

export function SearchBar({ settings, followedSymbols, inputRef, onSelect, onToggleFollow }: SearchBarProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [remoteState, setRemoteState] = useState<{
    query: string;
    results: TradableInfo[];
    error?: string;
  } | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const internalInputRef = useRef<HTMLInputElement | null>(null);
  const actualInputRef = inputRef ?? internalInputRef;

  // Compute local catalog + custom-ticker matches synchronously so pressing Enter right after
  // pasting/typing always resolves against the current query (never a stale debounced list).
  const localResults = useMemo(() => searchLocalAssets(query), [query]);

  useEffect(() => {
    const trimmed = query.trim();
    if (settings.dataMode !== 'worker' || !settings.workerUrl || !trimmed) {
      return;
    }

    let cancelled = false;
    const handle = window.setTimeout(() => {
      void searchAssets(query, settings).then((res) => {
        if (cancelled) return;
        setRemoteState({ query, results: res.results, error: res.remoteError });
      });
    }, 110);

    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [query, settings]);

  const activeRemote = remoteState && remoteState.query === query ? remoteState : null;
  const results = activeRemote ? activeRemote.results : localResults;
  const remoteError = activeRemote?.error;
  const boundedIndex = Math.min(activeIndex, Math.max(0, results.length - 1));

  // Close dropdown on outside click
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, []);

  // Global "/" shortcut to focus search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA' &&
        document.activeElement?.tagName !== 'SELECT'
      ) {
        e.preventDefault();
        actualInputRef.current?.focus();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actualInputRef]);

  const choose = (item: TradableInfo) => {
    onSelect(item);
    setQuery('');
    setOpen(false);
    setActiveIndex(0);
    actualInputRef.current?.blur();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open) {
      if (e.key === 'ArrowDown') {
        setOpen(true);
        return;
      }
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(results.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      const normalized = normalizeSymbol(query);
      const exact = normalized ? results.find((r) => r.symbol === normalized) : undefined;
      const target = boundedIndex === 0 && exact ? exact : (results[boundedIndex] ?? exact ?? results[0]);
      if (target) {
        e.preventDefault();
        choose(target);
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
      actualInputRef.current?.blur();
    }
  };

  return (
    <div className="search-wrap" ref={containerRef}>
      <div className="search-box">
        <span className="search-box__icon" aria-hidden="true">
          ⌕
        </span>
        <input
          ref={actualInputRef}
          type="search"
          className="search-box__input"
          placeholder="Search stocks, ETFs, crypto, FX… (press /)"
          aria-label="Search tradables"
          aria-expanded={open}
          role="combobox"
          aria-autocomplete="list"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
        />
      </div>

      {open && (results.length > 0 || remoteError) && (
        <ul className="search-dropdown" role="listbox" data-testid="search-results">
          {results.map((item, idx) => {
            const followed = followedSymbols.has(item.symbol);
            return (
              <li
                key={item.symbol}
                role="option"
                aria-selected={idx === boundedIndex}
                className={`search-option ${idx === boundedIndex ? 'search-option--active' : ''}`}
              >
                <button
                  type="button"
                  className="search-option__main"
                  onClick={() => choose(item)}
                  onMouseEnter={() => setActiveIndex(idx)}
                >
                  <span className="search-option__sym">{item.symbol}</span>
                  <span className="search-option__name">{item.name}</span>
                  <span className="search-option__tag">
                    {assetClassLabel(item.assetClass, item.supports24h)}
                  </span>
                </button>
                <button
                  type="button"
                  className={`quick-follow-btn ${followed ? 'quick-follow-btn--active' : ''}`}
                  aria-label={followed ? `Unfollow ${item.symbol}` : `Follow ${item.symbol}`}
                  onClick={() => onToggleFollow(item)}
                >
                  {followed ? '✓' : '+'}
                </button>
              </li>
            );
          })}
          {remoteError && (
            <li className="search-remote-note" role="status" data-testid="search-remote-warning">
              Remote search unavailable ({remoteError}) — showing built-in catalog &amp; custom ticker.
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
