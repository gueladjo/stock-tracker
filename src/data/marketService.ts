import {
  fallbackTradableInfo,
  isValidSymbol,
  lookupCatalogItem,
  normalizeSymbol,
  searchCatalog,
  VALID_SYMBOL_PATTERN,
} from '@/domain/catalog';
import type { AppSettings, ChartRange, ChartSeries, Quote, TradableInfo } from '@/domain/types';
import { getDemoChart, getDemoQuotes } from './providers/demo';
import { fetchKrakenChart, fetchKrakenQuotes, isKrakenSupported } from './providers/kraken';
import {
  fetchWorkerChart,
  fetchWorkerQuotesDetailed,
  searchWorkerTradables,
  WorkerRequestError,
  type WorkerErrorCode,
} from './providers/worker';

export interface DataIssue {
  severity: 'error' | 'warning';
  source: 'worker' | 'kraken' | 'storage' | 'sync';
  code?: WorkerErrorCode;
  title: string;
  message: string;
  hint?: string;
}

export interface QuotesFetchResult {
  quotes: Record<string, Quote>;
  /** Only freshly fetched live quotes eligible to be written into persisted cache. */
  freshLiveQuotes: Record<string, Quote>;
  /** Requested symbols that have no live or cached quote available (never fabricated in live mode). */
  unavailableSymbols: string[];
  issue?: DataIssue;
}

export interface ChartFetchResult {
  series: ChartSeries;
  issue?: DataIssue;
}

export interface SearchResultItem extends TradableInfo {
  /** True when synthesized locally from raw user text rather than a verified catalog or remote listing. */
  isCustomFallback?: boolean;
}

export interface SearchAssetsResult {
  results: SearchResultItem[];
  remoteError?: string;
}

function buildFallbackQuotes(
  symbols: readonly string[],
  cachedQuotes: Record<string, Quote>,
  options: { allowDemoForCatalog?: boolean; allowDemoForNonCatalog?: boolean } = {},
): { quotes: Record<string, Quote>; usedCacheCount: number; unavailableSymbols: string[] } {
  const { allowDemoForCatalog = true, allowDemoForNonCatalog = true } = options;
  const out: Record<string, Quote> = {};
  const unavailableSymbols: string[] = [];
  let usedCacheCount = 0;

  for (const sym of symbols) {
    const cached = cachedQuotes[sym];
    if (cached && cached.source !== 'demo') {
      out[sym] = { ...cached, cached: true };
      usedCacheCount++;
      continue;
    }
    const isCatalog = lookupCatalogItem(sym) !== undefined;
    if ((isCatalog && allowDemoForCatalog) || (!isCatalog && allowDemoForNonCatalog)) {
      const demo = getDemoQuotes([sym])[sym];
      if (demo) {
        out[sym] = demo;
        continue;
      }
    }
    unavailableSymbols.push(sym);
  }
  return { quotes: out, usedCacheCount, unavailableSymbols };
}

function emptyWorkerChart(symbol: string, range: ChartRange): ChartSeries {
  const info = fallbackTradableInfo(symbol);
  return {
    symbol: info.symbol,
    range,
    currency: info.currency,
    previousClose: 0,
    points: [],
    sessionBands: [],
    source: 'worker',
    fetchedAt: Date.now(),
  };
}

function fallbackSuffix(usedCacheCount: number, totalCount: number, unavailableCount = 0): string {
  const demoCount = Math.max(0, totalCount - usedCacheCount - unavailableCount);
  if (usedCacheCount === totalCount && totalCount > 0) return 'Showing cached last-known live prices.';
  if (usedCacheCount > 0 && demoCount > 0) {
    return 'Showing cached live prices where available and sample fallback for uncached catalog symbols.';
  }
  if (usedCacheCount > 0) return 'Showing cached last-known live prices where available.';
  if (demoCount > 0) return 'Showing offline sample fallback.';
  return 'No live quotes are currently available.';
}

function toWorkerIssue(
  err: unknown,
  context: 'quotes' | 'chart',
  usedCacheCount = 0,
  totalCount = 1,
  unavailableCount = 0,
): DataIssue {
  const suffix =
    context === 'quotes'
      ? fallbackSuffix(usedCacheCount, totalCount, unavailableCount)
      : unavailableCount > 0
        ? 'No chart is available for this symbol.'
        : 'Showing offline sample fallback.';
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
  signal?: AbortSignal,
): Promise<QuotesFetchResult> {
  const unique = [...new Set(symbols.map(normalizeSymbol).filter(Boolean))];
  if (unique.length === 0) return { quotes: {}, freshLiveQuotes: {}, unavailableSymbols: [] };

  if (settings.dataMode === 'worker' && settings.workerUrl) {
    try {
      const detailed = await fetchWorkerQuotesDetailed(
        settings.workerUrl,
        unique,
        fetchFn,
        Date.now(),
        undefined,
        signal,
      );
      if (detailed.failedBatches.length > 0 && detailed.failedBatches.length === detailed.totalBatches) {
        throw detailed.failedBatches[0]!.error;
      }

      const live = detailed.quotes;
      if (detailed.failedBatches.length > 0) {
        const failedSet = new Set(detailed.failedBatches.flatMap((b) => b.symbols));
        const failedMissing = unique.filter((s) => failedSet.has(s) && !(s in live));
        const healthyMissing = unique.filter((s) => !failedSet.has(s) && !(s in live));
        const failedFb = buildFallbackQuotes(failedMissing, cachedQuotes, {
          allowDemoForCatalog: true,
          allowDemoForNonCatalog: false,
        });
        const healthyFb = buildFallbackQuotes(healthyMissing, cachedQuotes, {
          allowDemoForCatalog: false,
          allowDemoForNonCatalog: false,
        });
        const firstErr = detailed.failedBatches[0]!.error;
        const baseIssue = toWorkerIssue(
          firstErr,
          'quotes',
          failedFb.usedCacheCount + healthyFb.usedCacheCount,
          failedMissing.length + healthyMissing.length,
          failedFb.unavailableSymbols.length + healthyFb.unavailableSymbols.length,
        );
        const failedCount = detailed.failedBatches.length;
        return {
          quotes: { ...failedFb.quotes, ...healthyFb.quotes, ...live },
          freshLiveQuotes: live,
          unavailableSymbols: [...failedFb.unavailableSymbols, ...healthyFb.unavailableSymbols],
          issue: {
            ...baseIssue,
            severity: 'warning',
            title: `Partial Cloudflare Worker quote failure (${failedCount} of ${detailed.totalBatches} ${detailed.totalBatches === 1 ? 'batch' : 'batches'} failed)`,
            message: `Loaded ${Object.keys(live).length} live quotes, but ${failedMissing.length} ${failedMissing.length === 1 ? 'symbol' : 'symbols'} (${failedMissing.slice(0, 5).join(', ')}${failedMissing.length > 5 ? '…' : ''}) failed. ${baseIssue.message}`,
          },
        };
      }

      const missing = unique.filter((s) => !(s in live));
      if (missing.length === unique.length) {
        const hasCatalogRequest = unique.some((s) => lookupCatalogItem(s) !== undefined);
        const fb = buildFallbackQuotes(unique, cachedQuotes, {
          allowDemoForCatalog: hasCatalogRequest,
          allowDemoForNonCatalog: false,
        });
        if (!hasCatalogRequest && fb.usedCacheCount === 0) {
          return {
            quotes: {},
            freshLiveQuotes: {},
            unavailableSymbols: fb.unavailableSymbols,
            issue: {
              severity: 'warning',
              source: 'worker',
              code: 'NOT_FOUND',
              title: 'No live quote found',
              message: `No live market quote was found for ${unique.join(', ')}.`,
              hint: 'Search by company name or check that the ticker matches a Yahoo Finance symbol (e.g., AAPL, BRK-B, BTC-USD).',
            },
          };
        }
        return {
          quotes: fb.quotes,
          freshLiveQuotes: {},
          unavailableSymbols: fb.unavailableSymbols,
          issue: {
            severity: 'error',
            source: 'worker',
            code: 'UPSTREAM_ERROR',
            title: 'Cloudflare Worker returned no live quotes',
            message: `The Worker responded, but none of your symbols returned live data. ${fallbackSuffix(fb.usedCacheCount, unique.length, fb.unavailableSymbols.length)}`,
            hint: 'Try again shortly or click Test in Settings to inspect the upstream Yahoo feed.',
          },
        };
      }
      if (missing.length > 0) {
        // Worker is healthy and returned live quotes for other symbols: keep cached live prices if
        // available, and leave uncached missing symbols unavailable instead of inventing demo prices.
        const fb = buildFallbackQuotes(missing, cachedQuotes, {
          allowDemoForCatalog: false,
          allowDemoForNonCatalog: false,
        });
        const cachedNote =
          fb.usedCacheCount > 0 ? ' Showing cached last-known live prices where available.' : '';
        return {
          quotes: { ...fb.quotes, ...live },
          freshLiveQuotes: live,
          unavailableSymbols: fb.unavailableSymbols,
          issue: {
            severity: 'warning',
            source: 'worker',
            title: 'Partial live quotes from Cloudflare Worker',
            message: `No live quote returned for ${missing.join(', ')}.${cachedNote}`,
            hint: 'Check that those ticker symbols match Yahoo Finance tickers (e.g., AAPL, BRK-B, BTC-USD, BZ=F).',
          },
        };
      }
      return { quotes: live, freshLiveQuotes: live, unavailableSymbols: [] };
    } catch (err) {
      if (signal?.aborted) {
        return { quotes: {}, freshLiveQuotes: {}, unavailableSymbols: [] };
      }
      const fb = buildFallbackQuotes(unique, cachedQuotes, {
        allowDemoForCatalog: true,
        allowDemoForNonCatalog: false,
      });
      return {
        quotes: fb.quotes,
        freshLiveQuotes: {},
        unavailableSymbols: fb.unavailableSymbols,
        issue: toWorkerIssue(err, 'quotes', fb.usedCacheCount, unique.length, fb.unavailableSymbols.length),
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
        const liveCrypto = await fetchKrakenQuotes(krakenSymbols, fetchFn, Date.now(), undefined, signal);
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
        if (signal?.aborted) {
          return { quotes: {}, freshLiveQuotes: {}, unavailableSymbols: [] };
        }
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
    return { quotes, freshLiveQuotes, unavailableSymbols: [], issue };
  }

  return { quotes: getDemoQuotes(unique), freshLiveQuotes: {}, unavailableSymbols: [] };
}

export async function loadChart(
  symbol: string,
  range: ChartRange,
  settings: AppSettings,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ChartFetchResult> {
  const normalized = normalizeSymbol(symbol);

  if (settings.dataMode === 'worker' && settings.workerUrl) {
    try {
      const series = await fetchWorkerChart(
        settings.workerUrl,
        normalized,
        range,
        fetchFn,
        Date.now(),
        undefined,
        signal,
      );
      return { series };
    } catch (err) {
      if (signal?.aborted) {
        return { series: emptyWorkerChart(normalized, range) };
      }
      const isNotFound = err instanceof WorkerRequestError && err.code === 'NOT_FOUND';
      const isCatalog = lookupCatalogItem(normalized) !== undefined;
      if (isNotFound || !isCatalog) {
        return {
          series: emptyWorkerChart(normalized, range),
          issue: isNotFound
            ? {
                severity: 'warning',
                source: 'worker',
                code: 'NOT_FOUND',
                title: `No live chart for ${normalized}`,
                message: `No live chart data was found for ${normalized}.`,
                hint: 'Check that the ticker symbol matches a valid Yahoo Finance symbol.',
              }
            : toWorkerIssue(err, 'chart', 0, 1, 1),
        };
      }
      return {
        series: getDemoChart(normalized, range),
        issue: toWorkerIssue(err, 'chart'),
      };
    }
  }

  if (settings.dataMode === 'browser-direct' && isKrakenSupported(normalized)) {
    try {
      const series = await fetchKrakenChart(normalized, range, fetchFn, Date.now(), undefined, signal);
      return { series };
    } catch (err) {
      if (signal?.aborted) {
        return { series: getDemoChart(normalized, range) };
      }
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

export const VALID_CUSTOM_TICKER = VALID_SYMBOL_PATTERN;

/**
 * Detect when the user's single-word query already matches a whole word in a verified asset name
 * (e.g., "apple" -> "Apple Inc", "tesla" -> "Tesla Inc", "bitcoin" -> "Bitcoin USD") so we do not
 * synthesize a misleading custom ticker beside the real listing.
 */
function hasWholeWordNameMatch(items: readonly TradableInfo[], upperQuery: string): boolean {
  for (const item of items) {
    const words = item.name.toUpperCase().split(/[^A-Z0-9]+/);
    if (words.includes(upperQuery)) return true;
  }
  return false;
}

function buildCustomFallbackItem(
  trimmed: string,
  verified: readonly TradableInfo[],
): SearchResultItem | undefined {
  if (!trimmed || !isValidSymbol(trimmed)) return undefined;
  if (verified.some((m) => m.symbol === trimmed)) return undefined;
  if (hasWholeWordNameMatch(verified, trimmed)) return undefined;
  return { ...fallbackTradableInfo(trimmed), isCustomFallback: true };
}

/**
 * Synchronous built-in catalog + optional custom ticker lookup so Enter never races a debounce timer.
 */
export function searchLocalAssets(
  query: string,
  options: { includeCustomFallback?: boolean } = {},
): SearchResultItem[] {
  const { includeCustomFallback = true } = options;
  const local: SearchResultItem[] = searchCatalog(query, 10);
  const trimmed = normalizeSymbol(query);
  if (includeCustomFallback) {
    const custom = buildCustomFallbackItem(trimmed, local);
    if (custom) return [...local, custom].slice(0, 12);
  }
  return local.slice(0, 12);
}

export async function searchAssets(
  query: string,
  settings: AppSettings,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<SearchAssetsResult> {
  const localVerified: SearchResultItem[] = searchCatalog(query, 10);
  const trimmed = normalizeSymbol(query);

  if (settings.dataMode === 'worker' && settings.workerUrl && query.trim().length >= 1) {
    let remoteError: string | undefined;
    try {
      const remote = await searchWorkerTradables(
        settings.workerUrl,
        query.trim(),
        fetchFn,
        undefined,
        signal,
      );
      const seen = new Set(localVerified.map((m) => m.symbol));
      const extras: SearchResultItem[] = [];
      for (const item of remote) {
        if (!seen.has(item.symbol)) {
          seen.add(item.symbol);
          extras.push(item);
        }
      }
      const merged = [...localVerified, ...extras];
      if (trimmed) {
        const exactIdx = merged.findIndex((item) => item.symbol === trimmed);
        if (exactIdx > 0) {
          const [exactItem] = merged.splice(exactIdx, 1);
          if (exactItem) merged.unshift(exactItem);
        }
      }
      // Remote search succeeded: return only verified catalog & Yahoo matches (no synthetic ticker fabrication).
      return { results: merged.slice(0, 12) };
    } catch (err) {
      if (signal?.aborted) {
        return { results: localVerified };
      }
      remoteError =
        err instanceof WorkerRequestError
          ? err.title
          : err instanceof Error
            ? err.message
            : 'Remote search unavailable';
      const custom = buildCustomFallbackItem(trimmed, localVerified);
      const fallbackList = custom ? [...localVerified, custom] : localVerified;
      return { results: fallbackList.slice(0, 12), remoteError };
    }
  }

  return { results: searchLocalAssets(query) };
}
