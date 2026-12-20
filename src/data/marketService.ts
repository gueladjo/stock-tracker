import { fallbackTradableInfo, normalizeSymbol, searchCatalog } from '@/domain/catalog';
import type { AppSettings, ChartRange, ChartSeries, Quote, TradableInfo } from '@/domain/types';
import { getDemoChart, getDemoQuotes } from './providers/demo';
import { fetchKrakenChart, fetchKrakenQuotes, isKrakenSupported } from './providers/kraken';
import {
  fetchWorkerChart,
  fetchWorkerQuotes,
  searchWorkerTradables,
  WorkerRequestError,
  type WorkerErrorCode,
} from './providers/worker';

export interface DataIssue {
  severity: 'error' | 'warning';
  source: 'worker' | 'kraken';
  code?: WorkerErrorCode;
  title: string;
  message: string;
  hint?: string;
}

export interface QuotesFetchResult {
  quotes: Record<string, Quote>;
  issue?: DataIssue;
}

export interface ChartFetchResult {
  series: ChartSeries;
  issue?: DataIssue;
}

function toWorkerIssue(err: unknown, context: 'quotes' | 'chart'): DataIssue {
  if (err instanceof WorkerRequestError) {
    return {
      severity: 'error',
      source: 'worker',
      code: err.code,
      title: err.title,
      message: `${err.message} Showing offline sample fallback.`,
      hint: err.hint,
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return {
    severity: 'error',
    source: 'worker',
    title: `Cloudflare Worker ${context} error`,
    message: `${msg}. Showing offline sample fallback.`,
    hint: 'Open Settings to test or update your Cloudflare Worker URL, or switch to Demo mode.',
  };
}

/**
 * Fetch quotes according to the user's configured DataMode, falling back safely to deterministic
 * demo data with a structured visual `issue` if a live upstream request fails.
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
      const missing = unique.filter((s) => !(s in live));
      if (missing.length === unique.length) {
        return {
          quotes: getDemoQuotes(unique),
          issue: {
            severity: 'error',
            source: 'worker',
            code: 'UPSTREAM_ERROR',
            title: 'Cloudflare Worker returned no live quotes',
            message:
              'The Worker responded, but none of your symbols returned live data. Showing sample fallback.',
            hint: 'Try again shortly or click Test in Settings to inspect the upstream Yahoo feed.',
          },
        };
      }
      if (missing.length > 0) {
        return {
          quotes: { ...getDemoQuotes(missing), ...live },
          issue: {
            severity: 'warning',
            source: 'worker',
            title: 'Partial live quotes from Cloudflare Worker',
            message: `Missing live quotes for ${missing.join(', ')} (showing sample fallback for those symbols).`,
            hint: 'Check that those ticker symbols match Yahoo Finance tickers (e.g., BRK-B, BTC-USD, GC=F).',
          },
        };
      }
      return { quotes: live };
    } catch (err) {
      return {
        quotes: getDemoQuotes(unique),
        issue: toWorkerIssue(err, 'quotes'),
      };
    }
  }

  if (settings.dataMode === 'browser-direct') {
    const krakenSymbols = unique.filter(isKrakenSupported);
    const otherSymbols = unique.filter((s) => !isKrakenSupported(s));
    const quotes: Record<string, Quote> = getDemoQuotes(otherSymbols);
    let issue: DataIssue | undefined;

    if (krakenSymbols.length > 0) {
      try {
        const liveCrypto = await fetchKrakenQuotes(krakenSymbols, fetchFn);
        Object.assign(quotes, liveCrypto);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        Object.assign(quotes, getDemoQuotes(krakenSymbols));
        issue = {
          severity: 'error',
          source: 'kraken',
          title: 'Kraken live crypto feed unavailable',
          message: `${msg}. Showing sample fallback.`,
          hint: 'Check your network connection or try refreshing in a moment.',
        };
      }
    }
    return { quotes, issue };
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
      return {
        series: getDemoChart(normalized, range),
        issue: toWorkerIssue(err, 'chart'),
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
        issue: {
          severity: 'error',
          source: 'kraken',
          title: `Kraken chart unavailable for ${normalized}`,
          message: `${msg}. Showing sample chart.`,
        },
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
      // Fall back quietly to local catalog results during interactive typing
    }
  }

  // Always let the user add any valid ticker symbol directly even if it's outside the built-in catalog.
  if (trimmed && VALID_CUSTOM_TICKER.test(trimmed) && !merged.some((m) => m.symbol === trimmed)) {
    merged = [...merged, fallbackTradableInfo(trimmed)];
  }

  return merged.slice(0, 12);
}
