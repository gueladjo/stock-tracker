# Market Data & 24h Pricing Contract

This document defines how StockTracker 24h classifies 23/5 and 24/7 market sessions, selects the
headline 24-hour price, and fetches quotes and charts across its three data modes.

## Trading session model

All session classification lives in `src/domain/sessions.ts` and evaluates timestamps in US Eastern
Time (`America/New_York`) via `Intl.DateTimeFormat`, handling EST (UTC-5) and EDT (UTC-4) transitions
automatically.

| Asset class               | Schedule (US Eastern Time)                                                                                                                                             | Sessions emitted                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `equity`, `etf` (US 23/5) | Sun 20:00 → Fri 04:00 (20:00–04:00 nightly): Overnight; Mon–Fri 04:00–09:30: Pre-market; 09:30–16:00: Regular; 16:00–20:00: After-hours; Fri 20:00 → Sun 20:00: Closed | `overnight`, `pre`, `regular`, `post`, `closed` |
| `crypto`                  | 24/7                                                                                                                                                                   | `continuous`                                    |
| `fx`, `commodity`         | Sun 18:00 → Fri 17:00 continuous; Fri 17:00 → Sun 18:00 closed                                                                                                         | `continuous`, `closed`                          |
| `index`                   | Mon–Fri 09:30–16:00                                                                                                                                                    | `regular`, `closed`                             |

`computeSessionBands(points)` merges contiguous `1D` chart points sharing the same session into
`SessionBand[]` for chart background shading. `buildChartTimeline(points, range, assetClass)`
(`src/domain/timeline.ts`) maps timestamps onto a piecewise-linear compressed X-axis that removes
scheduled closures (`closed` intervals in `sessions.ts`) and multi-day holiday gaps on `1D` (while
preserving proportional open-session spacing for stitched overnight ticks), collapses nightly and
weekend gaps on `5D` with break markers, and smooths weekend/holiday steps on `1M`–`1Y` while keeping
`24/7` crypto and `5Y`/`MAX` linear.

## Headline price resolution

`resolveQuote()` (`src/domain/pricing.ts`) normalizes raw provider fields into a canonical `Quote`:

1. **Crypto (`assetClass === 'crypto'`)**: `livePrice = regularPrice`, `activeSession = 'continuous'`,
   and `liveChange` reflects 24h change against `previousClose` (24h reference baseline). When an
   upstream crypto feed (such as Yahoo `v7`) reports a rolling 24h `regularChange` whose baseline
   differs from the UTC day open (`open`), `resolveQuote()` aligns `previousClose` to
   `regularPrice - regularChange` while preserving `open` (`Day open (UTC)`) so headline delta,
   stats (`24h ref`), and the `1D` chart dotted reference line always agree mathematically.
2. **US Equities & ETFs**: evaluates all positive finite prices among `regularPrice`, `preMarketPrice`,
   `postMarketPrice`, and `overnightPrice` with their timestamps. Unknown `regularTime` stays distinct
   from fetch time so timestamped, session-appropriate extended trades are not hidden behind retrieval
   timestamps while stale prior-day ticks are ignored. When timestamps are present, the candidate with
   the **newest timestamp** wins `livePrice` and `activeSession` (tie-break priority:
   `overnight > post > pre > regular`).
3. **24h change baseline**: `liveChange` and `liveChangePercent` are measured relative to
   `previousClose` so the headline percentage is always consistent with the chart's dotted previous
   close reference line.
4. **Preserved regular close**: `regularPrice`, `regularChange`, and `regularChangePercent` are
   always preserved so the UI displays both the live 24h price and the classic regular close.
5. **Range performance resolution**: `resolveRangePerformance()` (`src/domain/pricing.ts`) keeps
   `1D` bound to `liveChange` / `liveChangePercent`, while `5D`–`MAX` compute period change and
   percentage from the active chart's first point to the single resolved endpoint of
   `alignChartSeriesPoints()` when quote and chart share the same source. Mismatched sources (such as
   a live quote beside a Demo fallback chart) report `unavailable` rather than displaying a sample
   return next to a live price, and when the headline quote timestamp lags the latest chart bar,
   `HeroQuote` visibly distinguishes the chart endpoint timestamp. Stale or in-flight chart series
   report `loading` rather than displaying a mismatched period delta.

## Data modes and providers

`src/data/marketService.ts` routes quote, chart, and search requests based on `settings.dataMode`:

### 1. `demo` (Default offline mode)

Implemented in `src/data/providers/demo.ts`.

- Fixed reference clock `DEMO_NOW_MS = 2026-12-18T04:20:00Z` (Thursday Dec 17, 2026, 11:20 PM EST —
  inside the live US 23/5 Overnight Blue Ocean session).
- Provides curated realistic data for 36 catalog tradables (including `META`, `NVDA`, `AAPL`, `MSFT`,
  `AMZN`, `SPY`, `BTC-USD`, `BRN=F`, `BZ=F`, `GC=F`, `EURUSD=X`, `^GSPC`) and deterministic FNV-1a /
  xorshift synthesis for any arbitrary custom ticker.
- Makes **zero network requests**.

### 2. `browser-direct` (Live 24/7 Crypto + Demo Fallback)

Implemented in `src/data/providers/kraken.ts`.

- Calls Kraken's public REST API (`https://api.kraken.com/0/public/Ticker` and `/OHLC`), which sends
  `Access-Control-Allow-Origin: *` and requires no API key.
- Supported pairs (`KRAKEN_PAIR_MAP` / `KRAKEN_PAIR_ALIASES`): `BTC-USD`, `ETH-USD`, `SOL-USD`,
  `XRP-USD`, `DOGE-USD`, `ADA-USD`, `AVAX-USD`, `LINK-USD`. Batch responses match strictly by verified
  pair aliases; omitted pairs are never assigned another coin's quote and are kept out of the live cache.
- Kraken's ticker `o` field is today's UTC midnight open (`00:00 UTC`). Headline delta, stats
  (`Open (UTC)` / `UTC open`), and `1D` chart reference line share that exact baseline so direction
  never contradicts between headline and chart. `YTD` starts at January 1 (`00:00 UTC`) of the current year.
- Non-Kraken symbols (US equities, ETFs, indices, FX, commodities) fall back to the Demo provider
  with `source: 'demo'` clearly badged on each quote.

### 3. `worker` (Cloudflare Worker Proxy — Live 23/5 All Assets)

Client in `src/data/providers/worker.ts`; proxy implementation in `worker/src/index.ts` and
`worker/src/yahoo.ts`.

If a worker call fails or times out, `marketService.ts` preserves cached live quotes and falls back
to deterministic catalog data alongside a structured visual `DataIssue` alert (`role="alert"`) and
flips the top-bar status chip from green to red/amber with **Retry**, **Settings**, and **Use Demo**
actions. When the Worker is healthy and omits an unknown/unlisted symbol (or `/api/chart` returns
HTTP `404 NOT_FOUND`), `marketService.ts` never fabricates synthetic demo prices—it marks the symbol
unavailable so the UI renders an explicit "No live quote found" state.

## Cloudflare Worker proxy

Why a proxy is needed: GitHub Pages serves static files only, and Yahoo Finance (as well as Alpaca,
Massive/Polygon, and Twelve Data REST endpoints) blocks direct browser requests via CORS.

### Worker endpoints

| Route             | Query params / Auth                                  | Response                                                                                                            | Cache             |
| ----------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `GET /api/health` | optional `probe=1`                                   | `{ ok: true, service, version, syncConfigured }` (with `probe=1`, adds `upstreamOk`, `upstreamSample` / detail)     | 60s (0s on probe) |
| `GET /api/quotes` | `symbols=META,NVDA,BTC-USD` (max 40)                 | `{ quotes: NormalizedWorkerQuote[] }`, or `502` `{ code: 'UPSTREAM_ERROR', detail }` when all upstream fetches fail | 15s               |
| `GET /api/chart`  | `symbol=META&range=1D\|5D\|1M\|6M\|YTD\|1Y\|5Y\|MAX` | `NormalizedWorkerChart`, or `404`/`502` structured error JSON                                                       | 20s (`1D`) / 120s |
| `GET /api/search` | `q=meta`                                             | `{ results: NormalizedSearchItem[] }`, or `502` `{ code: 'UPSTREAM_ERROR', detail }` when Yahoo fails               | 300s              |
| `GET /api/state`  | `Authorization: Bearer <SYNC_TOKEN>`                 | `{ exists: false, updatedAt: null, state: null }` or `{ exists: true, updatedAt, state }` (`401`/`501` on auth/cfg) | `no-store`        |
| `PUT /api/state`  | `Authorization: Bearer <SYNC_TOKEN>` + JSON body     | `{ ok: true, updatedAt }` (64 KB max, schema-validated `BackupPayload`; `400`/`401`/`413`/`501` on errors)          | `no-store`        |

### Upstream Yahoo Finance handling and error diagnostics (`worker/src/yahoo.ts`, `src/data/providers/worker.ts`)

1. **Quotes**: Acquires a Yahoo cookie + crumb (cached in worker isolate memory for 30 minutes, with
   `query2`/`query1` failover and browser `Accept`/`Accept-Language` headers) and queries
   `v7/finance/quote` requesting `overnightMarketPrice`, `overnightMarketChange`,
   `overnightMarketChangePercent`, `overnightMarketTime`, `preMarket*`, `postMarket*`,
   `regularMarket*`, and key quote stats (`marketCap`, ETF `netAssets`, `trailingPE`,
   `averageDailyVolume3Month`/`averageDailyVolume10Day`, `dividendYield`/`trailingAnnualDividendYield`,
   and `lastDividendValue`/`dividendRate`/`trailingAnnualDividendRate` for quarterly dividends). Native
   ICE Futures Europe front-month Brent Crude (`BRN=F`) is routed directly to CNBC's public `@LCO.1`
   quote feed in parallel so it tracks the ICE Brent front-month contract quoted by trackers like
   OilPrice.com, while Yahoo's NYMEX cash-settled `BZ=F` remains unchanged on Yahoo Finance. If
   `v7` auth fails or is throttled, it falls back automatically to
   `query1.finance.yahoo.com/v8/finance/chart/{symbol}?range=1d&interval=5m&includePrePost=true`,
   deriving `open` from the first regular-session chart bar (falling back to the standalone DST-aware
   Eastern Time classifier when `currentTradingPeriod` bounds are absent), classifying any newer
   extended tick by US Eastern Time (`pre`, `post`, or `overnight`), and enriching missing US
   equity/ETF fundamental stats (`open`, `marketCap`, `peRatio`, `avgVolume`, `dividendYield`,
   `quarterlyDividend`) in parallel via CNBC's public batch quote service when sufficient request
   budget remains. On weekends / closed windows, `resolveQuote()` sets `activeSession: 'closed'`
   while preserving the last trade's price and session label. When Yahoo reports HTTP `404` /
   `Not Found` for unknown symbols, `/api/quotes` returns `200 { quotes: [] }` and `/api/chart`
   returns HTTP `404` (`code: 'NOT_FOUND'`); upstream network failures, non-JSON responses, outages,
   or rate limits return HTTP `502` (`code: 'UPSTREAM_ERROR'`). The browser client chunks `/api/quotes`
   requests into batches of at most 40 symbols and collects batch outcomes independently so one failed
   batch never discards successful quotes from other batches.
2. **Charts**: Queries `v8/finance/chart/{symbol}` with `includePrePost=true` on `1D`/`5D` (and
   CNBC's Harmony `@LCO.1` chart buckets for `BRN=F`, slicing/downsampling `1D`, `1M`, `5Y`, and
   `ALL` across `1D`–`MAX` and aligning `1D` `previousClose` from the parallel `@LCO.1` quote). On
   `1D` equity/ETF charts, verified `16:00` ET regular closing prints are tagged `session: 'regular'` (and
   also preserved via quote metadata during alignment) so `Regular Only` retains the closing print; if
   remaining request budget permits and the quote endpoint reports a newer `overnightPrice` timestamp
   than the last chart bar, that overnight tick is appended to the series, and `computeSessionBands()`
   / `PriceChart` attribute the post-to-overnight transition to the `overnight` band and curve so
   stitched overnight action renders visibly. The Worker client validates response `symbol`, `range`,
   and usable points before constructing a `ChartSeries`, rejecting mismatches with `INVALID_RESPONSE`.
3. **CORS allowlist & exception safety**: Controlled by `ALLOWED_ORIGINS` in `worker/wrangler.toml`
   (comma-separated origins or `*`, including `127.0.0.1` and `localhost` for ports `4173`/`5173`).
   Disallowed origins receive HTTP `403`; direct `GET /` and `/api/health` checks with no `Origin`
   header succeed without emitting `Access-Control-Allow-Origin`. Unexpected Worker runtime
   exceptions are caught at the top level and returned as JSON `500` with CORS headers so the browser
   never hides errors behind an opaque CORS failure.
4. **Client & upstream timeouts / cancellation**: Both `src/data/providers/worker.ts` and
   `src/data/providers/kraken.ts` enforce a 10s request timeout and honor `AbortSignal` cancellation
   from React effects all the way through consuming response and error bodies. Inside
   `worker/src/yahoo.ts`, every request shares an 8.5s deadline budget (keeping timeouts active through
   body and crumb reads) that reserves 3.5s for `v8` fallback across stalled auth/`v7` retries and caps
   or skips optional CNBC enrichment and `1D` chart stitching when remaining budget is tight. Worker
   errors map `403`, `404`, `502/503/429`, timeouts, invalid JSON, and network/CORS errors into
   structured `WorkerRequestError` / `DataIssue` objects with plain-English titles and recovery hints.
   Settings' **Test** button probes `/api/health?probe=1` to verify both Worker reachability and live
   Yahoo upstream health in one step.
