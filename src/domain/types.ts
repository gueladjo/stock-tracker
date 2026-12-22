export type AssetClass = 'equity' | 'etf' | 'crypto' | 'index' | 'fx' | 'commodity';

export type TradingSession = 'overnight' | 'pre' | 'regular' | 'post' | 'continuous' | 'closed';

export type ChartRange = '1D' | '5D' | '1M' | '6M' | 'YTD' | '1Y' | '5Y' | 'MAX';

export const CHART_RANGES: readonly ChartRange[] = ['1D', '5D', '1M', '6M', 'YTD', '1Y', '5Y', 'MAX'];

export type DataSourceKind = 'worker' | 'kraken' | 'demo';

export type DataMode = 'worker' | 'browser-direct' | 'demo';

export type ThemeMode = 'light' | 'dark' | 'system';

export type TimezoneMode = 'et' | 'local';

export interface TradableInfo {
  symbol: string;
  name: string;
  exchange: string;
  assetClass: AssetClass;
  currency: string;
  supports24h: boolean;
  /** Optional alternate ticker/benchmark names matched by local catalog search. */
  aliases?: readonly string[];
  /** Optional curated related symbols for the Related tab. */
  related?: readonly string[];
}

export interface Quote {
  symbol: string;
  name: string;
  exchange: string;
  currency: string;
  assetClass: AssetClass;
  supports24h: boolean;

  /** Primary 24h / latest headline price prioritized outside regular hours. */
  livePrice: number;
  liveChange: number;
  liveChangePercent: number;
  liveTimestamp: number;
  activeSession: TradingSession;
  venueLabel: string;

  /** Classic regular-session price preserved as the secondary reference line. */
  regularPrice: number;
  regularChange: number;
  regularChangePercent: number;
  regularTime: number;
  previousClose: number;

  /** Extended-hours & overnight breakdown when present. */
  preMarketPrice?: number;
  preMarketChange?: number;
  preMarketChangePercent?: number;
  preMarketTime?: number;

  postMarketPrice?: number;
  postMarketChange?: number;
  postMarketChangePercent?: number;
  postMarketTime?: number;

  overnightPrice?: number;
  overnightChange?: number;
  overnightChangePercent?: number;
  overnightTime?: number;

  /** Key quote statistics for the stats grid. */
  open?: number;
  dayHigh?: number;
  dayLow?: number;
  volume?: number;
  avgVolume?: number;
  marketCap?: number;
  peRatio?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  dividendYield?: number;
  quarterlyDividend?: number;

  source: DataSourceKind;
  fetchedAt: number;
  cached?: boolean;
}

export interface ChartPoint {
  timestamp: number;
  price: number;
  volume?: number;
  session: TradingSession;
}

export interface SessionBand {
  session: TradingSession;
  startTime: number;
  endTime: number;
}

export interface ChartSeries {
  symbol: string;
  range: ChartRange;
  currency: string;
  previousClose: number;
  /** Optional verified regular-session close timestamp (ms) used to keep the 16:00 ET closing print in Regular Only. */
  regularCloseTime?: number;
  points: ChartPoint[];
  sessionBands: SessionBand[];
  source: DataSourceKind;
  fetchedAt: number;
}

export interface WatchlistItem {
  symbol: string;
  name: string;
  exchange: string;
  assetClass: AssetClass;
  currency: string;
  supports24h: boolean;
  addedAt: number;
}

export interface AppSettings {
  dataMode: DataMode;
  workerUrl: string;
  refreshSeconds: number;
  theme: ThemeMode;
  showExtendedBands: boolean;
  timezoneMode: TimezoneMode;
}

export interface PersistedState {
  version: 1;
  watchlist: WatchlistItem[];
  settings: AppSettings;
  selectedSymbol: string;
  cachedQuotes: Record<string, Quote>;
}

export interface BackupPayload {
  app: 'stock-tracker';
  version: 1;
  exportedAt: string;
  watchlist: WatchlistItem[];
  settings: AppSettings;
  selectedSymbol: string;
}
