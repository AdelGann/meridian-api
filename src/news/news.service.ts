import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { XMLParser } from "fast-xml-parser";
import { PrismaService } from "../prisma/prisma.service";
import {
  ASSET_KEYWORDS,
  FEEDS,
  aggregateSentiment,
  analyzeSentiment,
  detectTag,
  sentimentLabel,
} from "./sentiment";

type ParsedFeedItem = {
  title: string;
  source: string;
  url: string;
  publishedAt: Date;
  tag: string;
};

function textOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (typeof v["#text"] === "string") return v["#text"].trim();
  }
  return "";
}

/** Ingesta RSS (CoinTelegraph/Decrypt/CryptoSlate) -> PostgreSQL (tabla News). */
@Injectable()
export class NewsService implements OnModuleInit, OnModuleDestroy {
  private readonly parser = new XMLParser({
    ignoreAttributes: true,
    processEntities: true,
  });
  private inflight: Promise<void> | null = null;
  private lastFetch = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    this.refreshIfStale().catch(() => {});
    const ms =
      Number(this.config.get<string>("NEWS_REFRESH_MS") ?? "300000") || 300000;
    this.timer = setInterval(() => {
      this.refreshIfStale(true).catch(() => {});
    }, Math.max(30_000, ms));
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private parseFeed(source: string, xml: string): ParsedFeedItem[] {
    const parsed = this.parser.parse(xml) as {
      rss?: {
        channel?: {
          item?: unknown;
        };
      };
    };
    const rawItems = parsed?.rss?.channel?.item;
    const items = Array.isArray(rawItems)
      ? rawItems
      : rawItems
        ? [rawItems]
        : [];
    const out: ParsedFeedItem[] = [];
    for (const raw of items) {
      const item = raw as Record<string, unknown>;
      const title = textOf(item?.title);
      if (!title) continue;
      const url = textOf(item?.link);
      let publishedAt = new Date(textOf(item?.pubDate));
      if (Number.isNaN(publishedAt.getTime())) publishedAt = new Date();
      out.push({
        title,
        source,
        url,
        publishedAt,
        tag: detectTag(title),
      });
    }
    return out;
  }

  private async fetchAllFeeds(): Promise<ParsedFeedItem[]> {
    const results = await Promise.allSettled(
      FEEDS.map(async ([source, url]) => {
        const res = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; Meridian/1.0)",
            Accept: "application/rss+xml, application/xml, text/xml, */*",
          },
          signal: AbortSignal.timeout(12000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const xml = await res.text();
        return this.parseFeed(source, xml);
      }),
    );
    const raw: ParsedFeedItem[] = [];
    const seen = new Set<string>();
    for (const result of results) {
      if (result.status !== "fulfilled") continue;
      for (const item of result.value) {
        const key = item.title.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        raw.push(item);
      }
    }
    raw.sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
    return raw;
  }

  private async persist(items: ParsedFeedItem[]): Promise<void> {
    const chunk = 50;
    for (let i = 0; i < items.length; i += chunk) {
      const batch = items.slice(i, i + chunk).map((it) => {
        const score = analyzeSentiment(it.title);
        const data = {
          source: it.source,
          url: it.url || null,
          publishedAt: it.publishedAt,
          tag: it.tag,
          score,
          sentiment: sentimentLabel(score),
        };
        return this.prisma.news.upsert({
          where: { title: it.title },
          create: { title: it.title, ...data },
          update: data,
        });
      });
      await this.prisma.$transaction(batch);
    }
  }

  private async refreshIfStale(force = false): Promise<void> {
    if (!force && Date.now() - this.lastFetch < 300_000) return;
    if (this.inflight) return this.inflight;

    this.inflight = (async () => {
      try {
        const items = await this.fetchAllFeeds();
        if (items.length) await this.persist(items);
        this.lastFetch = Date.now();
      } catch {
        this.lastFetch = Date.now();
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  private cutoff(days: number): Date {
    return new Date(Date.now() - days * 24 * 3600 * 1000);
  }

  private symbolCode(symbol?: string): string | null {
    if (!symbol) return null;
    const upper = symbol.toUpperCase();
    return upper.endsWith("USDT") ? upper.slice(0, -4) : upper;
  }

  async getNews(
    symbol?: string,
    days = 7,
    limit = 60,
  ): Promise<
    Array<{
      title: string;
      source: string;
      url: string;
      published_at: string;
      sentiment: string;
      score: number;
      tag: string;
    }>
  > {
    await this.refreshIfStale().catch(() => {});
    const safeDays = Math.min(90, Math.max(1, Math.trunc(Number(days) || 7)));
    const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 60)));
    const code = this.symbolCode(symbol);
    let rows;
    if (code) {
      const words = ASSET_KEYWORDS[code] ?? [code.toLowerCase()];
      const orFilters: Prisma.NewsWhereInput[] = [
        { tag: code },
        ...words.map((w) => ({
          title: { contains: w, mode: "insensitive" as const },
        })),
      ];
      rows = await this.prisma.news.findMany({
        where: {
          publishedAt: { gte: this.cutoff(safeDays) },
          OR: orFilters,
        },
        orderBy: { publishedAt: "desc" },
        take: safeLimit,
      });
      if (rows.length === 0) {
        rows = await this.prisma.news.findMany({
          where: {
            publishedAt: { gte: this.cutoff(safeDays) },
            tag: "MACRO",
          },
          orderBy: { publishedAt: "desc" },
          take: safeLimit,
        });
      }
    } else {
      rows = await this.prisma.news.findMany({
        where: { publishedAt: { gte: this.cutoff(safeDays) } },
        orderBy: { publishedAt: "desc" },
        take: safeLimit,
      });
    }
    return rows.map((r) => ({
      title: r.title,
      source: r.source,
      url: r.url ?? "",
      published_at: r.publishedAt.toISOString(),
      sentiment: r.sentiment,
      score: r.score,
      tag: r.tag,
    }));
  }

  async getFeatures(symbol?: string): Promise<{
    news_sentiment: number;
    news_count_24h: number;
    news_momentum: number;
  }> {
    await this.refreshIfStale().catch(() => {});
    const code = this.symbolCode(symbol);
    const rows = await this.prisma.news.findMany({
      where: {
        publishedAt: { gte: this.cutoff(7) },
        ...(code ? { tag: code } : {}),
      },
      orderBy: { publishedAt: "desc" },
      take: 100,
    });
    return aggregateSentiment(
      rows.map((r) => ({ title: r.title, publishedAt: r.publishedAt })),
      new Date(),
    );
  }

  analyze(text: string) {
    return { text, sentiment: analyzeSentiment(text) };
  }
}
