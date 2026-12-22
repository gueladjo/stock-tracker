import type { AssetClass, TradableInfo } from './types';

export const TRADABLES_CATALOG: readonly TradableInfo[] = [
  // US Equities (23/5 overnight eligible)
  {
    symbol: 'META',
    name: 'Meta Platforms Inc',
    exchange: 'NASDAQ',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['AMZN', 'MSFT', 'NVDA', 'AAPL', 'GOOGL', 'TSLA'],
  },
  {
    symbol: 'AMZN',
    name: 'Amazon.com Inc',
    exchange: 'NASDAQ',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['META', 'MSFT', 'GOOGL', 'AAPL', 'NVDA'],
  },
  {
    symbol: 'MSFT',
    name: 'Microsoft Corp',
    exchange: 'NASDAQ',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['AAPL', 'NVDA', 'GOOGL', 'AMZN', 'META'],
  },
  {
    symbol: 'NVDA',
    name: 'NVIDIA Corp',
    exchange: 'NASDAQ',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['AMD', 'MSFT', 'META', 'AAPL', 'TSLA'],
  },
  {
    symbol: 'AAPL',
    name: 'Apple Inc',
    exchange: 'NASDAQ',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['MSFT', 'GOOGL', 'AMZN', 'META', 'NVDA'],
  },
  {
    symbol: 'GOOGL',
    name: 'Alphabet Inc',
    exchange: 'NASDAQ',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['META', 'MSFT', 'AMZN', 'AAPL', 'NVDA'],
  },
  {
    symbol: 'TSLA',
    name: 'Tesla Inc',
    exchange: 'NASDAQ',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['NVDA', 'META', 'PLTR', 'AMD', 'AMZN'],
  },
  {
    symbol: 'AMD',
    name: 'Advanced Micro Devices Inc',
    exchange: 'NASDAQ',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['NVDA', 'MSFT', 'META', 'TSLA', 'QQQ'],
  },
  {
    symbol: 'NFLX',
    name: 'Netflix Inc',
    exchange: 'NASDAQ',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['META', 'AMZN', 'GOOGL', 'AAPL'],
  },
  {
    symbol: 'PLTR',
    name: 'Palantir Technologies Inc',
    exchange: 'NASDAQ',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['NVDA', 'TSLA', 'MSFT', 'AMD'],
  },
  {
    symbol: 'COIN',
    name: 'Coinbase Global Inc',
    exchange: 'NASDAQ',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['BTC-USD', 'ETH-USD', 'MSTR', 'IBIT', 'SOL-USD'],
  },
  {
    symbol: 'MSTR',
    name: 'Strategy Inc',
    exchange: 'NASDAQ',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['BTC-USD', 'COIN', 'IBIT', 'TSLA', 'NVDA'],
  },
  {
    symbol: 'JPM',
    name: 'JPMorgan Chase & Co',
    exchange: 'NYSE',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['BRK-B', 'SPY', 'MSFT', 'AAPL'],
  },
  {
    symbol: 'BRK-B',
    name: 'Berkshire Hathaway Inc',
    exchange: 'NYSE',
    assetClass: 'equity',
    currency: 'USD',
    supports24h: true,
    related: ['JPM', 'SPY', 'VOO', 'AAPL'],
  },

  // US ETFs (23/5 overnight eligible)
  {
    symbol: 'SPY',
    name: 'SPDR S&P 500 ETF Trust',
    exchange: 'NYSEARCA',
    assetClass: 'etf',
    currency: 'USD',
    supports24h: true,
    related: ['QQQ', 'VOO', 'IWM', '^GSPC', 'TLT'],
  },
  {
    symbol: 'QQQ',
    name: 'Invesco QQQ Trust',
    exchange: 'NASDAQ',
    assetClass: 'etf',
    currency: 'USD',
    supports24h: true,
    related: ['SPY', 'NVDA', 'MSFT', 'AAPL', '^IXIC'],
  },
  {
    symbol: 'VOO',
    name: 'Vanguard S&P 500 ETF',
    exchange: 'NYSEARCA',
    assetClass: 'etf',
    currency: 'USD',
    supports24h: true,
    related: ['SPY', 'QQQ', 'IWM', '^GSPC'],
  },
  {
    symbol: 'IWM',
    name: 'iShares Russell 2000 ETF',
    exchange: 'NYSEARCA',
    assetClass: 'etf',
    currency: 'USD',
    supports24h: true,
    related: ['SPY', 'QQQ', 'VOO', 'TLT'],
  },
  {
    symbol: 'GLD',
    name: 'SPDR Gold Shares',
    exchange: 'NYSEARCA',
    assetClass: 'etf',
    currency: 'USD',
    supports24h: true,
    related: ['GC=F', 'SI=F', 'TLT', 'BTC-USD', 'SPY'],
  },
  {
    symbol: 'IBIT',
    name: 'iShares Bitcoin Trust ETF',
    exchange: 'NASDAQ',
    assetClass: 'etf',
    currency: 'USD',
    supports24h: true,
    related: ['BTC-USD', 'MSTR', 'COIN', 'ETH-USD'],
  },
  {
    symbol: 'TLT',
    name: 'iShares 20+ Year Treasury Bond ETF',
    exchange: 'NASDAQ',
    assetClass: 'etf',
    currency: 'USD',
    supports24h: true,
    related: ['SPY', 'GLD', 'GC=F', 'IWM'],
  },

  // Cryptocurrencies (24/7)
  {
    symbol: 'BTC-USD',
    name: 'Bitcoin USD',
    exchange: 'CRYPTO',
    assetClass: 'crypto',
    currency: 'USD',
    supports24h: true,
    related: ['ETH-USD', 'SOL-USD', 'IBIT', 'COIN', 'MSTR'],
  },
  {
    symbol: 'ETH-USD',
    name: 'Ethereum USD',
    exchange: 'CRYPTO',
    assetClass: 'crypto',
    currency: 'USD',
    supports24h: true,
    related: ['BTC-USD', 'SOL-USD', 'XRP-USD', 'COIN'],
  },
  {
    symbol: 'SOL-USD',
    name: 'Solana USD',
    exchange: 'CRYPTO',
    assetClass: 'crypto',
    currency: 'USD',
    supports24h: true,
    related: ['BTC-USD', 'ETH-USD', 'DOGE-USD', 'XRP-USD'],
  },
  {
    symbol: 'XRP-USD',
    name: 'XRP USD',
    exchange: 'CRYPTO',
    assetClass: 'crypto',
    currency: 'USD',
    supports24h: true,
    related: ['BTC-USD', 'ETH-USD', 'SOL-USD', 'DOGE-USD'],
  },
  {
    symbol: 'DOGE-USD',
    name: 'Dogecoin USD',
    exchange: 'CRYPTO',
    assetClass: 'crypto',
    currency: 'USD',
    supports24h: true,
    related: ['BTC-USD', 'ETH-USD', 'SOL-USD', 'TSLA'],
  },

  // Major Indices, Commodities & FX
  {
    symbol: '^GSPC',
    name: 'S&P 500',
    exchange: 'INDEX',
    assetClass: 'index',
    currency: 'USD',
    supports24h: false,
    related: ['SPY', '^IXIC', '^DJI', 'QQQ'],
  },
  {
    symbol: '^IXIC',
    name: 'Nasdaq Composite',
    exchange: 'INDEX',
    assetClass: 'index',
    currency: 'USD',
    supports24h: false,
    related: ['QQQ', '^GSPC', '^DJI', 'NVDA'],
  },
  {
    symbol: '^DJI',
    name: 'Dow Jones Industrial Average',
    exchange: 'INDEX',
    assetClass: 'index',
    currency: 'USD',
    supports24h: false,
    related: ['^GSPC', '^IXIC', 'SPY', 'JPM'],
  },
  {
    symbol: 'GC=F',
    name: 'Gold Futures',
    exchange: 'COMEX',
    assetClass: 'commodity',
    currency: 'USD',
    supports24h: true,
    related: ['GLD', 'SI=F', 'BRN=F', 'BZ=F', 'CL=F', 'BTC-USD'],
  },
  {
    symbol: 'BRN=F',
    name: 'ICE Brent Crude Oil Futures',
    exchange: 'ICE',
    assetClass: 'commodity',
    currency: 'USD',
    supports24h: true,
    aliases: ['BRENT', 'CO1', 'LCO', 'UKOIL', 'ICE BRENT', 'OILPRICE'],
    related: ['BZ=F', 'CL=F', 'GC=F', 'SI=F', 'EURUSD=X', 'SPY'],
  },
  {
    symbol: 'BZ=F',
    name: 'Brent Crude Oil Futures',
    exchange: 'ICE',
    assetClass: 'commodity',
    currency: 'USD',
    supports24h: true,
    related: ['BRN=F', 'CL=F', 'GC=F', 'SI=F', 'EURUSD=X', 'SPY'],
  },
  {
    symbol: 'CL=F',
    name: 'Crude Oil WTI Futures',
    exchange: 'NYMEX',
    assetClass: 'commodity',
    currency: 'USD',
    supports24h: true,
    related: ['BRN=F', 'BZ=F', 'GC=F', 'SI=F', 'SPY', 'USDJPY=X'],
  },
  {
    symbol: 'SI=F',
    name: 'Silver Futures',
    exchange: 'COMEX',
    assetClass: 'commodity',
    currency: 'USD',
    supports24h: true,
    related: ['GC=F', 'GLD', 'CL=F'],
  },
  {
    symbol: 'EURUSD=X',
    name: 'EUR / USD',
    exchange: 'FX',
    assetClass: 'fx',
    currency: 'USD',
    supports24h: true,
    related: ['USDJPY=X', 'GC=F', 'BTC-USD', 'SPY'],
  },
  {
    symbol: 'USDJPY=X',
    name: 'USD / JPY',
    exchange: 'FX',
    assetClass: 'fx',
    currency: 'JPY',
    supports24h: true,
    related: ['EURUSD=X', 'GC=F', 'CL=F', '^GSPC'],
  },
];

export const DEFAULT_WATCHLIST_SYMBOLS: readonly string[] = [
  'META',
  'NVDA',
  'AAPL',
  'MSFT',
  'AMZN',
  'SPY',
  'BTC-USD',
  'BRN=F',
  'BZ=F',
  'GC=F',
];

const CATALOG_MAP = new Map<string, TradableInfo>(
  TRADABLES_CATALOG.map((item) => [item.symbol.toUpperCase(), item]),
);

/**
 * Canonical ticker symbol validator supporting US and international Yahoo Finance symbols
 * (e.g., `META`, `BRK-B`, `BTC-USD`, `^GSPC`, `GC=F`, `M&M.NS`, `OFFICIALTRUMP-USD`) while
 * rejecting whitespace, slashes, query/fragment delimiters, percent-encodings, and `.`/`..`.
 */
export const VALID_SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.\-=^&_]{0,23}$/;

export function normalizeSymbol(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidSymbol(raw: string): boolean {
  return VALID_SYMBOL_PATTERN.test(normalizeSymbol(raw));
}

export function inferAssetClassFromSymbol(symbol: string): AssetClass {
  const s = normalizeSymbol(symbol);
  if (s.endsWith('-USD') || s.endsWith('-USDT') || s.endsWith('-EUR')) return 'crypto';
  if (s.startsWith('^')) return 'index';
  if (s.endsWith('=X')) return 'fx';
  if (s.endsWith('=F')) return 'commodity';
  return 'equity';
}

export function lookupCatalogItem(symbol: string): TradableInfo | undefined {
  return CATALOG_MAP.get(normalizeSymbol(symbol));
}

export function fallbackTradableInfo(symbol: string): TradableInfo {
  const s = normalizeSymbol(symbol);
  const existing = CATALOG_MAP.get(s);
  if (existing) return existing;
  const assetClass = inferAssetClassFromSymbol(s);
  return {
    symbol: s,
    name: s,
    exchange:
      assetClass === 'crypto'
        ? 'CRYPTO'
        : assetClass === 'fx'
          ? 'FX'
          : assetClass === 'commodity'
            ? 'FUTURES'
            : assetClass === 'index'
              ? 'INDEX'
              : 'US',
    assetClass,
    currency: s.endsWith('JPY=X') ? 'JPY' : 'USD',
    supports24h: assetClass !== 'index',
  };
}

export function getRelatedSymbols(symbol: string): string[] {
  const item = lookupCatalogItem(symbol);
  if (item?.related && item.related.length > 0) {
    return [...item.related];
  }
  const cls = item?.assetClass ?? inferAssetClassFromSymbol(symbol);
  return TRADABLES_CATALOG.filter((t) => t.assetClass === cls && t.symbol !== normalizeSymbol(symbol))
    .slice(0, 6)
    .map((t) => t.symbol);
}

export function getCatalogByAssetClass(assetClass: AssetClass, limit = 10): TradableInfo[] {
  return TRADABLES_CATALOG.filter((item) => item.assetClass === assetClass).slice(0, limit);
}

/**
 * Deterministic ranked search over the built-in catalog.
 */
export function searchCatalog(query: string, limit = 12): TradableInfo[] {
  const q = query.trim().toUpperCase();
  if (!q) return TRADABLES_CATALOG.slice(0, limit);
  const tokens = q.split(/\s+/).filter(Boolean);

  const scored: { item: TradableInfo; score: number }[] = [];
  for (const item of TRADABLES_CATALOG) {
    const sym = item.symbol.toUpperCase();
    const name = item.name.toUpperCase();
    const exch = item.exchange.toUpperCase();
    const aliases = (item.aliases ?? []).map((alias) => alias.toUpperCase());
    let score = 0;
    if (sym === q) score = 100;
    else if (sym.startsWith(q)) score = 80;
    else if (aliases.some((alias) => alias === q)) score = 70;
    else if (sym.includes(q)) score = 60;
    else if (name.startsWith(q)) score = 50;
    else if (aliases.some((alias) => alias.startsWith(q))) score = 45;
    else if (name.includes(q)) score = 35;
    else if (aliases.some((alias) => alias.includes(q))) score = 30;
    else if (exch.includes(q)) score = 15;
    else if (tokens.length > 1) {
      const haystack = `${sym} ${name} ${exch} ${aliases.join(' ')}`;
      if (tokens.every((token) => haystack.includes(token))) {
        score = 25;
      }
    }
    if (score > 0) scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score || a.item.symbol.localeCompare(b.item.symbol));
  return scored.slice(0, limit).map((entry) => entry.item);
}
