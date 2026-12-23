import { isValidSymbol, normalizeSymbol } from '@/domain/catalog';
import type { BackupPayload, PersistedState, WatchlistItem } from '@/domain/types';
import { createBackupPayload } from './backup';
import { createDefaultState, type StorageLike } from './store';

export const SYNC_TOKEN_KEY = 'stock-tracker:sync-token:v1';
export const SYNC_META_KEY = 'stock-tracker:sync-meta:v1';

const MAX_SYNC_TOKEN_LENGTH = 256;

export interface SyncMeta {
  lastSyncedAt: number | null;
  lastSyncedHash: string | null;
  localModifiedAt: number | null;
}

export type RemoteStateSnapshot =
  | { exists: false; updatedAt: null; payload: null }
  | { exists: true; updatedAt: number; payload: BackupPayload };

export type SyncReconcileAction =
  | {
      action: 'noop';
      reason: 'already-in-sync';
      remoteUpdatedAt: number;
      fingerprint: string;
    }
  | {
      action: 'push';
      reason: 'seed-empty-remote' | 'local-changes' | 'local-newer';
      payload: BackupPayload;
      fingerprint: string;
    }
  | {
      action: 'pull';
      reason: 'fresh-device' | 'remote-changes' | 'remote-newer';
      nextState: PersistedState;
      remoteUpdatedAt: number;
      fingerprint: string;
      saveRollback: boolean;
    }
  | {
      action: 'merge-and-push';
      reason: 'first-sync-merge';
      nextState: PersistedState;
      payload: BackupPayload;
      fingerprint: string;
      saveRollback: true;
    };

export function emptySyncMeta(): SyncMeta {
  return {
    lastSyncedAt: null,
    lastSyncedHash: null,
    localModifiedAt: null,
  };
}

/**
 * Normalize a user-provided sync token so it is safe to send in an HTTP Authorization header.
 * Returns empty string if blank or invalid.
 */
export function sanitizeSyncToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SYNC_TOKEN_LENGTH) return '';
  // Reject whitespace/control characters that are illegal in HTTP Bearer headers
  if (/[\s\p{Cc}]/u.test(trimmed)) return '';
  return trimmed;
}

export function loadSyncToken(storage: StorageLike): string {
  try {
    const raw = storage.getItem(SYNC_TOKEN_KEY);
    return raw ? sanitizeSyncToken(raw) : '';
  } catch {
    return '';
  }
}

export function saveSyncToken(storage: StorageLike, rawToken: string): boolean {
  const cleaned = sanitizeSyncToken(rawToken);
  try {
    if (!cleaned) {
      storage.removeItem(SYNC_TOKEN_KEY);
      return storage.getItem(SYNC_TOKEN_KEY) === null;
    }
    storage.setItem(SYNC_TOKEN_KEY, cleaned);
    return storage.getItem(SYNC_TOKEN_KEY) === cleaned;
  } catch {
    return false;
  }
}

function optValidMs(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

export function loadSyncMeta(storage: StorageLike): SyncMeta {
  let raw: string | null = null;
  try {
    raw = storage.getItem(SYNC_META_KEY);
  } catch {
    return emptySyncMeta();
  }
  if (!raw) return emptySyncMeta();
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptySyncMeta();
    return {
      lastSyncedAt: optValidMs(parsed.lastSyncedAt),
      lastSyncedHash:
        typeof parsed.lastSyncedHash === 'string' && parsed.lastSyncedHash ? parsed.lastSyncedHash : null,
      localModifiedAt: optValidMs(parsed.localModifiedAt),
    };
  } catch {
    return emptySyncMeta();
  }
}

export function saveSyncMeta(storage: StorageLike, meta: SyncMeta): boolean {
  try {
    const serialized = JSON.stringify(meta);
    storage.setItem(SYNC_META_KEY, serialized);
    return storage.getItem(SYNC_META_KEY) === serialized;
  } catch {
    return false;
  }
}

export function clearSyncMeta(storage: StorageLike): void {
  try {
    storage.removeItem(SYNC_META_KEY);
  } catch {
    // Ignore restricted storage failures
  }
}

/**
 * Create the canonical sync payload (same versioned schema as JSON backups, excluding volatile
 * `cachedQuotes` and never including the sync token).
 */
export function createSyncablePayload(state: PersistedState, now = new Date()): BackupPayload {
  return createBackupPayload(state, now);
}

/**
 * Stable deterministic fingerprint over synced user data (watchlist items + order, selected symbol,
 * and display/refresh preferences). Excludes volatile timestamps (`addedAt`, `exportedAt`),
 * `cachedQuotes`, and device-local provider routing (`dataMode`, `workerUrl`).
 */
export function computeSyncFingerprint(source: {
  watchlist: readonly WatchlistItem[];
  selectedSymbol: string;
  settings: Pick<
    PersistedState['settings'],
    'refreshSeconds' | 'theme' | 'showExtendedBands' | 'timezoneMode'
  >;
}): string {
  return JSON.stringify({
    watchlist: source.watchlist.map((item) => ({
      symbol: normalizeSymbol(item.symbol),
      name: item.name,
      exchange: item.exchange,
      assetClass: item.assetClass,
      currency: item.currency,
      supports24h: item.supports24h,
    })),
    selectedSymbol: normalizeSymbol(source.selectedSymbol),
    settings: {
      refreshSeconds: source.settings.refreshSeconds,
      theme: source.settings.theme,
      showExtendedBands: source.settings.showExtendedBands,
      timezoneMode: source.settings.timezoneMode,
    },
  });
}

/**
 * Returns true when local state still matches stock defaults (ignoring provider routing and quote
 * cache), allowing a newly connected second device to pull cloud state cleanly without merging
 * previously deleted default symbols back in.
 */
export function isDefaultSyncState(state: PersistedState, buildWorkerUrl = ''): boolean {
  return computeSyncFingerprint(state) === computeSyncFingerprint(createDefaultState(buildWorkerUrl));
}

/**
 * Apply remote cloud state onto local state while preserving this device's active provider config
 * (`dataMode`, `workerUrl`) and cached quotes so remote sync never hijacks the Worker destination
 * or drops the device out of Worker mode.
 */
export function applyRemotePayloadToLocal(
  localState: PersistedState,
  remotePayload: BackupPayload,
): PersistedState {
  const nextSelected =
    remotePayload.selectedSymbol && isValidSymbol(remotePayload.selectedSymbol)
      ? normalizeSymbol(remotePayload.selectedSymbol)
      : (remotePayload.watchlist[0]?.symbol ?? localState.selectedSymbol ?? 'META');

  return {
    version: 1,
    watchlist: remotePayload.watchlist,
    settings: {
      ...localState.settings,
      refreshSeconds: remotePayload.settings.refreshSeconds,
      theme: remotePayload.settings.theme,
      showExtendedBands: remotePayload.settings.showExtendedBands,
      timezoneMode: remotePayload.settings.timezoneMode,
    },
    selectedSymbol: nextSelected,
    cachedQuotes: localState.cachedQuotes,
  };
}

/**
 * Merge local and remote states on a first-time connection when both sides have custom non-default
 * edits: keep remote watchlist order and append any additional unique symbols followed locally.
 */
export function mergeFirstSyncStates(
  localState: PersistedState,
  remotePayload: BackupPayload,
): PersistedState {
  const seen = new Set<string>();
  const mergedWatchlist: WatchlistItem[] = [];

  for (const item of remotePayload.watchlist) {
    const sym = normalizeSymbol(item.symbol);
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    mergedWatchlist.push({ ...item, symbol: sym });
  }

  for (const item of localState.watchlist) {
    const sym = normalizeSymbol(item.symbol);
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    mergedWatchlist.push({ ...item, symbol: sym });
  }

  const base = applyRemotePayloadToLocal(localState, remotePayload);
  return {
    ...base,
    watchlist: mergedWatchlist,
  };
}

/**
 * Pure reconciliation state machine deciding how to synchronize local state with Cloudflare KV:
 * - Empty cloud store -> seed cloud from local state (lossless first-connection migration).
 * - Fresh default device -> pull cloud state cleanly (rollback snapshot preserved).
 * - First-time sync with custom edits on both sides -> union-merge watchlists & push converged state.
 * - Steady-state sync -> pull if only remote changed, push if only local changed, or resolve
 *   offline two-sided edits by timestamp (with rollback snapshot on remote wins).
 */
export function reconcileSyncState(params: {
  localState: PersistedState;
  remote: RemoteStateSnapshot;
  meta: SyncMeta;
  buildWorkerUrl?: string;
  now?: Date;
}): SyncReconcileAction {
  const { localState, remote, meta, buildWorkerUrl = '', now = new Date() } = params;
  const localPayload = createSyncablePayload(localState, now);
  const localFp = computeSyncFingerprint(localPayload);

  if (!remote.exists) {
    return {
      action: 'push',
      reason: 'seed-empty-remote',
      payload: localPayload,
      fingerprint: localFp,
    };
  }

  const remoteFp = computeSyncFingerprint(remote.payload);
  if (remoteFp === localFp) {
    return {
      action: 'noop',
      reason: 'already-in-sync',
      remoteUpdatedAt: remote.updatedAt,
      fingerprint: localFp,
    };
  }

  if (meta.lastSyncedHash === null) {
    if (isDefaultSyncState(localState, buildWorkerUrl)) {
      return {
        action: 'pull',
        reason: 'fresh-device',
        nextState: applyRemotePayloadToLocal(localState, remote.payload),
        remoteUpdatedAt: remote.updatedAt,
        fingerprint: remoteFp,
        saveRollback: true,
      };
    }

    const mergedState = mergeFirstSyncStates(localState, remote.payload);
    const mergedPayload = createSyncablePayload(mergedState, now);
    const mergedFp = computeSyncFingerprint(mergedPayload);

    if (mergedFp === remoteFp) {
      return {
        action: 'pull',
        reason: 'remote-changes',
        nextState: mergedState,
        remoteUpdatedAt: remote.updatedAt,
        fingerprint: remoteFp,
        saveRollback: true,
      };
    }

    return {
      action: 'merge-and-push',
      reason: 'first-sync-merge',
      nextState: mergedState,
      payload: mergedPayload,
      fingerprint: mergedFp,
      saveRollback: true,
    };
  }

  if (localFp === meta.lastSyncedHash) {
    return {
      action: 'pull',
      reason: 'remote-changes',
      nextState: applyRemotePayloadToLocal(localState, remote.payload),
      remoteUpdatedAt: remote.updatedAt,
      fingerprint: remoteFp,
      saveRollback: false,
    };
  }

  if (meta.lastSyncedAt !== null && remote.updatedAt <= meta.lastSyncedAt) {
    return {
      action: 'push',
      reason: 'local-changes',
      payload: localPayload,
      fingerprint: localFp,
    };
  }

  if (meta.localModifiedAt !== null && meta.localModifiedAt > remote.updatedAt) {
    return {
      action: 'push',
      reason: 'local-newer',
      payload: localPayload,
      fingerprint: localFp,
    };
  }

  return {
    action: 'pull',
    reason: 'remote-newer',
    nextState: applyRemotePayloadToLocal(localState, remote.payload),
    remoteUpdatedAt: remote.updatedAt,
    fingerprint: remoteFp,
    saveRollback: true,
  };
}
