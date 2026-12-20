import { describe, expect, it } from 'vitest';
import { fallbackTradableInfo } from '@/domain/catalog';
import { parseBackupJson, serializeBackup } from '@/storage/backup';
import {
  addToWatchlist,
  createDefaultState,
  loadRollbackSnapshot,
  loadState,
  moveWatchlistItem,
  removeFromWatchlist,
  sanitizeWorkerUrl,
  saveRollbackSnapshot,
  saveState,
  STORAGE_KEY,
  type StorageLike,
} from '@/storage/store';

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

  it('deduplicates, reorders, and removes watchlist items', () => {
    const base = createDefaultState().watchlist;
    const duped = addToWatchlist(base, fallbackTradableInfo('META'));
    expect(duped.length).toBe(base.length);

    const moved = moveWatchlistItem(base, 'NVDA', 'up');
    expect(moved[0]?.symbol).toBe('NVDA');
    expect(moved[1]?.symbol).toBe('META');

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

    saveRollbackSnapshot(storage, state);
    const snap = loadRollbackSnapshot(storage);
    expect(snap?.state.selectedSymbol).toBe('TSLA');
  });
});
