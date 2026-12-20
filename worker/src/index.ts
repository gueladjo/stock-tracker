import { fetchYahooChart, fetchYahooQuotes, fetchYahooSearch, type WorkerChartRange } from './yahoo';

export interface WorkerEnv {
  ALLOWED_ORIGINS?: string;
}

const VALID_RANGES = new Set<WorkerChartRange>(['1D', '5D', '1M', '6M', 'YTD', '1Y', '5Y', 'MAX']);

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
    headers['Access-Control-Allow-Methods'] = 'GET, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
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
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed' }, 405, allowOrigin);
  }

  if (!allowOrigin) {
    return jsonResponse({ error: 'Origin not allowed' }, 403, null);
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (path === '/api/health' || path === '/') {
    return jsonResponse(
      { ok: true, service: 'stock-tracker-24h-proxy', version: '1.0.0' },
      200,
      allowOrigin,
      60,
    );
  }

  if (path === '/api/quotes') {
    const raw = url.searchParams.get('symbols') ?? '';
    const symbols = raw
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (symbols.length === 0) {
      return jsonResponse({ error: 'Missing required `symbols` query parameter' }, 400, allowOrigin);
    }
    const quotes = await fetchYahooQuotes(symbols, fetchFn);
    return jsonResponse({ quotes }, 200, allowOrigin, 15);
  }

  if (path === '/api/chart') {
    const symbol = (url.searchParams.get('symbol') ?? '').trim().toUpperCase();
    const rangeParam = (url.searchParams.get('range') ?? '1D').trim().toUpperCase() as WorkerChartRange;
    if (!symbol) {
      return jsonResponse({ error: 'Missing required `symbol` query parameter' }, 400, allowOrigin);
    }
    if (!VALID_RANGES.has(rangeParam)) {
      return jsonResponse({ error: `Unsupported range: ${rangeParam}` }, 400, allowOrigin);
    }
    const chart = await fetchYahooChart(symbol, rangeParam, fetchFn);
    if (!chart) {
      return jsonResponse({ error: `No chart data available for ${symbol}` }, 404, allowOrigin);
    }
    return jsonResponse(chart, 200, allowOrigin, rangeParam === '1D' ? 20 : 120);
  }

  if (path === '/api/search') {
    const q = (url.searchParams.get('q') ?? '').trim();
    if (!q) {
      return jsonResponse({ results: [] }, 200, allowOrigin, 60);
    }
    const results = await fetchYahooSearch(q, fetchFn);
    return jsonResponse({ results }, 200, allowOrigin, 300);
  }

  return jsonResponse({ error: 'Not found' }, 404, allowOrigin);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleWorkerRequest(request, env);
  },
};
