import { useEffect, useRef, useState } from 'react';
import { searchAssets } from '@/data/marketService';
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
  const [results, setResults] = useState<TradableInfo[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const internalInputRef = useRef<HTMLInputElement | null>(null);
  const actualInputRef = inputRef ?? internalInputRef;

  useEffect(() => {
    let cancelled = false;
    const handle = window.setTimeout(
      () => {
        void searchAssets(query, settings).then((items) => {
          if (cancelled) return;
          setResults(items);
          setActiveIndex(0);
        });
      },
      query.trim() ? 90 : 0,
    );

    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [query, settings]);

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
    actualInputRef.current?.blur();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open) {
      if (e.key === 'ArrowDown') setOpen(true);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(results.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && results[activeIndex]) {
      e.preventDefault();
      choose(results[activeIndex]!);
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
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
        />
      </div>

      {open && results.length > 0 && (
        <ul className="search-dropdown" role="listbox" data-testid="search-results">
          {results.map((item, idx) => {
            const followed = followedSymbols.has(item.symbol);
            return (
              <li
                key={item.symbol}
                role="option"
                aria-selected={idx === activeIndex}
                className={`search-option ${idx === activeIndex ? 'search-option--active' : ''}`}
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
        </ul>
      )}
    </div>
  );
}
