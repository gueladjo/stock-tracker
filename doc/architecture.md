# Architecture

StockTracker 24h is a single-page application built with React 19, TypeScript, and Vite, packaged as
a Progressive Web App (`vite-plugin-pwa`) for static hosting on GitHub Pages, with an optional
Cloudflare Worker proxy (`worker/`) for live cross-origin market data.

## Layers and dependency direction

```text
src/
  domain/     Pure types, 23/5 ET session classifier, headline pricing, formatters, catalog
  storage/    Versioned localStorage store, quote cache, JSON backup/import, rollback snapshot
  data/       Market service orchestrator + Demo, Kraken (CORS), and Worker client providers
  app/        React state hook (useTrackerStore), HashRouter workspace, PWA update handoff
  ui/         Stateless/presentational components (HeroQuote, PriceChart, StatsGrid,
              WatchlistPanel, SearchBar, SettingsModal) + single stylesheet (styles.css)

worker/
  src/        Standalone Cloudflare Worker proxy for Yahoo Finance 24h quotes, charts & search
  wrangler.toml
```

Dependency direction is strictly one-way:

```text
ui -> app -> (data, storage) -> domain
```

- `src/domain/*` imports nothing outside `src/domain/*` and has zero browser DOM dependencies.
- `src/storage/*` accepts a `StorageLike` interface so every persistence and backup path runs in Node
  unit tests without a browser or DOM shim.
- `src/data/*` accepts injectable `fetchFn` and `nowMs` arguments for deterministic unit testing.
- `worker/src/*` is completely standalone (no `@/` imports) so Cloudflare Wrangler bundles it directly
  while root Vitest tests import `worker/src/index.ts` and `worker/src/yahoo.ts` straight in Node.

## Routing and GitHub Pages sub-path compatibility

`src/app/App.tsx` uses `HashRouter` from `react-router-dom`:

- `#/` — displays the persisted `selectedSymbol` (defaults to `META`).
- `#/asset/:symbol` — displays any catalog or custom tradable (e.g., `#/asset/META`, `#/asset/BTC-USD`,
  `#/asset/GC%3DF`).

Combined with `base: './'` in `vite.config.ts`, the built bundle works identically at the root domain
or at `https://<user>.github.io/<repo>/` with zero server-side rewrite rules.

## PWA and service worker updates

`vite-plugin-pwa` generates `dist/manifest.webmanifest` and a Workbox service worker (`dist/sw.js`)
that precaches the entire app shell (`js`, `css`, `html`, `svg`, `png`, `ico`, `woff2`).

`src/app/update.ts` registers the worker with `registerType: 'autoUpdate'`, suppresses immediate
mid-session reloads via `onNeedReload`, and invokes `window.location.reload()` directly once
`document.visibilityState === 'hidden'`. Background updates never interrupt an active quote refresh
or chart inspection, while ensuring installed PWAs actually pick up new builds after backgrounding.

PWA icons are generated deterministically without image libraries by `scripts/make-icons.ts` into
`public/icons/`.

## Content Security Policy

`vite.config.ts` injects a `<meta http-equiv="Content-Security-Policy">` tag at build time (skipped
in `vite dev` so React Fast Refresh inline scripts work):

- `script-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'none'`.
- `style-src 'self' 'unsafe-inline'` for dynamic SVG/badge color styles.
- `connect-src 'self' https: http://127.0.0.1:* http://localhost:*` so the static bundle can reach
  any user-configured Cloudflare Worker URL (`https://*.workers.dev` or custom domain), Kraken's
  public HTTPS API, or a local `wrangler dev` instance without rebuilding.

The Playwright E2E suite runs against the production build with this CSP active and fails on any
console error or external request in Demo mode.
