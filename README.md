# Paper Desk

Practice trading Solana long-tail tokens. Fake money, real prices, real risk rules.

Paper Desk is a one-screen paper-trading desk built for the Long Tail
hackathon (CoinGecko x Superteam), Trading & Financial Markets track.
It is for the person who keeps almost buying a Solana token, wants to
learn how their instincts do first, and does not want to pay tuition to
the market.

## What it does

Three zones on one screen:

1. **Screener.** Solana-native tokens ranked by 24h volume, each with a
   momentum badge (Heating up / Cooling / Flat) computed from the 1h and
   24h moves, plus a Trending badge when CoinGecko's trending list
   includes the token. Filters for each badge.
2. **Detail.** 7-day price chart, 1h / 7d change, volume, market cap,
   and plain-language risk flags (thin trading, small market cap, sharp
   drop, vertical move). The signal always explains itself in one line.
3. **Paper desk.** $10,000 of fake USDC. Paper buy with a stop-loss and
   take-profit that auto-sell on the next price refresh. Visible risk
   controls: a position size cap (default 20% of the desk per token)
   and a drawdown guard (default 15% from peak) that pauses new buys.
   Price alerts with in-page toasts. Positions, history and settings
   persist in localStorage.

No live trading, no wallet, no capital at risk. That is the point:
judge the decision-making before real money is involved.

## How CoinGecko API is used

CoinGecko data is the product, not decoration:

- `GET /coins/markets` (ids = the desk's Solana-native token universe,
  `price_change_percentage=1h,24h,7d`) feeds the screener, the momentum
  signal, the risk flags, position pricing, stop-loss/take-profit
  checks and price alerts. It refreshes every minute.
- `GET /search/trending` marks trending tokens in the screener.
- `GET /coins/{id}/market_chart?days=7` draws the detail chart.

All calls happen server-side in Next.js route handlers
(`src/app/api/screener`, `src/app/api/chart`), so the API key never
reaches the browser. Responses are cached in memory (60s screener,
5 min charts/trending) and the last good snapshot is served if
CoinGecko rate-limits, with a "Showing last good data" indicator in
the UI instead of a blank screen.

Two modes, chosen by environment:

- `COINGECKO_API_KEY` set: Pro API (`pro-api.coingecko.com`) with the
  `x-cg-pro-api-key` header and higher rate limits.
- No key: public API. Everything above works keyless.

Attribution ("Data by CoinGecko") is shown under the desk.

Solana integration: the universe is Solana-native tokens (SOL, BONK,
WIF, JUP, PYTH, RAY and smaller long-tail names), ranked live. The raw
`solana-ecosystem` category is polluted with bridged majors, so the
desk tracks a curated Solana-native list in `src/lib/coingecko.ts` and
lets live CoinGecko data do the ranking.

## Run it

```bash
npm install
cp .env.example .env   # optional: add your CoinGecko API key
npm run dev            # http://localhost:3000
```

Tests (signal, risk flags, buy gate, drawdown guard, exits, alerts):

```bash
npm test
```

Production build:

```bash
npm run build && npm run start
```

## Stack

Next.js 16, React 19, TypeScript. No database, no wallet, no tracking.
Core logic lives in `src/lib/desk.ts` as pure functions with a test
suite in `test/desk.test.ts`.

## Honest limits

- Prices refresh once a minute, so stop-loss and take-profit exits
  execute at the next refresh price, not tick by tick. The UI says so.
- Paper fills assume you can trade at the quoted price with no
  slippage or fees. Real long-tail trading is worse than that, which
  is exactly why the risk flags exist.
- This is a practice tool, not financial advice.
