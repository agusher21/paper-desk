import { NextRequest, NextResponse } from "next/server";
import { fetchChart } from "@/lib/coingecko";


export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id") ?? "";
  if (!/^[a-z0-9-]{1,80}$/.test(id)) {
    return NextResponse.json({ error: "Bad token id." }, { status: 400 });
  }
  try {
    const result = await fetchChart(id);
    return NextResponse.json(result);
  } catch {
    return NextResponse.json(
      { error: "Chart data is unavailable right now." },
      { status: 502 },
    );
  }
}
