import { NextRequest, NextResponse } from "next/server";
import { REGION_LABELS, runVigie, type RunResult } from "@/lib/pipeline";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CACHE_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; data: RunResult }>();

export async function GET(req: NextRequest) {
  const key = process.env.FIRMS_MAP_KEY;
  if (!key) return NextResponse.json({ error: "FIRMS_MAP_KEY is not set" }, { status: 500 });
  const region = req.nextUrl.searchParams.get("region") ?? "abuja";
  if (!REGION_LABELS[region]) return NextResponse.json({ error: `Unknown region. Use: ${Object.keys(REGION_LABELS).join(", ")}` }, { status: 400 });
  const fresh = req.nextUrl.searchParams.get("fresh") === "1";
  const hit = cache.get(region);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return NextResponse.json(hit.data);
  try {
    const data = await runVigie(region, key);
    cache.set(region, { at: Date.now(), data });
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
