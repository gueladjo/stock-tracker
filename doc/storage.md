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

- `loadState()`, `normalizeWatchlist()`, and `parseBackupJson()` validate symbols against the
  canonical `VALID_SYMBOL_PATTERN` (`src/domain/catalog.ts`), tolerate missing keys, malformed JSON,
  unknown enum values, and duplicate symbols, and fall back cleanly to defaults without throwing.
- `cachedQuotes` is capped at `MAX_CACHED_QUOTES` (60 entries, prioritizing active watchlist/tracked
  symbols and freshest timestamps). If `saveState()` hits a quota error, `useTrackerStore` retries
  without volatile `cachedQuotes` and surfaces a storage warning banner if persistence still fails.
- `sanitizeWorkerUrl()` strips trailing slashes and permits only `http:` or `https:` URLs, rejecting
  unsafe schemes (`javascript:`, `data:`, etc.).
- If `dataMode === 'worker'` but `workerUrl` is empty, `normalizeSettings()` downgrades `dataMode` to
  `'demo'` automatically.
- `saveState()` catches storage quota errors safely and returns `boolean`.
- `createSafeBrowserStorage()` probes `window.localStorage` at startup and falls back to an in-memory
  store with a visible persistence warning banner if browser storage throws `SecurityError`.
- When a live fetch fails or goes offline, `loadQuotes()` preserves previously cached real quotes
  (`source !== 'demo'`, marked `cached: true`) instead of overwriting them with Demo sample prices.

## Cross-tab synchronization

`useTrackerStore()` listens for browser `storage` events on `STORAGE_KEY`, `ROLLBACK_KEY`, and
storage clear (`e.key === null`) so watchlist, theme, and rollback changes propagate immediately to
other open tabs without echoing redundant writes back to `localStorage`.

## JSON Backup, Import, and Rollback

- **Export (`serializeBackup`)**: downloads `stock-tracker-backup-YYYY-MM-DD.json` with envelope
  `{ app: "stock-tracker", version: 1, exportedAt, watchlist, settings, selectedSymbol }`. Volatile
  `cachedQuotes` are omitted to keep backups small and clean.
- **Import (`parseBackupJson`)**: validates JSON syntax, `app === "stock-tracker"`, `version === 1`,
  and a valid `watchlist` array before normalizing fields. Malformed files return a user-facing error
  without touching live state.
- **Rollback safety net**: `applyBackup()` and `resetAll()` call `saveRollbackSnapshot()`, which
  verifies the snapshot persisted and returns `boolean`. If saving the rollback snapshot fails (for
  example, `QuotaExceededError`), the destructive import or reset is aborted with an error message
  rather than overwriting live state. Successful import, undo, and reset also synchronize the active
  hash route and Settings Worker URL draft.
