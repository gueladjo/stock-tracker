import { fetchYahooChart, fetchYahooQuotes, fetchYahooSearch, type WorkerChartRange } from './yahoo';

export interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export interface WorkerEnv {
  ALLOWED_ORIGINS?: string;
  SYNC_TOKEN?: string;
  STATE_KV?: KVNamespaceLike;
}

const VALID_RANGES = new Set<WorkerChartRange>(['1D', '5D', '1M', '6M', 'YTD', '1Y', '5Y', 'MAX']);
const VALID_WORKER_SYMBOL = /^[A-Z0-9^][A-Z0-9.\-=^&_]{0,23}$/;
const STATE_KV_KEY = 'state:default';
const MAX_STATE_BODY_BYTES = 64 * 1024;
const MAX_SYNC_WATCHLIST_ITEMS = 500;

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return new Uint8Array(digest);
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  let diff = 0;
  for (let i = 0; i < hashA.length; i++) {
    diff |= (hashA[i] ?? 0) ^ (hashB[i] ?? 0);
  }
  return diff === 0;
}

function extractBearerToken(request: Request): string {
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() ?? '';
}

function isValidSyncStatePayload(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  if (obj.app !== 'stock-tracker' || obj.version !== 1) return false;
  if (!Array.isArray(obj.watchlist) || obj.watchlist.length > MAX_SYNC_WATCHLIST_ITEMS) return false;
  if (typeof obj.selectedSymbol !== 'string' || !obj.selectedSymbol.trim()) return false;
  if (
    obj.settings !== undefined &&
    (!obj.settings || typeof obj.settings !== 'object' || Array.isArray(obj.settings))
  ) {
    return false;
  }
  return true;
}

function resolveAllowedOrigin(request: Request, env?: WorkerEnv): string | null {
  const configured = (env?.ALLOWED_ORIGINS ?? '*').trim();
  if (!configured || configured === '*') return '*';
  const reqOrigin = request.headers.get('Origin') ?? '';
  const list = configured
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (reqOrigin && list.includes(reqOrigin)) return reqOrigin;
  return null;
}

function jsonResponse(body: unknown, status: number, allowOrigin: string | null, cacheSeconds = 0): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    Vary: 'Origin',
  };
  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin;
    headers['Access-Control-Allow-Methods'] = 'GET, PUT, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
  }
  if (cacheSeconds > 0) {
    headers['Cache-Control'] = `public, max-age=${cacheSeconds}`;
  } else {
    headers['Cache-Control'] = 'no-store';
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export async function handleWorkerRequest(
  request: Request,
  env?: WorkerEnv,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const allowOrigin = resolveAllowedOrigin(request, env);

  if (request.method === 'OPTIONS') {
    if (!allowOrigin) return new Response(null, { status: 403 });
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': allowOrigin,
        'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (request.method !== 'GET' && request.method !== 'PUT') {
    return jsonResponse({ error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' }, 405, allowOrigin);
  }

  const reqOrigin = request.headers.get('Origin');
  let pathname = '';
  try {
    pathname = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
  } catch {
    // Malformed URLs fall through to the try/catch below for JSON 500 handling
  }

  // Allow direct non-CORS health checks (e.g., browser tab or curl with no Origin header) and
  // token-authenticated direct state API calls without emitting Access-Control-Allow-Origin,
  // while still blocking any disallowed Origin header.
  const isDirectHealthCheck =
    !reqOrigin && request.method === 'GET' && (pathname === '/' || pathname === '/api/health');
  const isDirectStateRequest = !reqOrigin && pathname === '/api/state';

  if (!allowOrigin && !isDirectHealthCheck && !isDirectStateRequest) {
    return jsonResponse(
      {
        error: 'Origin not allowed by ALLOWED_ORIGINS',
        code: 'CORS_FORBIDDEN',
      },
      403,
      null,
    );
  }

  try {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const syncConfigured = Boolean(env?.STATE_KV && env?.SYNC_TOKEN?.trim());

    if (path === '/api/state') {
      if (!syncConfigured || !env?.STATE_KV || !env?.SYNC_TOKEN?.trim()) {
        return jsonResponse(
          {
            error: 'Cloud sync is not configured on this Worker',
            code: 'SYNC_NOT_CONFIGURED',
          },
          501,
          allowOrigin,
        );
      }

      const providedToken = extractBearerToken(request);
      if (!providedToken || !(await constantTimeEqual(providedToken, env.SYNC_TOKEN.trim()))) {
        return jsonResponse(
          {
            error: 'Invalid or missing sync token',
            code: 'UNAUTHORIZED',
          },
          401,
          allowOrigin,
        );
      }

      if (request.method === 'GET') {
        const raw = await env.STATE_KV.get(STATE_KV_KEY);
        if (!raw) {
          return jsonResponse({ exists: false, updatedAt: null, state: null }, 200, allowOrigin, 0);
        }
        try {
          const stored = JSON.parse(raw) as { updatedAt?: unknown; state?: unknown };
          if (typeof stored.updatedAt !== 'number' || !isValidSyncStatePayload(stored.state)) {
            return jsonResponse({ exists: false, updatedAt: null, state: null }, 200, allowOrigin, 0);
          }
          return jsonResponse(
            { exists: true, updatedAt: stored.updatedAt, state: stored.state },
            200,
            allowOrigin,
            0,
          );
        } catch {
          return jsonResponse({ exists: false, updatedAt: null, state: null }, 200, allowOrigin, 0);
        }
      }

      // PUT /api/state
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > MAX_STATE_BODY_BYTES) {
        return jsonResponse(
          {
            error: `Synced state payload exceeds maximum size (${MAX_STATE_BODY_BYTES} bytes)`,
            code: 'PAYLOAD_TOO_LARGE',
          },
          413,
          allowOrigin,
        );
      }

      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        return jsonResponse(
          { error: 'Request body must be valid JSON', code: 'BAD_REQUEST' },
          400,
          allowOrigin,
        );
      }

      if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
        return jsonResponse(
          { error: 'Request body must be a JSON object', code: 'BAD_REQUEST' },
          400,
          allowOrigin,
        );
      }

      const bodyObj = parsedBody as { state?: unknown };
      if (!isValidSyncStatePayload(bodyObj.state)) {
        return jsonResponse(
          { error: 'Invalid stock-tracker sync state payload', code: 'BAD_REQUEST' },
          400,
          allowOrigin,
        );
      }

      const updatedAt = Date.now();
      await env.STATE_KV.put(STATE_KV_KEY, JSON.stringify({ updatedAt, state: bodyObj.state }));
      return jsonResponse({ ok: true, updatedAt }, 200, allowOrigin, 0);
    }

    if (request.method !== 'GET') {
      return jsonResponse({ error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' }, 405, allowOrigin);
    }

    if (path === '/api/health' || path === '/') {
      const probe = url.searchParams.get('probe') === '1';
      if (!probe) {
        return jsonResponse(
          { ok: true, service: 'stock-tracker-24h-proxy', version: '1.1.0', syncConfigured },
          200,
          allowOrigin,
          60,
        );
      }

      const outcome = await fetchYahooQuotes(['AAPL'], fetchFn);
      const sample = outcome.quotes[0];
      return jsonResponse(
        {
          ok: true,
          service: 'stock-tracker-24h-proxy',
          version: '1.1.0',
          syncConfigured,
          upstreamOk: Boolean(sample),
          upstreamSample: sample
            ? {
                symbol: sample.symbol,
                regularPrice: sample.regularPrice,
                overnightPrice: sample.overnightPrice,
                marketCap: sample.marketCap,
                peRatio: sample.peRatio,
                quoteSource: outcome.quoteSource,
              }
            : undefined,
          upstreamDetail: sample ? undefined : (outcome.upstreamError ?? 'Yahoo Finance returned no data'),
        },
        200,
        allowOrigin,
        0,
      );
    }

    if (path === '/api/quotes') {
      const raw = url.searchParams.get('symbols') ?? '';
      const symbols = raw
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      if (symbols.length === 0) {
        return jsonResponse(
          { error: 'Missing required `symbols` query parameter', code: 'BAD_REQUEST' },
          400,
          allowOrigin,
        );
      }
      if (symbols.some((sym) => !VALID_WORKER_SYMBOL.test(sym))) {
        return jsonResponse(
          { error: 'Invalid ticker symbol in `symbols` query parameter', code: 'BAD_REQUEST' },
          400,
          allowOrigin,
        );
      }
      const outcome = await fetchYahooQuotes(symbols, fetchFn);
      if (outcome.quotes.length === 0 && outcome.upstreamError && !outcome.notFound) {
        return jsonResponse(
          {
            error: 'Upstream Yahoo Finance quotes failed',
            code: 'UPSTREAM_ERROR',
            detail: outcome.upstreamError,
          },
          502,
          allowOrigin,
        );
      }
      return jsonResponse({ quotes: outcome.quotes }, 200, allowOrigin, 15);
    }

    if (path === '/api/chart') {
      const symbol = (url.searchParams.get('symbol') ?? '').trim().toUpperCase();
      const rangeParam = (url.searchParams.get('range') ?? '1D').trim().toUpperCase() as WorkerChartRange;
      if (!symbol) {
        return jsonResponse(
          { error: 'Missing required `symbol` query parameter', code: 'BAD_REQUEST' },
          400,
          allowOrigin,
        );
      }
      if (!VALID_WORKER_SYMBOL.test(symbol)) {
        return jsonResponse(
          { error: `Invalid ticker symbol: ${symbol}`, code: 'BAD_REQUEST' },
          400,
          allowOrigin,
        );
      }
      if (!VALID_RANGES.has(rangeParam)) {
        return jsonResponse(
          { error: `Unsupported range: ${rangeParam}`, code: 'BAD_REQUEST' },
          400,
          allowOrigin,
        );
      }
      const outcome = await fetchYahooChart(symbol, rangeParam, fetchFn);
      if (!outcome.chart) {
        if (outcome.notFound) {
          return jsonResponse(
            {
              error: `Symbol ${symbol} not found`,
              code: 'NOT_FOUND',
              detail: outcome.upstreamError,
            },
            404,
            allowOrigin,
          );
        }
        return jsonResponse(
          {
            error: `Chart unavailable for ${symbol}`,
            code: 'UPSTREAM_ERROR',
            detail: outcome.upstreamError ?? 'Upstream Yahoo Finance chart failed',
          },
          502,
          allowOrigin,
        );
      }
      return jsonResponse(outcome.chart, 200, allowOrigin, rangeParam === '1D' ? 20 : 120);
    }

    if (path === '/api/search') {
      const q = (url.searchParams.get('q') ?? '').trim();
      if (!q) {
        return jsonResponse({ results: [] }, 200, allowOrigin, 60);
      }
      const outcome = await fetchYahooSearch(q, fetchFn);
      if (outcome.upstreamError) {
        return jsonResponse(
          {
            error: 'Upstream Yahoo Finance search failed',
            code: 'UPSTREAM_ERROR',
            detail: outcome.upstreamError,
          },
          502,
          allowOrigin,
        );
      }
      return jsonResponse({ results: outcome.results }, 200, allowOrigin, 300);
    }

    return jsonResponse({ error: 'Not found', code: 'NOT_FOUND' }, 404, allowOrigin);
  } catch (err) {
    // Always return JSON with CORS headers on unexpected runtime exceptions so the browser can
    // show a clear diagnostic instead of an opaque CORS failure.
    return jsonResponse(
      {
        error: 'Cloudflare Worker internal error',
        code: 'INTERNAL_ERROR',
        detail: err instanceof Error ? err.message : String(err),
      },
      500,
      allowOrigin,
    );
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleWorkerRequest(request, env);
  },
};
