import { isValidSymbol, normalizeSymbol } from '@/domain/catalog';
import type { BackupPayload, PersistedState } from '@/domain/types';
import { normalizeSettings, normalizeWatchlist } from './store';

export interface ParseBackupResult {
  ok: true;
  payload: BackupPayload;
  /** Number of invalid or duplicate entries omitted from the backup's watchlist array. */
  droppedWatchlistCount: number;
}

export interface ParseBackupError {
  ok: false;
  error: string;
}

export function createBackupPayload(state: PersistedState, now = new Date()): BackupPayload {
  return {
    app: 'stock-tracker',
    version: 1,
    exportedAt: now.toISOString(),
    watchlist: state.watchlist,
    settings: state.settings,
    selectedSymbol: state.selectedSymbol,
  };
}

export function serializeBackup(state: PersistedState, now = new Date()): string {
  return `${JSON.stringify(createBackupPayload(state, now), null, 2)}\n`;
}

export function parseBackupJson(rawText: string, buildWorkerUrl = ''): ParseBackupResult | ParseBackupError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'File is not valid JSON.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Backup must be a JSON object.' };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.app !== 'stock-tracker') {
    return { ok: false, error: 'Unrecognized backup file (expected app: "stock-tracker").' };
  }
  if (obj.version !== 1) {
    return { ok: false, error: `Unsupported backup version: ${String(obj.version)}.` };
  }
  if (!Array.isArray(obj.watchlist)) {
    return { ok: false, error: 'Backup is missing a valid watchlist array.' };
  }

  const rawWatchlistCount = obj.watchlist.length;
  const watchlist = normalizeWatchlist(obj.watchlist);
  if (rawWatchlistCount > 0 && watchlist.length === 0) {
    return { ok: false, error: 'Backup watchlist contains no valid ticker symbols.' };
  }
  const droppedWatchlistCount = Math.max(0, rawWatchlistCount - watchlist.length);
  const settings = normalizeSettings(obj.settings, buildWorkerUrl);
  const selectedSymbol =
    typeof obj.selectedSymbol === 'string' && isValidSymbol(obj.selectedSymbol)
      ? normalizeSymbol(obj.selectedSymbol)
      : (watchlist[0]?.symbol ?? 'META');

  return {
    ok: true,
    droppedWatchlistCount,
    payload: {
      app: 'stock-tracker',
      version: 1,
      exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
      watchlist,
      settings,
      selectedSymbol,
    },
  };
}

export function backupFilename(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `stock-tracker-backup-${y}-${m}-${d}.json`;
}

export function downloadTextFile(filename: string, content: string, mime = 'application/json'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
