import {
  Body,
  Controller,
  Get,
  HttpException,
  Post,
  Query,
} from "@nestjs/common";
import { MarketService } from "./market.service";

@Controller("market")
export class MarketController {
  constructor(private readonly market: MarketService) {}

  @Get("symbols")
  listSymbols(@Query("quote") quote?: string) {
    return this.market.fetchSymbols(quote || "USDT");
  }

  @Get("tickers")
  listTickers(@Query("quote") quote?: string) {
    return this.market.fetchTickers(quote || "USDT");
  }

  @Get("futures")
  listFutures(@Query("quote") quote?: string) {
    return this.market.fetchFuturesTickers(quote || "USDT");
  }

  @Get("stocks")
  listStocks() {
    return this.market.fetchStocks();
  }

  @Post("candles/fetch")
  async fetchCandles(
    @Body() body: { symbol?: string; interval?: string; limit?: number },
  ) {
    const symbol = String(body?.symbol ?? "").trim().toUpperCase();
    if (!symbol) {
      throw new HttpException({ detail: "symbol requerido" }, 422);
    }
    const interval = String(body?.interval ?? "1d").trim() || "1d";
    const limit = Number(body?.limit ?? 500) || 500;
    const stored = await this.market.fetchAndStore(symbol, interval, limit);
    return { symbol, interval, stored };
  }

  @Get("candles")
  listCandles(
    @Query("symbol") symbol?: string,
    @Query("interval") interval?: string,
    @Query("limit") limit?: string,
  ) {
    if (!symbol) {
      throw new HttpException({ detail: "symbol requerido" }, 422);
    }
    return this.market.listCandles(
      symbol,
      interval || "1d",
      Number(limit ?? 100) || 100,
    );
  }
}
