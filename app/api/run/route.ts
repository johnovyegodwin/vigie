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
  const replay = req.nextUrl.searchParams.get("replay") ?? undefined;
  if (replay) {
    const t = Date.parse(`${replay}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(replay) || !Number.isFinite(t)) return NextResponse.json({ error: "replay must be YYYY-MM-DD" }, { status: 400 });
    if (t < Date.parse("2012-01-25") || t > Date.now() - 2 * 86_400_000) {
      return NextResponse.json({ error: "replay date must be between 2012-01-25 and two days ago" }, { status: 400 });
    }
  }
  const cacheKey = `${region}|${replay ?? "live"}`;
  const hit = cache.get(cacheKey);
  // A replayed day never changes, so it can be cached much longer.
  // If Gemini was down and the rule-based briefing was used, give Gemini another chance soon.
  const ttl = hit?.data.briefing.source === "rules" ? 60_000 : replay ? 6 * 3600_000 : CACHE_MS;
  if (!fresh && hit && Date.now() - hit.at < ttl) return NextResponse.json(hit.data);
  try {
    const data = await runVigie(region, key, { replayDate: replay });
    cache.set(cacheKey, { at: Date.now(), data });
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
