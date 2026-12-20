import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadChart, loadQuotes, type DataIssue } from '@/data/marketService';
import { getDemoChart, getDemoQuotes } from '@/data/providers/demo';
import { fallbackTradableInfo, getRelatedSymbols, normalizeSymbol } from '@/domain/catalog';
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

export function useTrackerStore(routeSymbol?: string): TrackerStore {
  const storageHandleRef = useRef<BrowserStorageHandle | null>(null);
  if (!storageHandleRef.current) {
    storageHandleRef.current = createSafeBrowserStorage();
  }
  const storage = storageHandleRef.current.storage;
  const storagePersistent = storageHandleRef.current.persistent;

  const [state, setState] = useState<PersistedState>(() => loadState(storage, BUILD_WORKER_URL));
  const [activeRange, setActiveRange] = useState<ChartRange>('1D');

  const selectedSymbol = routeSymbol ? normalizeSymbol(routeSymbol) : state.selectedSymbol;

  const symbolsToTrack = useMemo(() => {
    const related = getRelatedSymbols(selectedSymbol);
    const all = [selectedSymbol, ...state.watchlist.map((w) => w.symbol), ...related];
    return [...new Set(all.map(normalizeSymbol).filter(Boolean))];
  }, [selectedSymbol, state.watchlist]);

  // Seed initial quotes immediately from persisted cache + deterministic demo so first paint is instant.
  const [quotes, setQuotes] = useState<Record<string, Quote>>(() => ({
    ...getDemoQuotes(symbolsToTrack),
    ...state.cachedQuotes,
  }));
  const [chart, setChart] = useState<ChartSeries>(() => getDemoChart(selectedSymbol, '1D'));
  const [quotesLoading, setQuotesLoading] = useState(false);
  const [chartLoading, setChartLoading] = useState(false);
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
  const symbolsKey = symbolsToTrack.join(',');
  useEffect(() => {
    let cancelled = false;
    const settings = stateRef.current.settings;
    const cachedQuotes = stateRef.current.cachedQuotes;

    const run = async () => {
      if (settings.dataMode !== 'demo') setQuotesLoading(true);
      const list = symbolsKey ? symbolsKey.split(',') : [];
      const result = await loadQuotes(list, settings, fetch, cachedQuotes);
      if (cancelled) return;

      setQuotes((prev) => ({ ...prev, ...result.quotes }));
      setQuotesIssue(result.issue ?? null);
      setLastRefreshedAt(Date.now());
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
    };
  }, [symbolsKey, state.settings.dataMode, state.settings.workerUrl, refreshNonce]);

  // Fetch chart whenever selectedSymbol, activeRange, data settings, or manual refresh change.
  useEffect(() => {
    let cancelled = false;
    const settings = stateRef.current.settings;

    const run = async () => {
      if (settings.dataMode !== 'demo') setChartLoading(true);
      const result = await loadChart(selectedSymbol, activeRange, settings);
      if (cancelled) return;
      setChart(result.series);
      setChartIssue(result.issue ?? null);
      setChartLoading(false);
    };

    void run();
    return () => {
      cancelled = true;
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

  // Guarantee active quote exists synchronously even for newly entered arbitrary symbols
  const resolvedQuotes = useMemo(() => {
    if (selectedSymbol in quotes) return quotes;
    const info = fallbackTradableInfo(selectedSymbol);
    return { ...quotes, ...getDemoQuotes([info.symbol]) };
  }, [quotes, selectedSymbol]);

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
    quotesLoading,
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
