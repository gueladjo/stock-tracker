# Testing & Verification

All automated suites run locally without live credentials, external API keys, or wall-clock
flakiness.

## Validation commands

| Command                | Scope                                                                                         | Speed   |
| ---------------------- | --------------------------------------------------------------------------------------------- | ------- |
| `npm run check`        | `tsc --noEmit` + `eslint .` + `vitest run` (all unit & worker tests)                          | ~1–2s   |
| `npm run format:check` | Prettier formatting check across all tracked files                                            | ~1s     |
| `npm run build`        | Vite production bundle + Workbox PWA precache manifest                                        | ~1s     |
| `npm run test:e2e`     | Playwright Chromium on Desktop (`1280×860`) & Mobile (`Pixel 7`) against the production build | ~15–25s |
| `npm run screenshots`  | Captures 7 desktop & mobile PNGs into `./screenshots/` (git-ignored)                          | ~10–15s |

## Unit test suites (`tests/unit/`)

Vitest runs in Node (`environment: 'node'`). Every suite injects timestamps and mocked `fetch`
functions so results are deterministic across timezones and offline environments:

- `tests/unit/sessions.test.ts` — US 23/5 EST/EDT session transitions, weekend closure (Fri 20:00 ET
  → Sun 20:00 ET), crypto 24/7, FX/commodities 24/5, indices, and `computeSessionBands()`.
- `tests/unit/pricing.test.ts` — `resolveQuote()` prioritization of overnight vs after-hours vs
  pre-market vs regular quotes, preservation of regular close metrics, and `resolveRangePerformance()`
  / `alignChartSeriesPoints()` multi-day range delta calculations.
- `tests/unit/format-catalog.test.ts` — adaptive decimal formatting, compact numbers, search ranking,
  related peer lookups, and custom ticker fallback.
- `tests/unit/storage.test.ts` — `localStorage` persistence, corrupted JSON recovery, Worker URL
  sanitization, watchlist add/dedupe/reorder/remove, JSON backup round-trip, rollback snapshots, and
  Cloudflare KV sync token persistence & migration/reconciliation state machine (`src/storage/sync.ts`).
- `tests/unit/providers.test.ts` — deterministic Demo provider (`DEMO_NOW_MS`), Kraken Ticker/OHLC
  parsing, Worker client parsing (quotes, charts, and `/api/state` Bearer auth & `401`/`501` errors),
  and `marketService` fallback warnings on upstream errors.
- `tests/unit/worker.test.ts` — Cloudflare Worker `handleWorkerRequest()` covering `/api/health`
  (including direct no-`Origin` checks and `syncConfigured`), CORS origin allowlists, Yahoo `v7`
  crumb/quote parsing with `overnightMarketPrice` and dividend yield scaling, automatic `v8` chart
  fallback on crumb failure, upstream network/non-JSON `502` classification, token-authenticated
  `GET`/`PUT /api/state` KV persistence (`200`/`400`/`401`/`413`/`501`), and parameter/symbol
  validation (`400`/`403`/`405`).
- `tests/unit/update.test.ts` — Deferred PWA reload trigger (`initPwaUpdates`) firing once on
  `visibilitychange` (`hidden`) after `onNeedReload`.

## End-to-end tests (`tests/e2e/tracker.spec.ts`)

Playwright builds an isolated Demo bundle into `node_modules/.cache/stock-tracker-e2e-dist` and
serves it via `vite preview` (`playwright.config.ts`) so the built bundle, service worker, and CSP
header are tested as deployed on GitHub Pages without overwriting `dist/`.

On both `desktop-chromium` and `mobile-chromium`, the suite verifies:

- Default load renders `Meta Platforms Inc` with headline 24h overnight price (`718.40`),
  `Overnight · 23/5` badge, `Regular close` (`712.46 USD`), and `1D` chart session bands.
- Pointer movement over the SVG chart opens the interactive crosshair tooltip; switching chart
  ranges (`1D` → `1M` → `1Y` → `1D`) updates the headline percentage, period delta, and baseline to
  match the selected period while displaying a clickable companion `1D` pill (verified across both
  Demo and delayed/opposite-direction Worker mode).
- Searching and following an unfollowed ticker (`TSLA`), fast paste + `Enter` selection, navigating to
  `#/asset/TSLA`, and reloading persists both route and watchlist in `localStorage`.
- Switching to a 24/7 crypto asset (`BTC-USD`), toggling Dark mode, keyboard focus trapping / `Escape`
  in Settings, and mobile bottom-bar / card-tab synchronization succeed.
- Simulated failure & edge-case coverage: HTTP `403`/`502` Worker diagnostics & recovery, Kraken 1D
  baseline direction consistency, Yahoo crypto 24h reference baseline & sub-$1 4-decimal delta
  precision, verified `"apple"` / unmatched multiword search feedback, live unknown-symbol unavailable
  state (no synthetic demo prices), `Related → Crypto` auto-fetching with loading hints, slow chart
  loading state, extended-only `Regular Only` empty state, rollback `QuotaExceededError` abort, `Undo`
  Worker URL restoration, `localStorage` `SecurityError` in-memory startup, malformed `/#/asset/%25`
  route recovery, and Cloudflare KV cloud sync (zero `/api/state` calls without a token, HTTP `401`
  rejection, first-connection local watchlist migration, and fresh-device restore).
- Mobile-only layout & zero-overflow regression coverage: verifies zero horizontal scroll across 1D
  market, far-left/far-right chart scrub tooltips, search dropdown, post-selection hero Follow button,
  `1Y`, `BTC-USD`, `Following`, `Related`, and Settings bottom sheet, plus `>= 16px` input/select font
  sizes to prevent iOS Safari auto-zoom.
- **Zero console errors, zero page errors, zero CSP violations, and zero external network requests**
  occur in default Demo mode.

Playwright browser setup is handled automatically by `scripts/run-e2e.mjs` /
`scripts/ensure-playwright.mjs` (including rootless Debian 12 library unpacking into git-ignored
`work/` if needed).

## Visual verification (`npm run screenshots`)

`scripts/screenshots.ts` builds into a scratch directory under `node_modules/.cache` and serves on
port `4174` (non-conflicting with `test:e2e` on `4173`), producing:

- `01-desktop-meta-24h-light.png` — default Google Finance-style light view with 24h overnight META.
- `02-desktop-meta-crosshair.png` — chart crosshair hover tooltip over the Overnight band.
- `03-desktop-meta-dark-related.png` — dark theme with `Related` peers tab active.
- `04-desktop-btc-dark.png` — 24/7 crypto view (`BTC-USD`).
- `05-desktop-settings.png` — Settings, Data Source, and JSON Backup dialog.
- `06-mobile-meta-24h.png` — iPhone 13 PWA asset view with bottom navigation bar.
- `07-mobile-watchlist.png` — iPhone 13 PWA Following watchlist view.
- `08-desktop-worker-error.png` — Desktop visual alert banner and red `Worker Error` status chip when
  a Cloudflare Worker returns HTTP `502`.
