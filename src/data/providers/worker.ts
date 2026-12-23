import { fallbackTradableInfo, isValidSymbol, normalizeSymbol } from '@/domain/catalog';
import { resolveQuote, type RawQuoteInput } from '@/domain/pricing';
import { classifyTradingSession, computeSessionBands } from '@/domain/sessions';
import type {
  AssetClass,
  BackupPayload,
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
  | 'UNAUTHORIZED'
  | 'SYNC_NOT_CONFIGURED'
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
  syncConfigured?: boolean;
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

export type WorkerStateResponse =
  { exists: false; updatedAt: null; state: null } | { exists: true; updatedAt: number; state: unknown };

export interface WorkerSaveStateResponse {
  ok: true;
  updatedAt: number;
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

const VALID_ASSET_CLASSES = new Set<AssetClass>(['equity', 'etf', 'crypto', 'index', 'fx', 'commodity']);
const VALID_SESSIONS = new Set<TradingSession>([
  'overnight',
  'pre',
  'regular',
  'post',
  'continuous',
  'closed',
]);
const MAX_DATE_MS = 8.64e15;

function optString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function optFiniteNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function optPositiveNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

function optTimestampMs(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= MAX_DATE_MS ? v : undefined;
}

function optAssetClass(v: unknown): AssetClass | undefined {
  return typeof v === 'string' && VALID_ASSET_CLASSES.has(v as AssetClass) ? (v as AssetClass) : undefined;
}

function optSession(v: unknown): TradingSession | undefined {
  return typeof v === 'string' && VALID_SESSIONS.has(v as TradingSession) ? (v as TradingSession) : undefined;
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

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

async function readErrorBody(
  res: Response,
  signal: AbortSignal,
): Promise<{ error?: string; detail?: string; code?: string }> {
  try {
    const data = (await raceWithAbort(res.json(), signal)) as {
      error?: unknown;
      detail?: unknown;
      code?: unknown;
    };
    return {
      error: typeof data?.error === 'string' ? data.error : undefined,
      detail: typeof data?.detail === 'string' ? data.detail : undefined,
      code: typeof data?.code === 'string' ? data.code : undefined,
    };
  } catch (err) {
    if (signal.aborted) {
      throw err;
    }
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

  if (status === 401) {
    return new WorkerRequestError({
      code: 'UNAUTHORIZED',
      httpStatus: status,
      title: 'Cloud sync token rejected (HTTP 401)',
      message: body.error ?? 'The Cloudflare Worker rejected your sync token.',
      hint: 'Verify your Sync Token in Settings matches the SYNC_TOKEN secret configured on your Cloudflare Worker.',
    });
  }

  if (status === 501 || body.code === 'SYNC_NOT_CONFIGURED') {
    return new WorkerRequestError({
      code: 'SYNC_NOT_CONFIGURED',
      httpStatus: status,
      title: 'Cloud sync is not configured on this Worker (HTTP 501)',
      message: body.error ?? 'The Worker does not have STATE_KV and SYNC_TOKEN configured.',
      hint: 'Bind STATE_KV in worker/wrangler.toml, set SYNC_TOKEN via `npx wrangler secret put SYNC_TOKEN`, and redeploy.',
    });
  }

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
  init?: RequestInit,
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

  try {
    let res: Response;
    try {
      res = await raceWithAbort(fetchFn(url, { ...init, signal: controller.signal }), controller.signal);
    } catch (err) {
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
    }

    if (!res.ok) {
      let errBody: { error?: string; detail?: string; code?: string };
      try {
        errBody = await readErrorBody(res, controller.signal);
      } catch (err) {
        if (signal?.aborted && !timedOut) {
          throw err;
        }
        throw new WorkerRequestError({
          code: 'TIMEOUT',
          title: 'Cloudflare Worker timed out',
          message: `The Worker did not finish sending its response within ${Math.round(timeoutMs / 1000)}s.`,
          hint: 'Check your internet connection, verify the Worker URL in Settings, or check Cloudflare status.',
        });
      }
      throw classifyHttpError(res.status, errBody, endpointLabel);
    }

    try {
      return (await raceWithAbort(res.json(), controller.signal)) as T;
    } catch (err) {
      if (signal?.aborted && !timedOut) {
        throw err;
      }
      if (
        timedOut ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        throw new WorkerRequestError({
          code: 'TIMEOUT',
          title: 'Cloudflare Worker timed out',
          message: `The Worker did not finish sending its response within ${Math.round(timeoutMs / 1000)}s.`,
          hint: 'Check your internet connection, verify the Worker URL in Settings, or check Cloudflare status.',
        });
      }
      throw new WorkerRequestError({
        code: 'INVALID_RESPONSE',
        httpStatus: res.status,
        title: 'Cloudflare Worker returned invalid JSON',
        message:
          'The URL responded with non-JSON content (it may point to a webpage instead of the Worker API).',
        hint: 'Verify the Worker URL points to your `stock-tracker-24h-proxy` Workers deployment.',
      });
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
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
    syncConfigured: typeof data.syncConfigured === 'boolean' ? data.syncConfigured : undefined,
    upstreamOk: typeof data.upstreamOk === 'boolean' ? data.upstreamOk : undefined,
    upstreamSample: data.upstreamSample,
    upstreamDetail: typeof data.upstreamDetail === 'string' ? data.upstreamDetail : undefined,
  };
}

export async function fetchWorkerState(
  workerUrl: string,
  syncToken: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = DEFAULT_WORKER_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<WorkerStateResponse> {
  const base = cleanBaseUrl(workerUrl);
  const body = await fetchWorkerJson<{
    exists?: unknown;
    updatedAt?: unknown;
    state?: unknown;
  }>(`${base}/api/state`, 'cloud sync endpoint', fetchFn, timeoutMs, signal, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${syncToken}`,
    },
  });

  if (body.exists === false) {
    return { exists: false, updatedAt: null, state: null };
  }
  if (body.exists === true && typeof body.updatedAt === 'number' && Number.isFinite(body.updatedAt)) {
    return { exists: true, updatedAt: body.updatedAt, state: body.state };
  }
  throw new WorkerRequestError({
    code: 'INVALID_RESPONSE',
    title: 'Malformed cloud sync response',
    message: 'Worker returned an unexpected payload from `/api/state`.',
    hint: 'Redeploy the latest `worker/` code with `npx wrangler deploy`.',
  });
}

export async function saveWorkerState(
  workerUrl: string,
  syncToken: string,
  payload: BackupPayload,
  fetchFn: typeof fetch = fetch,
  timeoutMs = DEFAULT_WORKER_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<WorkerSaveStateResponse> {
  const base = cleanBaseUrl(workerUrl);
  const body = await fetchWorkerJson<{ ok?: unknown; updatedAt?: unknown }>(
    `${base}/api/state`,
    'cloud sync endpoint',
    fetchFn,
    timeoutMs,
    signal,
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${syncToken}`,
      },
      body: JSON.stringify({ state: payload }),
    },
  );
  if (body.ok !== true || typeof body.updatedAt !== 'number' || !Number.isFinite(body.updatedAt)) {
    throw new WorkerRequestError({
      code: 'INVALID_RESPONSE',
      title: 'Malformed cloud sync save response',
      message: 'Worker did not confirm saving synced state.',
      hint: 'Redeploy the latest `worker/` code with `npx wrangler deploy`.',
    });
  }
  return { ok: true, updatedAt: body.updatedAt };
}

export interface WorkerQuotesBatchFailure {
  symbols: string[];
  error: unknown;
}

export interface WorkerQuotesDetailedResult {
  quotes: Record<string, Quote>;
  failedBatches: WorkerQuotesBatchFailure[];
  totalBatches: number;
}

function normalizeWorkerQuoteItem(item: unknown, nowMs: number): Quote | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const raw = item as Record<string, unknown>;
  if (typeof raw.symbol !== 'string') return null;
  const symbol = normalizeSymbol(raw.symbol);
  const regularPrice = optPositiveNum(raw.regularPrice);
  if (!symbol || !isValidSymbol(symbol) || regularPrice === undefined) return null;

  const fallback = fallbackTradableInfo(symbol);
  const rawInput: RawQuoteInput = {
    symbol,
    name: optString(raw.name) ?? fallback.name,
    exchange: optString(raw.exchange) ?? fallback.exchange,
    currency: optString(raw.currency) ?? fallback.currency,
    assetClass: optAssetClass(raw.assetClass) ?? fallback.assetClass,
    supports24h: typeof raw.supports24h === 'boolean' ? raw.supports24h : fallback.supports24h,

    regularPrice,
    regularChange: optFiniteNum(raw.regularChange),
    regularChangePercent: optFiniteNum(raw.regularChangePercent),
    regularTime: optTimestampMs(raw.regularTime),
    previousClose: optPositiveNum(raw.previousClose) ?? regularPrice,

    preMarketPrice: optPositiveNum(raw.preMarketPrice),
    preMarketChange: optFiniteNum(raw.preMarketChange),
    preMarketChangePercent: optFiniteNum(raw.preMarketChangePercent),
    preMarketTime: optTimestampMs(raw.preMarketTime),

    postMarketPrice: optPositiveNum(raw.postMarketPrice),
    postMarketChange: optFiniteNum(raw.postMarketChange),
    postMarketChangePercent: optFiniteNum(raw.postMarketChangePercent),
    postMarketTime: optTimestampMs(raw.postMarketTime),

    overnightPrice: optPositiveNum(raw.overnightPrice),
    overnightChange: optFiniteNum(raw.overnightChange),
    overnightChangePercent: optFiniteNum(raw.overnightChangePercent),
    overnightTime: optTimestampMs(raw.overnightTime),

    marketStateHint: optString(raw.marketState),
    open: optPositiveNum(raw.open),
    dayHigh: optPositiveNum(raw.dayHigh),
    dayLow: optPositiveNum(raw.dayLow),
    volume: optPositiveNum(raw.volume),
    avgVolume: optPositiveNum(raw.avgVolume),
    marketCap: optPositiveNum(raw.marketCap),
    peRatio: optPositiveNum(raw.peRatio),
    fiftyTwoWeekHigh: optPositiveNum(raw.fiftyTwoWeekHigh),
    fiftyTwoWeekLow: optPositiveNum(raw.fiftyTwoWeekLow),
    dividendYield: optPositiveNum(raw.dividendYield),
    quarterlyDividend: optPositiveNum(raw.quarterlyDividend),

    source: 'worker',
    fetchedAt: nowMs,
  };
  return resolveQuote(rawInput, nowMs);
}

/**
 * Fetch quotes in batches of up to 40 symbols, collecting each batch outcome independently so a
 * single failed batch never discards successful quotes from other batches while preserving
 * whole-request cancellation.
 */
export async function fetchWorkerQuotesDetailed(
  workerUrl: string,
  symbols: readonly string[],
  fetchFn: typeof fetch = fetch,
  nowMs = Date.now(),
  timeoutMs = DEFAULT_WORKER_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<WorkerQuotesDetailedResult> {
  const cleaned = [...new Set(symbols.map(normalizeSymbol).filter(Boolean))];
  if (cleaned.length === 0) return { quotes: {}, failedBatches: [], totalBatches: 0 };

  const base = cleanBaseUrl(workerUrl);
  const batches: string[][] = [];
  for (let i = 0; i < cleaned.length; i += WORKER_QUOTES_BATCH_SIZE) {
    batches.push(cleaned.slice(i, i + WORKER_QUOTES_BATCH_SIZE));
  }

  const settled = await Promise.allSettled(
    batches.map(async (batch) => {
      const body = await fetchWorkerJson<{ quotes?: WorkerQuotePayload[]; error?: string }>(
        `${base}/api/quotes?symbols=${encodeURIComponent(batch.join(','))}`,
        'quotes endpoint',
        fetchFn,
        timeoutMs,
        signal,
      );
      if (!body || !Array.isArray(body.quotes)) {
        throw new WorkerRequestError({
          code: 'INVALID_RESPONSE',
          title: 'Malformed Worker quotes response',
          message: optString(body?.error) ?? 'Worker response is missing a `quotes` array.',
          hint: 'Redeploy the latest `worker/` code with `npx wrangler deploy`.',
        });
      }
      return body.quotes;
    }),
  );

  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }

  const out: Record<string, Quote> = {};
  const failedBatches: WorkerQuotesBatchFailure[] = [];

  for (let i = 0; i < settled.length; i++) {
    const result = settled[i]!;
    const batchSymbols = batches[i]!;
    if (result.status === 'rejected') {
      failedBatches.push({ symbols: batchSymbols, error: result.reason });
      continue;
    }
    for (const item of result.value) {
      const quote = normalizeWorkerQuoteItem(item, nowMs);
      if (quote) {
        out[quote.symbol] = quote;
      }
    }
  }

  return {
    quotes: out,
    failedBatches,
    totalBatches: batches.length,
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
  const res = await fetchWorkerQuotesDetailed(workerUrl, symbols, fetchFn, nowMs, timeoutMs, signal);
  if (res.failedBatches.length > 0 && res.failedBatches.length === res.totalBatches) {
    throw res.failedBatches[0]!.error;
  }
  return res.quotes;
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
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkerRequestError({
      code: 'INVALID_RESPONSE',
      title: `Malformed chart response for ${normalized}`,
      message: 'Worker returned a non-object chart payload.',
      hint: 'Verify the Worker URL and redeploy the latest `worker/` code.',
    });
  }

  const responseSymbol = optString(body.symbol) ? normalizeSymbol(body.symbol) : '';
  const responseRange = optString(body.range)?.toUpperCase() ?? '';
  if (responseSymbol !== normalized || responseRange !== range) {
    throw new WorkerRequestError({
      code: 'INVALID_RESPONSE',
      title: `Mismatched chart response for ${normalized}`,
      message: `Requested ${normalized} (${range}), but Worker returned ${responseSymbol || 'unknown'} (${responseRange || 'unknown'}).`,
      hint: 'Retry the request or verify proxy caching and Worker deployment.',
    });
  }

  if (!Array.isArray(body.points) || body.points.length === 0) {
    throw new WorkerRequestError({
      code: 'UPSTREAM_ERROR',
      title: `No chart data for ${normalized}`,
      message: `Worker returned an empty price series for ${normalized} (${range}).`,
      hint: 'Verify the ticker symbol is valid on Yahoo Finance or try another time range.',
    });
  }

  const fallback = fallbackTradableInfo(normalized);
  const assetClass = optAssetClass(body.assetClass) ?? fallback.assetClass;

  const points: ChartPoint[] = [];
  for (const pt of body.points) {
    if (!pt || typeof pt !== 'object') continue;
    const ts = optTimestampMs(pt.timestamp);
    const price = optPositiveNum(pt.price);
    if (ts === undefined || price === undefined) continue;
    points.push({
      timestamp: ts,
      price,
      volume: optFiniteNum(pt.volume),
      session: optSession(pt.session) ?? classifyTradingSession(ts, assetClass),
    });
  }

  if (points.length === 0) {
    throw new WorkerRequestError({
      code: 'INVALID_RESPONSE',
      title: `Invalid chart points for ${normalized}`,
      message: `Worker returned no usable price points for ${normalized} (${range}).`,
      hint: 'Retry shortly or inspect the Worker upstream feed in Settings.',
    });
  }

  const regularCloseTime = optTimestampMs(body.regularCloseTime);

  return {
    symbol: normalized,
    range,
    currency: optString(body.currency) ?? fallback.currency,
    previousClose: optPositiveNum(body.previousClose) ?? points[0]!.price,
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
  if (!body || !Array.isArray(body.results)) return [];
  return body.results
    .filter((item) => item && typeof item.symbol === 'string' && isValidSymbol(item.symbol))
    .map((item) => {
      const sym = normalizeSymbol(item.symbol);
      const fb = fallbackTradableInfo(sym);
      return {
        symbol: sym,
        name: optString(item.name) ?? fb.name,
        exchange: optString(item.exchange) ?? fb.exchange,
        assetClass: optAssetClass(item.assetClass) ?? fb.assetClass,
        currency: optString(item.currency) ?? fb.currency,
        supports24h: typeof item.supports24h === 'boolean' ? item.supports24h : fb.supports24h,
      };
    });
}
