# Storage, Caching & Backup Contract

All user state lives locally in the browser's `localStorage` (`src/storage/store.ts` and
`src/storage/backup.ts`). No watchlist or preference data is sent to any server.

## `localStorage` keys and schema

| Key                         | Purpose                                                 |
| --------------------------- | ------------------------------------------------------- |
| `stock-tracker:v1`          | Live persisted `PersistedState` JSON (`version: 1`)     |
| `stock-tracker:rollback:v1` | Pre-change snapshot saved before backup import or reset |

### `PersistedState` shape

- `version`: literal `1`.
- `watchlist`: deduplicated array of `WatchlistItem` (`symbol`, `name`, `exchange`, `assetClass`,
  `currency`, `supports24h`, `addedAt`). Order is preserved and user-editable.
- `settings`: `AppSettings` (`dataMode`, `workerUrl`, `refreshSeconds`, `theme`, `showExtendedBands`,
  `timezoneMode`).
- `selectedSymbol`: normalized uppercase ticker shown when opening `#/`.
- `cachedQuotes`: `Record<string, Quote>` storing the most recent live non-demo quotes so opening the
  installed PWA offline or on poor mobile reception renders last-known prices immediately (marked
  `cached: true` until refreshed).

### Defensive normalization

- `loadState()` tolerates missing keys, malformed JSON, unknown enum values, and duplicate symbols,
  falling back cleanly to defaults without throwing.
- `sanitizeWorkerUrl()` strips trailing slashes and permits only `http:` or `https:` URLs, rejecting
  unsafe schemes (`javascript:`, `data:`, etc.).
- If `dataMode === 'worker'` but `workerUrl` is empty, `normalizeSettings()` downgrades `dataMode` to
  `'demo'` automatically.
- `saveState()` catches storage quota errors silently so private-browsing limits never break the UI.

## Cross-tab synchronization

`useTrackerStore()` listens for browser `storage` events on `STORAGE_KEY` so watchlist edits or
theme changes made in one tab propagate immediately to other open tabs.

## JSON Backup, Import, and Rollback

- **Export (`serializeBackup`)**: downloads `stock-tracker-backup-YYYY-MM-DD.json` with envelope
  `{ app: "stock-tracker", version: 1, exportedAt, watchlist, settings, selectedSymbol }`. Volatile
  `cachedQuotes` are omitted to keep backups small and clean.
- **Import (`parseBackupJson`)**: validates JSON syntax, `app === "stock-tracker"`, `version === 1`,
  and a valid `watchlist` array before normalizing fields. Malformed files return a user-facing error
  without touching live state.
- **Rollback safety net**: `applyBackup()` and `resetAll()` call `saveRollbackSnapshot()` before
  replacing state. Settings exposes an **Undo Last Change** button whenever a rollback snapshot
  exists.
