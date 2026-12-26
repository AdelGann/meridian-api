export const FEEDS: Array<[string, string]> = [
  ["CoinTelegraph", "https://cointelegraph.com/rss"],
  ["Decrypt", "https://decrypt.co/feed"],
  ["CryptoSlate", "https://cryptoslate.com/feed/"],
];

export const ASSET_KEYWORDS: Record<string, string[]> = {
  BTC: ["bitcoin", "btc"],
  ETH: ["ethereum", "ether", "eth"],
  SOL: ["solana", "sol"],
  LINK: ["chainlink", "link"],
  AVAX: ["avalanche", "avax"],
  BNB: ["bnb", "binance coin"],
};

const POSITIVE_WORDS = [
  "rally", "surge", "soar", "bullish", "breakout", "record", "gain", "adoption",
  "partnership", "upgrade", "approve", "approval", "launch", "institutional",
  "accumulation", "all-time high", "milestone",
];

const NEGATIVE_WORDS = [
  "crash", "plunge", "drop", "bearish", "breakdown", "hack", "ban", "lawsuit",
  "sec", "sell-off", "selloff", "fear", "downgrade", "regulate", "regulation",
  "loss", "liquidat", "collapse", "warning",
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function detectTag(title: string): string {
  const text = title.toLowerCase();
  for (const [code, words] of Object.entries(ASSET_KEYWORDS)) {
    for (const w of words) {
      if (new RegExp(`\\b${escapeRegExp(w)}\\b`).test(text)) return code;
    }
  }
  return "MACRO";
}

export function analyzeSentiment(title: string): number {
  const text = title.toLowerCase();
  const pos = POSITIVE_WORDS.filter((w) => text.includes(w)).length;
  const neg = NEGATIVE_WORDS.filter((w) => text.includes(w)).length;
  if (pos > neg) return 1;
  if (neg > pos) return -1;
  return 0;
}

export function sentimentLabel(score: number): string {
  if (score > 0) return "positivo";
  if (score < 0) return "negativo";
  return "neutral";
}

export function aggregateSentiment(
  items: Array<{ title: string; publishedAt: Date }>,
  asOf: Date,
): { news_sentiment: number; news_count_24h: number; news_momentum: number } {
  const now = asOf.getTime();
  const h24 = 24 * 3600 * 1000;
  const h48 = 48 * 3600 * 1000;
  const past = items.filter((n) => n.publishedAt.getTime() <= now);
  const last24 = past.filter((n) => n.publishedAt.getTime() >= now - h24);
  const prev24 = past.filter(
    (n) =>
      n.publishedAt.getTime() >= now - h48 &&
      n.publishedAt.getTime() < now - h24,
  );
  const avg = (list: Array<{ title: string }>) =>
    list.length
      ? list.reduce((sum, n) => sum + analyzeSentiment(n.title), 0) /
        list.length
      : 0;
  const round4 = (x: number) => Math.round(x * 10000) / 10000;
  return {
    news_sentiment: round4(avg(last24)),
    news_count_24h: last24.length,
    news_momentum: round4(avg(last24) - avg(prev24)),
  };
}
