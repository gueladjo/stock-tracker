# UI Design & Layout Specification

StockTracker 24h adapts the clean, high-contrast visual structure of Google Finance while elevating
24-hour / 23-5 overnight pricing to first-class prominence.

## Responsive layout

- **Desktop (`>= 960px`)**: Centered two-column workspace (`max-width: 1180px`):
  - **Left column (`minmax(0, 1fr)`)**: `HeroQuote`, `PriceChart`, and `StatsGrid`.
  - **Right column (`356px`)**: `WatchlistPanel` card (`Following` and `Related` tabs).
- **Mobile PWA (`< 960px`)**: Single-column (`minmax(0, 1fr)`) zero-horizontal-scroll layout with a
  translucent two-row sticky header (brand + status/actions on row 1, full-width `16px` search bar on
  row 2 to prevent iOS Safari auto-zoom), 2-column session breakdown tiles, full-width 8-tab range
  selector, responsive chart viewBox with centered top-docked scrub tooltip, bottom-sheet Settings
  dialog, and a frosted-glass bottom navigation bar (`Market`, `Following`, `Related`, `Settings`)
  respecting `env(safe-area-inset-*)` on all four edges.

## Component contracts

### Top bar & search (`App.tsx`, `SearchBar.tsx`)

- Brand mark (`24h StockTracker`), live search combobox (`/` keyboard shortcut—disabled inside inputs
  and while modal dialogs are open—plus `ArrowUp`/`ArrowDown` / `Enter` / `Escape`, clear button, and
  mobile-friendly `16px` font size with autocorrect/autocapitalize disabled), data-source status pill,
  manual refresh button, Light/Dark toggle, and Settings trigger using crisp inline SVG icons.
- When a Cloudflare Worker or live crypto request fails, the status pill flips from green (`Live · Worker`)
  to red (`Worker Error`) or amber (`Worker Degraded`), and a prominent `role="alert"` callout banner
  below the top bar surfaces all active issues simultaneously (so a partial quote warning never hides
  a chart failure or storage write warning), shows concrete fix hints (such as the exact
  `ALLOWED_ORIGINS` value for the current browser origin), and provides **Retry**, **Settings**, and
  **Use Demo** buttons.
- Search evaluates built-in catalog matches synchronously (supporting multiword token matching) and
  clears/cancels pending queries whenever the data provider or Worker URL changes so text typed under
  a prior provider is never transmitted to a new Worker. Pressing `Enter` opens explicit keyboard
  selections or exact matches immediately; for unresolved tickers or company names in Worker mode,
  pressing `Enter` while live search is still in flight awaits `/api/search` (promoting exact remote
  symbol matches ahead of local substring matches) and cancels obsolete submissions on edits or
  navigation. Whole-word company-name queries (e.g., `"apple"`, `"tesla"`) never synthesize fake US
  equities beside verified matches; offline/degraded custom-ticker fallbacks are placed at the end and
  explicitly badged `Custom ticker`. While Worker search is in flight or when a query (including
  unmatched multiword queries) returns zero matches, the dropdown renders explicit
  `Searching live symbols…` / `No matching symbols…` feedback instead of closing silently. If remote
  search fails (e.g., HTTP `502`), local suggestions stay available with an inline status note.

### Hero 24h quote (`HeroQuote.tsx`)

- Asset monogram badge, full name, `EXCHANGE: SYMBOL`, asset-class tag (`US Equity · 23/5`,
  `Crypto · 24/7`, etc.), and `✓ Following` / `+ Follow` pill button.
- **Headline row**: Large tabular `livePrice` + currency + green/red percentage pill + signed delta
  formatted to match the asset's price precision (e.g., 4 decimals for sub-$1 crypto) + explicit
  baseline label:
  - On `1D`, preserves the 24h / intraday change (`today` or `24h`) against `vs prev close (…)`,
    `vs 24h ref (…)`, or `vs UTC open (…)`.
  - On multi-day ranges (`5D`, `1M`, `6M`, `YTD`, `1Y`, `5Y`, `MAX`), switches the headline
    percentage, signed delta, period label (`past 5 days`, `past month`, `past 6 months`, `YTD`,
    `past year`, `past 5 years`, `all time`), and baseline (`from <date> (<price>)`, or including the
    chart endpoint time when the headline quote lags the latest chart bar) to match the selected
    period. Shows an explicit loading state while a live range fetch is in flight, and shows
    `unavailable` rather than a sample return if the chart falls back to Demo data beside a live quote.
- **Companion `1D` pill (multi-day ranges)**: Whenever a range other than `1D` is active, a compact
  interactive `1D` chip directly beneath the headline keeps today's / 24h change (`1D`, percentage,
  signed delta, and baseline) visible simultaneously and jumps back to `1D` when clicked.
- **Unknown symbol state (Worker mode)**: When a directly navigated or custom symbol returns no live
  quote in Worker mode, the main workspace renders a loading or explicit `No live quote found` card
  with search/retry recovery actions instead of synthetic sample prices.
- **Session status line**: Colored session badge (`Overnight · 23/5`, `Pre-market`, `Regular hours`,
  `After-hours`, `24/7 Live`, or `Market closed`), venue label, formatted timestamp (ET or Local), and
  source badge (`Sample data`, `Kraken Live`, `Live Feed`, or `Cached`).
- **Session breakdown strip**: Compact chips shown whenever extended/overnight data exists,
  displaying `Regular close` alongside `Pre-market`, `After-hours`, and `Overnight 23/5`.

### Interactive 24h chart (`PriceChart.tsx`)

- Range tabs: `1D`, `5D`, `1M`, `6M`, `YTD`, `1Y`, `5Y`, `MAX` with blue active indicator underline.
- On `1D` for US equities & ETFs:
  - Toggle button (`24h Sessions: On` / `Regular Only`) persists to `settings.showExtendedBands`.
    `Regular Only` includes the 4:00 PM ET closing print and displays an explicit unavailable notice
    (never silent extended-hours fallback) if the feed contains fewer than 2 regular-session points.
  - Contiguous background bands tint `PRE`, `AFTER`, and `OVERNIGHT 23/5`.
  - Regular session traces in green/red with vertical gradient fill; Pre/After trace in muted slate;
    Overnight traces in electric indigo (`--color-overnight`) with subtle gradient fill and a live
    endpoint dot.
- Switching to a different symbol or range displays a loading state while a slow upstream chart is
  in flight instead of rendering the previous asset's SVG under the new heading. Whenever a live
  quote falls back to an offline sample chart, the chart toolbar displays an explicit `Sample chart`
  badge.
- Horizontal dotted reference close line on `1D` aligns with the active quote's baseline (`Prev close`,
  `24h ref` for non-Kraken crypto, or `UTC open` for Kraken) so headline and 1D chart direction never
  disagree. On multi-day ranges, the final point aligns with a fresher same-source `livePrice` and
  both chart color and crosshair hover deltas measure from the period's starting point so headline
  and chart always match.
- **Compressed closure time axis (`src/domain/timeline.ts`)**: Non-crypto charts collapse market
  closure gaps (weekends and holidays) rather than drawing long straight-line artifacts across closed
  hours, while keeping `24/7` crypto and `5Y`/`MAX` linear:
  - On `1D`, scheduled closed windows (e.g., Fri 8:00 PM → Sun 8:00 PM ET for US 23/5 equities/ETFs,
    Fri 5:00 PM → Sun 6:00 PM ET for FX/commodities) and multi-day weekday holidays are removed while
    preserving true proportional duration during open sessions (so stitched weekday `OVERNIGHT 23/5`
    ticks keep their natural width). Cross-closure `1D` charts render a subtle vertical dashed divider
    at the closure boundary and include short weekdays (`Fri`, `Sun`) on axis ticks and tooltips.
  - On `5D`, nightly and weekend/holiday gaps collapse to a single bar width with faint vertical
    dashed session/closure dividers, and hover tooltips display minute-level timestamps.
  - On `1M`, `6M`, `YTD`, and `1Y`, weekend/holiday gaps smooth evenly without cluttered vertical
    dividers.
- Pointer hover and touch scrub snap to the nearest data point, showing a vertical crosshair and
  clamped floating tooltip (`price · delta · time · session`).

### Watchlist & Related card (`WatchlistPanel.tsx`)

- **Price-first row layout (shared across `Following` and `Related`)**: Left column shows the bold
  ticker symbol above the truncated company name; right column stacks the prominent high-contrast
  tabular 24h price (compact currency prefix for major currencies, code suffix for non-symbol
  currencies, bare numerals for indices/FX) directly above a compact uniform-width signed percentage
  pill (`+2.07%` / `-0.90%`).
- **`Following` tab**: Displays every followed symbol with live 24h pricing. Whenever 2 or more
  symbols are followed, each row provides a left 6-dot drag grip for smooth pointer-based
  drag-and-drop reordering (also draggable directly from any row with a mouse, and keyboard-sortable
  via `ArrowUp` / `ArrowDown` / `Home` / `End` when the drag grip is focused, with `Escape` canceling
  an in-progress drag and `aria-live` announcements). `Edit` mode hides the right-hand quote column,
  switches the header hint to `Drag to reorder`, disables row navigation while organizing, and exposes
  remove (`×`) controls.
- **`Related` tab**: Lists curated peer symbols for the active asset (e.g., `META` → `AMZN`, `MSFT`,
  `NVDA`, `AAPL`, `GOOGL`, `TSLA`) plus category filter chips (`Related`, `US 23/5`, `ETFs`, `Crypto`,
  `Commodities`, `FX`, `Indices`) and one-click `+` / `✓` follow buttons. Switching to any category
  filter automatically tracks and fetches quotes for all visible items in that category, displaying a
  `Loading…` placeholder while quotes are in flight and `—` if unavailable.

## Theming & typography

All CSS lives in `src/ui/styles.css` using CSS custom properties switched by `<html data-theme="light|dark">`.
`ThemeSync` in `src/app/App.tsx` keeps `<meta name="theme-color">` aligned (`#ffffff` in light mode,
`#121316` in dark mode). All price, delta, percentage, and stat numerals enforce
`font-variant-numeric: tabular-nums`.

## Not implemented in v1

Intentionally excluded from v1 scope:

- Quarterly Financials & Earnings beat summary cards.
- Portfolio holdings, share count, and cost-basis P&L tracking.
- Browser/push target price alerts.
