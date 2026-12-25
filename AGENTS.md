# AGENTS.md

StockTracker 24h is a React 19 + TypeScript + Vite PWA hosted as a static site (GitHub Pages), paired
with an optional Cloudflare Worker proxy (`worker/`) for live 23/5 US equity and multi-asset data.
Read this file, then only the `doc/*` file that matches your task.

## Invariants (do not break)

1. **Default Demo mode makes zero external network requests.** A fresh build without `VITE_WORKER_URL`
   boots in `'demo'` mode using deterministic data seeded at `DEMO_NOW_MS` (`src/data/providers/demo.ts`).
   Unit tests, E2E tests, and `npm run screenshots` rely on this for offline determinism.
2. **24h / overnight price is the headline, regular close is preserved.** `resolveQuote()`
   (`src/domain/pricing.ts`) must pick the freshest live session price across overnight, after-hours,
   pre-market, and regular sessions while keeping `regularPrice` and `previousClose` intact.
3. **Session classification is DST-aware US Eastern Time.** All session boundary checks go through
   `src/domain/sessions.ts` (`America/New_York` via `Intl.DateTimeFormat`). Never hardcode UTC-5/UTC-4.
4. **Clean dependency direction.** `src/ui -> src/app -> src/data & src/storage -> src/domain`.
   `src/domain` and `src/storage` must stay free of browser-only globals (pass `StorageLike` / `fetch`)
   so unit tests run directly in Node.
5. **`worker/` is standalone.** Never import root `@/` aliases inside `worker/src/`; Wrangler bundles
   `worker/src/index.ts` independently.
6. **Destructive storage actions snapshot first.** Backup import and settings reset call
   `saveRollbackSnapshot()` before replacing persisted state (`src/app/useTrackerStore.ts`).
7. **Relative static paths + hash routing.** Keep `base: './'` (`vite.config.ts`) and `HashRouter`
   (`src/app/App.tsx`) so GitHub Pages sub-path hosting works without server rewrite rules.

## Where things live

| Task                                                                            | Start here                                                                                                                             |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Session schedules (23/5 ET, 24/7 crypto, 24/5 FX) & closure-compressed timeline | `src/domain/sessions.ts`, `src/domain/timeline.ts`; contract in [doc/market-data.md](doc/market-data.md#trading-session-model)         |
| Headline 24h price resolution & deltas                                          | `src/domain/pricing.ts`; rules in [doc/market-data.md](doc/market-data.md#headline-price-resolution)                                   |
| Price/stat formatting & built-in catalog                                        | `src/domain/format.ts`, `src/domain/catalog.ts`, `src/domain/types.ts`                                                                 |
| Providers (Demo, Kraken direct, Worker client)                                  | `src/data/providers/*.ts`, `src/data/marketService.ts`; [doc/market-data.md](doc/market-data.md)                                       |
| Cloudflare Worker proxy (Yahoo 24h/overnight)                                   | `worker/src/index.ts`, `worker/src/yahoo.ts`, `worker/wrangler.toml`; [doc/market-data.md](doc/market-data.md#cloudflare-worker-proxy) |
| Persistence, cached quotes, cloud sync, JSON backup, rollback                   | `src/storage/store.ts`, `src/storage/sync.ts`, `src/storage/backup.ts`; [doc/storage.md](doc/storage.md)                               |
| App state, routing, PWA updates                                                 | `src/app/useTrackerStore.ts`, `src/app/App.tsx`, `src/app/update.ts`; [doc/architecture.md](doc/architecture.md)                       |
| UI components, 24h SVG chart, themes & layout                                   | `src/ui/components/*.tsx`, `src/ui/styles.css`; [doc/ui.md](doc/ui.md)                                                                 |
| Build, CSP, PWA manifest & icons                                                | `vite.config.ts`, `index.html`, `scripts/make-icons.ts`                                                                                |
| Tests & screenshot verification                                                 | `tests/unit/*.test.ts`, `tests/e2e/tracker.spec.ts`, `scripts/screenshots.ts`; [doc/testing.md](doc/testing.md)                        |

## Validate

```bash
npm run check          # typecheck + lint + unit tests (must pass before committing)
npm run format:check   # Prettier check across source, tests, scripts, and worker
npm run build          # production bundle + PWA service worker precache
npm run test:e2e       # Playwright desktop + mobile suite against the production build
npm run screenshots    # desktop + mobile PNGs in ./screenshots for visual checks
```

- All checks above are isolated from live network and user credentials; you may run and retry them
  freely during a task.
- `.github/workflows/ci.yml` is manual-only (`workflow_dispatch`). Deployment (`npm run deploy`) and
  Worker publishing (`cd worker && npx wrangler deploy`) are explicit user/release operations—never
  wire deploys into push hooks or run them unrequested.
- Generated outputs (`dist/`, `dev-dist/`, `screenshots/`, `playwright-report/`, `test-results/`,
  `work/`, `worker/.wrangler/`) are git-ignored; keep them out of commits.
- Completion requires updated canonical docs (`doc/*`, `README.md`, `AGENTS.md`) when contracts change.

## Conventions

- TypeScript strict with `noUncheckedIndexedAccess` and `verbatimModuleSyntax`; ESLint flat config
  with `eslint-plugin-react-hooks`.
- Inject `fetchFn` and `nowMs` into data/domain functions so every behavior is unit-testable in Node
  without mocking globals or wall clocks.
- All numeric prices, deltas, and stats use `font-variant-numeric: tabular-nums`.
- Commits: concise imperative subject line; include motivation and validation steps in the body for
  non-trivial changes.
