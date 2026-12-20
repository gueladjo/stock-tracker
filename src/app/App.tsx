import { useEffect, useMemo, useRef, useState } from 'react';
import { HashRouter, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { VALID_CUSTOM_TICKER } from '@/data/marketService';
import { fallbackTradableInfo, normalizeSymbol } from '@/domain/catalog';
import type { BackupPayload, ThemeMode, TradableInfo } from '@/domain/types';
import { HeroQuote } from '@/ui/components/HeroQuote';
import { PriceChart } from '@/ui/components/PriceChart';
import { SearchBar } from '@/ui/components/SearchBar';
import { SettingsModal } from '@/ui/components/SettingsModal';
import { StatsGrid } from '@/ui/components/StatsGrid';
import { WatchlistPanel } from '@/ui/components/WatchlistPanel';
import { useTrackerStore, type MutateActionResult } from './useTrackerStore';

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
  if (!normalized || !VALID_CUSTOM_TICKER.test(normalized)) {
    return { symbol: undefined, invalid: true };
  }
  return { symbol: normalized, invalid: false };
}

function TrackerWorkspace() {
  const params = useParams<{ symbol?: string }>();
  const navigate = useNavigate();
  const parsedRoute = parseRouteSymbol(params.symbol);

  const store = useTrackerStore(parsedRoute.symbol);
  const { state, selectedSymbol, quotes, chart, activeRange } = store;
  const { settings } = state;

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('market');
  const [watchlistTab, setWatchlistTab] = useState<WatchlistTab>('following');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Recover invalid / malformed asset URLs (e.g., `/#/asset/%25`) cleanly back to a valid route.
  useEffect(() => {
    if (parsedRoute.invalid) {
      navigate(`/asset/${encodeURIComponent(selectedSymbol)}`, { replace: true });
    }
  }, [parsedRoute.invalid, selectedSymbol, navigate]);

  const activeQuote = quotes[selectedSymbol];
  const followedSet = useMemo(() => new Set(state.watchlist.map((w) => w.symbol)), [state.watchlist]);
  const isFollowing = followedSet.has(selectedSymbol);

  const handleSelectSymbol = (symbol: string) => {
    const normalized = normalizeSymbol(symbol);
    if (!normalized) return;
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

  const toggleLightDark = () => {
    const current = resolveTheme(settings.theme);
    store.updateSettings({ theme: current === 'dark' ? 'light' : 'dark' });
  };

  const dataBadge =
    settings.dataMode === 'worker'
      ? store.issue?.source === 'worker'
        ? store.issue.severity === 'error'
          ? { label: 'Worker Error', cls: 'status-chip--error' }
          : { label: 'Worker Degraded', cls: 'status-chip--warn' }
        : { label: 'Live · Worker', cls: 'status-chip--live' }
      : settings.dataMode === 'browser-direct'
        ? store.issue?.source === 'kraken'
          ? store.issue.severity === 'error'
            ? { label: 'Crypto Feed Error', cls: 'status-chip--error' }
            : { label: 'Crypto Partial', cls: 'status-chip--warn' }
          : { label: 'Live Crypto · Demo Stocks', cls: 'status-chip--hybrid' }
        : { label: 'Demo Data', cls: 'status-chip--demo' };

  const activeInfo = activeQuote ?? fallbackTradableInfo(selectedSymbol);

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
              ↻
            </button>

            <button
              type="button"
              className="icon-btn"
              aria-label="Toggle light or dark theme"
              title="Toggle theme"
              onClick={toggleLightDark}
            >
              {resolveTheme(settings.theme) === 'dark' ? '☀' : '☾'}
            </button>

            <button
              type="button"
              className="icon-btn"
              aria-label="Open settings"
              title="Settings & backup"
              onClick={() => setSettingsOpen(true)}
            >
              ⚙
            </button>
          </div>
        </div>
      </header>

      {store.issue && (
        <div
          className={`alert-banner alert-banner--${store.issue.severity}`}
          role={store.issue.severity === 'error' ? 'alert' : 'status'}
          data-testid="data-issue-banner"
        >
          <div className="alert-banner__icon" aria-hidden="true">
            {store.issue.severity === 'error' ? '!' : 'i'}
          </div>
          <div className="alert-banner__content">
            <strong className="alert-banner__title">{store.issue.title}</strong>
            <p className="alert-banner__message">{store.issue.message}</p>
            {store.issue.hint && <p className="alert-banner__hint">{store.issue.hint}</p>}
          </div>
          <div className="alert-banner__actions">
            {store.issue.source !== 'storage' && (
              <button type="button" className="alert-btn alert-btn--primary" onClick={store.refreshNow}>
                Retry
              </button>
            )}
            <button type="button" className="alert-btn" onClick={() => setSettingsOpen(true)}>
              Settings
            </button>
            {settings.dataMode === 'worker' && store.issue.source === 'worker' && (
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
          {activeQuote && (
            <>
              <HeroQuote
                quote={activeQuote}
                isFollowing={isFollowing}
                timezoneMode={settings.timezoneMode}
                onToggleFollow={store.toggleFollow}
              />

              <PriceChart
                series={chart}
                expectedSymbol={selectedSymbol}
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
          )}
        </div>

        <div className="workspace__side">
          <WatchlistPanel
            watchlist={state.watchlist}
            selectedSymbol={selectedSymbol}
            quotes={quotes}
            activeTab={watchlistTab}
            onTabChange={handleWatchlistTabChange}
            onSelectSymbol={handleSelectSymbol}
            onToggleFollow={store.toggleFollow}
            onReorder={store.reorderAsset}
            onRequestAdd={handleRequestAdd}
          />
        </div>
      </main>

      <nav className="mobile-nav" aria-label="Primary navigation">
        <button
          type="button"
          className={`mobile-nav__item ${mobileTab === 'market' ? 'mobile-nav__item--active' : ''}`}
          onClick={() => handleMobileNav('market')}
        >
          <span className="mobile-nav__icon" aria-hidden="true">
            ◔
          </span>
          <span>Market</span>
        </button>
        <button
          type="button"
          className={`mobile-nav__item ${mobileTab === 'watchlist' ? 'mobile-nav__item--active' : ''}`}
          onClick={() => handleMobileNav('watchlist')}
        >
          <span className="mobile-nav__icon" aria-hidden="true">
            ★
          </span>
          <span>Following</span>
        </button>
        <button
          type="button"
          className={`mobile-nav__item ${mobileTab === 'discover' ? 'mobile-nav__item--active' : ''}`}
          onClick={() => handleMobileNav('discover')}
        >
          <span className="mobile-nav__icon" aria-hidden="true">
            ◎
          </span>
          <span>Related</span>
        </button>
        <button type="button" className="mobile-nav__item" onClick={() => setSettingsOpen(true)}>
          <span className="mobile-nav__icon" aria-hidden="true">
            ⚙
          </span>
          <span>Settings</span>
        </button>
      </nav>

      <SettingsModal
        open={settingsOpen}
        state={state}
        hasRollback={store.hasRollback}
        onClose={() => setSettingsOpen(false)}
        onUpdateSettings={store.updateSettings}
        onImportBackup={handleImportBackup}
        onRestoreRollback={handleRestoreRollback}
        onResetAll={handleResetAll}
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
