import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadChart, loadQuotes, type DataIssue } from '@/data/marketService';
import { getDemoChart, getDemoQuotes } from '@/data/providers/demo';
import { isKrakenSupported } from '@/data/providers/kraken';
import { fetchWorkerState, saveWorkerState, WorkerRequestError } from '@/data/providers/worker';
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
import { parseBackupJson } from '@/storage/backup';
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
import {
  clearSyncMeta,
  computeSyncFingerprint,
  createSyncablePayload,
  emptySyncMeta,
  loadSyncMeta,
  loadSyncToken,
  reconcileSyncState,
  sanitizeSyncToken,
  saveSyncMeta,
  saveSyncToken,
  SYNC_META_KEY,
  SYNC_TOKEN_KEY,
  type RemoteStateSnapshot,
  type SyncMeta,
} from '@/storage/sync';

const BUILD_WORKER_URL = (import.meta.env.VITE_WORKER_URL as string | undefined) ?? '';
const SYNC_PUSH_DEBOUNCE_MS = 1200;
const SYNC_VISIBILITY_COOLDOWN_MS = 30_000;

export type SyncStatusKind = 'disabled' | 'idle' | 'syncing' | 'synced' | 'error';

export interface CloudSyncState {
  status: SyncStatusKind;
  lastSyncedAt: number | null;
  detail?: string;
  error?: DataIssue;
}

export type SyncActionResult =
  | {
      ok: true;
      message: string;
      selectedSymbol?: string;
      pulled?: boolean;
    }
  | { ok: false; error: string; hint?: string };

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
  syncToken: string;
  cloudSync: CloudSyncState;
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
  saveCloudSyncToken: (rawToken: string) => Promise<SyncActionResult>;
  clearCloudSyncToken: () => void;
  syncNow: () => Promise<SyncActionResult>;
}

function toSyncIssue(err: unknown): DataIssue {
  if (err instanceof WorkerRequestError) {
    return {
      severity: 'warning',
      source: 'sync',
      code: err.code,
      title: err.title,
      message: err.message,
      hint: err.hint,
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return {
    severity: 'warning',
    source: 'sync',
    title: 'Cloud sync failed',
    message: msg,
    hint: 'Your watchlist remains saved locally in this browser. Open Settings to retry or check your sync token.',
  };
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
  const [syncToken, setSyncToken] = useState<string>(() => loadSyncToken(storage));
  const initialSyncMeta = useMemo(() => loadSyncMeta(storage), [storage]);
  const [cloudSync, setCloudSync] = useState<CloudSyncState>(() => {
    const token = loadSyncToken(storage);
    if (!token) return { status: 'disabled', lastSyncedAt: null };
    return {
      status: 'idle',
      lastSyncedAt: initialSyncMeta.lastSyncedAt,
    };
  });

  // Keep refs to current state/settings/cachedQuotes for async effects and synchronous rollback checks
  const stateRef = useRef(state);
  const syncTokenRef = useRef(syncToken);
  const syncMetaRef = useRef<SyncMeta>(initialSyncMeta);
  const skipNextPersistRef = useRef(false);
  const skipNextSyncPushRef = useRef(false);
  const skipNextAutoSyncRef = useRef(false);
  const prevQuotesModeKeyRef = useRef(modeKey);
  const prevChartModeKeyRef = useRef(modeKey);
  const syncAbortRef = useRef<AbortController | null>(null);
  const syncGenRef = useRef(0);
  const lastSyncCheckAtRef = useRef(0);
  const syncFingerprint = useMemo(
    () =>
      computeSyncFingerprint({
        watchlist: state.watchlist,
        selectedSymbol: state.selectedSymbol,
        settings: {
          refreshSeconds: state.settings.refreshSeconds,
          theme: state.settings.theme,
          showExtendedBands: state.settings.showExtendedBands,
          timezoneMode: state.settings.timezoneMode,
        },
      }),
    [
      state.watchlist,
      state.selectedSymbol,
      state.settings.refreshSeconds,
      state.settings.theme,
      state.settings.showExtendedBands,
      state.settings.timezoneMode,
    ],
  );
  const prevSyncFingerprintRef = useRef(syncFingerprint);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    syncTokenRef.current = syncToken;
  }, [syncToken]);

  useEffect(() => {
    return () => {
      syncAbortRef.current?.abort();
      syncAbortRef.current = null;
    };
  }, []);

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
        skipNextSyncPushRef.current = true;
        setState(loadState(storage, BUILD_WORKER_URL));
      }
      if (e.key === ROLLBACK_KEY || e.key === null) {
        const snap = loadRollbackSnapshot(storage, BUILD_WORKER_URL);
        setRollbackMeta(snap ? { savedAt: snap.savedAt } : null);
      }
      if (e.key === SYNC_TOKEN_KEY || e.key === null) {
        const nextToken = loadSyncToken(storage);
        syncTokenRef.current = nextToken;
        setSyncToken(nextToken);
        if (!nextToken) {
          setCloudSync({ status: 'disabled', lastSyncedAt: null });
        }
      }
      if (e.key === SYNC_META_KEY || e.key === null) {
        syncMetaRef.current = loadSyncMeta(storage);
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

  const updateSyncMeta = useCallback(
    (next: SyncMeta) => {
      syncMetaRef.current = next;
      saveSyncMeta(storage, next);
    },
    [storage],
  );

  const runSyncReconcile = useCallback(
    async (overrideToken?: string): Promise<SyncActionResult> => {
      const token = overrideToken !== undefined ? overrideToken : syncTokenRef.current;
      const current = stateRef.current;
      if (!token) {
        setCloudSync({ status: 'disabled', lastSyncedAt: null });
        return {
          ok: false,
          error: 'No sync token configured. Leave blank to stay in local-only mode.',
        };
      }
      if (current.settings.dataMode !== 'worker' || !current.settings.workerUrl) {
        setCloudSync({
          status: 'idle',
          lastSyncedAt: syncMetaRef.current.lastSyncedAt,
          detail: 'Switch Market Data Source to Cloudflare Worker Proxy to sync.',
        });
        return {
          ok: false,
          error: 'Cloud sync requires Cloudflare Worker Proxy mode with a configured Worker URL.',
        };
      }

      syncAbortRef.current?.abort();
      const controller = new AbortController();
      syncAbortRef.current = controller;
      const gen = ++syncGenRef.current;
      lastSyncCheckAtRef.current = Date.now();
      setCloudSync((prev) => ({
        status: 'syncing',
        lastSyncedAt: prev.lastSyncedAt,
        detail: 'Syncing with Cloudflare KV…',
      }));

      try {
        const remoteRes = await fetchWorkerState(
          current.settings.workerUrl,
          token,
          fetch,
          undefined,
          controller.signal,
        );
        if (controller.signal.aborted || syncGenRef.current !== gen) {
          return { ok: false, error: 'Sync cancelled.' };
        }

        let remote: RemoteStateSnapshot;
        if (!remoteRes.exists) {
          remote = { exists: false, updatedAt: null, payload: null };
        } else {
          const parsed = parseBackupJson(JSON.stringify(remoteRes.state), BUILD_WORKER_URL);
          if (!parsed.ok) {
            throw new WorkerRequestError({
              code: 'INVALID_RESPONSE',
              title: 'Invalid cloud sync data',
              message: `Remote Cloudflare KV snapshot could not be parsed (${parsed.error}).`,
              hint: 'Export a local JSON backup or re-save from a healthy device.',
            });
          }
          remote = {
            exists: true,
            updatedAt: remoteRes.updatedAt,
            payload: parsed.payload,
          };
        }

        const latestLocal = stateRef.current;
        const action = reconcileSyncState({
          localState: latestLocal,
          remote,
          meta: syncMetaRef.current,
          buildWorkerUrl: BUILD_WORKER_URL,
        });

        if (action.action === 'noop') {
          updateSyncMeta({
            ...syncMetaRef.current,
            lastSyncedAt: action.remoteUpdatedAt,
            lastSyncedHash: action.fingerprint,
          });
          const message = 'Cloud state is already up to date.';
          setCloudSync({ status: 'synced', lastSyncedAt: action.remoteUpdatedAt, detail: message });
          return { ok: true, message };
        }

        if (action.action === 'push') {
          const saved = await saveWorkerState(
            latestLocal.settings.workerUrl,
            token,
            action.payload,
            fetch,
            undefined,
            controller.signal,
          );
          if (controller.signal.aborted || syncGenRef.current !== gen) {
            return { ok: false, error: 'Sync cancelled.' };
          }
          updateSyncMeta({
            lastSyncedAt: saved.updatedAt,
            lastSyncedHash: action.fingerprint,
            localModifiedAt: saved.updatedAt,
          });
          const count = action.payload.watchlist.length;
          const message =
            action.reason === 'seed-empty-remote'
              ? `Initialized Cloudflare KV with ${count} watchlist ${count === 1 ? 'item' : 'items'} and your settings.`
              : `Uploaded ${count} watchlist ${count === 1 ? 'item' : 'items'} to Cloudflare KV.`;
          setCloudSync({ status: 'synced', lastSyncedAt: saved.updatedAt, detail: message });
          return { ok: true, message };
        }

        if (action.action === 'pull') {
          const willChangeFingerprint =
            computeSyncFingerprint(action.nextState) !== prevSyncFingerprintRef.current;
          if (willChangeFingerprint) {
            skipNextSyncPushRef.current = true;
          }
          const committed = commitDurableState(
            action.nextState,
            action.saveRollback ? { saveRollbackFrom: latestLocal } : {},
          );
          if (!committed.ok) {
            skipNextSyncPushRef.current = false;
            throw new Error(committed.error);
          }
          updateSyncMeta({
            lastSyncedAt: action.remoteUpdatedAt,
            lastSyncedHash: action.fingerprint,
            localModifiedAt: action.remoteUpdatedAt,
          });
          const count = action.nextState.watchlist.length;
          const message =
            action.reason === 'fresh-device'
              ? `Loaded ${count} watchlist ${count === 1 ? 'item' : 'items'} from Cloudflare KV.`
              : `Updated ${count} watchlist ${count === 1 ? 'item' : 'items'} from Cloudflare KV.`;
          setCloudSync({ status: 'synced', lastSyncedAt: action.remoteUpdatedAt, detail: message });
          return {
            ok: true,
            message,
            selectedSymbol: committed.selectedSymbol,
            pulled: true,
          };
        }

        // merge-and-push (first-time connection when both local and remote have custom non-default data)
        const willChangeFingerprint =
          computeSyncFingerprint(action.nextState) !== prevSyncFingerprintRef.current;
        if (willChangeFingerprint) {
          skipNextSyncPushRef.current = true;
        }
        const committed = commitDurableState(action.nextState, { saveRollbackFrom: latestLocal });
        if (!committed.ok) {
          skipNextSyncPushRef.current = false;
          throw new Error(committed.error);
        }
        const saved = await saveWorkerState(
          latestLocal.settings.workerUrl,
          token,
          action.payload,
          fetch,
          undefined,
          controller.signal,
        );
        if (controller.signal.aborted || syncGenRef.current !== gen) {
          return { ok: false, error: 'Sync cancelled.' };
        }
        updateSyncMeta({
          lastSyncedAt: saved.updatedAt,
          lastSyncedHash: action.fingerprint,
          localModifiedAt: saved.updatedAt,
        });
        const count = action.nextState.watchlist.length;
        const message = `Merged local and cloud watchlists (${count} ${count === 1 ? 'item' : 'items'}) and synced to Cloudflare KV (rollback snapshot saved).`;
        setCloudSync({ status: 'synced', lastSyncedAt: saved.updatedAt, detail: message });
        return {
          ok: true,
          message,
          selectedSymbol: committed.selectedSymbol,
          pulled: true,
        };
      } catch (err) {
        if (controller.signal.aborted || syncGenRef.current !== gen) {
          return { ok: false, error: 'Sync cancelled.' };
        }
        const issue = toSyncIssue(err);
        setCloudSync((prev) => ({
          status: 'error',
          lastSyncedAt: prev.lastSyncedAt,
          detail: issue.message,
          error: issue,
        }));
        return { ok: false, error: `${issue.title}: ${issue.message}`, hint: issue.hint };
      } finally {
        if (syncAbortRef.current === controller) {
          syncAbortRef.current = null;
        }
      }
    },
    [commitDurableState, updateSyncMeta],
  );

  // Initial sync on startup / entering Worker mode when a sync token is configured.
  useEffect(() => {
    if (skipNextAutoSyncRef.current) {
      skipNextAutoSyncRef.current = false;
      return;
    }
    if (!syncToken) {
      setCloudSync({ status: 'disabled', lastSyncedAt: null });
      return;
    }
    if (state.settings.dataMode !== 'worker' || !state.settings.workerUrl) {
      setCloudSync((prev) => ({
        status: 'idle',
        lastSyncedAt: prev.lastSyncedAt,
        detail: 'Sync token saved. Switch to Cloudflare Worker Proxy mode to sync.',
      }));
      return;
    }
    void runSyncReconcile(syncToken);
  }, [syncToken, state.settings.dataMode, state.settings.workerUrl, runSyncReconcile]);

  // Debounced push to Cloudflare KV when user-editable state changes (ignores cachedQuotes updates).
  useEffect(() => {
    if (syncFingerprint === prevSyncFingerprintRef.current) return;
    prevSyncFingerprintRef.current = syncFingerprint;

    if (skipNextSyncPushRef.current) {
      skipNextSyncPushRef.current = false;
      return;
    }

    if (!syncToken) return;

    const modifiedAt = Date.now();
    updateSyncMeta({
      ...syncMetaRef.current,
      localModifiedAt: modifiedAt,
    });

    if (state.settings.dataMode !== 'worker' || !state.settings.workerUrl) return;
    if (syncFingerprint === syncMetaRef.current.lastSyncedHash) return;

    const timer = window.setTimeout(() => {
      if (!syncTokenRef.current) return;
      const current = stateRef.current;
      if (current.settings.dataMode !== 'worker' || !current.settings.workerUrl) return;

      // If this device has never completed an initial reconciliation yet, run full reconcile so we
      // never blindly overwrite remote state before inspecting KV first.
      if (syncMetaRef.current.lastSyncedHash === null) {
        void runSyncReconcile(syncTokenRef.current);
        return;
      }

      const payload = createSyncablePayload(current);
      const fingerprint = computeSyncFingerprint(payload);
      if (fingerprint === syncMetaRef.current.lastSyncedHash) return;

      syncAbortRef.current?.abort();
      const controller = new AbortController();
      syncAbortRef.current = controller;
      const gen = ++syncGenRef.current;
      setCloudSync((prev) => ({
        status: 'syncing',
        lastSyncedAt: prev.lastSyncedAt,
        detail: 'Saving changes to Cloudflare KV…',
      }));

      void saveWorkerState(
        current.settings.workerUrl,
        syncTokenRef.current,
        payload,
        fetch,
        undefined,
        controller.signal,
      )
        .then((saved) => {
          if (controller.signal.aborted || syncGenRef.current !== gen) return;
          updateSyncMeta({
            lastSyncedAt: saved.updatedAt,
            lastSyncedHash: fingerprint,
            localModifiedAt: saved.updatedAt,
          });
          setCloudSync({
            status: 'synced',
            lastSyncedAt: saved.updatedAt,
            detail: `Synced ${payload.watchlist.length} watchlist ${payload.watchlist.length === 1 ? 'item' : 'items'} to Cloudflare KV.`,
          });
        })
        .catch((err) => {
          if (controller.signal.aborted || syncGenRef.current !== gen) return;
          const issue = toSyncIssue(err);
          setCloudSync((prev) => ({
            status: 'error',
            lastSyncedAt: prev.lastSyncedAt,
            detail: issue.message,
            error: issue,
          }));
        })
        .finally(() => {
          if (syncAbortRef.current === controller) {
            syncAbortRef.current = null;
          }
        });
    }, SYNC_PUSH_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [
    syncFingerprint,
    syncToken,
    state.settings.dataMode,
    state.settings.workerUrl,
    runSyncReconcile,
    updateSyncMeta,
  ]);

  // Re-check Cloudflare KV when returning to a backgrounded tab (throttled) so edits from another
  // device appear automatically without burning KV read quota.
  useEffect(() => {
    if (!syncToken || state.settings.dataMode !== 'worker' || !state.settings.workerUrl) return;
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastSyncCheckAtRef.current < SYNC_VISIBILITY_COOLDOWN_MS) return;
      void runSyncReconcile(syncTokenRef.current);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [syncToken, state.settings.dataMode, state.settings.workerUrl, runSyncReconcile]);

  const clearCloudSyncToken = useCallback(() => {
    syncAbortRef.current?.abort();
    syncAbortRef.current = null;
    syncGenRef.current += 1;
    saveSyncToken(storage, '');
    clearSyncMeta(storage);
    syncTokenRef.current = '';
    syncMetaRef.current = emptySyncMeta();
    setSyncToken('');
    setCloudSync({ status: 'disabled', lastSyncedAt: null });
  }, [storage]);

  const saveCloudSyncToken = useCallback(
    async (rawToken: string): Promise<SyncActionResult> => {
      const trimmed = rawToken.trim();
      if (!trimmed) {
        clearCloudSyncToken();
        return {
          ok: true,
          message: 'Cloud sync disabled. Your watchlist and settings remain in local browser storage.',
        };
      }
      const cleaned = sanitizeSyncToken(trimmed);
      if (!cleaned) {
        return {
          ok: false,
          error: 'Sync token cannot contain spaces, control characters, or exceed 256 characters.',
        };
      }
      const tokenChanged = cleaned !== syncTokenRef.current;
      saveSyncToken(storage, cleaned);
      if (tokenChanged) {
        clearSyncMeta(storage);
        syncMetaRef.current = emptySyncMeta();
      }
      const current = stateRef.current;
      const canSyncNow = current.settings.dataMode === 'worker' && Boolean(current.settings.workerUrl);
      if (tokenChanged && canSyncNow) {
        skipNextAutoSyncRef.current = true;
      }
      syncTokenRef.current = cleaned;
      setSyncToken(cleaned);

      if (!canSyncNow) {
        const message = 'Sync token saved. Switch Market Data Source to Cloudflare Worker Proxy to sync.';
        setCloudSync({ status: 'idle', lastSyncedAt: null, detail: message });
        return { ok: true, message };
      }

      return runSyncReconcile(cleaned);
    },
    [storage, clearCloudSyncToken, runSyncReconcile],
  );

  const syncNow = useCallback((): Promise<SyncActionResult> => {
    return runSyncReconcile(syncTokenRef.current);
  }, [runSyncReconcile]);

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
    const syncIssue = cloudSync.status === 'error' ? (cloudSync.error ?? null) : null;
    const raw = [quotesIssue, chartIssue, storageIssue, syncIssue].filter(
      (item): item is DataIssue => item !== null,
    );
    // Surface blocking errors before warnings while keeping every active issue visible.
    return raw.sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'));
  }, [quotesIssue, chartIssue, storagePersistent, storageWriteFailed, cloudSync]);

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
    syncToken,
    cloudSync,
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
    saveCloudSyncToken,
    clearCloudSyncToken,
    syncNow,
  };
}
