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
  source: 'worker' | 'kraken' | 'storage';
  code?: WorkerErrorCode;
  title: string;
  message: string;
  hint?: string;
}

export interface QuotesFetchResult {
  quotes: Record<string, Quote>;
  /** Only freshly fetched live quotes eligible to be written into persisted cache. */
  freshLiveQuotes: Record<string, Quote>;
  issue?: DataIssue;
}

export interface ChartFetchResult {
  series: ChartSeries;
  issue?: DataIssue;
}

export interface SearchAssetsResult {
  results: TradableInfo[];
  remoteError?: string;
}

function buildFallbackQuotes(
  symbols: readonly string[],
  cachedQuotes: Record<string, Quote>,
): { quotes: Record<string, Quote>; usedCacheCount: number } {
  const out: Record<string, Quote> = {};
  let usedCacheCount = 0;
  for (const sym of symbols) {
    const cached = cachedQuotes[sym];
    if (cached && cached.source !== 'demo') {
      out[sym] = { ...cached, cached: true };
      usedCacheCount++;
    } else {
      const demo = getDemoQuotes([sym])[sym];
      if (demo) out[sym] = demo;
    }
  }
  return { quotes: out, usedCacheCount };
}

function fallbackSuffix(usedCacheCount: number, totalCount: number): string {
  if (usedCacheCount === 0) return 'Showing offline sample fallback.';
  if (usedCacheCount === totalCount) return 'Showing cached last-known live prices.';
  return 'Showing cached live prices where available and sample fallback for uncached symbols.';
}

function toWorkerIssue(
  err: unknown,
  context: 'quotes' | 'chart',
  usedCacheCount = 0,
  totalCount = 1,
): DataIssue {
  const suffix =
    context === 'quotes' ? fallbackSuffix(usedCacheCount, totalCount) : 'Showing offline sample fallback.';
  if (err instanceof WorkerRequestError) {
    return {
      severity: 'error',
      source: 'worker',
      code: err.code,
      title: err.title,
      message: `${err.message} ${suffix}`,
      hint: err.hint,
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return {
    severity: 'error',
    source: 'worker',
    title: `Cloudflare Worker ${context} error`,
    message: `${msg}. ${suffix}`,
    hint: 'Open Settings to test or update your Cloudflare Worker URL, or switch to Demo mode.',
  };
}

/**
 * Fetch quotes according to the user's configured DataMode, preserving previously cached live
 * quotes over sample data when live requests fail or omit individual symbols.
 */
export async function loadQuotes(
  symbols: readonly string[],
  settings: AppSettings,
  fetchFn: typeof fetch = fetch,
  cachedQuotes: Record<string, Quote> = {},
): Promise<QuotesFetchResult> {
  const unique = [...new Set(symbols.map(normalizeSymbol).filter(Boolean))];
  if (unique.length === 0) return { quotes: {}, freshLiveQuotes: {} };

  if (settings.dataMode === 'worker' && settings.workerUrl) {
    try {
      const live = await fetchWorkerQuotes(settings.workerUrl, unique, fetchFn);
      const missing = unique.filter((s) => !(s in live));
      if (missing.length === unique.length) {
        const fb = buildFallbackQuotes(unique, cachedQuotes);
        return {
          quotes: fb.quotes,
          freshLiveQuotes: {},
          issue: {
            severity: 'error',
            source: 'worker',
            code: 'UPSTREAM_ERROR',
            title: 'Cloudflare Worker returned no live quotes',
            message: `The Worker responded, but none of your symbols returned live data. ${fallbackSuffix(fb.usedCacheCount, unique.length)}`,
            hint: 'Try again shortly or click Test in Settings to inspect the upstream Yahoo feed.',
          },
        };
      }
      if (missing.length > 0) {
        const fb = buildFallbackQuotes(missing, cachedQuotes);
        return {
          quotes: { ...fb.quotes, ...live },
          freshLiveQuotes: live,
          issue: {
            severity: 'warning',
            source: 'worker',
            title: 'Partial live quotes from Cloudflare Worker',
            message: `Missing live quotes for ${missing.join(', ')}. ${fallbackSuffix(fb.usedCacheCount, missing.length)}`,
            hint: 'Check that those ticker symbols match Yahoo Finance tickers (e.g., BRK-B, BTC-USD, BZ=F).',
          },
        };
      }
      return { quotes: live, freshLiveQuotes: live };
    } catch (err) {
      const fb = buildFallbackQuotes(unique, cachedQuotes);
      return {
        quotes: fb.quotes,
        freshLiveQuotes: {},
        issue: toWorkerIssue(err, 'quotes', fb.usedCacheCount, unique.length),
      };
    }
  }

  if (settings.dataMode === 'browser-direct') {
    const krakenSymbols = unique.filter(isKrakenSupported);
    const otherSymbols = unique.filter((s) => !isKrakenSupported(s));
    const quotes: Record<string, Quote> = getDemoQuotes(otherSymbols);
    let freshLiveQuotes: Record<string, Quote> = {};
    let issue: DataIssue | undefined;

    if (krakenSymbols.length > 0) {
      try {
        const liveCrypto = await fetchKrakenQuotes(krakenSymbols, fetchFn);
        freshLiveQuotes = liveCrypto;
        Object.assign(quotes, liveCrypto);

        const missingCrypto = krakenSymbols.filter((s) => !(s in liveCrypto));
        if (missingCrypto.length > 0) {
          const fb = buildFallbackQuotes(missingCrypto, cachedQuotes);
          Object.assign(quotes, fb.quotes);
          issue = {
            severity: missingCrypto.length === krakenSymbols.length ? 'error' : 'warning',
            source: 'kraken',
            title:
              missingCrypto.length === krakenSymbols.length
                ? 'Kraken returned no live crypto quotes'
                : 'Partial live crypto quotes from Kraken',
            message: `Missing live Kraken quotes for ${missingCrypto.join(', ')}. ${fallbackSuffix(fb.usedCacheCount, missingCrypto.length)}`,
            hint: 'Try refreshing in a moment; missing pairs are kept out of the live cache.',
          };
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const fb = buildFallbackQuotes(krakenSymbols, cachedQuotes);
        Object.assign(quotes, fb.quotes);
        issue = {
          severity: 'error',
          source: 'kraken',
          title: 'Kraken live crypto feed unavailable',
          message: `${msg}. ${fallbackSuffix(fb.usedCacheCount, krakenSymbols.length)}`,
          hint: 'Check your network connection or try refreshing in a moment.',
        };
      }
    }
    return { quotes, freshLiveQuotes, issue };
  }

  return { quotes: getDemoQuotes(unique), freshLiveQuotes: {} };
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

export const VALID_CUSTOM_TICKER = /^[A-Z0-9^][A-Z0-9.\-=^]{0,14}$/;

/**
 * Synchronous built-in catalog + custom ticker lookup so Enter never races a debounce timer.
 */
export function searchLocalAssets(query: string): TradableInfo[] {
  const local = searchCatalog(query, 10);
  const trimmed = normalizeSymbol(query);
  if (trimmed && VALID_CUSTOM_TICKER.test(trimmed) && !local.some((m) => m.symbol === trimmed)) {
    return [...local, fallbackTradableInfo(trimmed)].slice(0, 12);
  }
  return local.slice(0, 12);
}

export async function searchAssets(
  query: string,
  settings: AppSettings,
  fetchFn: typeof fetch = fetch,
): Promise<SearchAssetsResult> {
  const local = searchLocalAssets(query);
  const trimmed = normalizeSymbol(query);

  let merged = [...local];
  let remoteError: string | undefined;

  if (settings.dataMode === 'worker' && settings.workerUrl && trimmed.length >= 1) {
    try {
      const remote = await searchWorkerTradables(settings.workerUrl, trimmed, fetchFn);
      const seen = new Set(merged.map((m) => m.symbol));
      const extras: TradableInfo[] = [];
      for (const item of remote) {
        if (!seen.has(item.symbol)) {
          seen.add(item.symbol);
          extras.push(item);
        }
      }
      // Keep any synthesized custom-ticker fallback at the end after verified remote matches
      const hasCustomTail =
        merged.length > 0 &&
        merged[merged.length - 1]!.symbol === trimmed &&
        merged[merged.length - 1]!.name === trimmed;
      if (hasCustomTail && extras.some((e) => e.symbol === trimmed)) {
        merged = [...merged.slice(0, -1), ...extras];
      } else {
        merged = [...merged, ...extras];
      }
    } catch (err) {
      remoteError =
        err instanceof WorkerRequestError
          ? err.title
          : err instanceof Error
            ? err.message
            : 'Remote search unavailable';
    }
  }

  return { results: merged.slice(0, 12), remoteError };
}
