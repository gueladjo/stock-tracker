import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadChart, loadQuotes, type DataIssue } from '@/data/marketService';
import { getDemoChart, getDemoQuotes } from '@/data/providers/demo';
import { isKrakenSupported } from '@/data/providers/kraken';
import { getRelatedSymbols, lookupCatalogItem, normalizeSymbol } from '@/domain/catalog';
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
  moveWatchlistItem,
  removeFromWatchlist,
  saveRollbackSnapshot,
  saveState,
  STORAGE_KEY,
  type BrowserStorageHandle,
} from '@/storage/store';

const BUILD_WORKER_URL = (import.meta.env.VITE_WORKER_URL as string | undefined) ?? '';

export type MutateActionResult =
  { ok: true; selectedSymbol: string; settings: AppSettings } | { ok: false; error: string };

export interface TrackerStore {
  state: PersistedState;
  selectedSymbol: string;
  activeRange: ChartRange;
  quotes: Record<string, Quote>;
  chart: ChartSeries;
  quotesLoading: boolean;
  chartLoading: boolean;
  issue: DataIssue | null;
  storagePersistent: boolean;
  lastRefreshedAt: number | null;
  hasRollback: boolean;
  rollbackSavedAt: number | null;
  selectSymbol: (symbol: string) => void;
  setActiveRange: (range: ChartRange) => void;
  followAsset: (info: TradableInfo) => void;
  unfollowAsset: (symbol: string) => void;
  toggleFollow: (info: TradableInfo) => void;
  reorderAsset: (symbol: string, direction: 'up' | 'down') => void;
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
    return [...new Set(all.map(normalizeSymbol).filter(Boolean))];
  }, [selectedSymbol, extraSymbolsKey, state.watchlist]);

  const symbolsKey = symbolsToTrack.join(',');
  const quotesFetchKey = `${state.settings.dataMode}|${state.settings.workerUrl}|${symbolsKey}`;

  // Seed initial quotes immediately from persisted cache + deterministic demo so first paint is instant,
  // while never inventing synthetic demo prices for unknown symbols in live Worker mode.
  const [quotes, setQuotes] = useState<Record<string, Quote>>(() => {
    const seedable =
      state.settings.dataMode === 'worker'
        ? symbolsToTrack.filter((sym) => lookupCatalogItem(sym) !== undefined)
        : state.settings.dataMode === 'browser-direct'
          ? symbolsToTrack.filter((sym) => !isKrakenSupported(sym))
          : symbolsToTrack;
    return {
      ...getDemoQuotes(seedable),
      ...state.cachedQuotes,
    };
  });
  const [chart, setChart] = useState<ChartSeries>(() =>
    state.settings.dataMode === 'worker' && lookupCatalogItem(selectedSymbol) === undefined
      ? emptyChartSeries('1D')
      : getDemoChart(selectedSymbol, '1D'),
  );
  const [quotesLoading, setQuotesLoading] = useState(() => state.settings.dataMode !== 'demo');
  const [settledQuotesKey, setSettledQuotesKey] = useState<string>(() =>
    state.settings.dataMode === 'demo' ? quotesFetchKey : '',
  );
  const [chartLoading, setChartLoading] = useState(() => state.settings.dataMode !== 'demo');
  const [quotesIssue, setQuotesIssue] = useState<DataIssue | null>(null);
  const [chartIssue, setChartIssue] = useState<DataIssue | null>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [rollbackMeta, setRollbackMeta] = useState<{ savedAt: number } | null>(() => {
    const snap = loadRollbackSnapshot(storage, BUILD_WORKER_URL);
    return snap ? { savedAt: snap.savedAt } : null;
  });

  // Keep refs to current state/settings/cachedQuotes for async effects and synchronous rollback checks
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Persist state on change
  useEffect(() => {
    saveState(storage, state);
  }, [storage, state]);

  // Sync updates from other open browser tabs when localStorage is available
  useEffect(() => {
    if (!storagePersistent) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        setState(loadState(storage, BUILD_WORKER_URL));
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

    const run = async () => {
      if (settings.dataMode !== 'demo') setQuotesLoading(true);
      const list = symbolsKey ? symbolsKey.split(',') : [];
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
      setQuotesLoading(false);

      // Persist ONLY genuinely fresh live quotes into localStorage cache (never fallback/missing symbols).
      if (settings.dataMode !== 'demo' && Object.keys(result.freshLiveQuotes).length > 0) {
        setState((prev) => ({
          ...prev,
          cachedQuotes: { ...prev.cachedQuotes, ...result.freshLiveQuotes },
        }));
      }
    };

    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [symbolsKey, quotesFetchKey, state.settings.dataMode, state.settings.workerUrl, refreshNonce]);

  // Fetch chart whenever selectedSymbol, activeRange, data settings, or manual refresh change.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const settings = stateRef.current.settings;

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
  }, [selectedSymbol, activeRange, state.settings.dataMode, state.settings.workerUrl, refreshNonce]);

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
    if (!normalized) return;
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

  const reorderAsset = useCallback((symbol: string, direction: 'up' | 'down') => {
    setState((prev) => ({
      ...prev,
      watchlist: moveWatchlistItem(prev.watchlist, symbol, direction),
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

  const applyBackup = useCallback(
    (payload: BackupPayload): MutateActionResult => {
      const current = stateRef.current;
      const saved = saveRollbackSnapshot(storage, current);
      if (!saved) {
        return {
          ok: false,
          error:
            'Could not save a rollback snapshot (browser storage is full or blocked). Export a JSON backup first before importing.',
        };
      }
      const nextSelected = payload.selectedSymbol || payload.watchlist[0]?.symbol || 'META';
      const nextState: PersistedState = {
        version: 1,
        watchlist: payload.watchlist,
        settings: payload.settings,
        selectedSymbol: nextSelected,
        cachedQuotes: current.cachedQuotes,
      };
      setRollbackMeta({ savedAt: Date.now() });
      setState(nextState);
      return { ok: true, selectedSymbol: nextSelected, settings: nextState.settings };
    },
    [storage],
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
    setState(nextState);
    return { ok: true, selectedSymbol: nextState.selectedSymbol, settings: nextState.settings };
  }, [storage]);

  const resetAll = useCallback((): MutateActionResult => {
    const current = stateRef.current;
    const saved = saveRollbackSnapshot(storage, current);
    if (!saved) {
      return {
        ok: false,
        error:
          'Could not save a rollback snapshot (browser storage is full or blocked). Export a JSON backup first before resetting.',
      };
    }
    const nextState = createDefaultState(BUILD_WORKER_URL);
    setRollbackMeta({ savedAt: Date.now() });
    setState(nextState);
    return { ok: true, selectedSymbol: nextState.selectedSymbol, settings: nextState.settings };
  }, [storage]);

  // Synchronously guarantee Demo quotes for offline / non-Kraken symbols, while never fabricating
  // synthetic quotes for unloaded or unknown symbols in live Worker mode.
  const resolvedQuotes = useMemo(() => {
    if (state.settings.dataMode === 'worker') {
      return quotes;
    }
    const missing = symbolsToTrack.filter((sym) => !(sym in quotes));
    if (missing.length === 0) return quotes;
    if (state.settings.dataMode === 'demo') {
      return { ...quotes, ...getDemoQuotes(missing) };
    }
    const nonKraken = missing.filter((sym) => !isKrakenSupported(sym));
    return nonKraken.length > 0 ? { ...quotes, ...getDemoQuotes(nonKraken) } : quotes;
  }, [quotes, symbolsToTrack, state.settings.dataMode]);

  const isQuotesLoading =
    quotesLoading || (state.settings.dataMode !== 'demo' && settledQuotesKey !== quotesFetchKey);

  const storageIssue: DataIssue | null = storagePersistent
    ? null
    : {
        severity: 'warning',
        source: 'storage',
        title: 'Browser storage is unavailable',
        message: 'Running in a temporary in-memory session because localStorage is restricted.',
        hint: 'Your watchlist and settings changes will not persist after reload unless you export a JSON backup.',
      };

  return {
    state,
    selectedSymbol,
    activeRange,
    quotes: resolvedQuotes,
    chart,
    quotesLoading: isQuotesLoading,
    chartLoading,
    issue: quotesIssue ?? chartIssue ?? storageIssue,
    storagePersistent,
    lastRefreshedAt,
    hasRollback: rollbackMeta !== null,
    rollbackSavedAt: rollbackMeta?.savedAt ?? null,
    selectSymbol,
    setActiveRange,
    followAsset,
    unfollowAsset,
    toggleFollow,
    reorderAsset,
    updateSettings,
    refreshNow,
    applyBackup,
    restoreRollback,
    resetAll,
  };
}
