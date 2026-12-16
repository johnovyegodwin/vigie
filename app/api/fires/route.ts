import { NextRequest, NextResponse } from "next/server";
import { getFires, REGIONS, type FiresResult } from "@/lib/firms";

export const dynamic = "force-dynamic";

// Simple in-memory cache: FIRMS allows 5000 transactions / 10 minutes.
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; data: FiresResult }>();

export async function GET(req: NextRequest) {
  const key = process.env.FIRMS_MAP_KEY;
  if (!key) return NextResponse.json({ error: "FIRMS_MAP_KEY is not set" }, { status: 500 });

  const sp = req.nextUrl.searchParams;
  const region = sp.get("region") ?? "provence";
  const days = Math.min(5, Math.max(1, Number(sp.get("days") ?? 1) || 1));
  const date = sp.get("date") ?? undefined;
  if (!REGIONS[region]) return NextResponse.json({ error: `Unknown region: ${region}` }, { status: 400 });
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 });

  const cacheKey = `${region}|${days}|${date ?? ""}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_MS) return NextResponse.json(hit.data);

  try {
    const data = await getFires({ key, region, days, date });
    cache.set(cacheKey, { at: Date.now(), data });
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
