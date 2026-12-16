// Sentinel's situation briefing: Gemini reasons over the scored events and writes
// a short briefing for the duty officer. If Gemini is unavailable, a rule-based
// briefing is used instead, so the system never stops working.
import type { FireEvent, SentinelReport } from "./sentinel.ts";
import type { Forecast } from "./forecaster.ts";
import type { EvacPlan } from "./evacuation.ts";

export type Briefing = {
  headline: string;
  assessment: string;
  priorities: { eventId: string; action: string }[];
  source: "gemini" | "rules";
  model?: string;
  note?: string;
};

const fmtEvent = (e: FireEvent) => ({
  id: e.id,
  status: e.status,
  threat: e.threat,
  confidence: e.confidence,
  detections: e.detections,
  satellites: e.satellites.length,
  totalFirePowerMW: e.totalFrp,
  sizeRadiusKm: e.radiusKm,
  nearest: `${e.nearest.km} km ${e.nearest.direction} of ${e.nearest.name} (${e.nearest.region})`,
  burningHours: Math.round((e.lastSeen - e.firstSeen) / 360_000) / 10,
});

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function rulesBriefing(r: SentinelReport, regionLabel: string, forecasts: Forecast[] = [], evac?: EvacPlan): Briefing {
  const where = (e: FireEvent) => `${e.nearest.km} km ${e.nearest.direction} of ${e.nearest.name}`;
  const byId = new Map(r.events.map((e) => [e.id, e]));
  // Fires the Forecaster puts on course for a settlement come first, soonest arrival first.
  const inPath = forecasts
    .map((f) => ({ f, e: byId.get(f.eventId), hit: f.atRisk.find((a) => a.etaHours !== null) ?? f.atRisk.find((a) => a.inZoneHours !== null) }))
    .filter((x): x is { f: Forecast; e: FireEvent; hit: NonNullable<typeof x.hit> } => Boolean(x.e && x.hit))
    .sort((a, b) => (a.hit.etaHours ?? a.hit.inZoneHours ?? 99) - (b.hit.etaHours ?? b.hit.inZoneHours ?? 99));
  const when = (h: { etaHours: number | null; inZoneHours: number | null }) =>
    h.etaHours !== null ? `in ~${h.etaHours} h` : `within ${h.inZoneHours} h`;

  if (inPath.length) {
    const first = inPath[0];
    const towns = [...new Set(inPath.map((x) => x.hit.name))];
    return {
      headline: `Fire could reach ${first.hit.name} ${when(first.hit)}`,
      assessment:
        `${plural(inPath.length, "fire")} on course for ${towns.join(", ")} under ${first.f.danger} fire danger ` +
        `(wind ${first.f.weatherNow.windKmh} km/h from the ${first.f.weatherNow.windFrom}, humidity ${first.f.weatherNow.rh}%). ` +
        `Most urgent: the fire ${where(first.e)}, spreading ${first.f.spreadToward}. ${plural(r.events.length, "fire event")} in total.`,
      priorities: inPath.slice(0, 3).map((x) => {
        const route = evac?.routes.find((rt) => rt.town === x.hit.name);
        return {
          eventId: x.e.id,
          action: route
            ? `Evacuate ${x.hit.name} to ${route.destination} (${route.distanceKm} km, ~${route.durationMin} min${route.status === "clear" ? ", clear of the fire" : ", crosses a danger zone ahead of the fire"})` +
              (route.leaveWithinHours !== null ? `; leave within ${Math.max(0, route.leaveWithinHours)} h` : "")
            : `Warn ${x.hit.name} (reach ${when(x.hit)}) and send a team to confirm`,
        };
      }),
      source: "rules",
    };
  }

  const top = r.events.filter((e) => e.threat !== "low").slice(0, 3);
  const headline = r.counts.high
    ? `${plural(r.counts.high, "fire")} close to populated areas in ${regionLabel}`
    : r.events.length
      ? `${plural(r.events.length, "active fire event")} in ${regionLabel}, none close to settlements`
      : `No active fires detected in ${regionLabel}`;
  const assessment = r.events.length
    ? `${plural(r.events.length, "fire event")} after setting aside ${plural(r.rejectedAsPersistent, "detection")} at persistent heat sources. ` +
      (forecasts.length ? "No watched settlement lies in the projected path of any fire. " : "") +
      (top[0] ? `Closest: ${top[0].status} ${where(top[0])}, confidence ${top[0].confidence}/100.` : "")
    : "Satellites show no fresh fire activity in the last 24 hours.";
  return {
    headline,
    assessment,
    priorities: top.map((e) => ({ eventId: e.id, action: e.threat === "high" ? "Verify on the ground and prepare an alert" : "Monitor for growth on the next satellite pass" })),
    source: "rules",
  };
}

export async function geminiBriefing(
  r: SentinelReport,
  regionLabel: string,
  opts: { apiKey?: string; model?: string; fetcher?: typeof fetch; forecasts?: Forecast[]; evacuation?: EvacPlan; retryDelayMs?: number; timeoutMs?: number; replayLabel?: string } = {},
): Promise<Briefing> {
  const apiKey = opts.apiKey ?? process.env.GEMINI_API_KEY;
  const fallback = rulesBriefing(r, regionLabel, opts.forecasts, opts.evacuation);
  if (!apiKey) return { ...fallback, note: "GEMINI_API_KEY not set: rule-based briefing" };
  // Primary model first, then a lighter one: Gemini sometimes returns 503 under heavy demand.
  const models = [opts.model ?? process.env.GEMINI_MODEL ?? "gemini-3.8-flash", process.env.GEMINI_FALLBACK_MODEL ?? "gemini-3.5-flash-lite"];
  const doFetch = opts.fetcher ?? fetch;

  const events = r.events.slice(0, 12).map(fmtEvent);
  const forecasts = (opts.forecasts ?? []).map((f) => ({
    eventId: f.eventId,
    fireDanger: f.danger,
    windKmh: f.weatherNow.windKmh,
    windFrom: f.weatherNow.windFrom,
    humidityPct: f.weatherNow.rh,
    spreadsToward: f.spreadToward,
    worstCaseSpreadKm6h: f.zones[f.zones.length - 1]?.headKm,
    settlementsInPath: f.atRisk.slice(0, 3).map((a) => ({ name: a.name, etaHours: a.etaHours, insideZoneWithinHours: a.inZoneHours })),
  }));
  const prompt = `You are SENTINEL, the fire-watch agent of VIGIE, an emergency command system for ${regionLabel}.
${opts.replayLabel ? `This is a REPLAY of real recorded data. Write the briefing as the duty officer would have received it at ${opts.replayLabel}.\n` : ""}It is dry season (Harmattan): many fires are agricultural or bush burning, but fires near settlements can still threaten lives and property.
Below are fire events detected by NASA satellites in the last 24 hours, already scored by deterministic rules.
Persistent heat sources (gas flares, industry) have already been removed: ${r.rejectedAsPersistent} detections at ${r.persistentSources.length} sites.
Counts: ${JSON.stringify(r.counts)}. Total events: ${r.events.length}.
Top events (JSON): ${JSON.stringify(events)}
Evacuation routes from the EVACUATION agent (real roads, checked against the danger zones) (JSON): ${JSON.stringify((opts.evacuation?.routes ?? []).map((x) => ({ town: x.town, to: x.destination, km: x.distanceKm, minutes: x.durationMin, status: x.status, leaveWithinHours: x.leaveWithinHours })))}
Towns with no safe road route: ${JSON.stringify(opts.evacuation?.townsWithoutRoute ?? [])}
Spread forecasts from the FORECASTER agent (live wind and humidity, worst-case grassland model) (JSON): ${JSON.stringify(forecasts)}

Write a briefing for the duty officer. Use ONLY the data above; do not invent places, numbers, casualties or causes.
Reply with JSON only, in this exact shape:
{"headline": "max 14 words", "assessment": "2-3 sentences", "priorities": [{"eventId": "id from the data", "action": "one short concrete next step"}]}
Give at most 3 priorities, ordered by urgency: a fire whose forecast puts a settlement in its path within a few hours outranks a nearby fire that is spreading away. When an evacuation route exists for a threatened town, name the destination and the leave-by time in that priority's action. If nothing threatens people, say so.`;

  const ids = new Set(r.events.map((e) => e.id));
  const call = async (model: string): Promise<Briefing> => {
    const res = await doFetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 12000),
    });
    if (!res.ok) {
      let msg = "";
      try { msg = (await res.json())?.error?.message ?? ""; } catch { /* not JSON */ }
      throw Object.assign(new Error(`${model} HTTP ${res.status}${msg ? `: ${msg.split(".")[0]}` : ""}`), { status: res.status });
    }
    const json = await res.json();
    const text: string = json?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "";
    const parsed = JSON.parse(text.replace(/^```(json)?|```$/g, "").trim());
    if (typeof parsed.headline !== "string" || typeof parsed.assessment !== "string") throw new Error(`${model} reply missing fields`);
    const priorities = Array.isArray(parsed.priorities)
      ? parsed.priorities.filter((p: { eventId?: string; action?: string }) => p && ids.has(p.eventId ?? "") && typeof p.action === "string").slice(0, 3)
      : [];
    return { headline: parsed.headline, assessment: parsed.assessment, priorities, source: "gemini", model };
  };

  // Speed matters in an emergency: one quick try on the main model, then straight to the
  // lighter model (with one retry) if the main one is overloaded or slow.
  const plan: [string, number][] = [[models[0], 1], [models[1], 2]];
  const errors: string[] = [];
  for (const [model, attempts] of plan) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        return await call(model);
      } catch (e) {
        errors.push((e as Error).message);
        const status = (e as { status?: number }).status;
        if (status !== 503 && status !== 429) break;
        if (attempt < attempts - 1) await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? 1000));
      }
    }
  }
  // Never let the LLM take the system down: fall back to the rule-based briefing.
  return { ...fallback, note: `Gemini unavailable (${errors[errors.length - 1]}); rule-based briefing used` };
}
