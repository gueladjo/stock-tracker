import { describe, expect, it } from 'vitest';
import { fallbackTradableInfo } from '@/domain/catalog';
import { parseBackupJson, serializeBackup } from '@/storage/backup';
import {
  addToWatchlist,
  createDefaultState,
  createSafeBrowserStorage,
  loadRollbackSnapshot,
  loadState,
  MAX_CACHED_QUOTES,
  moveWatchlistItem,
  persistStateWithCacheRetry,
  pruneCachedQuotes,
  removeFromWatchlist,
  reorderWatchlist,
  ROLLBACK_KEY,
  sanitizeWorkerUrl,
  saveRollbackSnapshot,
  saveState,
  STORAGE_KEY,
  type StorageLike,
} from '@/storage/store';
import { getDemoQuote } from '@/data/providers/demo';
import {
  clearSyncMeta,
  computeSyncFingerprint,
  createSyncablePayload,
  emptySyncMeta,
  isDefaultSyncState,
  loadSyncMeta,
  loadSyncToken,
  reconcileSyncState,
  sanitizeSyncToken,
  saveSyncMeta,
  saveSyncToken,
} from '@/storage/sync';

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('local persistence and JSON backup', () => {
  it('loads default state when empty or corrupted and persists updates cleanly', () => {
    const storage = makeMemoryStorage();
    const initial = loadState(storage);
    expect(initial.selectedSymbol).toBe('META');
    expect(initial.settings.dataMode).toBe('demo');
    expect(initial.watchlist.length).toBeGreaterThanOrEqual(6);

    const updated = {
      ...initial,
      watchlist: addToWatchlist(initial.watchlist, fallbackTradableInfo('ORCL'), 1000),
      selectedSymbol: 'ORCL',
    };
    saveState(storage, updated);

    const reloaded = loadState(storage);
    expect(reloaded.selectedSymbol).toBe('ORCL');
    expect(reloaded.watchlist.some((w) => w.symbol === 'ORCL')).toBe(true);

    // Corrupted JSON falls back cleanly
    storage.setItem(STORAGE_KEY, '{not-json');
    expect(loadState(storage).selectedSymbol).toBe('META');
  });

  it('sanitizes worker URLs and rejects unsafe schemes', () => {
    expect(sanitizeWorkerUrl('https://my-worker.workers.dev///')).toBe('https://my-worker.workers.dev');
    expect(sanitizeWorkerUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeWorkerUrl('not a url')).toBe('');
  });

  it('applies build-time Worker URL on fresh loads and backfills empty persisted workerUrl without changing dataMode', () => {
    const buildUrl = 'https://stock-tracker-24h-proxy.example.workers.dev';
    const freshStorage = makeMemoryStorage();
    const fresh = loadState(freshStorage, buildUrl);
    expect(fresh.settings.dataMode).toBe('worker');
    expect(fresh.settings.workerUrl).toBe(buildUrl);

    // Existing Demo state with blank workerUrl (e.g., saved before VITE_WORKER_URL was baked in)
    // backfills the Worker URL for 1-tap activation while preserving the user's Demo mode.
    const existingDemo = createDefaultState('');
    saveState(freshStorage, existingDemo);
    const reloaded = loadState(freshStorage, buildUrl);
    expect(reloaded.settings.dataMode).toBe('demo');
    expect(reloaded.settings.workerUrl).toBe(buildUrl);

    // Custom persisted Worker URL takes precedence over build-time default.
    const customUrl = 'https://custom-proxy.example.workers.dev';
    saveState(freshStorage, {
      ...existingDemo,
      settings: { ...existingDemo.settings, dataMode: 'worker', workerUrl: customUrl },
    });
    const customLoaded = loadState(freshStorage, buildUrl);
    expect(customLoaded.settings.dataMode).toBe('worker');
    expect(customLoaded.settings.workerUrl).toBe(customUrl);

    // Without a build-time Worker URL, worker mode with an empty URL still downgrades to demo.
    saveState(freshStorage, {
      ...existingDemo,
      settings: { ...existingDemo.settings, dataMode: 'worker', workerUrl: '' },
    });
    const downgraded = loadState(freshStorage, '');
    expect(downgraded.settings.dataMode).toBe('demo');
    expect(downgraded.settings.workerUrl).toBe('');
  });

  it('deduplicates, reorders, and removes watchlist items', () => {
    const base = createDefaultState().watchlist;
    const duped = addToWatchlist(base, fallbackTradableInfo('META'));
    expect(duped.length).toBe(base.length);

    const moved = moveWatchlistItem(base, 'NVDA', 'up');
    expect(moved[0]?.symbol).toBe('NVDA');
    expect(moved[1]?.symbol).toBe('META');

    const draggedDown = reorderWatchlist(base, 0, 3);
    expect(draggedDown.map((w) => w.symbol).slice(0, 4)).toEqual([
      base[1]!.symbol,
      base[2]!.symbol,
      base[3]!.symbol,
      base[0]!.symbol,
    ]);
    const draggedUp = reorderWatchlist(draggedDown, 3, 0);
    expect(draggedUp.map((w) => w.symbol)).toEqual(base.map((w) => w.symbol));
    // Out-of-bounds, same-index, and non-integer moves are safe no-ops
    expect(reorderWatchlist(base, 2, 2).map((w) => w.symbol)).toEqual(base.map((w) => w.symbol));
    expect(reorderWatchlist(base, -1, 2).map((w) => w.symbol)).toEqual(base.map((w) => w.symbol));
    expect(reorderWatchlist(base, 0, 99).map((w) => w.symbol)).toEqual(base.map((w) => w.symbol));
    expect(reorderWatchlist(base, 0.5, 2).map((w) => w.symbol)).toEqual(base.map((w) => w.symbol));

    const removed = removeFromWatchlist(moved, 'NVDA');
    expect(removed.some((w) => w.symbol === 'NVDA')).toBe(false);
  });

  it('round-trips JSON backups, rejects invalid backups, and supports rollback snapshots', () => {
    const storage = makeMemoryStorage();
    const state = createDefaultState();
    state.watchlist = [fallbackTradableInfo('TSLA'), fallbackTradableInfo('BTC-USD')].map((t, i) => ({
      ...t,
      addedAt: 100 + i,
    }));
    state.settings.theme = 'dark';
    state.selectedSymbol = 'TSLA';

    const json = serializeBackup(state, new Date('2026-12-20T12:00:00Z'));
    const parsed = parseBackupJson(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.payload.watchlist.map((w) => w.symbol)).toEqual(['TSLA', 'BTC-USD']);
      expect(parsed.payload.settings.theme).toBe('dark');
    }

    expect(parseBackupJson('{"app":"other","version":1}').ok).toBe(false);
    expect(parseBackupJson('invalid').ok).toBe(false);

    expect(saveRollbackSnapshot(storage, state)).toBe(true);
    const snap = loadRollbackSnapshot(storage);
    expect(snap?.state.selectedSymbol).toBe('TSLA');

    // Rollback snapshot returns false when storage throws QuotaExceededError
    const failingStorage: StorageLike = {
      getItem: (k) => storage.getItem(k),
      setItem: (k, v) => {
        if (k === ROLLBACK_KEY) throw new Error('QuotaExceededError');
        storage.setItem(k, v);
      },
      removeItem: (k) => storage.removeItem(k),
    };
    expect(saveRollbackSnapshot(failingStorage, state)).toBe(false);
  });

  it('falls back to in-memory storage when window.localStorage getter throws SecurityError', () => {
    const restrictedWin = {};
    Object.defineProperty(restrictedWin, 'localStorage', {
      get() {
        throw new Error('SecurityError: access denied');
      },
    });
    const handle = createSafeBrowserStorage(restrictedWin as { localStorage?: Storage });
    expect(handle.persistent).toBe(false);
    const state = createDefaultState();
    expect(saveState(handle.storage, state)).toBe(true);
    expect(loadState(handle.storage).selectedSymbol).toBe('META');
  });

  it('validates symbols uniformly across backup/storage and caps cachedQuotes by priority and recency', () => {
    const parsed = parseBackupJson(
      JSON.stringify({
        app: 'stock-tracker',
        version: 1,
        watchlist: [
          { symbol: 'M&M.NS', name: 'Mahindra & Mahindra' },
          { symbol: 'OFFICIALTRUMP-USD', name: 'Official Trump USD' },
          { symbol: 'BAD TICKER!' },
          { symbol: 'BRK/B' },
          { symbol: '%' },
        ],
        selectedSymbol: 'BAD TICKER!',
      }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.payload.watchlist.map((w) => w.symbol)).toEqual(['M&M.NS', 'OFFICIALTRUMP-USD']);
      expect(parsed.payload.selectedSymbol).toBe('M&M.NS');
      expect(parsed.droppedWatchlistCount).toBe(3);
    }

    // Populated backup whose watchlist items are all invalid is rejected (AUD-014)
    const allInvalid = parseBackupJson(
      JSON.stringify({
        app: 'stock-tracker',
        version: 1,
        watchlist: [{ symbol: 'BAD TICKER!' }, null],
        selectedSymbol: 'META',
      }),
    );
    expect(allInvalid.ok).toBe(false);

    // Intentionally empty backup watchlist remains allowed
    const emptyAllowed = parseBackupJson(
      JSON.stringify({
        app: 'stock-tracker',
        version: 1,
        watchlist: [],
        selectedSymbol: 'META',
      }),
    );
    expect(emptyAllowed.ok).toBe(true);
    if (emptyAllowed.ok) {
      expect(emptyAllowed.payload.watchlist).toEqual([]);
      expect(emptyAllowed.droppedWatchlistCount).toBe(0);
    }

    // Durable persistence retries without cachedQuotes on quota error and fails when main write fails (AUD-003)
    const cachedState = {
      ...createDefaultState(),
      cachedQuotes: { META: { ...getDemoQuote('META'), source: 'worker' as const } },
    };
    const quotaCacheStorage: StorageLike = (() => {
      const m = new Map<string, string>();
      return {
        getItem: (k) => m.get(k) ?? null,
        setItem: (k, v) => {
          if (k === STORAGE_KEY && v.includes('"cachedQuotes":{"META"')) {
            throw new Error('QuotaExceededError');
          }
          m.set(k, v);
        },
        removeItem: (k) => m.delete(k),
      };
    })();
    const retried = persistStateWithCacheRetry(quotaCacheStorage, cachedState);
    expect(retried.ok).toBe(true);
    if (retried.ok) {
      expect(retried.strippedCache).toBe(true);
      expect(retried.state.cachedQuotes).toEqual({});
    }

    const alwaysFullStorage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {},
    };
    expect(persistStateWithCacheRetry(alwaysFullStorage, cachedState).ok).toBe(false);

    // Build 70 cached quotes and verify pruning retains priority symbols + freshest entries up to MAX_CACHED_QUOTES
    const manyQuotes: Record<string, ReturnType<typeof getDemoQuote>> = {};
    for (let i = 0; i < MAX_CACHED_QUOTES + 10; i++) {
      const sym = `SYM${i}`;
      manyQuotes[sym] = { ...getDemoQuote(sym), source: 'worker', fetchedAt: 1000 + i };
    }
    const pruned = pruneCachedQuotes(manyQuotes, ['SYM0']);
    expect(Object.keys(pruned).length).toBe(MAX_CACHED_QUOTES);
    expect('SYM0' in pruned).toBe(true);
    expect(`SYM${MAX_CACHED_QUOTES + 9}` in pruned).toBe(true);
  });

  it('drops damaged cachedQuotes entries individually while preserving valid peers, settings, and watchlist', () => {
    const storage = makeMemoryStorage();
    const validQuote = { ...getDemoQuote('NVDA'), source: 'worker' as const, cached: true };
    const state = {
      version: 1,
      watchlist: createDefaultState().watchlist.slice(0, 2),
      settings: { ...createDefaultState().settings, theme: 'dark' },
      selectedSymbol: 'NVDA',
      cachedQuotes: {
        NVDA: validQuote,
        META: { symbol: 'META', livePrice: 700, regularPrice: 700, source: 'worker' }, // missing liveTimestamp/fields
        AAPL: { ...validQuote, symbol: 'MSFT' }, // key mismatch
        TSLA: { ...validQuote, symbol: 'TSLA', currency: 123 }, // non-string display field
        AMZN: { ...validQuote, symbol: 'AMZN', liveTimestamp: 9e15 }, // out-of-range Date
        GOOGL: { ...validQuote, symbol: 'GOOGL', source: 'demo' }, // demo source not allowed in cache
      },
    };
    storage.setItem(STORAGE_KEY, JSON.stringify(state));

    const loaded = loadState(storage);
    expect(loaded.settings.theme).toBe('dark');
    expect(loaded.watchlist.length).toBe(2);
    expect(loaded.selectedSymbol).toBe('NVDA');
    expect(Object.keys(loaded.cachedQuotes)).toEqual(['NVDA']);
    expect(loaded.cachedQuotes.NVDA?.livePrice).toBe(validQuote.livePrice);
  });

  it('persists sync token separately from JSON backups and enforces header-safe token sanitization', () => {
    const storage = makeMemoryStorage();
    expect(loadSyncToken(storage)).toBe('');
    expect(sanitizeSyncToken('has spaces')).toBe('');
    expect(sanitizeSyncToken('line\nbreak')).toBe('');
    expect(sanitizeSyncToken('  st_sync_validToken-123  ')).toBe('st_sync_validToken-123');

    expect(saveSyncToken(storage, 'st_sync_validToken-123')).toBe(true);
    expect(loadSyncToken(storage)).toBe('st_sync_validToken-123');

    // Exported backups never leak the sync token
    const backupText = serializeBackup(createDefaultState());
    expect(backupText).not.toContain('st_sync_validToken-123');

    // Sync metadata persists & clears cleanly
    const meta = { lastSyncedAt: 1000, lastSyncedHash: 'fp-1', localModifiedAt: 1000 };
    expect(saveSyncMeta(storage, meta)).toBe(true);
    expect(loadSyncMeta(storage)).toEqual(meta);
    clearSyncMeta(storage);
    expect(loadSyncMeta(storage)).toEqual(emptySyncMeta());

    expect(saveSyncToken(storage, '')).toBe(true);
    expect(loadSyncToken(storage)).toBe('');
  });

  it('handles first-connection migration, fresh-device pull, merge, and steady-state reconciliation cleanly', () => {
    const workerUrl = 'https://proxy.example.workers.dev';
    const freshDefault = createDefaultState(workerUrl);
    expect(isDefaultSyncState(freshDefault, workerUrl)).toBe(true);

    // 1. Primary device with custom watchlist + empty remote KV -> pushes local JSON to seed cloud
    const primaryLocal = {
      ...freshDefault,
      watchlist: [
        { ...fallbackTradableInfo('TSLA'), addedAt: 10 },
        { ...fallbackTradableInfo('NVDA'), addedAt: 20 },
      ],
      settings: { ...freshDefault.settings, theme: 'dark' as const },
      selectedSymbol: 'TSLA',
    };
    expect(isDefaultSyncState(primaryLocal, workerUrl)).toBe(false);

    const seedAction = reconcileSyncState({
      localState: primaryLocal,
      remote: { exists: false, updatedAt: null, payload: null },
      meta: emptySyncMeta(),
      buildWorkerUrl: workerUrl,
    });
    expect(seedAction.action).toBe('push');
    if (seedAction.action === 'push') {
      expect(seedAction.reason).toBe('seed-empty-remote');
      expect(seedAction.payload.watchlist.map((w) => w.symbol)).toEqual(['TSLA', 'NVDA']);
    }

    // 2. Fresh second device connecting for the first time -> pulls remote without resurrecting deleted defaults
    const remotePayload = createSyncablePayload(primaryLocal);
    const secondDeviceLocal = createDefaultState('https://device-b.workers.dev');
    const freshPull = reconcileSyncState({
      localState: secondDeviceLocal,
      remote: { exists: true, updatedAt: 5000, payload: remotePayload },
      meta: emptySyncMeta(),
      buildWorkerUrl: workerUrl,
    });
    expect(freshPull.action).toBe('pull');
    if (freshPull.action === 'pull') {
      expect(freshPull.reason).toBe('fresh-device');
      expect(freshPull.saveRollback).toBe(true);
      expect(freshPull.nextState.watchlist.map((w) => w.symbol)).toEqual(['TSLA', 'NVDA']);
      expect(freshPull.nextState.settings.theme).toBe('dark');
      // Device-local workerUrl is preserved (remote cannot hijack Worker host)
      expect(freshPull.nextState.settings.workerUrl).toBe('https://device-b.workers.dev');
    }

    // 3. First connection when BOTH local and remote have custom non-default watchlists -> union-merge & push
    const customDeviceB = {
      ...secondDeviceLocal,
      watchlist: [
        { ...fallbackTradableInfo('NVDA'), addedAt: 30 },
        { ...fallbackTradableInfo('PLTR'), addedAt: 40 },
      ],
      selectedSymbol: 'PLTR',
    };
    const mergeAction = reconcileSyncState({
      localState: customDeviceB,
      remote: { exists: true, updatedAt: 5000, payload: remotePayload },
      meta: emptySyncMeta(),
      buildWorkerUrl: workerUrl,
    });
    expect(mergeAction.action).toBe('merge-and-push');
    if (mergeAction.action === 'merge-and-push') {
      expect(mergeAction.reason).toBe('first-sync-merge');
      expect(mergeAction.saveRollback).toBe(true);
      expect(mergeAction.nextState.watchlist.map((w) => w.symbol)).toEqual(['TSLA', 'NVDA', 'PLTR']);
      expect(mergeAction.payload.watchlist.map((w) => w.symbol)).toEqual(['TSLA', 'NVDA', 'PLTR']);
    }

    // 4. Identical fingerprints -> noop
    const syncedFp = computeSyncFingerprint(primaryLocal);
    const noopAction = reconcileSyncState({
      localState: primaryLocal,
      remote: { exists: true, updatedAt: 5000, payload: remotePayload },
      meta: { lastSyncedAt: 5000, lastSyncedHash: syncedFp, localModifiedAt: 5000 },
    });
    expect(noopAction.action).toBe('noop');

    // 5. Steady-state: only remote changed -> clean pull
    const remoteEditedPayload = createSyncablePayload({
      ...primaryLocal,
      watchlist: addToWatchlist(primaryLocal.watchlist, fallbackTradableInfo('AAPL'), 50),
    });
    const remoteOnlyPull = reconcileSyncState({
      localState: primaryLocal,
      remote: { exists: true, updatedAt: 6000, payload: remoteEditedPayload },
      meta: { lastSyncedAt: 5000, lastSyncedHash: syncedFp, localModifiedAt: 5000 },
    });
    expect(remoteOnlyPull.action).toBe('pull');
    if (remoteOnlyPull.action === 'pull') {
      expect(remoteOnlyPull.reason).toBe('remote-changes');
      expect(remoteOnlyPull.saveRollback).toBe(false);
      expect(remoteOnlyPull.nextState.watchlist.map((w) => w.symbol)).toEqual(['TSLA', 'NVDA', 'AAPL']);
    }

    // 6. Steady-state: only local changed offline -> push local
    const localEdited = {
      ...primaryLocal,
      watchlist: removeFromWatchlist(primaryLocal.watchlist, 'NVDA'),
    };
    const localOnlyPush = reconcileSyncState({
      localState: localEdited,
      remote: { exists: true, updatedAt: 5000, payload: remotePayload },
      meta: { lastSyncedAt: 5000, lastSyncedHash: syncedFp, localModifiedAt: 5500 },
    });
    expect(localOnlyPush.action).toBe('push');
    if (localOnlyPush.action === 'push') {
      expect(localOnlyPush.reason).toBe('local-changes');
      expect(localOnlyPush.payload.watchlist.map((w) => w.symbol)).toEqual(['TSLA']);
    }

    // 7. Two-sided offline edit: newer local wins push; newer remote wins pull with rollback
    const localNewer = reconcileSyncState({
      localState: localEdited,
      remote: { exists: true, updatedAt: 6000, payload: remoteEditedPayload },
      meta: { lastSyncedAt: 5000, lastSyncedHash: syncedFp, localModifiedAt: 7000 },
    });
    expect(localNewer.action).toBe('push');

    const remoteNewer = reconcileSyncState({
      localState: localEdited,
      remote: { exists: true, updatedAt: 8000, payload: remoteEditedPayload },
      meta: { lastSyncedAt: 5000, lastSyncedHash: syncedFp, localModifiedAt: 7000 },
    });
    expect(remoteNewer.action).toBe('pull');
    if (remoteNewer.action === 'pull') {
      expect(remoteNewer.reason).toBe('remote-newer');
      expect(remoteNewer.saveRollback).toBe(true);
    }
  });
});
