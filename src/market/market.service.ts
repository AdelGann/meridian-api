import { HttpException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

const BINANCE_KLINES_URL = "https://api.binance.com/api/v3/klines";
const BINANCE_EXCHANGE_INFO_URL = "https://api.binance.com/api/v3/exchangeInfo";
const BINANCE_TICKER_URL = "https://api.binance.com/api/v3/ticker/24hr";
const BINANCE_FUTURES_TICKER_URL = "https://fapi.binance.com/fapi/v1/ticker/24hr";

const STOCK_ASSETS = [
  "AAPL", "MSFT", "GOOGL", "AMZN", "NVDA", "META", "TSLA", "NFLX", "AMD", "JPM",
  "V", "MA", "WMT", "KO", "DIS", "NKE", "BA", "SPY", "QQQ", "DIA",
  "ES=F", "NQ=F", "YM=F", "GC=F", "CL=F", "SI=F", "EURUSD=X", "GBPUSD=X",
];

export type TickerOut = {
  symbol: string;
  baseAsset: string;
  price: number;
  change_24h: number;
  quoteVolume: number;
};

type BinanceKline = [number, string, string, string, string, string, ...unknown[]];

@Injectable()
export class MarketService {
  private stocksCache: { data: TickerOut[] | null; ts: number } = {
    data: null,
    ts: 0,
  };

  constructor(private readonly prisma: PrismaService) {}

  private async getJson(url: string, timeoutMs = 20000): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new HttpException(
        { detail: "Error consultando datos de mercado" },
        502,
      );
    }
    if (!res.ok) {
      throw new HttpException(
        { detail: `Upstream HTTP ${res.status}` },
        502,
      );
    }
    return res.json();
  }

  async fetchSymbols(quote = "USDT") {
    const data = (await this.getJson(BINANCE_EXCHANGE_INFO_URL)) as {
      symbols?: Array<{
        status?: string;
        quoteAsset?: string;
        symbol?: string;
        baseAsset?: string;
      }>;
    };
    const symbols = (data.symbols ?? [])
      .filter((s) => s.status === "TRADING" && s.quoteAsset === quote)
      .map((s) => ({
        symbol: s.symbol,
        baseAsset: s.baseAsset,
        quoteAsset: s.quoteAsset,
      }));
    symbols.sort((a, b) =>
      String(a.baseAsset).localeCompare(String(b.baseAsset)),
    );
    return symbols;
  }

  async fetchTickers(quote = "USDT"): Promise<TickerOut[]> {
    const data = (await this.getJson(BINANCE_TICKER_URL)) as Array<{
      symbol?: string;
      lastPrice?: string;
      priceChangePercent?: string;
      quoteVolume?: string;
    }>;
    const tickers = data
      .filter((t) => {
        const sym = t.symbol ?? "";
        return !quote || sym.endsWith(quote);
      })
      .map((t) => {
        const sym = t.symbol ?? "";
        return {
          symbol: sym,
          baseAsset: quote ? sym.slice(0, -quote.length) : sym,
          price: Number(t.lastPrice ?? 0),
          change_24h: Number(t.priceChangePercent ?? 0),
          quoteVolume: Number(t.quoteVolume ?? 0),
        };
      });
    tickers.sort((a, b) => a.baseAsset.localeCompare(b.baseAsset));
    return tickers;
  }

  async fetchFuturesTickers(quote = "USDT"): Promise<TickerOut[]> {
    const data = (await this.getJson(BINANCE_FUTURES_TICKER_URL)) as Array<{
      symbol?: string;
      lastPrice?: string;
      priceChangePercent?: string;
      quoteVolume?: string;
    }>;
    const tickers = data
      .filter((t) => {
        const sym = t.symbol ?? "";
        if (sym.includes("_")) return false;
        return !quote || sym.endsWith(quote);
      })
      .map((t) => {
        const sym = t.symbol ?? "";
        return {
          symbol: sym,
          baseAsset: quote ? sym.slice(0, -quote.length) : sym,
          price: Number(t.lastPrice ?? 0),
          change_24h: Number(t.priceChangePercent ?? 0),
          quoteVolume: Number(t.quoteVolume ?? 0),
        };
      });
    tickers.sort((a, b) => a.baseAsset.localeCompare(b.baseAsset));
    return tickers;
  }

  async fetchStocks(): Promise<TickerOut[]> {
    const now = Date.now();
    if (this.stocksCache.data && now - this.stocksCache.ts < 300_000) {
      return this.stocksCache.data;
    }

    const results = await Promise.all(
      STOCK_ASSETS.map(async (t): Promise<TickerOut | null> => {
        try {
          const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
            t,
          )}?range=5d&interval=1d`;
          const res = await fetch(url, {
            headers: {
              "User-Agent": "Mozilla/5.0 (compatible; Meridian/1.0)",
              Accept: "application/json",
            },
            signal: AbortSignal.timeout(12000),
          });
          if (!res.ok) return null;
          const json = (await res.json()) as {
            chart?: {
              result?: Array<{
                meta?: {
                  regularMarketPrice?: number;
                  chartPreviousClose?: number;
                };
                indicators?: { quote?: Array<{ close?: Array<number | null> }> };
              }>;
            };
          };
          const result = json?.chart?.result?.[0];
          if (!result) return null;
          const closes = (result.indicators?.quote?.[0]?.close ?? []).filter(
            (x): x is number => typeof x === "number" && Number.isFinite(x),
          );
          const price =
            typeof result.meta?.regularMarketPrice === "number"
              ? result.meta.regularMarketPrice
              : closes[closes.length - 1];
          const prev =
            closes.length >= 2
              ? closes[closes.length - 2]
              : result.meta?.chartPreviousClose;
          if (price == null || prev == null) return null;
          const change = prev ? ((price - prev) / prev) * 100 : 0;
          return {
            symbol: t,
            baseAsset: t.replace("=X", "").replace("=F", ""),
            price: Math.round(price * 10000) / 10000,
            change_24h: Math.round(change * 10000) / 10000,
            quoteVolume: 0,
          };
        } catch {
          return null;
        }
      }),
    );

    const data = results
      .filter((x): x is TickerOut => x !== null)
      .sort((a, b) => a.baseAsset.localeCompare(b.baseAsset));
    if (data.length) {
      this.stocksCache = { data, ts: now };
      return data;
    }
    return this.stocksCache.data ?? [];
  }

  async fetchAndStore(
    symbol: string,
    interval = "1d",
    limit = 500,
  ): Promise<number> {
    const safeLimit = Math.min(1000, Math.max(1, Math.trunc(Number(limit) || 500)));
    const params = new URLSearchParams({
      symbol,
      interval,
      limit: String(safeLimit),
    });
    const raw = (await this.getJson(
      `${BINANCE_KLINES_URL}?${params.toString()}`,
      15000,
    )) as BinanceKline[];
    const candles = raw.map((k) => ({
      openTime: new Date(Number(k[0])),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
    }));

    const chunk = 100;
    for (let i = 0; i < candles.length; i += chunk) {
      const batch = candles.slice(i, i + chunk).map((c) =>
        this.prisma.candle.upsert({
          where: {
            symbol_interval_openTime: {
              symbol,
              interval,
              openTime: c.openTime,
            },
          },
          create: { symbol, interval, ...c },
          update: {
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume: c.volume,
          },
        }),
      );
      await this.prisma.$transaction(batch);
    }
    return candles.length;
  }

  async listCandles(symbol: string, interval = "1d", limit = 100) {
    const safeLimit = Math.min(5000, Math.max(1, Math.trunc(Number(limit) || 100)));
    const candles = await this.prisma.candle.findMany({
      where: { symbol, interval },
      orderBy: { openTime: "desc" },
      take: safeLimit,
    });
    return candles.reverse().map((c) => ({
      symbol: c.symbol,
      interval: c.interval,
      openTime: c.openTime,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    }));
  }
}
