import { fallbackTradableInfo, normalizeSymbol, searchCatalog } from '@/domain/catalog';
import type { AppSettings, ChartRange, ChartSeries, Quote, TradableInfo } from '@/domain/types';
import { getDemoChart, getDemoQuotes } from './providers/demo';
import { fetchKrakenChart, fetchKrakenQuotes, isKrakenSupported } from './providers/kraken';
import { fetchWorkerChart, fetchWorkerQuotes, searchWorkerTradables } from './providers/worker';

export interface QuotesFetchResult {
  quotes: Record<string, Quote>;
  warning?: string;
}

export interface ChartFetchResult {
  series: ChartSeries;
  warning?: string;
}

/**
 * Fetch quotes according to the user's configured DataMode, falling back safely to deterministic
 * demo data with an explicit warning if a live upstream request fails.
 */
export async function loadQuotes(
  symbols: readonly string[],
  settings: AppSettings,
  fetchFn: typeof fetch = fetch,
): Promise<QuotesFetchResult> {
  const unique = [...new Set(symbols.map(normalizeSymbol).filter(Boolean))];
  if (unique.length === 0) return { quotes: {} };

  if (settings.dataMode === 'worker' && settings.workerUrl) {
    try {
      const live = await fetchWorkerQuotes(settings.workerUrl, unique, fetchFn);
      // Fill any unreturned symbol from demo so cards never crash
      const missing = unique.filter((s) => !(s in live));
      if (missing.length > 0) {
        return {
          quotes: { ...getDemoQuotes(missing), ...live },
          warning: `Worker did not return quotes for ${missing.join(', ')}; showing sample fallback.`,
        };
      }
      return { quotes: live };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        quotes: getDemoQuotes(unique),
        warning: `Worker unreachable (${msg}). Showing offline sample data.`,
      };
    }
  }

  if (settings.dataMode === 'browser-direct') {
    const krakenSymbols = unique.filter(isKrakenSupported);
    const otherSymbols = unique.filter((s) => !isKrakenSupported(s));
    const quotes: Record<string, Quote> = getDemoQuotes(otherSymbols);
    let warning: string | undefined;

    if (krakenSymbols.length > 0) {
      try {
        const liveCrypto = await fetchKrakenQuotes(krakenSymbols, fetchFn);
        Object.assign(quotes, liveCrypto);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        Object.assign(quotes, getDemoQuotes(krakenSymbols));
        warning = `Kraken live crypto unavailable (${msg}). Showing sample data.`;
      }
    }
    return { quotes, warning };
  }

  return { quotes: getDemoQuotes(unique) };
}

export async function loadChart(
  symbol: string,
  range: ChartRange,
  settings: AppSettings,
  fetchFn: typeof fetch = fetch,
): Promise<ChartFetchResult> {
  const normalized = normalizeSymbol(symbol);

  if (settings.dataMode === 'worker' && settings.workerUrl) {
    try {
      const series = await fetchWorkerChart(settings.workerUrl, normalized, range, fetchFn);
      return { series };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        series: getDemoChart(normalized, range),
        warning: `Worker chart unavailable (${msg}). Showing sample series.`,
      };
    }
  }

  if (settings.dataMode === 'browser-direct' && isKrakenSupported(normalized)) {
    try {
      const series = await fetchKrakenChart(normalized, range, fetchFn);
      return { series };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        series: getDemoChart(normalized, range),
        warning: `Kraken chart unavailable (${msg}). Showing sample series.`,
      };
    }
  }

  return { series: getDemoChart(normalized, range) };
}

const VALID_CUSTOM_TICKER = /^[A-Z0-9^][A-Z0-9.\-=^]{0,14}$/;

export async function searchAssets(
  query: string,
  settings: AppSettings,
  fetchFn: typeof fetch = fetch,
): Promise<TradableInfo[]> {
  const local = searchCatalog(query, 10);
  const trimmed = normalizeSymbol(query);

  let merged = [...local];
  if (settings.dataMode === 'worker' && settings.workerUrl && trimmed.length >= 1) {
    try {
      const remote = await searchWorkerTradables(settings.workerUrl, trimmed, fetchFn);
      const seen = new Set(merged.map((m) => m.symbol));
      for (const item of remote) {
        if (!seen.has(item.symbol)) {
          seen.add(item.symbol);
          merged.push(item);
        }
      }
    } catch {
      // Fall back quietly to local catalog results
    }
  }

  // Always let the user add any valid ticker symbol directly even if it's outside the built-in catalog.
  if (trimmed && VALID_CUSTOM_TICKER.test(trimmed) && !merged.some((m) => m.symbol === trimmed)) {
    merged = [...merged, fallbackTradableInfo(trimmed)];
  }

  return merged.slice(0, 12);
}
