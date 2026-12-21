import { fallbackTradableInfo, isValidSymbol, normalizeSymbol } from '@/domain/catalog';
import { resolveQuote, type RawQuoteInput } from '@/domain/pricing';
import { classifyTradingSession, computeSessionBands } from '@/domain/sessions';
import type {
  AssetClass,
  ChartPoint,
  ChartRange,
  ChartSeries,
  Quote,
  TradableInfo,
  TradingSession,
} from '@/domain/types';

export const DEFAULT_WORKER_TIMEOUT_MS = 10_000;
export const WORKER_QUOTES_BATCH_SIZE = 40;

export type WorkerErrorCode =
  | 'NETWORK_OR_CORS'
  | 'TIMEOUT'
  | 'CORS_FORBIDDEN'
  | 'NOT_FOUND'
  | 'UPSTREAM_ERROR'
  | 'SERVER_ERROR'
  | 'INVALID_RESPONSE';

export class WorkerRequestError extends Error {
  readonly code: WorkerErrorCode;
  readonly title: string;
  readonly hint: string;
  readonly httpStatus?: number;

  constructor(opts: {
    code: WorkerErrorCode;
    title: string;
    message: string;
    hint: string;
    httpStatus?: number;
  }) {
    super(opts.message);
    this.name = 'WorkerRequestError';
    this.code = opts.code;
    this.title = opts.title;
    this.hint = opts.hint;
    this.httpStatus = opts.httpStatus;
  }
}

export interface WorkerHealthResponse {
  ok: boolean;
  service: string;
  version: string;
  upstreamOk?: boolean;
  upstreamSample?: {
    symbol: string;
    regularPrice: number;
    overnightPrice?: number;
    marketCap?: number;
    peRatio?: number;
    quoteSource?: 'v7' | 'v8';
  };
  upstreamDetail?: string;
}

interface WorkerQuotePayload {
  symbol: string;
  name?: string;
  exchange?: string;
  currency?: string;
  assetClass?: AssetClass;
  supports24h?: boolean;
  regularPrice: number;
  regularChange?: number;
  regularChangePercent?: number;
  regularTime?: number;
  previousClose?: number;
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
  marketState?: string;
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
}

interface WorkerChartPayload {
  symbol: string;
  range: ChartRange;
  currency?: string;
  previousClose?: number;
  assetClass?: AssetClass;
  regularCloseTime?: number;
  points: { timestamp: number; price: number; volume?: number; session?: TradingSession }[];
}

function cleanBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function currentOriginHint(): string {
  if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
    return window.location.origin;
  }
  return 'your site origin';
}

async function readErrorBody(res: Response): Promise<{ error?: string; detail?: string; code?: string }> {
  try {
    const data = (await res.json()) as { error?: unknown; detail?: unknown; code?: unknown };
    return {
      error: typeof data.error === 'string' ? data.error : undefined,
      detail: typeof data.detail === 'string' ? data.detail : undefined,
      code: typeof data.code === 'string' ? data.code : undefined,
    };
  } catch {
    return {};
  }
}

function classifyHttpError(
  status: number,
  body: { error?: string; detail?: string; code?: string },
  endpointLabel: string,
): WorkerRequestError {
  const origin = currentOriginHint();
  const detailText = body.detail ? ` (${body.detail})` : '';

  if (status === 403) {
    return new WorkerRequestError({
      code: 'CORS_FORBIDDEN',
      httpStatus: status,
      title: 'Cloudflare Worker blocked this site (HTTP 403)',
      message: body.error ?? 'The Worker rejected this browser origin.',
      hint: `Add "${origin}" (or "*") to ALLOWED_ORIGINS in worker/wrangler.toml and run \`npx wrangler deploy\`.`,
    });
  }

  if (status === 404) {
    return new WorkerRequestError({
      code: 'NOT_FOUND',
      httpStatus: status,
      title: `Cloudflare Worker ${endpointLabel} not found (HTTP 404)`,
      message: body.error ? `${body.error}${detailText}` : `Endpoint returned 404 Not Found.`,
      hint: 'Check that your Worker URL points to the root `https://<name>.<subdomain>.workers.dev` without `/api/...` at the end.',
    });
  }

  if (
    status === 429 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    body.code === 'UPSTREAM_ERROR'
  ) {
    return new WorkerRequestError({
      code: 'UPSTREAM_ERROR',
      httpStatus: status,
      title: `Cloudflare Worker reached, but market feed failed (HTTP ${status})`,
      message: `${body.error ?? 'Upstream Yahoo Finance request failed'}${detailText}.`,
      hint: 'Your Cloudflare Worker is deployed, but Yahoo Finance rate-limited or failed the request. Click Retry shortly or switch to Demo / Live Crypto.',
    });
  }

  return new WorkerRequestError({
    code: 'SERVER_ERROR',
    httpStatus: status,
    title: `Cloudflare Worker error (HTTP ${status})`,
    message: `${body.error ?? `Unexpected HTTP ${status} from Worker`}${detailText}.`,
    hint: 'Check the Worker logs in the Cloudflare dashboard (`npx wrangler tail`) and verify your deployment.',
  });
}

async function fetchWorkerJson<T>(
  url: string,
  endpointLabel: string,
  fetchFn: typeof fetch,
  timeoutMs = DEFAULT_WORKER_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let res: Response;
  try {
    res = await fetchFn(url, { signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
    if (signal?.aborted && !timedOut) {
      throw err;
    }
    if (timedOut || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new WorkerRequestError({
        code: 'TIMEOUT',
        title: 'Cloudflare Worker timed out',
        message: `The Worker did not respond within ${Math.round(timeoutMs / 1000)}s.`,
        hint: 'Check your internet connection, verify the Worker URL in Settings, or check Cloudflare status.',
      });
    }
    const origin = currentOriginHint();
    throw new WorkerRequestError({
      code: 'NETWORK_OR_CORS',
      title: 'Could not reach Cloudflare Worker',
      message:
        'The browser could not connect to your Worker URL (network error, wrong domain, or blocked by CORS).',
      hint: `Confirm the URL in Settings, verify \`npx wrangler deploy\` succeeded, and ensure ALLOWED_ORIGINS includes "${origin}" (or "*").`,
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }

  if (!res.ok) {
    const errBody = await readErrorBody(res);
    throw classifyHttpError(res.status, errBody, endpointLabel);
  }

  try {
    return (await res.json()) as T;
  } catch {
    throw new WorkerRequestError({
      code: 'INVALID_RESPONSE',
      httpStatus: res.status,
      title: 'Cloudflare Worker returned invalid JSON',
      message:
        'The URL responded with non-JSON content (it may point to a webpage instead of the Worker API).',
      hint: 'Verify the Worker URL points to your `stock-tracker-24h-proxy` Workers deployment.',
    });
  }
}

export async function checkWorkerHealth(
  workerUrl: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = DEFAULT_WORKER_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<WorkerHealthResponse> {
  const base = cleanBaseUrl(workerUrl);
  const data = await fetchWorkerJson<Partial<WorkerHealthResponse>>(
    `${base}/api/health?probe=1`,
    'health check',
    fetchFn,
    timeoutMs,
    signal,
  );
  if (!data.ok) {
    throw new WorkerRequestError({
      code: 'INVALID_RESPONSE',
      title: 'Unexpected Worker health response',
      message: 'The endpoint did not report `{ ok: true }`.',
      hint: 'Verify the URL points to the included `worker/` Cloudflare Worker deployment.',
    });
  }
  return {
    ok: true,
    service: typeof data.service === 'string' ? data.service : 'stock-tracker-24h-proxy',
    version: typeof data.version === 'string' ? data.version : 'unknown',
    upstreamOk: typeof data.upstreamOk === 'boolean' ? data.upstreamOk : undefined,
    upstreamSample: data.upstreamSample,
    upstreamDetail: typeof data.upstreamDetail === 'string' ? data.upstreamDetail : undefined,
  };
}

export async function fetchWorkerQuotes(
  workerUrl: string,
  symbols: readonly string[],
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
  timeoutMs = DEFAULT_WORKER_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<Record<string, Quote>> {
  const cleaned = [...new Set(symbols.map(normalizeSymbol).filter(Boolean))];
  if (cleaned.length === 0) return {};

  const base = cleanBaseUrl(workerUrl);
  const batches: string[][] = [];
  for (let i = 0; i < cleaned.length; i += WORKER_QUOTES_BATCH_SIZE) {
    batches.push(cleaned.slice(i, i + WORKER_QUOTES_BATCH_SIZE));
  }

  const responses = await Promise.all(
    batches.map(async (batch) => {
      const body = await fetchWorkerJson<{ quotes?: WorkerQuotePayload[]; error?: string }>(
        `${base}/api/quotes?symbols=${encodeURIComponent(batch.join(','))}`,
        'quotes endpoint',
        fetchFn,
        timeoutMs,
        signal,
      );
      if (!Array.isArray(body.quotes)) {
        throw new WorkerRequestError({
          code: 'INVALID_RESPONSE',
          title: 'Malformed Worker quotes response',
          message: body.error ?? 'Worker response is missing a `quotes` array.',
          hint: 'Redeploy the latest `worker/` code with `npx wrangler deploy`.',
        });
      }
      return body.quotes;
    }),
  );

  const out: Record<string, Quote> = {};
  for (const item of responses.flat()) {
    if (!item || typeof item.symbol !== 'string' || typeof item.regularPrice !== 'number') continue;
    const symbol = normalizeSymbol(item.symbol);
    const fallback = fallbackTradableInfo(symbol);

    const rawInput: RawQuoteInput = {
      symbol,
      name: item.name || fallback.name,
      exchange: item.exchange || fallback.exchange,
      currency: item.currency || fallback.currency,
      assetClass: item.assetClass ?? fallback.assetClass,
      supports24h: item.supports24h ?? fallback.supports24h,

      regularPrice: item.regularPrice,
      regularChange: item.regularChange,
      regularChangePercent: item.regularChangePercent,
      regularTime: item.regularTime ?? nowMs,
      previousClose: item.previousClose ?? item.regularPrice,

      preMarketPrice: item.preMarketPrice,
      preMarketChange: item.preMarketChange,
      preMarketChangePercent: item.preMarketChangePercent,
      preMarketTime: item.preMarketTime,

      postMarketPrice: item.postMarketPrice,
      postMarketChange: item.postMarketChange,
      postMarketChangePercent: item.postMarketChangePercent,
      postMarketTime: item.postMarketTime,

      overnightPrice: item.overnightPrice,
      overnightChange: item.overnightChange,
      overnightChangePercent: item.overnightChangePercent,
      overnightTime: item.overnightTime,

      marketStateHint: item.marketState,
      open: item.open,
      dayHigh: item.dayHigh,
      dayLow: item.dayLow,
      volume: item.volume,
      avgVolume: item.avgVolume,
      marketCap: item.marketCap,
      peRatio: item.peRatio,
      fiftyTwoWeekHigh: item.fiftyTwoWeekHigh,
      fiftyTwoWeekLow: item.fiftyTwoWeekLow,
      dividendYield: item.dividendYield,
      quarterlyDividend: item.quarterlyDividend,

      source: 'worker',
      fetchedAt: nowMs,
    };
    out[symbol] = resolveQuote(rawInput, nowMs);
  }
  return out;
}

export async function fetchWorkerChart(
  workerUrl: string,
  symbol: string,
  range: ChartRange,
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
  timeoutMs = DEFAULT_WORKER_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<ChartSeries> {
  const normalized = normalizeSymbol(symbol);
  const base = cleanBaseUrl(workerUrl);
  const body = await fetchWorkerJson<WorkerChartPayload>(
    `${base}/api/chart?symbol=${encodeURIComponent(normalized)}&range=${encodeURIComponent(range)}`,
    'chart endpoint',
    fetchFn,
    timeoutMs,
    signal,
  );
  if (!Array.isArray(body.points) || body.points.length === 0) {
    throw new WorkerRequestError({
      code: 'UPSTREAM_ERROR',
      title: `No chart data for ${normalized}`,
      message: `Worker returned an empty price series for ${normalized} (${range}).`,
      hint: 'Verify the ticker symbol is valid on Yahoo Finance or try another time range.',
    });
  }

  const fallback = fallbackTradableInfo(normalized);
  const assetClass = body.assetClass ?? fallback.assetClass;

  const points: ChartPoint[] = body.points
    .filter((pt) => Number.isFinite(pt.timestamp) && Number.isFinite(pt.price) && pt.price > 0)
    .map((pt) => ({
      timestamp: pt.timestamp,
      price: pt.price,
      volume: pt.volume,
      session: pt.session ?? classifyTradingSession(pt.timestamp, assetClass),
    }));

  const regularCloseTime =
    typeof body.regularCloseTime === 'number' &&
    Number.isFinite(body.regularCloseTime) &&
    body.regularCloseTime > 0
      ? body.regularCloseTime
      : undefined;

  return {
    symbol: normalized,
    range,
    currency: body.currency || fallback.currency,
    previousClose: body.previousClose ?? points[0]?.price ?? 0,
    ...(regularCloseTime !== undefined ? { regularCloseTime } : {}),
    points,
    sessionBands: range === '1D' ? computeSessionBands(points) : [],
    source: 'worker',
    fetchedAt: nowMs,
  };
}

export async function searchWorkerTradables(
  workerUrl: string,
  query: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = DEFAULT_WORKER_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<TradableInfo[]> {
  const base = cleanBaseUrl(workerUrl);
  const body = await fetchWorkerJson<{ results?: TradableInfo[] }>(
    `${base}/api/search?q=${encodeURIComponent(query)}`,
    'search endpoint',
    fetchFn,
    timeoutMs,
    signal,
  );
  if (!Array.isArray(body.results)) return [];
  return body.results
    .filter((item) => item && typeof item.symbol === 'string' && isValidSymbol(item.symbol))
    .map((item) => {
      const sym = normalizeSymbol(item.symbol);
      const fb = fallbackTradableInfo(sym);
      return {
        symbol: sym,
        name: item.name || fb.name,
        exchange: item.exchange || fb.exchange,
        assetClass: item.assetClass ?? fb.assetClass,
        currency: item.currency || fb.currency,
        supports24h: item.supports24h ?? fb.supports24h,
      };
    });
}
