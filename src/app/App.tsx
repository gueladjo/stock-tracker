import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HashRouter, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import {
  fallbackTradableInfo,
  getCatalogByAssetClass,
  isValidSymbol,
  normalizeSymbol,
} from '@/domain/catalog';
import { isChartSeriesStale } from '@/domain/pricing';
import type { BackupPayload, ThemeMode, TradableInfo } from '@/domain/types';
import { HeroQuote } from '@/ui/components/HeroQuote';
import {
  CompassIcon,
  MarketChartIcon,
  MoonIcon,
  RefreshIcon,
  SettingsIcon,
  StarIcon,
  SunIcon,
} from '@/ui/components/Icons';
import { PriceChart } from '@/ui/components/PriceChart';
import { SearchBar } from '@/ui/components/SearchBar';
import { SettingsModal } from '@/ui/components/SettingsModal';
import { StatsGrid } from '@/ui/components/StatsGrid';
import { WatchlistPanel, type DiscoverFilter } from '@/ui/components/WatchlistPanel';
import { useTrackerStore, type MutateActionResult, type SyncActionResult } from './useTrackerStore';

type MobileTab = 'market' | 'watchlist' | 'discover';
type WatchlistTab = 'following' | 'related';

function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function ThemeSync({ mode }: { mode: ThemeMode }) {
  useEffect(() => {
    const apply = () => {
      const resolved = resolveTheme(mode);
      document.documentElement.dataset.theme = resolved;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', resolved === 'dark' ? '#121316' : '#ffffff');
    };
    apply();
    if (mode !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [mode]);
  return null;
}

function parseRouteSymbol(rawParam: string | undefined): { symbol?: string; invalid: boolean } {
  if (rawParam === undefined) return { symbol: undefined, invalid: false };
  // react-router-dom already decodes route params; never call decodeURIComponent a second time
  // (a literal `%` such as `/#/asset/%25` would throw URIError).
  const normalized = normalizeSymbol(rawParam);
  if (!normalized || !isValidSymbol(normalized)) {
    return { symbol: undefined, invalid: true };
  }
  return { symbol: normalized, invalid: false };
}

function TrackerWorkspace() {
  const params = useParams<{ symbol?: string }>();
  const navigate = useNavigate();
  const parsedRoute = parseRouteSymbol(params.symbol);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('market');
  const [watchlistTab, setWatchlistTab] = useState<WatchlistTab>('following');
  const [discoverFilter, setDiscoverFilter] = useState<DiscoverFilter>('related');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const extraTrackedSymbols = useMemo(
    () =>
      watchlistTab === 'related' && discoverFilter !== 'related'
        ? getCatalogByAssetClass(discoverFilter, 10).map((item) => item.symbol)
        : [],
    [watchlistTab, discoverFilter],
  );

  const store = useTrackerStore(parsedRoute.symbol, extraTrackedSymbols);
  const { state, selectedSymbol, quotes, chart, activeRange } = store;
  const { settings } = state;

  // Recover invalid / malformed asset URLs (e.g., `/#/asset/%25`) cleanly back to a valid route.
  useEffect(() => {
    if (parsedRoute.invalid) {
      const safeTarget = isValidSymbol(selectedSymbol) ? selectedSymbol : 'META';
      navigate(`/asset/${encodeURIComponent(safeTarget)}`, { replace: true });
    }
  }, [parsedRoute.invalid, selectedSymbol, navigate]);

  const activeQuote = quotes[selectedSymbol];
  const followedSet = useMemo(() => new Set(state.watchlist.map((w) => w.symbol)), [state.watchlist]);
  const isFollowing = followedSet.has(selectedSymbol);

  const handleSelectSymbol = (symbol: string) => {
    const normalized = normalizeSymbol(symbol);
    if (!normalized || !isValidSymbol(normalized)) return;
    store.selectSymbol(normalized);
    setMobileTab('market');
    navigate(`/asset/${encodeURIComponent(normalized)}`);
  };

  const handleSearchSelect = (info: TradableInfo) => {
    handleSelectSymbol(info.symbol);
  };

  const handleRequestAdd = () => {
    setMobileTab('market');
    window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 30);
  };

  const handleWatchlistTabChange = (nextTab: WatchlistTab) => {
    setWatchlistTab(nextTab);
    if (mobileTab !== 'market') {
      setMobileTab(nextTab === 'related' ? 'discover' : 'watchlist');
    }
  };

  const handleMobileNav = (target: MobileTab) => {
    setMobileTab(target);
    if (target === 'watchlist') setWatchlistTab('following');
    else if (target === 'discover') setWatchlistTab('related');
  };

  const syncRouteAfterMutate = (res: MutateActionResult): MutateActionResult => {
    if (res.ok) {
      navigate(`/asset/${encodeURIComponent(res.selectedSymbol)}`, { replace: true });
    }
    return res;
  };

  const handleImportBackup = (payload: BackupPayload): MutateActionResult =>
    syncRouteAfterMutate(store.applyBackup(payload));

  const handleRestoreRollback = (): MutateActionResult => syncRouteAfterMutate(store.restoreRollback());

  const handleResetAll = (): MutateActionResult => syncRouteAfterMutate(store.resetAll());

  const syncRouteAfterCloudSync = async (promise: Promise<SyncActionResult>): Promise<SyncActionResult> => {
    const res = await promise;
    if (res.ok && res.pulled && res.selectedSymbol) {
      navigate(`/asset/${encodeURIComponent(res.selectedSymbol)}`, { replace: true });
    }
    return res;
  };

  const handleSaveCloudSyncToken = (token: string): Promise<SyncActionResult> =>
    syncRouteAfterCloudSync(store.saveCloudSyncToken(token));

  const handleSyncNow = (): Promise<SyncActionResult> => syncRouteAfterCloudSync(store.syncNow());

  const handleCloseSettings = useCallback(() => {
    setSettingsOpen(false);
  }, []);

  const toggleLightDark = () => {
    const current = resolveTheme(settings.theme);
    store.updateSettings({ theme: current === 'dark' ? 'light' : 'dark' });
  };

  const workerIssues = store.issues.filter((i) => i.source === 'worker');
  const krakenIssues = store.issues.filter((i) => i.source === 'kraken');
  const primaryIssue = store.issues[0] ?? null;
  const secondaryIssues = store.issues.slice(1);
  const hasFeedIssue = store.issues.some((i) => i.source !== 'storage');
  const hasWorkerIssue = workerIssues.length > 0;

  const dataBadge =
    settings.dataMode === 'worker'
      ? workerIssues.length > 0
        ? workerIssues.some((i) => i.severity === 'error')
          ? { label: 'Worker Error', cls: 'status-chip--error' }
          : { label: 'Worker Degraded', cls: 'status-chip--warn' }
        : { label: 'Live · Worker', cls: 'status-chip--live' }
      : settings.dataMode === 'browser-direct'
        ? krakenIssues.length > 0
          ? krakenIssues.some((i) => i.severity === 'error')
            ? { label: 'Crypto Feed Error', cls: 'status-chip--error' }
            : { label: 'Crypto Partial', cls: 'status-chip--warn' }
          : { label: 'Live Crypto · Demo Stocks', cls: 'status-chip--hybrid' }
        : { label: 'Demo Data', cls: 'status-chip--demo' };

  const activeInfo = activeQuote ?? fallbackTradableInfo(selectedSymbol);
  const isChartStale = isChartSeriesStale(
    chart,
    selectedSymbol,
    activeRange,
    store.chartLoading,
    settings.dataMode,
  );

  return (
    <div className="app-shell">
      <ThemeSync mode={settings.theme} />

      <header className="topbar">
        <div className="topbar__inner">
          <button
            type="button"
            className="brand"
            onClick={() => handleSelectSymbol(state.watchlist[0]?.symbol ?? 'META')}
          >
            <span className="brand__mark" aria-hidden="true">
              24h
            </span>
            <span className="brand__title">StockTracker</span>
          </button>

          <SearchBar
            settings={settings}
            followedSymbols={followedSet}
            activeSymbol={selectedSymbol}
            inputRef={searchInputRef}
            onSelect={handleSearchSelect}
            onToggleFollow={store.toggleFollow}
          />

          <div className="topbar__actions">
            <button
              type="button"
              className={`status-chip ${dataBadge.cls}`}
              onClick={() => setSettingsOpen(true)}
              title="Configure live 24h market data source"
            >
              <span className="status-chip__dot" aria-hidden="true" />
              <span className="status-chip__text">{dataBadge.label}</span>
            </button>

            <button
              type="button"
              className={`icon-btn ${store.quotesLoading || store.chartLoading ? 'icon-btn--spin' : ''}`}
              aria-label="Refresh prices"
              title="Refresh prices"
              onClick={store.refreshNow}
            >
              <RefreshIcon size={17} />
            </button>

            <button
              type="button"
              className="icon-btn"
              aria-label="Toggle light or dark theme"
              title="Toggle theme"
              onClick={toggleLightDark}
            >
              {resolveTheme(settings.theme) === 'dark' ? <SunIcon size={17} /> : <MoonIcon size={17} />}
            </button>

            <button
              type="button"
              className="icon-btn"
              aria-label="Open settings"
              title="Settings & backup"
              onClick={() => setSettingsOpen(true)}
            >
              <SettingsIcon size={17} />
            </button>
          </div>
        </div>
      </header>

      {primaryIssue && (
        <div
          className={`alert-banner alert-banner--${primaryIssue.severity}`}
          role={primaryIssue.severity === 'error' ? 'alert' : 'status'}
          data-testid="data-issue-banner"
        >
          <div className="alert-banner__icon" aria-hidden="true">
            {primaryIssue.severity === 'error' ? '!' : 'i'}
          </div>
          <div className="alert-banner__content">
            <strong className="alert-banner__title">{primaryIssue.title}</strong>
            <p className="alert-banner__message">{primaryIssue.message}</p>
            {primaryIssue.hint && <p className="alert-banner__hint">{primaryIssue.hint}</p>}
            {secondaryIssues.map((extra, idx) => (
              <div key={`${extra.source}-${idx}`} className="alert-banner__secondary">
                <strong
                  className={`alert-banner__secondary-title alert-banner__secondary-title--${extra.severity}`}
                >
                  {extra.title}
                </strong>
                <p className="alert-banner__message">{extra.message}</p>
                {extra.hint && <p className="alert-banner__hint">{extra.hint}</p>}
              </div>
            ))}
          </div>
          <div className="alert-banner__actions">
            {hasFeedIssue && (
              <button type="button" className="alert-btn alert-btn--primary" onClick={store.refreshNow}>
                Retry
              </button>
            )}
            <button type="button" className="alert-btn" onClick={() => setSettingsOpen(true)}>
              Settings
            </button>
            {settings.dataMode === 'worker' && hasWorkerIssue && (
              <button
                type="button"
                className="alert-btn"
                onClick={() => store.updateSettings({ dataMode: 'demo' })}
              >
                Use Demo
              </button>
            )}
          </div>
        </div>
      )}

      <main className={`workspace workspace--mobile-${mobileTab}`}>
        <div className="workspace__main">
          {activeQuote ? (
            <>
              <HeroQuote
                quote={activeQuote}
                activeRange={activeRange}
                chart={chart}
                chartStale={isChartStale}
                isFollowing={isFollowing}
                timezoneMode={settings.timezoneMode}
                onToggleFollow={store.toggleFollow}
                onSelectRange={store.setActiveRange}
              />

              <PriceChart
                series={chart}
                expectedSymbol={selectedSymbol}
                dataMode={settings.dataMode}
                referenceQuote={activeQuote}
                assetClass={activeInfo.assetClass}
                activeRange={activeRange}
                showExtendedBands={settings.showExtendedBands}
                timezoneMode={settings.timezoneMode}
                loading={store.chartLoading}
                onRangeChange={store.setActiveRange}
                onToggleExtendedBands={(next) => store.updateSettings({ showExtendedBands: next })}
              />

              <StatsGrid quote={activeQuote} />
            </>
          ) : store.quotesLoading ? (
            <section className="quote-state-card" role="status" aria-busy="true" data-testid="quote-loading">
              <h1 className="quote-state-card__title">Loading {selectedSymbol}…</h1>
              <p className="quote-state-card__desc">Fetching live 24h quote and chart data.</p>
            </section>
          ) : (
            <section className="quote-state-card" data-testid="quote-unavailable">
              <h1 className="quote-state-card__title">No live quote found for {selectedSymbol}</h1>
              <p className="quote-state-card__desc">
                The live market feed did not return a quote for “{selectedSymbol}”. Check that the ticker
                matches a listed symbol (for example, AAPL for Apple Inc or BTC-USD for Bitcoin) or search by
                company name.
              </p>
              <div className="quote-state-card__actions">
                <button type="button" className="primary-btn" onClick={handleRequestAdd}>
                  Search another symbol
                </button>
                <button type="button" className="secondary-btn" onClick={store.refreshNow}>
                  Retry
                </button>
                {state.watchlist[0] && state.watchlist[0].symbol !== selectedSymbol && (
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => handleSelectSymbol(state.watchlist[0]!.symbol)}
                  >
                    Back to {state.watchlist[0].symbol}
                  </button>
                )}
              </div>
            </section>
          )}
        </div>

        <div className="workspace__side">
          <WatchlistPanel
            watchlist={state.watchlist}
            selectedSymbol={selectedSymbol}
            quotes={quotes}
            quotesLoading={store.quotesLoading}
            activeTab={watchlistTab}
            discoverFilter={discoverFilter}
            onTabChange={handleWatchlistTabChange}
            onDiscoverFilterChange={setDiscoverFilter}
            onSelectSymbol={handleSelectSymbol}
            onToggleFollow={store.toggleFollow}
            onReorder={store.reorderWatchlist}
            onRequestAdd={handleRequestAdd}
          />
        </div>
      </main>

      <nav className="mobile-nav" aria-label="Primary navigation">
        <button
          type="button"
          className={`mobile-nav__item ${mobileTab === 'market' ? 'mobile-nav__item--active' : ''}`}
          aria-current={mobileTab === 'market' ? 'page' : undefined}
          onClick={() => handleMobileNav('market')}
        >
          <span className="mobile-nav__icon" aria-hidden="true">
            <MarketChartIcon size={20} />
          </span>
          <span className="mobile-nav__label">Market</span>
        </button>
        <button
          type="button"
          className={`mobile-nav__item ${mobileTab === 'watchlist' ? 'mobile-nav__item--active' : ''}`}
          aria-current={mobileTab === 'watchlist' ? 'page' : undefined}
          onClick={() => handleMobileNav('watchlist')}
        >
          <span className="mobile-nav__icon" aria-hidden="true">
            <StarIcon size={20} />
          </span>
          <span className="mobile-nav__label">Following</span>
        </button>
        <button
          type="button"
          className={`mobile-nav__item ${mobileTab === 'discover' ? 'mobile-nav__item--active' : ''}`}
          aria-current={mobileTab === 'discover' ? 'page' : undefined}
          onClick={() => handleMobileNav('discover')}
        >
          <span className="mobile-nav__icon" aria-hidden="true">
            <CompassIcon size={20} />
          </span>
          <span className="mobile-nav__label">Related</span>
        </button>
        <button type="button" className="mobile-nav__item" onClick={() => setSettingsOpen(true)}>
          <span className="mobile-nav__icon" aria-hidden="true">
            <SettingsIcon size={20} />
          </span>
          <span className="mobile-nav__label">Settings</span>
        </button>
      </nav>

      <SettingsModal
        open={settingsOpen}
        state={state}
        hasRollback={store.hasRollback}
        syncToken={store.syncToken}
        cloudSync={store.cloudSync}
        onClose={handleCloseSettings}
        onUpdateSettings={store.updateSettings}
        onImportBackup={handleImportBackup}
        onRestoreRollback={handleRestoreRollback}
        onResetAll={handleResetAll}
        onSaveSyncToken={handleSaveCloudSyncToken}
        onClearSyncToken={store.clearCloudSyncToken}
        onSyncNow={handleSyncNow}
      />
    </div>
  );
}

export function App() {
  return (
    <HashRouter>
      <Routes>
        <Route path="/" element={<TrackerWorkspace />} />
        <Route path="/asset/:symbol" element={<TrackerWorkspace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </HashRouter>
  );
}
