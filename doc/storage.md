# Storage, Caching & Backup Contract

All user state (watchlist, settings, selected symbol, and cached quotes) is stored locally in the
browser's `localStorage` (`src/storage/store.ts`, `src/storage/backup.ts`, and `src/storage/sync.ts`)
with optional single-user cloud sync via your Cloudflare Worker's KV store (`GET`/`PUT /api/state`).
When no sync token is configured (the default), zero sync requests are made and everything stays
strictly local. In default `demo` mode, zero network requests are made. In live modes (`worker` or
`browser-direct`), tracked symbols (followed watchlist, active asset, and related/discover peers)
plus active search queries typed while the search box is open are sent to your configured Cloudflare
Worker (or Kraken for supported crypto pairs) to fetch market data.

## `localStorage` keys and schema

| Key                           | Purpose                                                             |
| ----------------------------- | ------------------------------------------------------------------- |
| `stock-tracker:v1`            | Live persisted `PersistedState` JSON (`version: 1`)                 |
| `stock-tracker:rollback:v1`   | Pre-change snapshot saved before backup import, reset, or sync pull |
| `stock-tracker:sync-token:v1` | Optional Worker cloud sync bearer token (never exported in backups) |
| `stock-tracker:sync-meta:v1`  | Last synced timestamp, canonical state fingerprint, and edit time   |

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
- `cachedQuotes` validates each entry individually against its cache key, live source (`worker` or
  `kraken`), asset class, session, required finite prices/deltas, safe `Date` timestamp bounds, and
  display string types, dropping damaged entries without affecting valid peers, settings, or the
  watchlist. It is capped at `MAX_CACHED_QUOTES` (60 entries, prioritizing active watchlist/tracked
  symbols and freshest timestamps). If `saveState()` hits a quota error, `persistStateWithCacheRetry()`
  retries without volatile `cachedQuotes` and surfaces a storage warning banner if persistence still
  fails.
- `sanitizeWorkerUrl()` strips trailing slashes and permits only `http:` or `https:` URLs, rejecting
  unsafe schemes (`javascript:`, `data:`, etc.).
- If `settings.workerUrl` is empty in persisted state and the build defines `VITE_WORKER_URL`,
  `normalizeSettings()` backfills `workerUrl` with the build default while preserving the persisted
  `dataMode` (fresh storage without saved settings boots directly into `'worker'` mode).
- If `dataMode === 'worker'` but `workerUrl` is empty, `normalizeSettings()` downgrades `dataMode` to
  `'demo'` automatically.
- `saveState()` catches storage quota errors safely and returns `boolean`.
- `createSafeBrowserStorage()` probes `window.localStorage` at startup and falls back to an in-memory
  store with a visible persistence warning banner if browser storage throws `SecurityError`.
- When a live fetch fails or goes offline, `loadQuotes()` preserves previously cached real quotes
  (`source !== 'demo'`, marked `cached: true`) instead of overwriting them with Demo sample prices.

## Cross-tab synchronization

`useTrackerStore()` listens for browser `storage` events on `STORAGE_KEY`, `ROLLBACK_KEY`,
`SYNC_TOKEN_KEY`, `SYNC_META_KEY`, and storage clear (`e.key === null`) so watchlist, theme,
rollback, and sync token changes propagate immediately to other open tabs without echoing redundant
writes back to `localStorage` or Cloudflare KV.

## Optional Cloudflare Worker KV Cloud Sync

Implemented in `src/storage/sync.ts`, `src/data/providers/worker.ts`, `src/app/useTrackerStore.ts`,
and `worker/src/index.ts`.

- **Sensible local-only default**: When no Sync Token is set in Settings (or while in `demo` /
  `browser-direct` mode), zero `/api/state` requests are sent.
- **Single-user Bearer authentication**: The Worker verifies `Authorization: Bearer <token>` in
  constant time against the `SYNC_TOKEN` Worker secret (`wrangler secret put SYNC_TOKEN`) and stores
  the canonical `BackupPayload` JSON (omitting volatile `cachedQuotes` and never storing the token)
  under `state:default` in the `STATE_KV` namespace.
- **Device-local provider isolation**: Synced state propagates `watchlist` (symbols + order),
  `selectedSymbol`, and display/refresh settings (`theme`, `timezoneMode`, `refreshSeconds`,
  `showExtendedBands`), while always preserving each device's own `dataMode` and `workerUrl`.
- **First-connection migration & reconciliation (`reconcileSyncState`)**:
  1. **Empty KV on first connection**: Automatically uploads the user's existing local watchlist and
     settings (`PUT /api/state`) so existing browser state migrates seamlessly with zero data loss.
  2. **Fresh second device**: When local state matches stock defaults and KV already has synced data,
     automatically pulls remote state (saving a rollback snapshot first) without resurrecting deleted
     default symbols.
  3. **Custom local edits on both sides (first sync)**: Union-merges watchlists (remote order + any
     unique local symbols), saves a rollback snapshot of local state, and pushes the converged state.
  4. **Steady-state edits**: Local changes to watchlist, settings, selected symbol, backup imports,
     or resets debounce a `PUT /api/state` (1.2s; quote polling / `cachedQuotes` updates never
     trigger KV writes). Returning to a backgrounded tab re-checks KV (throttled to 30s).

## JSON Backup, Import, and Rollback

- **Export (`serializeBackup`)**: downloads `stock-tracker-backup-YYYY-MM-DD.json` with envelope
  `{ app: "stock-tracker", version: 1, exportedAt, watchlist, settings, selectedSymbol }`. Volatile
  `cachedQuotes` are omitted to keep backups small and clean.
- **Import (`parseBackupJson`)**: validates JSON syntax, `app === "stock-tracker"`, `version === 1`,
  and a valid `watchlist` array before normalizing fields. Malformed files—or non-empty watchlist
  arrays that normalize to zero valid symbols—return a user-facing error without touching live state;
  intentionally empty watchlists remain allowed and mixed imports report how many invalid rows were
  skipped. Importing a backup that activates a different Cloudflare Worker destination prompts the
  user to either keep their current provider or adopt the backup's Worker URL.
- **Durable commit & rollback safety net**: `applyBackup()` and `resetAll()` call
  `saveRollbackSnapshot()`, then synchronously verify the replacement state persists via
  `persistStateWithCacheRetry()` before updating React state, navigating, or reporting success. If
  either write fails (e.g., `QuotaExceededError`), the destructive operation aborts with an in-dialog
  error while preserving existing live state and any prior rollback snapshot. Async file reads are
  guarded against overlapping selections, read errors, resets, and modal dismissal. Successful import,
  undo, and reset synchronize the active hash route and Settings Worker URL draft, and explicitly
  distinguish temporary memory-only sessions when `localStorage` is unavailable.
