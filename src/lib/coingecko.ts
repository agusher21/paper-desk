// CoinGecko data layer for Paper Desk.
//
// Two modes, chosen by environment, never by hardcoded keys:
//   - COINGECKO_API_KEY set -> Pro API (pro-api.coingecko.com) with the
//     x-cg-pro-api-key header and much higher rate limits.
//   - No key -> public API. Responses are cached in memory (60s for the
//     screener, 5 min for charts) and the last good snapshot is served
//     if CoinGecko rate-limits us, so the desk never goes blank.
//
// Solana integration: the screener is the Solana ecosystem category, and
// every token shown trades on Solana. Prices, volume, market cap and
// charts are all CoinGecko market data.

import type { TokenRow } from "./desk";

const PUBLIC_BASE = "https://api.coingecko.com/api/v3";
const PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const UA = "PaperDesk/0.1 (Long Tail hackathon entry; contact: tonibanzai05@gmail.com)";

// Stablecoins and wrapped majors are not long-tail trades. Keep them out
// of the screener so the list stays useful.
const EXCLUDE = new Set([
  "tether", "usd-coin", "dai", "first-digital-usd", "ethena-usde",
  "paypal-usd", "usdd", "frax", "true-usd", "paxos-standard",
  "wrapped-bitcoin", "wrapped-ether", "wrapped-solana", "staked-sol",
  "jito-staked-sol", "marinade-staked-sol", "binance-bridged-usdt-bnb-smart-chain",
]);

// The desk universe: Solana-native tokens people actually trade, from
// SOL down to small long-tail names. The raw solana-ecosystem category
// is polluted with bridged majors (LINK, AAVE, wrapped BTC), so the desk
// tracks this curated list and lets live CoinGecko data rank it.
const UNIVERSE = [
  "solana", "bonk", "dogwifcoin", "popcat", "cat-in-a-dogs-world",
  "jupiter-exchange-solana", "raydium", "pyth-network",
  "jito-governance-token", "orca", "drift-protocol", "kamino", "tensor",
  "wormhole", "zeus-network", "book-of-meme", "myro", "samoyedcoin",
  "fartcoin", "ai16z", "goatseus-maximus", "peanut-the-squirrel",
  "moo-deng", "just-a-chill-guy", "pump-fun", "official-trump", "grass",
  "helium", "render-token", "wen-4", "ponke", "retardio", "mother-iggy",
  "arc", "swarms", "griffain", "ai-rig-complex",
];

function baseAndHeaders(): { base: string; headers: Record<string, string>; mode: "public" | "pro" } {
  const key = process.env.COINGECKO_API_KEY;
  if (key) {
    return { base: PRO_BASE, headers: { "x-cg-pro-api-key": key, "User-Agent": UA }, mode: "pro" };
  }
  return { base: PUBLIC_BASE, headers: { "User-Agent": UA }, mode: "public" };
}

interface CacheEntry {
  at: number;
  data: unknown;
}
const cache = new Map<string, CacheEntry>();

async function cgGet(path: string, ttlMs: number): Promise<{ data: unknown; stale: boolean }> {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttlMs) return { data: hit.data, stale: false };
  const { base, headers } = baseAndHeaders();
  try {
    const res = await fetch(`${base}${path}`, { headers, cache: "no-store" });
    if (res.status === 429 && hit) return { data: hit.data, stale: true };
    if (!res.ok) {
      if (hit) return { data: hit.data, stale: true };
      throw new Error(`COINGECKO_ERROR_${res.status}`);
    }
    const data = (await res.json()) as unknown;
    cache.set(path, { at: Date.now(), data });
    return { data, stale: false };
  } catch (err) {
    if (hit) return { data: hit.data, stale: true };
    throw err;
  }
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

export interface ScreenerResult {
  mode: "public" | "pro";
  stale: boolean;
  fetchedAt: number;
  tokens: TokenRow[];
}

/**
 * Live screener: Solana ecosystem tokens ordered by 24h volume, merged
 * with the trending list so hot tokens carry a Trending badge.
 */
export async function fetchScreener(): Promise<ScreenerResult> {
  const { mode } = baseAndHeaders();
  const marketsPath =
    `/coins/markets?vs_currency=usd&ids=${UNIVERSE.join(",")}&order=volume_desc` +
    "&per_page=60&page=1&price_change_percentage=1h,24h,7d";
  const [markets, trending] = await Promise.all([
    cgGet(marketsPath, 60_000),
    cgGet("/search/trending", 5 * 60_000).catch(() => ({ data: null, stale: true })),
  ]);

  const trendingIds = new Set<string>();
  const tData = trending.data as { coins?: Array<{ item?: { id?: string } }> } | null;
  for (const c of tData?.coins ?? []) {
    if (c.item?.id) trendingIds.add(c.item.id);
  }

  const rows = Array.isArray(markets.data) ? (markets.data as Array<Record<string, unknown>>) : [];
  const tokens: TokenRow[] = [];
  for (const r of rows) {
    const id = String(r.id ?? "");
    if (!id || EXCLUDE.has(id)) continue;
    const price = num(r.current_price);
    if (price === null || price <= 0) continue;
    // Stablecoin heuristic: pinned to $1 with almost no daily move.
    const ch24 = num(r.price_change_percentage_24h);
    if (Math.abs(price - 1) < 0.02 && ch24 !== null && Math.abs(ch24) < 0.5) continue;
    // Long-tail desk: skip mega caps (bridged majors), keep SOL as anchor.
    const mcap = num(r.market_cap);
    if (id !== "solana" && mcap !== null && mcap > 8_000_000_000) continue;
    tokens.push({
      id,
      symbol: String(r.symbol ?? "").toUpperCase(),
      name: String(r.name ?? id),
      image: typeof r.image === "string" ? r.image : null,
      priceUsd: price,
      change1hPct: num(r.price_change_percentage_1h_in_currency),
      change24hPct: num(r.price_change_percentage_24h_in_currency) ?? num(r.price_change_percentage_24h),
      change7dPct: num(r.price_change_percentage_7d_in_currency),
      volume24hUsd: num(r.total_volume),
      marketCapUsd: num(r.market_cap),
      trending: trendingIds.has(id),
    });
    if (tokens.length >= 24) break;
  }
  return { mode, stale: markets.stale, fetchedAt: Date.now(), tokens };
}

export interface ChartResult {
  stale: boolean;
  points: Array<{ t: number; price: number }>;
}

/** 7-day price chart for one token, downsampled for a clean sparkline. */
export async function fetchChart(id: string): Promise<ChartResult> {
  const { data, stale } = await cgGet(
    `/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=7`,
    5 * 60_000,
  );
  const prices = (data as { prices?: Array<[number, number]> } | null)?.prices ?? [];
  const step = Math.max(1, Math.floor(prices.length / 120));
  const points = prices
    .filter((_, i) => i % step === 0 || i === prices.length - 1)
    .map(([t, price]) => ({ t, price }));
  return { stale, points };
}
