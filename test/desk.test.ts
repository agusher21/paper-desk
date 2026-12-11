import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyBuy,
  applySell,
  buysPaused,
  checkBuy,
  crossedAlerts,
  equityUsd,
  exitTrigger,
  freshDesk,
  momentumSignal,
  positionPnl,
  riskFlags,
  type TokenRow,
} from "../src/lib/desk.ts";

const token = (over: Partial<TokenRow> = {}): TokenRow => ({
  id: "bonk",
  symbol: "BONK",
  name: "Bonk",
  image: null,
  priceUsd: 0.00002,
  change1hPct: 0.5,
  change24hPct: 2,
  change7dPct: 5,
  volume24hUsd: 50_000_000,
  marketCapUsd: 1_500_000_000,
  trending: false,
  ...over,
});

test("signal: strong hour heats up", () => {
  assert.equal(momentumSignal(token({ change1hPct: 4, change24hPct: 1 })).signal, "Heating up");
  assert.equal(momentumSignal(token({ change1hPct: 1.5, change24hPct: 8 })).signal, "Heating up");
});

test("signal: dropping hour cools down", () => {
  assert.equal(momentumSignal(token({ change1hPct: -4, change24hPct: -2 })).signal, "Cooling");
  assert.equal(momentumSignal(token({ change1hPct: -1.5, change24hPct: -9 })).signal, "Cooling");
});

test("signal: quiet or missing data is flat, with a reason", () => {
  const flat = momentumSignal(token({ change1hPct: 0.2, change24hPct: 1 }));
  assert.equal(flat.signal, "Flat");
  assert.ok(flat.reason.length > 0);
  assert.equal(momentumSignal(token({ change1hPct: null })).signal, "Flat");
});

test("risk flags catch thin, small, and vertical tokens", () => {
  assert.equal(riskFlags(token()).length, 0);
  assert.ok(riskFlags(token({ volume24hUsd: 50_000 })).some((f) => f.includes("Thin")));
  assert.ok(riskFlags(token({ marketCapUsd: 5_000_000 })).some((f) => f.includes("Small")));
  assert.ok(riskFlags(token({ change24hPct: -25 })).some((f) => f.includes("Sharp drop")));
  assert.ok(riskFlags(token({ change24hPct: 80 })).some((f) => f.includes("Vertical")));
});

test("buy gate: happy path returns quantity", () => {
  const desk = freshDesk(10_000);
  const check = checkBuy(desk, { bonk: 0.00002 }, "bonk", 0.00002, 500);
  assert.equal(check.ok, true);
  if (check.ok) assert.equal(Math.round(check.qty), 25_000_000);
});

test("buy gate: position cap blocks oversized buys", () => {
  const desk = freshDesk(10_000); // cap 20% = $2,000
  const check = checkBuy(desk, {}, "bonk", 1, 2_500);
  assert.equal(check.ok, false);
  if (!check.ok) assert.ok(check.error.includes("cap"));
});

test("buy gate: cash limit and bad amounts blocked", () => {
  const desk = freshDesk(100);
  desk.maxPositionPct = 100;
  assert.equal(checkBuy(desk, {}, "bonk", 1, 200).ok, false);
  assert.equal(checkBuy(desk, {}, "bonk", 1, 0).ok, false);
  assert.equal(checkBuy(desk, {}, "bonk", 0, 10).ok, false);
});

test("drawdown guard pauses buys past the limit", () => {
  let desk = freshDesk(10_000);
  desk = applyBuy(desk, { id: "bonk", symbol: "BONK" }, 1, 2_000, null, null);
  // Price halves: equity 9,000, drawdown 10% < 15% guard, still open.
  assert.equal(buysPaused(desk, { bonk: 0.5 }), false);
  // Price goes to zero on a bigger position: guard trips.
  let desk2 = freshDesk(10_000);
  desk2.maxPositionPct = 50;
  desk2 = applyBuy(desk2, { id: "bonk", symbol: "BONK" }, 1, 5_000, null, null);
  assert.equal(buysPaused(desk2, { bonk: 0.4 }), true);
  const check = checkBuy(desk2, { bonk: 0.4 }, "sol", 100, 100);
  assert.equal(check.ok, false);
  if (!check.ok) assert.ok(check.error.includes("paused"));
});

test("stop-loss and take-profit triggers", () => {
  const desk = applyBuy(freshDesk(), { id: "bonk", symbol: "BONK" }, 1, 500, 10, 25);
  const p = desk.positions[0];
  assert.equal(exitTrigger(p, 0.95), null);
  assert.equal(exitTrigger(p, 0.89), "stop-loss");
  assert.equal(exitTrigger(p, 1.26), "take-profit");
});

test("sell returns cash and records P&L", () => {
  let desk = applyBuy(freshDesk(10_000), { id: "bonk", symbol: "BONK" }, 1, 500, null, null);
  assert.equal(desk.cashUsd, 9_500);
  desk = applySell(desk, 0, 1.2, "Sold by hand");
  assert.equal(desk.positions.length, 0);
  assert.equal(Math.round(desk.cashUsd), 10_100);
  assert.equal(Math.round(desk.history[0].pnlUsd ?? 0), 100);
});

test("equity and position P&L math", () => {
  const desk = applyBuy(freshDesk(10_000), { id: "bonk", symbol: "BONK" }, 2, 1_000, null, null);
  assert.equal(equityUsd(desk, { bonk: 3 }), 10_500);
  const { pnlUsd, pnlPct } = positionPnl(desk.positions[0], 3);
  assert.equal(pnlUsd, 500);
  assert.equal(pnlPct, 50);
});

test("alerts cross in the right direction only", () => {
  const alerts = [
    { id: "a", tokenId: "bonk", symbol: "BONK", targetUsd: 2, direction: "above" as const, createdAt: 0 },
    { id: "b", tokenId: "bonk", symbol: "BONK", targetUsd: 0.5, direction: "below" as const, createdAt: 0 },
  ];
  assert.equal(crossedAlerts(alerts, { bonk: 1.5 }).length, 0);
  assert.deepEqual(crossedAlerts(alerts, { bonk: 2.1 }).map((a) => a.id), ["a"]);
  assert.deepEqual(crossedAlerts(alerts, { bonk: 0.4 }).map((a) => a.id), ["b"]);
  assert.equal(crossedAlerts(alerts, {}).length, 0);
});
