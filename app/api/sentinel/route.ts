import { NextRequest, NextResponse } from "next/server";
import { getFires, REGIONS } from "@/lib/firms";
import { runSentinel, type SentinelReport } from "@/lib/sentinel";
import { geminiBriefing, type Briefing } from "@/lib/brief";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const LABELS: Record<string, string> = {
  abuja: "the Federal Capital Territory (Abuja), Nigeria",
  nigeria: "Nigeria",
  westafrica: "West Africa",
  world: "the world",
};

type Result = SentinelReport & { region: string; briefing: Briefing; sourcesFailed: string[]; ranAt: number };
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; data: Result }>();

export async function GET(req: NextRequest) {
  const key = process.env.FIRMS_MAP_KEY;
  if (!key) return NextResponse.json({ error: "FIRMS_MAP_KEY is not set" }, { status: 500 });
  const region = req.nextUrl.searchParams.get("region") ?? "abuja";
  if (!REGIONS[region] || region === "world") {
    return NextResponse.json({ error: "Sentinel runs on abuja, nigeria or westafrica" }, { status: 400 });
  }
  const fresh = req.nextUrl.searchParams.get("fresh") === "1";
  const hit = cache.get(region);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return NextResponse.json(hit.data);

  try {
    // 5 days of history lets Sentinel recognise heat sources that burn every day.
    const fires = await getFires({ key, region, days: 5 });
    const report = runSentinel(fires.fires);
    const briefing = await geminiBriefing(report, LABELS[region]);
    report.log.push({
      agent: "Sentinel",
      step: "Brief",
      detail: briefing.source === "gemini" ? "Gemini wrote the situation briefing from the scored events" : briefing.note ?? "rule-based briefing",
    });
    const data: Result = {
      ...report,
      events: report.events.slice(0, 400), // map payload limit; counts cover everything
      region,
      briefing,
      sourcesFailed: fires.sourcesFailed,
      ranAt: Date.now(),
    };
    cache.set(region, { at: Date.now(), data });
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
