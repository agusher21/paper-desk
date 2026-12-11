// Paper Desk core logic: momentum signal, risk flags, paper-trade math.
// Pure functions only, so the test suite can exercise every rule.

export interface TokenRow {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  priceUsd: number;
  change1hPct: number | null;
  change24hPct: number | null;
  change7dPct: number | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
  trending: boolean;
}

export type Signal = "Heating up" | "Cooling" | "Flat";

/**
 * Momentum signal from real CoinGecko numbers.
 * Heating up: 1h move is positive and the 24h trend agrees, or a strong
 * 1h jump on its own. Cooling is the mirror. Everything else is Flat.
 * The one-line reason is shown in the UI so the badge is never a mystery.
 */
export function momentumSignal(t: Pick<TokenRow, "change1hPct" | "change24hPct">): {
  signal: Signal;
  reason: string;
} {
  const h1 = t.change1hPct;
  const h24 = t.change24hPct;
  if (h1 === null || h24 === null) {
    return { signal: "Flat", reason: "Not enough recent data to call a direction." };
  }
  if (h1 >= 3 || (h1 >= 1 && h24 >= 5)) {
    return {
      signal: "Heating up",
      reason: `Up ${h1.toFixed(1)}% in the last hour and ${h24.toFixed(1)}% today.`,
    };
  }
  if (h1 <= -3 || (h1 <= -1 && h24 <= -5)) {
    return {
      signal: "Cooling",
      reason: `Down ${Math.abs(h1).toFixed(1)}% in the last hour and ${Math.abs(h24).toFixed(1)}% today.`,
    };
  }
  return {
    signal: "Flat",
    reason: `Moving sideways: ${h1 >= 0 ? "+" : ""}${h1.toFixed(1)}% in the last hour.`,
  };
}

/** Plain-language risk flags for one token. Empty list means none spotted. */
export function riskFlags(t: TokenRow): string[] {
  const flags: string[] = [];
  if (t.volume24hUsd !== null && t.volume24hUsd < 100_000) {
    flags.push("Thin trading: under $100k changed hands today, exits can slip.");
  }
  if (
    t.volume24hUsd !== null &&
    t.marketCapUsd !== null &&
    t.marketCapUsd > 0 &&
    t.volume24hUsd / t.marketCapUsd < 0.01
  ) {
    flags.push("Quiet for its size: daily volume is under 1% of market cap.");
  }
  if (t.marketCapUsd !== null && t.marketCapUsd < 10_000_000) {
    flags.push("Small market cap: under $10M, prices swing hard on small orders.");
  }
  if (t.change24hPct !== null && t.change24hPct <= -20) {
    flags.push("Sharp drop today: down 20% or more in 24 hours.");
  }
  if (t.change24hPct !== null && t.change24hPct >= 50) {
    flags.push("Vertical move today: up 50% or more, chasing here is risky.");
  }
  return flags;
}

// ---- Paper desk ----

export interface Position {
  tokenId: string;
  symbol: string;
  qty: number;
  entryPrice: number;
  stopLossPct: number | null; // e.g. 10 means exit if price falls 10% below entry
  takeProfitPct: number | null;
  openedAt: number;
}

export interface DeskState {
  cashUsd: number;
  startUsd: number;
  peakEquityUsd: number;
  positions: Position[];
  maxPositionPct: number; // position size cap, % of equity
  maxDrawdownPct: number; // guard: pause buys past this drawdown from peak
  alerts: PriceAlert[];
  history: TradeRecord[];
}

export interface PriceAlert {
  id: string;
  tokenId: string;
  symbol: string;
  targetUsd: number;
  direction: "above" | "below";
  createdAt: number;
}

export interface TradeRecord {
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  priceUsd: number;
  pnlUsd: number | null; // sells only
  note: string;
  at: number;
}

export function freshDesk(startUsd = 10_000): DeskState {
  return {
    cashUsd: startUsd,
    startUsd,
    peakEquityUsd: startUsd,
    positions: [],
    maxPositionPct: 20,
    maxDrawdownPct: 15,
    alerts: [],
    history: [],
  };
}

export function equityUsd(desk: DeskState, prices: Record<string, number>): number {
  let total = desk.cashUsd;
  for (const p of desk.positions) {
    const price = prices[p.tokenId] ?? p.entryPrice;
    total += p.qty * price;
  }
  return total;
}

export function drawdownPct(desk: DeskState, prices: Record<string, number>): number {
  const eq = equityUsd(desk, prices);
  if (desk.peakEquityUsd <= 0) return 0;
  return Math.max(0, ((desk.peakEquityUsd - eq) / desk.peakEquityUsd) * 100);
}

/** The drawdown guard: true when new paper buys are paused. */
export function buysPaused(desk: DeskState, prices: Record<string, number>): boolean {
  return drawdownPct(desk, prices) >= desk.maxDrawdownPct;
}

export type BuyCheck =
  | { ok: true; qty: number }
  | { ok: false; error: string };

/**
 * Validate a paper buy against cash, the position size cap and the
 * drawdown guard. This is the risk-control gate every buy passes through.
 */
export function checkBuy(
  desk: DeskState,
  prices: Record<string, number>,
  tokenId: string,
  priceUsd: number,
  spendUsd: number,
): BuyCheck {
  if (!Number.isFinite(spendUsd) || spendUsd <= 0) {
    return { ok: false, error: "Enter an amount above $0." };
  }
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    return { ok: false, error: "No live price for this token right now." };
  }
  if (buysPaused(desk, prices)) {
    return {
      ok: false,
      error: `Buys are paused: drawdown hit your ${desk.maxDrawdownPct}% guard. Sell or reset the desk to continue.`,
    };
  }
  if (spendUsd > desk.cashUsd) {
    return { ok: false, error: `Not enough paper cash. You have $${desk.cashUsd.toFixed(2)}.` };
  }
  const eq = equityUsd(desk, prices);
  const existing = desk.positions
    .filter((p) => p.tokenId === tokenId)
    .reduce((sum, p) => sum + p.qty * priceUsd, 0);
  const capUsd = (eq * desk.maxPositionPct) / 100;
  if (existing + spendUsd > capUsd) {
    return {
      ok: false,
      error: `Position cap is ${desk.maxPositionPct}% of your desk ($${capUsd.toFixed(0)}). This buy would put $${(existing + spendUsd).toFixed(0)} in one token.`,
    };
  }
  return { ok: true, qty: spendUsd / priceUsd };
}

export function applyBuy(
  desk: DeskState,
  token: { id: string; symbol: string },
  priceUsd: number,
  spendUsd: number,
  stopLossPct: number | null,
  takeProfitPct: number | null,
  now = Date.now(),
): DeskState {
  const qty = spendUsd / priceUsd;
  return {
    ...desk,
    cashUsd: desk.cashUsd - spendUsd,
    positions: [
      ...desk.positions,
      {
        tokenId: token.id,
        symbol: token.symbol,
        qty,
        entryPrice: priceUsd,
        stopLossPct,
        takeProfitPct,
        openedAt: now,
      },
    ],
    history: [
      { symbol: token.symbol, side: "buy" as const, qty, priceUsd, pnlUsd: null, note: "Paper buy", at: now },
      ...desk.history,
    ].slice(0, 30),
  };
}

export function positionPnl(p: Position, priceUsd: number): { pnlUsd: number; pnlPct: number } {
  const pnlUsd = (priceUsd - p.entryPrice) * p.qty;
  const pnlPct = p.entryPrice > 0 ? ((priceUsd - p.entryPrice) / p.entryPrice) * 100 : 0;
  return { pnlUsd, pnlPct };
}

/** Which exit rule, if any, a position has triggered at the given price. */
export function exitTrigger(p: Position, priceUsd: number): "stop-loss" | "take-profit" | null {
  const { pnlPct } = positionPnl(p, priceUsd);
  if (p.stopLossPct !== null && pnlPct <= -Math.abs(p.stopLossPct)) return "stop-loss";
  if (p.takeProfitPct !== null && pnlPct >= Math.abs(p.takeProfitPct)) return "take-profit";
  return null;
}

export function applySell(
  desk: DeskState,
  index: number,
  priceUsd: number,
  note: string,
  now = Date.now(),
): DeskState {
  const p = desk.positions[index];
  if (!p) return desk;
  const { pnlUsd } = positionPnl(p, priceUsd);
  return {
    ...desk,
    cashUsd: desk.cashUsd + p.qty * priceUsd,
    positions: desk.positions.filter((_, i) => i !== index),
    history: [
      { symbol: p.symbol, side: "sell" as const, qty: p.qty, priceUsd, pnlUsd, note, at: now },
      ...desk.history,
    ].slice(0, 30),
  };
}

/** Alerts whose target has been crossed at current prices. */
export function crossedAlerts(
  alerts: PriceAlert[],
  prices: Record<string, number>,
): PriceAlert[] {
  return alerts.filter((a) => {
    const price = prices[a.tokenId];
    if (price === undefined) return false;
    return a.direction === "above" ? price >= a.targetUsd : price <= a.targetUsd;
  });
}

export function fmtUsd(n: number | null, digits = 2): string {
  if (n === null || !Number.isFinite(n)) return "n/a";
  if (Math.abs(n) >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1_000) return `$${(n / 1_000).toFixed(1)}k`;
  return `$${n.toFixed(digits)}`;
}

export function fmtPrice(n: number): string {
  if (n >= 100) return `$${n.toFixed(2)}`;
  if (n >= 1) return `$${n.toFixed(3)}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toPrecision(3)}`;
}
