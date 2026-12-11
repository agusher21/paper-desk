"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyBuy,
  applySell,
  buysPaused,
  checkBuy,
  crossedAlerts,
  drawdownPct,
  equityUsd,
  exitTrigger,
  fmtPrice,
  fmtUsd,
  freshDesk,
  momentumSignal,
  positionPnl,
  riskFlags,
  type DeskState,
  type TokenRow,
} from "@/lib/desk";

interface ScreenerResponse {
  mode: "public" | "pro";
  stale: boolean;
  fetchedAt: number;
  tokens: TokenRow[];
}

type Filter = "all" | "Heating up" | "Cooling" | "trending";

const DESK_KEY = "paper-desk-v1";

function pctText(v: number | null): string {
  if (v === null) return "n/a";
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
}
function pctClass(v: number | null): string {
  if (v === null || Math.abs(v) < 0.05) return "pct flat";
  return v > 0 ? "pct up" : "pct down";
}

export default function Home() {
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [stale, setStale] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [chart, setChart] = useState<Array<{ t: number; price: number }>>([]);
  const [desk, setDesk] = useState<DeskState>(() => freshDesk());
  const [spend, setSpend] = useState("500");
  const [stopLoss, setStopLoss] = useState("10");
  const [takeProfit, setTakeProfit] = useState("25");
  const [alertPrice, setAlertPrice] = useState("");
  const [formMsg, setFormMsg] = useState<{ kind: "error" | "ok"; text: string } | null>(null);
  const [toasts, setToasts] = useState<Array<{ id: number; text: string }>>([]);
  const deskLoaded = useRef(false);

  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 7000);
  }, []);

  // Load saved desk once.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(DESK_KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time localStorage hydration
      if (raw) setDesk({ ...freshDesk(), ...(JSON.parse(raw) as DeskState) });
    } catch {
      // corrupted save: start fresh
    }
    deskLoaded.current = true;
  }, []);

  // Persist desk.
  useEffect(() => {
    if (!deskLoaded.current) return;
    try {
      localStorage.setItem(DESK_KEY, JSON.stringify(desk));
    } catch {
      // storage full or blocked: desk still works in memory
    }
  }, [desk]);

  const loadScreener = useCallback(async () => {
    try {
      const res = await fetch("/api/screener");
      if (!res.ok) throw new Error("bad response");
      const data = (await res.json()) as ScreenerResponse;
      setTokens(data.tokens);
      setStale(data.stale);
      setLoadError(null);
      setSelectedId((prev) => prev ?? data.tokens[0]?.id ?? null);
    } catch {
      setLoadError("CoinGecko is not answering right now. Retrying every minute.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch, then interval polling
    void loadScreener();
    const iv = setInterval(() => void loadScreener(), 60_000);
    return () => clearInterval(iv);
  }, [loadScreener]);

  const prices = useMemo(() => {
    const map: Record<string, number> = {};
    for (const t of tokens) map[t.id] = t.priceUsd;
    return map;
  }, [tokens]);

  const selected = tokens.find((t) => t.id === selectedId) ?? tokens[0] ?? null;

  // Chart for the selected token.
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    fetch(`/api/chart?id=${encodeURIComponent(selected.id)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("chart"))))
      .then((d: { points: Array<{ t: number; price: number }> }) => {
        if (!cancelled) setChart(d.points);
      })
      .catch(() => {
        if (!cancelled) setChart([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  // Risk engine: on every price refresh, fire stop-loss / take-profit
  // exits and price alerts. This is the guard doing its job in the open.
  useEffect(() => {
    if (tokens.length === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- risk engine reacts to external price updates
    setDesk((prev) => {
      let next = prev;
      // Track peak equity for the drawdown guard.
      const eq = equityUsd(next, prices);
      if (eq > next.peakEquityUsd) next = { ...next, peakEquityUsd: eq };
      // Exits, highest index first so removals do not shift targets.
      for (let i = next.positions.length - 1; i >= 0; i--) {
        const p = next.positions[i];
        const price = prices[p.tokenId];
        if (price === undefined) continue;
        const trigger = exitTrigger(p, price);
        if (trigger) {
          const { pnlUsd } = positionPnl(p, price);
          next = applySell(next, i, price, trigger === "stop-loss" ? "Stop-loss hit" : "Take-profit hit");
          toast(
            `${trigger === "stop-loss" ? "Stop-loss" : "Take-profit"} sold your ${p.symbol} paper position at ${fmtPrice(price)} (${pnlUsd >= 0 ? "+" : ""}$${pnlUsd.toFixed(2)}).`,
          );
        }
      }
      const crossed = crossedAlerts(next.alerts, prices);
      if (crossed.length > 0) {
        for (const a of crossed) {
          toast(`Price alert: ${a.symbol} is ${a.direction} ${fmtPrice(a.targetUsd)} (now ${fmtPrice(prices[a.tokenId])}).`);
        }
        const crossedIds = new Set(crossed.map((a) => a.id));
        next = { ...next, alerts: next.alerts.filter((a) => !crossedIds.has(a.id)) };
      }
      return next;
    });
  }, [tokens, prices, toast]);

  const visible = tokens.filter((t) => {
    if (filter === "all") return true;
    if (filter === "trending") return t.trending;
    return momentumSignal(t).signal === filter;
  });

  const equity = equityUsd(desk, prices);
  const dd = drawdownPct(desk, prices);
  const paused = buysPaused(desk, prices);
  const totalPnl = equity - desk.startUsd;

  function doBuy() {
    if (!selected) return;
    const spendUsd = Number(spend);
    const check = checkBuy(desk, prices, selected.id, selected.priceUsd, spendUsd);
    if (!check.ok) {
      setFormMsg({ kind: "error", text: check.error });
      return;
    }
    const sl = stopLoss.trim() === "" ? null : Math.abs(Number(stopLoss));
    const tp = takeProfit.trim() === "" ? null : Math.abs(Number(takeProfit));
    setDesk((d) => applyBuy(d, selected, selected.priceUsd, spendUsd, sl, tp));
    setFormMsg({
      kind: "ok",
      text: `Paper bought ${check.qty.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${selected.symbol} for $${spendUsd.toFixed(2)} at ${fmtPrice(selected.priceUsd)}.`,
    });
  }

  function doSell(index: number) {
    const p = desk.positions[index];
    const price = prices[p.tokenId] ?? p.entryPrice;
    const { pnlUsd } = positionPnl(p, price);
    setDesk((d) => applySell(d, index, price, "Sold by hand"));
    toast(`Sold ${p.symbol} paper position (${pnlUsd >= 0 ? "+" : ""}$${pnlUsd.toFixed(2)}).`);
  }

  function doAlert() {
    if (!selected) return;
    const target = Number(alertPrice);
    if (!Number.isFinite(target) || target <= 0) {
      setFormMsg({ kind: "error", text: "Enter an alert price above $0." });
      return;
    }
    const direction = target >= selected.priceUsd ? "above" : "below";
    setDesk((d) => ({
      ...d,
      alerts: [
        ...d.alerts,
        {
          id: `${Date.now()}-${Math.random()}`,
          tokenId: selected.id,
          symbol: selected.symbol,
          targetUsd: target,
          direction,
          createdAt: Date.now(),
        },
      ],
    }));
    setAlertPrice("");
    setFormMsg({ kind: "ok", text: `Alert set: tell me when ${selected.symbol} goes ${direction} ${fmtPrice(target)}.` });
  }

  const selSignal = selected ? momentumSignal(selected) : null;
  const selFlags = selected ? riskFlags(selected) : [];
  const chartPath = useMemo(() => {
    if (chart.length < 2) return "";
    const w = 640;
    const h = 150;
    const min = Math.min(...chart.map((p) => p.price));
    const max = Math.max(...chart.map((p) => p.price));
    const span = max - min || 1;
    return chart
      .map((p, i) => {
        const x = (i / (chart.length - 1)) * w;
        const y = h - 8 - ((p.price - min) / span) * (h - 16);
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [chart]);
  const chartUp = chart.length >= 2 && chart[chart.length - 1].price >= chart[0].price;

  return (
    <>
      <header className="topbar">
        <h1>
          Paper <span className="desk">Desk</span>
        </h1>
        <span className="tag">Practice trading Solana long-tail tokens. Fake money, real prices, real risk rules.</span>
        <span className="live">
          <span className={stale ? "dot stale" : "dot"} />
          {loadError ? "Reconnecting" : stale ? "Showing last good data" : "Live, refreshes every minute"}
        </span>
      </header>

      <main className="layout">
        {/* Zone 1: screener */}
        <section className="panel" aria-label="Token screener">
          <h2>Screener</h2>
          <p className="hint">Solana tokens by trading volume. The badge is momentum from the last hour and day.</p>
          <div className="filters">
            {(
              [
                ["all", "All"],
                ["Heating up", "Heating up"],
                ["Cooling", "Cooling"],
                ["trending", "Trending"],
              ] as Array<[Filter, string]>
            ).map(([key, label]) => (
              <button key={key} className={filter === key ? "chip on" : "chip"} onClick={() => setFilter(key)}>
                {label}
              </button>
            ))}
          </div>
          {tokens.length === 0 ? (
            <p className="loading">{loadError ?? "Loading live Solana tokens from CoinGecko..."}</p>
          ) : (
            <div className="rows">
              {visible.map((t) => {
                const sig = momentumSignal(t).signal;
                return (
                  <button
                    key={t.id}
                    className={selected?.id === t.id ? "row sel" : "row"}
                    onClick={() => {
                      setSelectedId(t.id);
                      setFormMsg(null);
                    }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {t.image ? <img src={t.image} alt="" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} /> : <span />}
                    <span>
                      <span className="sym">{t.symbol}</span>
                      <span className={`badge ${sig === "Heating up" ? "heat" : sig === "Cooling" ? "cool" : "flatb"}`}>
                        {sig}
                      </span>
                      {t.trending && <span className="badge trend">Trending</span>}
                      <span className="name" style={{ display: "block" }}>{t.name}</span>
                    </span>
                    <span className="nums">
                      <span className="price">{fmtPrice(t.priceUsd)}</span>
                      <span className={pctClass(t.change24hPct)} style={{ display: "block" }}>
                        {pctText(t.change24hPct)} today
                      </span>
                    </span>
                  </button>
                );
              })}
              {visible.length === 0 && <p className="empty">Nothing matches this filter right now.</p>}
            </div>
          )}
        </section>

        {/* Zone 2: detail + trade */}
        <section className="panel" aria-label="Token detail">
          {selected && selSignal ? (
            <>
              <div className="detail-head">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {selected.image && <img src={selected.image} alt="" onError={(e) => { e.currentTarget.style.display = "none"; }} />}
                <span className="sym2">
                  {selected.symbol} <span style={{ color: "var(--muted)", fontWeight: 400 }}>{selected.name}</span>
                </span>
                <span className="big">{fmtPrice(selected.priceUsd)}</span>
                <span className={pctClass(selected.change24hPct)}>{pctText(selected.change24hPct)} today</span>
              </div>
              <p className="reason">
                <b>{selSignal.signal}.</b> {selSignal.reason}
              </p>
              {chartPath ? (
                <svg className="chart" viewBox="0 0 640 150" preserveAspectRatio="none" role="img" aria-label={`${selected.symbol} 7 day price chart`}>
                  <path d={chartPath} fill="none" stroke={chartUp ? "var(--up)" : "var(--down)"} strokeWidth="2.5" />
                </svg>
              ) : (
                <p className="loading">Loading 7-day chart...</p>
              )}
              <div className="stats">
                <div className="stat"><div className="k">Last hour</div><div className={`v ${pctClass(selected.change1hPct)}`}>{pctText(selected.change1hPct)}</div></div>
                <div className="stat"><div className="k">7 days</div><div className={`v ${pctClass(selected.change7dPct)}`}>{pctText(selected.change7dPct)}</div></div>
                <div className="stat"><div className="k">Volume 24h</div><div className="v">{fmtUsd(selected.volume24hUsd)}</div></div>
                <div className="stat"><div className="k">Market cap</div><div className="v">{fmtUsd(selected.marketCapUsd)}</div></div>
              </div>
              {selFlags.length > 0 ? (
                <div className="flags">
                  {selFlags.map((f) => (
                    <div className="flag" key={f}>Risk: {f}</div>
                  ))}
                </div>
              ) : (
                <p className="noflag">No obvious risk flags from volume, size or today&apos;s move. That is not a safety guarantee.</p>
              )}

              <div className="trade">
                <h3>Paper buy {selected.symbol}</h3>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="spend">Spend (paper USDC)</label>
                    <input id="spend" inputMode="decimal" value={spend} onChange={(e) => setSpend(e.target.value)} />
                  </div>
                  <div className="field">
                    <label htmlFor="sl">Stop-loss % (auto-sell)</label>
                    <input id="sl" inputMode="decimal" value={stopLoss} onChange={(e) => setStopLoss(e.target.value)} />
                  </div>
                  <div className="field">
                    <label htmlFor="tp">Take-profit % (auto-sell)</label>
                    <input id="tp" inputMode="decimal" value={takeProfit} onChange={(e) => setTakeProfit(e.target.value)} />
                  </div>
                </div>
                <div className="quick">
                  {[100, 500, 1000].map((amt) => (
                    <button key={amt} className="chip" onClick={() => setSpend(String(amt))}>
                      ${amt}
                    </button>
                  ))}
                  <span style={{ color: "var(--muted)", fontSize: "0.85rem", alignSelf: "center" }}>
                    Cap: {desk.maxPositionPct}% of desk per token
                  </span>
                </div>
                <button className="buy" onClick={doBuy} disabled={paused}>
                  {paused ? "Buys paused by your drawdown guard" : `Paper buy ${selected.symbol}`}
                </button>
                {formMsg && <p className={formMsg.kind === "error" ? "form-error" : "form-ok"}>{formMsg.text}</p>}
                <div className="alert-row">
                  <input
                    aria-label="Alert price in US dollars"
                    placeholder={`Alert me at a price, e.g. ${(selected.priceUsd * 1.1).toPrecision(3)}`}
                    inputMode="decimal"
                    value={alertPrice}
                    onChange={(e) => setAlertPrice(e.target.value)}
                  />
                  <button className="ghost" onClick={doAlert}>Set alert</button>
                </div>
              </div>
            </>
          ) : (
            <p className="loading">{loadError ?? "Pick a token from the screener."}</p>
          )}
        </section>

        {/* Zone 3: paper desk */}
        <section className="panel desk col-desk" aria-label="Your paper desk">
          <h2>Your paper desk</h2>
          <p className="hint">Started with ${desk.startUsd.toLocaleString()} fake USDC. Saved in this browser.</p>
          <div className="equity">
            <span className="amt">${equity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
            <span className={totalPnl >= 0 ? "pct up" : "pct down"}>
              {totalPnl >= 0 ? "+" : ""}${totalPnl.toFixed(2)} all time
            </span>
          </div>
          <p style={{ color: "var(--muted)", fontSize: "0.88rem" }}>
            Cash ${desk.cashUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })} · {desk.positions.length} open position{desk.positions.length === 1 ? "" : "s"}
          </p>

          <div className={paused ? "guard paused" : "guard"}>
            <b>Risk controls.</b>{" "}
            {paused
              ? `Drawdown guard tripped at ${dd.toFixed(1)}%. New buys are paused until you sell or reset.`
              : `Drawdown ${dd.toFixed(1)}% from peak. Buys pause at ${desk.maxDrawdownPct}%.`}
            <div className="bar">
              <div className="fill" style={{ width: `${Math.min(100, (dd / Math.max(1, desk.maxDrawdownPct)) * 100)}%` }} />
            </div>
          </div>
          <div className="controls">
            <div className="field">
              <label htmlFor="cap">Max per token %</label>
              <input
                id="cap"
                inputMode="decimal"
                value={desk.maxPositionPct}
                onChange={(e) =>
                  setDesk((d) => ({ ...d, maxPositionPct: Math.min(100, Math.max(1, Number(e.target.value) || 1)) }))
                }
              />
            </div>
            <div className="field">
              <label htmlFor="ddg">Drawdown guard %</label>
              <input
                id="ddg"
                inputMode="decimal"
                value={desk.maxDrawdownPct}
                onChange={(e) =>
                  setDesk((d) => ({ ...d, maxDrawdownPct: Math.min(90, Math.max(1, Number(e.target.value) || 1)) }))
                }
              />
            </div>
          </div>

          <h3 style={{ marginTop: 14 }}>Positions</h3>
          {desk.positions.length === 0 ? (
            <p className="empty">No positions yet. Pick a token and paper buy it. Your stop-loss and take-profit will watch it for you.</p>
          ) : (
            desk.positions.map((p, i) => {
              const price = prices[p.tokenId] ?? p.entryPrice;
              const { pnlUsd, pnlPct } = positionPnl(p, price);
              return (
                <div className="pos" key={`${p.tokenId}-${p.openedAt}`}>
                  <div className="top">
                    <span className="sym">{p.symbol}</span>
                    <span className={pnlUsd >= 0 ? "pct up" : "pct down"}>
                      {pnlUsd >= 0 ? "+" : ""}${pnlUsd.toFixed(2)} ({pnlPct >= 0 ? "+" : ""}{pnlPct.toFixed(1)}%)
                    </span>
                    <button className="sell" onClick={() => doSell(i)}>Sell</button>
                  </div>
                  <div className="meta">
                    {p.qty.toLocaleString(undefined, { maximumFractionDigits: 2 })} at {fmtPrice(p.entryPrice)}, now {fmtPrice(price)}
                    {p.stopLossPct !== null && <> · stop-loss {p.stopLossPct}%</>}
                    {p.takeProfitPct !== null && <> · take-profit {p.takeProfitPct}%</>}
                  </div>
                </div>
              );
            })
          )}

          {desk.alerts.length > 0 && (
            <>
              <h3 style={{ marginTop: 14 }}>Price alerts</h3>
              <div className="hist">
                {desk.alerts.map((a) => (
                  <span key={a.id}>
                    <b>{a.symbol}</b> {a.direction} {fmtPrice(a.targetUsd)}
                  </span>
                ))}
              </div>
            </>
          )}

          {desk.history.length > 0 && (
            <>
              <h3 style={{ marginTop: 14 }}>Recent trades</h3>
              <div className="hist">
                {desk.history.slice(0, 8).map((h, i) => (
                  <span key={`${h.at}-${i}`}>
                    <b>{h.side === "buy" ? "Bought" : "Sold"} {h.symbol}</b> at {fmtPrice(h.priceUsd)}
                    {h.pnlUsd !== null && (
                      <span className={h.pnlUsd >= 0 ? "up" : "down"}>
                        {" "}({h.pnlUsd >= 0 ? "+" : ""}${h.pnlUsd.toFixed(2)})
                      </span>
                    )}{" "}
                    · {h.note}
                  </span>
                ))}
              </div>
            </>
          )}

          <button
            className="ghost reset"
            onClick={() => {
              setDesk(freshDesk());
              toast("Desk reset to $10,000 paper USDC.");
            }}
          >
            Reset desk
          </button>
        </section>
      </main>

      <p className="attrib">
        Prices, volume, market cap, trending list and charts: Data by{" "}
        <a href="https://www.coingecko.com" target="_blank" rel="noreferrer">CoinGecko</a>.
        Paper trading only. Nothing here is financial advice, and no real orders are placed.
      </p>

      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div className="toast" key={t.id}>{t.text}</div>
        ))}
      </div>
    </>
  );
}
