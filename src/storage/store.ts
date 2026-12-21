import {
  DEFAULT_WATCHLIST_SYMBOLS,
  fallbackTradableInfo,
  isValidSymbol,
  normalizeSymbol,
} from '@/domain/catalog';
import type {
  AppSettings,
  AssetClass,
  DataMode,
  DataSourceKind,
  PersistedState,
  Quote,
  ThemeMode,
  TimezoneMode,
  TradableInfo,
  TradingSession,
  WatchlistItem,
} from '@/domain/types';

export const STORAGE_KEY = 'stock-tracker:v1';
export const ROLLBACK_KEY = 'stock-tracker:rollback:v1';
export const MAX_CACHED_QUOTES = 60;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface BrowserStorageHandle {
  storage: StorageLike;
  persistent: boolean;
}

export function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

/**
 * Safely obtain browser localStorage, falling back to an in-memory session store if access is
 * denied (e.g., SecurityError in restricted iframes or strict privacy modes).
 */
export function createSafeBrowserStorage(win: { localStorage?: Storage } = window): BrowserStorageHandle {
  try {
    const ls = win.localStorage;
    if (!ls) return { storage: createMemoryStorage(), persistent: false };
    const probeKey = 'stock-tracker:__probe__';
    ls.setItem(probeKey, '1');
    ls.removeItem(probeKey);
    return { storage: ls, persistent: true };
  } catch {
    return { storage: createMemoryStorage(), persistent: false };
  }
}

const VALID_DATA_MODES: readonly DataMode[] = ['worker', 'browser-direct', 'demo'];
const VALID_THEMES: readonly ThemeMode[] = ['light', 'dark', 'system'];
const VALID_TZ_MODES: readonly TimezoneMode[] = ['et', 'local'];
const VALID_ASSET_CLASSES: readonly AssetClass[] = ['equity', 'etf', 'crypto', 'index', 'fx', 'commodity'];
const VALID_SESSIONS: readonly TradingSession[] = [
  'overnight',
  'pre',
  'regular',
  'post',
  'continuous',
  'closed',
];
const VALID_CACHED_SOURCES: readonly DataSourceKind[] = ['worker', 'kraken'];
const MAX_DATE_MS = 8.64e15;

function isValidTimestampMs(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= MAX_DATE_MS;
}

function isPositiveFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function nonEmptyString(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

export function defaultSettings(buildWorkerUrl = ''): AppSettings {
  const cleaned = sanitizeWorkerUrl(buildWorkerUrl);
  return {
    dataMode: cleaned ? 'worker' : 'demo',
    workerUrl: cleaned,
    refreshSeconds: 30,
    theme: 'light',
    showExtendedBands: true,
    timezoneMode: 'et',
  };
}

export function defaultWatchlist(nowMs = 1_766_180_000_000): WatchlistItem[] {
  return DEFAULT_WATCHLIST_SYMBOLS.map((sym, index) => {
    const info = fallbackTradableInfo(sym);
    return {
      symbol: info.symbol,
      name: info.name,
      exchange: info.exchange,
      assetClass: info.assetClass,
      currency: info.currency,
      supports24h: info.supports24h,
      addedAt: nowMs + index,
    };
  });
}

export function createDefaultState(buildWorkerUrl = ''): PersistedState {
  const watchlist = defaultWatchlist();
  return {
    version: 1,
    watchlist,
    settings: defaultSettings(buildWorkerUrl),
    selectedSymbol: watchlist[0]?.symbol ?? 'META',
    cachedQuotes: {},
  };
}

export function sanitizeWorkerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function normalizeSettings(input: unknown, buildWorkerUrl = ''): AppSettings {
  const defaults = defaultSettings(buildWorkerUrl);
  if (!input || typeof input !== 'object') return defaults;
  const obj = input as Record<string, unknown>;

  const savedWorkerUrl = typeof obj.workerUrl === 'string' ? sanitizeWorkerUrl(obj.workerUrl) : '';
  const workerUrl = savedWorkerUrl || defaults.workerUrl;
  const rawMode = obj.dataMode;
  let dataMode: DataMode =
    typeof rawMode === 'string' && (VALID_DATA_MODES as readonly string[]).includes(rawMode)
      ? (rawMode as DataMode)
      : defaults.dataMode;
  if (dataMode === 'worker' && !workerUrl) {
    dataMode = 'demo';
  }

  const refreshRaw = typeof obj.refreshSeconds === 'number' ? obj.refreshSeconds : defaults.refreshSeconds;
  const refreshSeconds = Number.isFinite(refreshRaw)
    ? Math.max(0, Math.min(3600, Math.round(refreshRaw)))
    : defaults.refreshSeconds;

  const theme: ThemeMode =
    typeof obj.theme === 'string' && (VALID_THEMES as readonly string[]).includes(obj.theme)
      ? (obj.theme as ThemeMode)
      : defaults.theme;

  const timezoneMode: TimezoneMode =
    typeof obj.timezoneMode === 'string' && (VALID_TZ_MODES as readonly string[]).includes(obj.timezoneMode)
      ? (obj.timezoneMode as TimezoneMode)
      : defaults.timezoneMode;

  const showExtendedBands =
    typeof obj.showExtendedBands === 'boolean' ? obj.showExtendedBands : defaults.showExtendedBands;

  return {
    dataMode,
    workerUrl,
    refreshSeconds,
    theme,
    showExtendedBands,
    timezoneMode,
  };
}

export function normalizeWatchlist(input: unknown): WatchlistItem[] {
  if (!Array.isArray(input)) return defaultWatchlist();
  const seen = new Set<string>();
  const out: WatchlistItem[] = [];

  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.symbol !== 'string') continue;
    const symbol = normalizeSymbol(obj.symbol);
    if (!symbol || !isValidSymbol(symbol) || seen.has(symbol)) continue;
    seen.add(symbol);

    const fallback = fallbackTradableInfo(symbol);
    const assetClass: AssetClass =
      typeof obj.assetClass === 'string' &&
      (VALID_ASSET_CLASSES as readonly string[]).includes(obj.assetClass)
        ? (obj.assetClass as AssetClass)
        : fallback.assetClass;

    out.push({
      symbol,
      name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : fallback.name,
      exchange:
        typeof obj.exchange === 'string' && obj.exchange.trim() ? obj.exchange.trim() : fallback.exchange,
      assetClass,
      currency:
        typeof obj.currency === 'string' && obj.currency.trim() ? obj.currency.trim() : fallback.currency,
      supports24h: typeof obj.supports24h === 'boolean' ? obj.supports24h : fallback.supports24h,
      addedAt: typeof obj.addedAt === 'number' && Number.isFinite(obj.addedAt) ? obj.addedAt : Date.now(),
    });
  }

  return out;
}

export function pruneCachedQuotes(
  cachedQuotes: Record<string, Quote>,
  prioritySymbols: readonly string[] = [],
  maxEntries = MAX_CACHED_QUOTES,
): Record<string, Quote> {
  const entries = Object.entries(cachedQuotes).filter(
    ([key, quote]) => isValidSymbol(key) && quote && quote.source !== 'demo',
  );
  if (entries.length <= maxEntries) {
    return Object.fromEntries(entries.map(([key, quote]) => [normalizeSymbol(key), quote]));
  }
  const prioritySet = new Set(prioritySymbols.map(normalizeSymbol));
  entries.sort(([keyA, quoteA], [keyB, quoteB]) => {
    const prioDiff =
      Number(prioritySet.has(normalizeSymbol(keyB))) - Number(prioritySet.has(normalizeSymbol(keyA)));
    if (prioDiff !== 0) return prioDiff;
    return (quoteB.fetchedAt ?? 0) - (quoteA.fetchedAt ?? 0);
  });
  return Object.fromEntries(
    entries.slice(0, maxEntries).map(([key, quote]) => [normalizeSymbol(key), quote]),
  );
}

function sanitizeCachedQuote(expectedSymbol: string, value: unknown): Quote | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const q = value as Record<string, unknown>;

  if (typeof q.symbol !== 'string') return null;
  const symbol = normalizeSymbol(q.symbol);
  if (!symbol || symbol !== expectedSymbol || !isValidSymbol(symbol)) return null;

  if (
    typeof q.source !== 'string' ||
    !(VALID_CACHED_SOURCES as readonly string[]).includes(q.source) ||
    typeof q.assetClass !== 'string' ||
    !(VALID_ASSET_CLASSES as readonly string[]).includes(q.assetClass) ||
    typeof q.activeSession !== 'string' ||
    !(VALID_SESSIONS as readonly string[]).includes(q.activeSession)
  ) {
    return null;
  }

  const name = nonEmptyString(q.name);
  const exchange = nonEmptyString(q.exchange);
  const currency = nonEmptyString(q.currency);
  const venueLabel = nonEmptyString(q.venueLabel);
  if (!name || !exchange || !currency || !venueLabel) return null;

  if (
    !isPositiveFinite(q.livePrice) ||
    !isPositiveFinite(q.regularPrice) ||
    !isPositiveFinite(q.previousClose) ||
    !isFiniteNum(q.liveChange) ||
    !isFiniteNum(q.liveChangePercent) ||
    !isFiniteNum(q.regularChange) ||
    !isFiniteNum(q.regularChangePercent) ||
    !isValidTimestampMs(q.liveTimestamp) ||
    !isValidTimestampMs(q.regularTime) ||
    !isValidTimestampMs(q.fetchedAt)
  ) {
    return null;
  }

  const fallback = fallbackTradableInfo(symbol);
  const optPos = (v: unknown): number | undefined => (isPositiveFinite(v) ? v : undefined);
  const optNum = (v: unknown): number | undefined => (isFiniteNum(v) ? v : undefined);
  const optTs = (v: unknown): number | undefined => (isValidTimestampMs(v) ? v : undefined);

  return {
    symbol,
    name,
    exchange,
    currency,
    assetClass: q.assetClass as AssetClass,
    supports24h: typeof q.supports24h === 'boolean' ? q.supports24h : fallback.supports24h,

    livePrice: q.livePrice,
    liveChange: q.liveChange,
    liveChangePercent: q.liveChangePercent,
    liveTimestamp: q.liveTimestamp,
    activeSession: q.activeSession as TradingSession,
    venueLabel,

    regularPrice: q.regularPrice,
    regularChange: q.regularChange,
    regularChangePercent: q.regularChangePercent,
    regularTime: q.regularTime,
    previousClose: q.previousClose,

    preMarketPrice: optPos(q.preMarketPrice),
    preMarketChange: optNum(q.preMarketChange),
    preMarketChangePercent: optNum(q.preMarketChangePercent),
    preMarketTime: optTs(q.preMarketTime),

    postMarketPrice: optPos(q.postMarketPrice),
    postMarketChange: optNum(q.postMarketChange),
    postMarketChangePercent: optNum(q.postMarketChangePercent),
    postMarketTime: optTs(q.postMarketTime),

    overnightPrice: optPos(q.overnightPrice),
    overnightChange: optNum(q.overnightChange),
    overnightChangePercent: optNum(q.overnightChangePercent),
    overnightTime: optTs(q.overnightTime),

    open: optPos(q.open),
    dayHigh: optPos(q.dayHigh),
    dayLow: optPos(q.dayLow),
    volume: optPos(q.volume),
    avgVolume: optPos(q.avgVolume),
    marketCap: optPos(q.marketCap),
    peRatio: optPos(q.peRatio),
    fiftyTwoWeekHigh: optPos(q.fiftyTwoWeekHigh),
    fiftyTwoWeekLow: optPos(q.fiftyTwoWeekLow),
    dividendYield: optPos(q.dividendYield),
    quarterlyDividend: optPos(q.quarterlyDividend),

    source: q.source as DataSourceKind,
    fetchedAt: q.fetchedAt,
    cached: true,
  };
}

function normalizeCachedQuotes(input: unknown): Record<string, Quote> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out: Record<string, Quote> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const normalizedKey = normalizeSymbol(key);
    if (!isValidSymbol(normalizedKey)) continue;
    const sanitized = sanitizeCachedQuote(normalizedKey, value);
    if (sanitized) {
      out[normalizedKey] = sanitized;
    }
  }
  return pruneCachedQuotes(out);
}

export function loadState(storage: StorageLike, buildWorkerUrl = ''): PersistedState {
  let raw: string | null = null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return createDefaultState(buildWorkerUrl);
  }
  if (!raw) return createDefaultState(buildWorkerUrl);
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return createDefaultState(buildWorkerUrl);
    const watchlist = normalizeWatchlist(parsed.watchlist);
    const settings = normalizeSettings(parsed.settings, buildWorkerUrl);
    const selectedSymbol =
      typeof parsed.selectedSymbol === 'string' && isValidSymbol(parsed.selectedSymbol)
        ? normalizeSymbol(parsed.selectedSymbol)
        : (watchlist[0]?.symbol ?? 'META');
    const cachedQuotes = normalizeCachedQuotes(parsed.cachedQuotes);
    return {
      version: 1,
      watchlist,
      settings,
      selectedSymbol,
      cachedQuotes,
    };
  } catch {
    return createDefaultState(buildWorkerUrl);
  }
}

export function saveState(storage: StorageLike, state: PersistedState): boolean {
  try {
    const serialized = JSON.stringify(state);
    storage.setItem(STORAGE_KEY, serialized);
    return storage.getItem(STORAGE_KEY) === serialized;
  } catch {
    return false;
  }
}

export type PersistStateResult = { ok: true; state: PersistedState; strippedCache: boolean } | { ok: false };

/**
 * Persist state durably, retrying once without volatile `cachedQuotes` if browser storage quota
 * is exceeded. Verifies the write before reporting success.
 */
export function persistStateWithCacheRetry(storage: StorageLike, state: PersistedState): PersistStateResult {
  if (saveState(storage, state)) {
    return { ok: true, state, strippedCache: false };
  }
  if (Object.keys(state.cachedQuotes).length > 0) {
    const cacheFree: PersistedState = { ...state, cachedQuotes: {} };
    if (saveState(storage, cacheFree)) {
      return { ok: true, state: cacheFree, strippedCache: true };
    }
  }
  return { ok: false };
}

/**
 * Save a pre-change rollback snapshot and verify it persisted. Returns `false` if storage threw
 * (e.g., QuotaExceededError) so callers can abort destructive operations rather than claiming a
 * recovery snapshot exists.
 */
export function saveRollbackSnapshot(storage: StorageLike, state: PersistedState): boolean {
  try {
    const snapshot = {
      savedAt: Date.now(),
      state: { ...state, cachedQuotes: {} },
    };
    const serialized = JSON.stringify(snapshot);
    storage.setItem(ROLLBACK_KEY, serialized);
    return storage.getItem(ROLLBACK_KEY) === serialized;
  } catch {
    return false;
  }
}

export function loadRollbackSnapshot(
  storage: StorageLike,
  buildWorkerUrl = '',
): { savedAt: number; state: PersistedState } | null {
  let raw: string | null = null;
  try {
    raw = storage.getItem(ROLLBACK_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { savedAt?: unknown; state?: unknown };
    if (typeof parsed.savedAt !== 'number' || !parsed.state || typeof parsed.state !== 'object') return null;
    const obj = parsed.state as Record<string, unknown>;
    const watchlist = normalizeWatchlist(obj.watchlist);
    return {
      savedAt: parsed.savedAt,
      state: {
        version: 1,
        watchlist,
        settings: normalizeSettings(obj.settings, buildWorkerUrl),
        selectedSymbol:
          typeof obj.selectedSymbol === 'string' && isValidSymbol(obj.selectedSymbol)
            ? normalizeSymbol(obj.selectedSymbol)
            : (watchlist[0]?.symbol ?? 'META'),
        cachedQuotes: {},
      },
    };
  } catch {
    return null;
  }
}

export function addToWatchlist(
  watchlist: readonly WatchlistItem[],
  info: TradableInfo,
  nowMs = Date.now(),
): WatchlistItem[] {
  const symbol = normalizeSymbol(info.symbol);
  if (!symbol || !isValidSymbol(symbol) || watchlist.some((item) => item.symbol === symbol)) {
    return [...watchlist];
  }
  return [
    ...watchlist,
    {
      symbol,
      name: info.name,
      exchange: info.exchange,
      assetClass: info.assetClass,
      currency: info.currency,
      supports24h: info.supports24h,
      addedAt: nowMs,
    },
  ];
}

export function removeFromWatchlist(watchlist: readonly WatchlistItem[], symbol: string): WatchlistItem[] {
  const target = normalizeSymbol(symbol);
  return watchlist.filter((item) => item.symbol !== target);
}

export function reorderWatchlist(
  watchlist: readonly WatchlistItem[],
  fromIndex: number,
  toIndex: number,
): WatchlistItem[] {
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= watchlist.length ||
    toIndex >= watchlist.length ||
    fromIndex === toIndex
  ) {
    return [...watchlist];
  }
  const next = [...watchlist];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return [...watchlist];
  next.splice(toIndex, 0, moved);
  return next;
}

export function moveWatchlistItem(
  watchlist: readonly WatchlistItem[],
  symbol: string,
  direction: 'up' | 'down',
): WatchlistItem[] {
  const target = normalizeSymbol(symbol);
  const idx = watchlist.findIndex((item) => item.symbol === target);
  if (idx === -1) return [...watchlist];
  const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
  return reorderWatchlist(watchlist, idx, swapIdx);
}
