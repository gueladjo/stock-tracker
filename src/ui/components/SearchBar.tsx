import { useEffect, useMemo, useRef, useState } from 'react';
import { searchAssets, searchLocalAssets, type SearchResultItem } from '@/data/marketService';
import { normalizeSymbol } from '@/domain/catalog';
import { assetClassLabel } from '@/domain/sessions';
import type { AppSettings, TradableInfo } from '@/domain/types';
import { CloseIcon, SearchIcon } from './Icons';

interface SearchBarProps {
  settings: AppSettings;
  followedSymbols: ReadonlySet<string>;
  activeSymbol?: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  onSelect: (info: TradableInfo) => void;
  onToggleFollow: (info: TradableInfo) => void;
}

export function SearchBar({
  settings,
  followedSymbols,
  activeSymbol,
  inputRef,
  onSelect,
  onToggleFollow,
}: SearchBarProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [remoteState, setRemoteState] = useState<{
    query: string;
    results: SearchResultItem[];
    error?: string;
  } | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [hasKeyboardSelection, setHasKeyboardSelection] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const internalInputRef = useRef<HTMLInputElement | null>(null);
  const enterAbortRef = useRef<AbortController | null>(null);
  const prevActiveSymbolRef = useRef(activeSymbol);
  const actualInputRef = inputRef ?? internalInputRef;

  const isWorkerSearch = settings.dataMode === 'worker' && Boolean(settings.workerUrl);
  const providerKey = `${settings.dataMode}|${settings.workerUrl}`;
  const trimmedQuery = query.trim();
  const settingsRef = useRef(settings);
  const prevProviderKeyRef = useRef(providerKey);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Isolate queries when switching data providers or Worker destinations so text typed under a
  // previous provider (e.g., Demo) is never transmitted to a newly activated Worker.
  useEffect(() => {
    if (prevProviderKeyRef.current === providerKey) return;
    prevProviderKeyRef.current = providerKey;
    enterAbortRef.current?.abort();
    enterAbortRef.current = null;
    setQuery('');
    setRemoteState(null);
    setOpen(false);
    setActiveIndex(0);
    setHasKeyboardSelection(false);
  }, [providerKey]);

  // Cancel any in-flight Enter submission if the user navigates to another symbol externally.
  useEffect(() => {
    if (prevActiveSymbolRef.current === activeSymbol) return;
    prevActiveSymbolRef.current = activeSymbol;
    enterAbortRef.current?.abort();
    enterAbortRef.current = null;
  }, [activeSymbol]);

  // Compute local catalog matches synchronously so pressing Enter right after pasting/typing always
  // resolves against the current query. In Worker mode, skip synthetic custom-ticker fallback while
  // waiting for live search so company names (e.g., "apple") never flash fake equities beside AAPL.
  const localResults = useMemo(
    () => searchLocalAssets(query, { includeCustomFallback: !isWorkerSearch }),
    [query, isWorkerSearch],
  );

  useEffect(() => {
    if (!open || !isWorkerSearch || !trimmedQuery) {
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const activeSettings = settingsRef.current;
    const handle = window.setTimeout(() => {
      void searchAssets(query, activeSettings, fetch, controller.signal).then((res) => {
        if (cancelled || controller.signal.aborted) return;
        setRemoteState({ query, results: res.results, error: res.remoteError });
      });
    }, 110);

    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [open, query, trimmedQuery, isWorkerSearch, providerKey]);

  useEffect(() => {
    return () => {
      enterAbortRef.current?.abort();
    };
  }, []);

  const activeRemote = isWorkerSearch && remoteState && remoteState.query === query ? remoteState : null;
  const isSearchingRemote = isWorkerSearch && trimmedQuery.length > 0 && activeRemote === null;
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

  // Global "/" shortcut to focus search (disabled while typing or while a modal dialog is open)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const active = document.activeElement;
      if (
        active?.tagName === 'INPUT' ||
        active?.tagName === 'TEXTAREA' ||
        active?.tagName === 'SELECT' ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      actualInputRef.current?.focus();
      setOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actualInputRef]);

  const choose = (item: TradableInfo) => {
    enterAbortRef.current?.abort();
    enterAbortRef.current = null;
    onSelect(item);
    setQuery('');
    setOpen(false);
    setActiveIndex(0);
    setHasKeyboardSelection(false);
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
      if (results.length > 0) {
        setHasKeyboardSelection(true);
        setActiveIndex((i) => Math.min(results.length - 1, i + 1));
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length > 0) {
        setHasKeyboardSelection(true);
        setActiveIndex((i) => Math.max(0, i - 1));
      }
    } else if (e.key === 'Enter') {
      const normalized = normalizeSymbol(query);
      const exact = normalized ? results.find((r) => r.symbol === normalized) : undefined;
      if (hasKeyboardSelection && results[boundedIndex]) {
        e.preventDefault();
        choose(results[boundedIndex]!);
        return;
      }
      if (exact) {
        e.preventDefault();
        choose(exact);
        return;
      }
      if (isSearchingRemote && trimmedQuery) {
        e.preventDefault();
        enterAbortRef.current?.abort();
        const controller = new AbortController();
        enterAbortRef.current = controller;
        const submittedQuery = query;
        const activeSettings = settingsRef.current;
        void searchAssets(submittedQuery, activeSettings, fetch, controller.signal).then((res) => {
          if (controller.signal.aborted) return;
          const remoteExact = normalized ? res.results.find((r) => r.symbol === normalized) : undefined;
          const resolved = remoteExact ?? res.results[0];
          if (resolved) {
            choose(resolved);
          } else {
            setRemoteState({ query: submittedQuery, results: res.results, error: res.remoteError });
            setOpen(true);
          }
        });
        return;
      }
      const target = results[boundedIndex] ?? results[0];
      if (target) {
        e.preventDefault();
        choose(target);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      enterAbortRef.current?.abort();
      enterAbortRef.current = null;
      setHasKeyboardSelection(false);
      setOpen(false);
      actualInputRef.current?.blur();
    }
  };

  const showDropdown = open && (trimmedQuery.length > 0 || results.length > 0 || Boolean(remoteError));

  return (
    <div className="search-wrap" ref={containerRef}>
      <div className="search-box">
        <span className="search-box__icon" aria-hidden="true">
          <SearchIcon size={16} />
        </span>
        <input
          ref={actualInputRef}
          type="search"
          className="search-box__input"
          placeholder="Search stocks, ETFs, crypto, FX…"
          title="Search tradables (press /)"
          aria-label="Search tradables"
          aria-expanded={showDropdown}
          role="combobox"
          aria-autocomplete="list"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            enterAbortRef.current?.abort();
            enterAbortRef.current = null;
            setQuery(e.target.value);
            setActiveIndex(0);
            setHasKeyboardSelection(false);
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
        />
        {query.length > 0 && (
          <button
            type="button"
            className="search-box__clear"
            aria-label="Clear search"
            onClick={() => {
              enterAbortRef.current?.abort();
              enterAbortRef.current = null;
              setQuery('');
              setActiveIndex(0);
              setHasKeyboardSelection(false);
              actualInputRef.current?.focus();
            }}
          >
            <CloseIcon size={14} />
          </button>
        )}
      </div>

      {showDropdown && (
        <ul className="search-dropdown" role="listbox" data-testid="search-results">
          {results.map((item, idx) => {
            const followed = followedSymbols.has(item.symbol);
            const isCustom = Boolean(item.isCustomFallback);
            return (
              <li
                key={item.symbol}
                role="option"
                aria-selected={idx === boundedIndex}
                className={`search-option ${isCustom ? 'search-option--custom' : ''} ${idx === boundedIndex ? 'search-option--active' : ''}`}
              >
                <button
                  type="button"
                  className="search-option__main"
                  onClick={() => choose(item)}
                  onMouseEnter={() => setActiveIndex(idx)}
                >
                  <span className="search-option__head">
                    <span className="search-option__sym">{item.symbol}</span>
                    <span className={`search-option__tag ${isCustom ? 'search-option__tag--custom' : ''}`}>
                      {isCustom ? 'Custom ticker' : assetClassLabel(item.assetClass, item.supports24h)}
                    </span>
                  </span>
                  <span className="search-option__name">
                    {isCustom ? `Open custom ticker “${item.symbol}”` : item.name}
                  </span>
                </button>
                {!isCustom && (
                  <button
                    type="button"
                    className={`quick-follow-btn ${followed ? 'quick-follow-btn--active' : ''}`}
                    aria-label={followed ? `Unfollow ${item.symbol}` : `Follow ${item.symbol}`}
                    onClick={() => onToggleFollow(item)}
                  >
                    {followed ? '✓' : '+'}
                  </button>
                )}
              </li>
            );
          })}
          {isSearchingRemote && (
            <li className="search-status-row" role="status" data-testid="search-loading">
              Searching live symbols…
            </li>
          )}
          {!isSearchingRemote && trimmedQuery.length > 0 && results.length === 0 && !remoteError && (
            <li className="search-empty-row" role="status" data-testid="search-empty">
              No matching symbols for “{trimmedQuery}”. Try a ticker (e.g. AAPL, BTC-USD) or company name.
            </li>
          )}
          {remoteError && (
            <li className="search-remote-note" role="status" data-testid="search-remote-warning">
              Remote search unavailable ({remoteError}) — showing built-in catalog
              {results.some((r) => r.isCustomFallback) ? ' & custom ticker.' : '.'}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
