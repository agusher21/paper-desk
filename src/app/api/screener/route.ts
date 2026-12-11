import { NextResponse } from "next/server";
import { fetchScreener } from "@/lib/coingecko";


export async function GET() {
  try {
    const result = await fetchScreener();
    return NextResponse.json(result);
  } catch {
    return NextResponse.json(
      { error: "CoinGecko is not answering right now. Try again in a minute." },
      { status: 502 },
    );
  }
}
