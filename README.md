# StockTracker 24h

A responsive Progressive Web App (PWA) and desktop web tracker for **24-hour market prices** — built
specifically to surface **US equities & ETFs 23/5 overnight pricing** (Blue Ocean ATS / overnight NMS
sessions) alongside **24/7 crypto**, **major indices**, **FX**, and **commodities**.

Inspired by Google Finance's clean single-asset layout, StockTracker 24h promotes the live 24-hour /
overnight price to the headline position outside regular market hours while preserving the classic
regular close and extended-hours breakdown underneath.

No account, no database server, no analytics. The app ships as a static bundle suitable for **GitHub
Pages** with an optional, zero-API-key **Cloudflare Worker** proxy (`worker/`) for live 23/5 equity
quotes and charts.

## Features

- **24h / 23-5 headline pricing**: Live Overnight, Pre-market, Regular, After-hours, and 24/7 quotes
  with active session badges and a secondary strip showing Regular close, Pre-market, After-hours,
  and Overnight prices side by side.
- **Interactive multi-range chart (`1D`, `5D`, `1M`, `6M`, `YTD`, `1Y`, `5Y`, `MAX`)**:
  - `1D` view highlights Pre-market, Regular, After-hours, and Overnight (8:00 PM–4:00 AM ET) with
    distinct shading bands and line styling, plus a toggle for Regular-only view.
  - Dotted previous-close reference line and mouse/touch crosshair tooltip with session labels.
- **Multi-asset coverage**: US equities & ETFs (23/5), Crypto (24/7), Indices, FX (24/5), and
  Commodities (24/5), plus arbitrary custom ticker lookup.
- **Watchlist & discovery**: `Following` tab (search, add, remove, drag-and-drop & keyboard reorder) and
  `Related` tab with peer suggestions and asset-class filters.
- **Key stats grid**: Open, High, Low, Previous Close, Market Cap, P/E Ratio, 52-week High/Low,
  Volume, Average Volume, and Dividend Yield (adapts cleanly per asset class).
- **Three market data modes**:
  1. **Demo (default out of the box)**: Deterministic 23/5 & 24/7 sample quotes with zero network calls.
  2. **Browser Direct**: Live 24/7 crypto directly from Kraken's public CORS API (no proxy or key)
     plus sample fallback for non-crypto assets.
  3. **Cloudflare Worker Proxy**: Live Yahoo Finance quotes (including `overnightMarketPrice` / Blue
     Ocean ATS), multi-range charts, and ticker search for all asset classes.
- **Local persistence, optional cloud sync & backup**: `localStorage` state with cached last-known
  quotes for offline PWA startup, cross-tab sync, optional single-user Cloudflare Worker KV sync
  (token-authenticated with automatic first-connection migration; off by default), JSON backup
  export/import, and one-click rollback before destructive changes.
- **Light & Dark themes** (plus System preference) and **US Eastern (ET) / Local** timestamp toggle.

Not implemented in v1 (deliberately; see [doc/ui.md](doc/ui.md#not-implemented-in-v1)): Quarterly
Financials & Earnings cards, portfolio holdings / P&L tracking, and push/browser price alerts.

## Run locally

Requires Node 22.12+ (24+ recommended).

```bash
npm install
npm run dev
```

For a production build:

```bash
npm run build
npm run preview
```

`npm run build` outputs a static site in `dist/` with relative asset paths (`base: './'`) and hash
routing (`/#/asset/META`), so it deploys cleanly to any GitHub Pages sub-path without rewrite rules.

### Install as a PWA

- **iPhone / iPad**: open the hosted site in Safari → Share → "Add to Home Screen".
- **Android**: open in Chrome → "Install app".
- **Desktop**: use the browser address-bar install icon.

## Enable live 23/5 US equity prices (Cloudflare Worker)

Because GitHub Pages serves static files and US equity APIs block direct browser `fetch()` calls via
CORS, this repo includes a free-tier Cloudflare Worker proxy in `worker/` (~250 lines, zero runtime
dependencies):

```bash
cd worker
npm install
npx wrangler login
npx wrangler deploy
```

1. Review `ALLOWED_ORIGINS` in [worker/wrangler.toml](worker/wrangler.toml) before deploying: replace
   `https://gueladjo.github.io` with your own GitHub Pages origin (`https://<user>.github.io`) if you
   are deploying a fork.
2. Copy the printed `https://stock-tracker-24h-proxy.<subdomain>.workers.dev` URL (you can open
   `/api/health` directly in a browser or via `curl` to verify deployment).
3. Open **Settings** (gear icon) in the app, paste the Worker URL, click **Test**, then **Save**.
4. Optional: bake the URL into your static GitHub Pages build by creating `.env.local` (see
   [.env.example](.env.example)) with `VITE_WORKER_URL=https://...` before running `npm run deploy`.
5. Optional cross-device sync (Cloudflare KV): create a KV namespace (`npx wrangler kv namespace create STATE_KV`),
   bind it as `STATE_KV` in [worker/wrangler.toml](worker/wrangler.toml), set a secret token via
   `npx wrangler secret put SYNC_TOKEN`, redeploy the Worker, and enter that token under
   **Settings → Cloud Sync (Cloudflare KV)** on each device. Leave blank to stay strictly local.

See [doc/market-data.md](doc/market-data.md#cloudflare-worker-proxy) for endpoint contracts and
fallback behavior.

## Develop

```bash
npm run check         # typecheck + lint + unit tests (run before committing)
npm run format:check  # Prettier formatting check
npm run test:e2e      # Playwright desktop + mobile suite against the production build
npm run setup:e2e     # prepare Playwright Chromium once (test:e2e runs this automatically)
npm run make-icons    # regenerate public/icons PNGs and SVG favicon
npm run screenshots   # build, serve, and save desktop + mobile PNGs into ./screenshots
npm run clean         # remove node_modules and generated outputs (`-- --keep-deps` keeps deps)
```

Nothing runs automatically on push. [.github/workflows/ci.yml](.github/workflows/ci.yml) runs
`check`, `format:check`, `build`, and `test:e2e` on manual dispatch (`Actions > CI > Run workflow`).

## Deploy to GitHub Pages

Deployment is manual:

```bash
npm run deploy        # check + build, then push dist/ to the gh-pages branch
```

One-time repository setup: initialize git and push `main` to GitHub, then configure
**Settings → Pages → Source: Deploy from a branch**, branch `gh-pages`, folder `/ (root)`.

## Documentation

- [AGENTS.md](AGENTS.md): invariants, task routing, and validation commands for coding agents.
- [doc/architecture.md](doc/architecture.md): stack, dependency layers, routing, PWA, and CSP.
- [doc/market-data.md](doc/market-data.md): 23/5 session model, headline pricing, and provider contracts.
- [doc/storage.md](doc/storage.md): `localStorage` schema, quote caching, backup/restore, and rollback.
- [doc/ui.md](doc/ui.md): desktop/mobile layout, 24h chart behavior, theming, and v1 omissions.
- [doc/testing.md](doc/testing.md): unit tests, Playwright E2E isolation, and screenshot checks.

## Status

Feature-complete v1. Unit tests cover session classification, headline pricing, storage/backup, all
data providers, and the Cloudflare Worker proxy; Playwright E2E tests verify the production build on
desktop and mobile viewports. Live Yahoo Finance upstream payloads depend on Yahoo's public web
endpoints; deploy and verify `worker/` with your Cloudflare account for live 23/5 equity quotes.
