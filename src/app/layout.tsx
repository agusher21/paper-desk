import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Paper Desk: practice trading Solana long-tail tokens",
  description:
    "A one-screen paper-trading desk for Solana long-tail tokens. Live screener, plain-language risk flags, paper buys with stop-loss, take-profit and a drawdown guard. Data by CoinGecko.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
