import { useEffect, useMemo, useRef, useState } from 'react';
import { HashRouter, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { fallbackTradableInfo, normalizeSymbol } from '@/domain/catalog';
import type { ThemeMode, TradableInfo } from '@/domain/types';
import { HeroQuote } from '@/ui/components/HeroQuote';
import { PriceChart } from '@/ui/components/PriceChart';
import { SearchBar } from '@/ui/components/SearchBar';
import { SettingsModal } from '@/ui/components/SettingsModal';
import { StatsGrid } from '@/ui/components/StatsGrid';
import { WatchlistPanel } from '@/ui/components/WatchlistPanel';
import { useTrackerStore } from './useTrackerStore';

type MobileTab = 'market' | 'watchlist' | 'discover';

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

function TrackerWorkspace() {
  const params = useParams<{ symbol?: string }>();
  const navigate = useNavigate();
  const routeSymbol = params.symbol ? normalizeSymbol(decodeURIComponent(params.symbol)) : undefined;

  const store = useTrackerStore(routeSymbol);
  const { state, selectedSymbol, quotes, chart, activeRange } = store;
  const { settings } = state;

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('market');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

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

  const toggleLightDark = () => {
    const current = resolveTheme(settings.theme);
    store.updateSettings({ theme: current === 'dark' ? 'light' : 'dark' });
  };

  const dataBadge =
    settings.dataMode === 'worker'
      ? { label: 'Live · Worker', cls: 'status-chip--live' }
      : settings.dataMode === 'browser-direct'
        ? { label: 'Live Crypto · Demo Stocks', cls: 'status-chip--hybrid' }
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

      {store.warning && (
        <div className="warning-banner" role="status">
          <span>{store.warning}</span>
          <button type="button" className="text-btn" onClick={() => setSettingsOpen(true)}>
            Settings
          </button>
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
            key={mobileTab === 'discover' ? 'related' : 'following'}
            watchlist={state.watchlist}
            selectedSymbol={selectedSymbol}
            quotes={quotes}
            defaultTab={mobileTab === 'discover' ? 'related' : 'following'}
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
          onClick={() => setMobileTab('market')}
        >
          <span className="mobile-nav__icon" aria-hidden="true">
            ◔
          </span>
          <span>Market</span>
        </button>
        <button
          type="button"
          className={`mobile-nav__item ${mobileTab === 'watchlist' ? 'mobile-nav__item--active' : ''}`}
          onClick={() => setMobileTab('watchlist')}
        >
          <span className="mobile-nav__icon" aria-hidden="true">
            ★
          </span>
          <span>Following</span>
        </button>
        <button
          type="button"
          className={`mobile-nav__item ${mobileTab === 'discover' ? 'mobile-nav__item--active' : ''}`}
          onClick={() => setMobileTab('discover')}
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
        onImportBackup={store.applyBackup}
        onRestoreRollback={store.restoreRollback}
        onResetAll={store.resetAll}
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
