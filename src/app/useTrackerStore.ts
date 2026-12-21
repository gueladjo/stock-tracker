import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadChart, loadQuotes, type DataIssue } from '@/data/marketService';
import { getDemoChart, getDemoQuotes } from '@/data/providers/demo';
import { isKrakenSupported } from '@/data/providers/kraken';
import { getRelatedSymbols, isValidSymbol, lookupCatalogItem, normalizeSymbol } from '@/domain/catalog';
import type {
  AppSettings,
  BackupPayload,
  ChartRange,
  ChartSeries,
  PersistedState,
  Quote,
  TradableInfo,
} from '@/domain/types';
import {
  addToWatchlist,
  createDefaultState,
  createSafeBrowserStorage,
  loadRollbackSnapshot,
  loadState,
  persistStateWithCacheRetry,
  pruneCachedQuotes,
  removeFromWatchlist,
  reorderWatchlist,
  ROLLBACK_KEY,
  saveRollbackSnapshot,
  STORAGE_KEY,
  type BrowserStorageHandle,
} from '@/storage/store';

const BUILD_WORKER_URL = (import.meta.env.VITE_WORKER_URL as string | undefined) ?? '';

export type MutateActionResult =
  | {
      ok: true;
      selectedSymbol: string;
      settings: AppSettings;
      memoryOnly?: boolean;
      strippedCache?: boolean;
    }
  | { ok: false; error: string };

export interface TrackerStore {
  state: PersistedState;
  selectedSymbol: string;
  activeRange: ChartRange;
  quotes: Record<string, Quote>;
  chart: ChartSeries;
  quotesLoading: boolean;
  chartLoading: boolean;
  issue: DataIssue | null;
  issues: DataIssue[];
  storagePersistent: boolean;
  lastRefreshedAt: number | null;
  hasRollback: boolean;
  rollbackSavedAt: number | null;
  selectSymbol: (symbol: string) => void;
  setActiveRange: (range: ChartRange) => void;
  followAsset: (info: TradableInfo) => void;
  unfollowAsset: (symbol: string) => void;
  toggleFollow: (info: TradableInfo) => void;
  reorderWatchlist: (fromIndex: number, toIndex: number) => void;
  updateSettings: (patch: Partial<AppSettings>) => void;
  refreshNow: () => void;
  applyBackup: (payload: BackupPayload) => MutateActionResult;
  restoreRollback: () => MutateActionResult;
  resetAll: () => MutateActionResult;
}

function emptyChartSeries(range: ChartRange): ChartSeries {
  return {
    symbol: '',
    range,
    currency: 'USD',
    previousClose: 0,
    points: [],
    sessionBands: [],
    source: 'worker',
    fetchedAt: 0,
  };
}

function seedQuotesForMode(
  dataMode: AppSettings['dataMode'],
  symbols: readonly string[],
  cachedQuotes: Record<string, Quote>,
): Record<string, Quote> {
  if (dataMode === 'demo') {
    return getDemoQuotes(symbols);
  }
  if (dataMode === 'worker') {
    return { ...cachedQuotes };
  }
  const nonKraken = symbols.filter((sym) => !isKrakenSupported(sym));
  const krakenCached: Record<string, Quote> = {};
  for (const [sym, quote] of Object.entries(cachedQuotes)) {
    if (isKrakenSupported(sym) && quote.source !== 'demo') {
      krakenCached[sym] = quote;
    }
  }
  return {
    ...getDemoQuotes(nonKraken),
    ...krakenCached,
  };
}

export function useTrackerStore(routeSymbol?: string, extraSymbols: readonly string[] = []): TrackerStore {
  const storageHandleRef = useRef<BrowserStorageHandle | null>(null);
  if (!storageHandleRef.current) {
    storageHandleRef.current = createSafeBrowserStorage();
  }
  const storage = storageHandleRef.current.storage;
  const storagePersistent = storageHandleRef.current.persistent;

  const [state, setState] = useState<PersistedState>(() => loadState(storage, BUILD_WORKER_URL));
  const [activeRange, setActiveRange] = useState<ChartRange>('1D');

  const selectedSymbol = routeSymbol ? normalizeSymbol(routeSymbol) : state.selectedSymbol;

  const extraSymbolsKey = extraSymbols.map(normalizeSymbol).filter(Boolean).join(',');
  const symbolsToTrack = useMemo(() => {
    const related = getRelatedSymbols(selectedSymbol);
    const extras = extraSymbolsKey ? extraSymbolsKey.split(',') : [];
    const all = [selectedSymbol, ...extras, ...state.watchlist.map((w) => w.symbol), ...related];
    return [...new Set(all.map(normalizeSymbol).filter(isValidSymbol))];
  }, [selectedSymbol, extraSymbolsKey, state.watchlist]);

  const symbolsKey = symbolsToTrack.join(',');
  const modeKey = `${state.settings.dataMode}|${state.settings.workerUrl}`;
  const quotesFetchKey = `${modeKey}|${symbolsKey}`;

  // Seed initial quotes strictly for the active data mode so demo samples never leak into Worker mode
  // and cached live quotes never override Demo mode.
  const [quotes, setQuotes] = useState<Record<string, Quote>>(() =>
    seedQuotesForMode(state.settings.dataMode, symbolsToTrack, state.cachedQuotes),
  );
  const [chart, setChart] = useState<ChartSeries>(() =>
    state.settings.dataMode === 'worker' && lookupCatalogItem(selectedSymbol) === undefined
      ? emptyChartSeries('1D')
      : getDemoChart(selectedSymbol, '1D'),
  );
  const [quotesLoading, setQuotesLoading] = useState(() => state.settings.dataMode !== 'demo');
  const [settledQuotesKey, setSettledQuotesKey] = useState<string>(() =>
    state.settings.dataMode === 'demo' ? quotesFetchKey : '',
  );
  const [settledModeKey, setSettledModeKey] = useState<string>(() =>
    state.settings.dataMode === 'demo' ? modeKey : '',
  );
  const [chartLoading, setChartLoading] = useState(() => state.settings.dataMode !== 'demo');
  const [quotesIssue, setQuotesIssue] = useState<DataIssue | null>(null);
  const [chartIssue, setChartIssue] = useState<DataIssue | null>(null);
  const [storageWriteFailed, setStorageWriteFailed] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [rollbackMeta, setRollbackMeta] = useState<{ savedAt: number } | null>(() => {
    const snap = loadRollbackSnapshot(storage, BUILD_WORKER_URL);
    return snap ? { savedAt: snap.savedAt } : null;
  });

  // Keep refs to current state/settings/cachedQuotes for async effects and synchronous rollback checks
  const stateRef = useRef(state);
  const skipNextPersistRef = useRef(false);
  const prevQuotesModeKeyRef = useRef(modeKey);
  const prevChartModeKeyRef = useRef(modeKey);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Persist state on change, retrying without volatile cachedQuotes if browser storage quota is exceeded.
  useEffect(() => {
    if (skipNextPersistRef.current) {
      skipNextPersistRef.current = false;
      return;
    }
    const persisted = persistStateWithCacheRetry(storage, state);
    setStorageWriteFailed(!persisted.ok);
  }, [storage, state]);

  // Sync updates from other open browser tabs without writing redundant echoes back to localStorage.
  useEffect(() => {
    if (!storagePersistent) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY || e.key === null) {
        skipNextPersistRef.current = true;
        setState(loadState(storage, BUILD_WORKER_URL));
      }
      if (e.key === ROLLBACK_KEY || e.key === null) {
        const snap = loadRollbackSnapshot(storage, BUILD_WORKER_URL);
        setRollbackMeta(snap ? { savedAt: snap.savedAt } : null);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [storage, storagePersistent]);

  // Fetch quotes whenever tracked symbols, data settings, or manual refresh change.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const settings = stateRef.current.settings;
    const cachedQuotes = stateRef.current.cachedQuotes;
    const list = symbolsKey ? symbolsKey.split(',') : [];

    if (prevQuotesModeKeyRef.current !== modeKey) {
      prevQuotesModeKeyRef.current = modeKey;
      setQuotes(seedQuotesForMode(settings.dataMode, list, cachedQuotes));
      setQuotesIssue(null);
    }

    const run = async () => {
      if (settings.dataMode !== 'demo') setQuotesLoading(true);
      const result = await loadQuotes(list, settings, fetch, cachedQuotes, controller.signal);
      if (cancelled || controller.signal.aborted) return;

      setQuotes((prev) => {
        const next = { ...prev, ...result.quotes };
        for (const sym of result.unavailableSymbols) {
          delete next[sym];
        }
        return next;
      });
      setQuotesIssue(result.issue ?? null);
      setLastRefreshedAt(Date.now());
      setSettledQuotesKey(quotesFetchKey);
      setSettledModeKey(modeKey);
      setQuotesLoading(false);

      // Persist ONLY genuinely fresh live quotes into bounded localStorage cache (never fallback/missing symbols).
      if (settings.dataMode !== 'demo' && Object.keys(result.freshLiveQuotes).length > 0) {
        setState((prev) => ({
          ...prev,
          cachedQuotes: pruneCachedQuotes({ ...prev.cachedQuotes, ...result.freshLiveQuotes }, list),
        }));
      }
    };

    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [symbolsKey, modeKey, quotesFetchKey, state.settings.dataMode, state.settings.workerUrl, refreshNonce]);

  // Fetch chart whenever selectedSymbol, activeRange, data settings, or manual refresh change.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const settings = stateRef.current.settings;

    if (prevChartModeKeyRef.current !== modeKey) {
      prevChartModeKeyRef.current = modeKey;
      if (settings.dataMode === 'worker') {
        setChart(emptyChartSeries(activeRange));
      }
      setChartIssue(null);
    }

    const run = async () => {
      if (settings.dataMode !== 'demo') setChartLoading(true);
      const result = await loadChart(selectedSymbol, activeRange, settings, fetch, controller.signal);
      if (cancelled || controller.signal.aborted) return;
      setChart(result.series);
      setChartIssue(result.issue ?? null);
      setChartLoading(false);
    };

    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selectedSymbol, activeRange, modeKey, state.settings.dataMode, state.settings.workerUrl, refreshNonce]);

  // Auto-refresh polling for live modes while tab is visible.
  useEffect(() => {
    const sec = state.settings.refreshSeconds;
    if (state.settings.dataMode === 'demo' || sec <= 0) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setRefreshNonce((n) => n + 1);
      }
    }, sec * 1000);
    return () => window.clearInterval(id);
  }, [state.settings.dataMode, state.settings.refreshSeconds]);

  const selectSymbol = useCallback((symbol: string) => {
    const normalized = normalizeSymbol(symbol);
    if (!normalized || !isValidSymbol(normalized)) return;
    setState((prev) => (prev.selectedSymbol === normalized ? prev : { ...prev, selectedSymbol: normalized }));
  }, []);

  const followAsset = useCallback((info: TradableInfo) => {
    setState((prev) => ({
      ...prev,
      watchlist: addToWatchlist(prev.watchlist, info),
    }));
  }, []);

  const unfollowAsset = useCallback((symbol: string) => {
    setState((prev) => ({
      ...prev,
      watchlist: removeFromWatchlist(prev.watchlist, symbol),
    }));
  }, []);

  const toggleFollow = useCallback((info: TradableInfo) => {
    const normalized = normalizeSymbol(info.symbol);
    setState((prev) => {
      const exists = prev.watchlist.some((w) => w.symbol === normalized);
      return {
        ...prev,
        watchlist: exists
          ? removeFromWatchlist(prev.watchlist, normalized)
          : addToWatchlist(prev.watchlist, info),
      };
    });
  }, []);

  const reorderWatchlistItems = useCallback((fromIndex: number, toIndex: number) => {
    setState((prev) => ({
      ...prev,
      watchlist: reorderWatchlist(prev.watchlist, fromIndex, toIndex),
    }));
  }, []);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setState((prev) => {
      const nextSettings = { ...prev.settings, ...patch };
      if (nextSettings.dataMode === 'worker' && !nextSettings.workerUrl) {
        nextSettings.dataMode = 'demo';
      }
      return { ...prev, settings: nextSettings };
    });
  }, []);

  const refreshNow = useCallback(() => {
    setRefreshNonce((n) => n + 1);
  }, []);

  const commitDurableState = useCallback(
    (
      nextState: PersistedState,
      options: { saveRollbackFrom?: PersistedState; rollbackFailureError?: string },
    ): MutateActionResult => {
      let previousRollbackRaw: string | null = null;
      let hadPreviousRollback = false;
      if (options.saveRollbackFrom) {
        try {
          previousRollbackRaw = storage.getItem(ROLLBACK_KEY);
          hadPreviousRollback = previousRollbackRaw !== null;
        } catch {
          previousRollbackRaw = null;
          hadPreviousRollback = false;
        }
        const savedRollback = saveRollbackSnapshot(storage, options.saveRollbackFrom);
        if (!savedRollback) {
          return {
            ok: false,
            error:
              options.rollbackFailureError ??
              'Could not save a rollback snapshot (browser storage is full or blocked). Export a JSON backup first.',
          };
        }
      }

      const persisted = persistStateWithCacheRetry(storage, nextState);
      if (!persisted.ok) {
        if (options.saveRollbackFrom) {
          try {
            if (hadPreviousRollback && previousRollbackRaw !== null) {
              storage.setItem(ROLLBACK_KEY, previousRollbackRaw);
            } else {
              storage.removeItem(ROLLBACK_KEY);
            }
          } catch {
            // Best-effort restore of previous rollback slot
          }
        }
        setStorageWriteFailed(true);
        return {
          ok: false,
          error:
            'Could not save changes to browser storage (quota exceeded or blocked). Your existing watchlist and settings were preserved.',
        };
      }

      skipNextPersistRef.current = true;
      stateRef.current = persisted.state;
      setStorageWriteFailed(false);
      if (options.saveRollbackFrom) {
        setRollbackMeta({ savedAt: Date.now() });
      }
      setState(persisted.state);
      return {
        ok: true,
        selectedSymbol: persisted.state.selectedSymbol,
        settings: persisted.state.settings,
        memoryOnly: !storagePersistent,
        strippedCache: persisted.strippedCache,
      };
    },
    [storage, storagePersistent],
  );

  const applyBackup = useCallback(
    (payload: BackupPayload): MutateActionResult => {
      const current = stateRef.current;
      const nextSelected = payload.selectedSymbol || payload.watchlist[0]?.symbol || 'META';
      const nextState: PersistedState = {
        version: 1,
        watchlist: payload.watchlist,
        settings: payload.settings,
        selectedSymbol: nextSelected,
        cachedQuotes: current.cachedQuotes,
      };
      return commitDurableState(nextState, {
        saveRollbackFrom: current,
        rollbackFailureError:
          'Could not save a rollback snapshot (browser storage is full or blocked). Export a JSON backup first before importing.',
      });
    },
    [commitDurableState],
  );

  const restoreRollback = useCallback((): MutateActionResult => {
    const snap = loadRollbackSnapshot(storage, BUILD_WORKER_URL);
    if (!snap) {
      return { ok: false, error: 'No rollback snapshot found.' };
    }
    const nextState: PersistedState = {
      ...snap.state,
      cachedQuotes: stateRef.current.cachedQuotes,
    };
    return commitDurableState(nextState, {});
  }, [storage, commitDurableState]);

  const resetAll = useCallback((): MutateActionResult => {
    const current = stateRef.current;
    const nextState = createDefaultState(BUILD_WORKER_URL);
    return commitDurableState(nextState, {
      saveRollbackFrom: current,
      rollbackFailureError:
        'Could not save a rollback snapshot (browser storage is full or blocked). Export a JSON backup first before resetting.',
    });
  }, [commitDurableState]);

  // Synchronously guarantee mode-accurate quotes on mode transitions and first paint without leaking
  // synthetic Demo prices into live Worker mode or stale live cache into Demo mode.
  const resolvedQuotes = useMemo(() => {
    if (state.settings.dataMode === 'worker') {
      return settledModeKey === modeKey ? quotes : state.cachedQuotes;
    }
    if (state.settings.dataMode === 'demo') {
      const demoOut: Record<string, Quote> = {};
      for (const sym of symbolsToTrack) {
        const existing = quotes[sym];
        if (existing && existing.source === 'demo') {
          demoOut[sym] = existing;
        }
      }
      const missing = symbolsToTrack.filter((sym) => !(sym in demoOut));
      return missing.length > 0 ? { ...demoOut, ...getDemoQuotes(missing) } : demoOut;
    }
    const out: Record<string, Quote> = {};
    const missingNonKraken: string[] = [];
    for (const sym of symbolsToTrack) {
      const existing = quotes[sym];
      if (isKrakenSupported(sym)) {
        if (existing && (existing.source !== 'demo' || settledModeKey === modeKey)) {
          out[sym] = existing;
        } else if (state.cachedQuotes[sym] && state.cachedQuotes[sym]!.source !== 'demo') {
          out[sym] = state.cachedQuotes[sym]!;
        }
      } else if (existing && existing.source === 'demo') {
        out[sym] = existing;
      } else {
        missingNonKraken.push(sym);
      }
    }
    return missingNonKraken.length > 0 ? { ...out, ...getDemoQuotes(missingNonKraken) } : out;
  }, [quotes, symbolsToTrack, state.settings.dataMode, state.cachedQuotes, settledModeKey, modeKey]);

  const isQuotesLoading =
    quotesLoading || (state.settings.dataMode !== 'demo' && settledQuotesKey !== quotesFetchKey);

  const activeIssues = useMemo(() => {
    const storageIssue: DataIssue | null = !storagePersistent
      ? {
          severity: 'warning',
          source: 'storage',
          title: 'Browser storage is unavailable',
          message: 'Running in a temporary in-memory session because localStorage is restricted.',
          hint: 'Your watchlist and settings changes will not persist after reload unless you export a JSON backup.',
        }
      : storageWriteFailed
        ? {
            severity: 'warning',
            source: 'storage',
            title: 'Browser storage quota exceeded',
            message: 'Recent watchlist or settings changes could not be saved to localStorage.',
            hint: 'Export a JSON backup in Settings or free site storage in your browser.',
          }
        : null;
    const raw = [quotesIssue, chartIssue, storageIssue].filter((item): item is DataIssue => item !== null);
    // Surface blocking errors before warnings while keeping every active issue visible.
    return raw.sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'));
  }, [quotesIssue, chartIssue, storagePersistent, storageWriteFailed]);

  return {
    state,
    selectedSymbol,
    activeRange,
    quotes: resolvedQuotes,
    chart,
    quotesLoading: isQuotesLoading,
    chartLoading,
    issue: activeIssues[0] ?? null,
    issues: activeIssues,
    storagePersistent,
    lastRefreshedAt,
    hasRollback: rollbackMeta !== null,
    rollbackSavedAt: rollbackMeta?.savedAt ?? null,
    selectSymbol,
    setActiveRange,
    followAsset,
    unfollowAsset,
    toggleFollow,
    reorderWatchlist: reorderWatchlistItems,
    updateSettings,
    refreshNow,
    applyBackup,
    restoreRollback,
    resetAll,
  };
}
