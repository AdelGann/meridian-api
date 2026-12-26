import { Controller, Get, Query } from "@nestjs/common";
import { NewsService } from "./news.service";

@Controller("ml")
export class NewsController {
  constructor(private readonly news: NewsService) {}

  @Get("sentiment")
  sentiment(@Query("text") text?: string) {
    return this.news.analyze(String(text ?? ""));
  }

  @Get("news")
  list(
    @Query("symbol") symbol?: string,
    @Query("days") days?: string,
    @Query("limit") limit?: string,
  ) {
    return this.news.getNews(
      symbol,
      Number(days ?? 7) || 7,
      Number(limit ?? 60) || 60,
    );
  }

  @Get("news/features")
  features(@Query("symbol") symbol?: string) {
    return this.news.getFeatures(symbol);
  }
}
