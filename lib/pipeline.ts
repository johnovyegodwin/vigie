// The VIGIE agent chain: Sentinel → Forecaster → briefing.
// Each step logs what it did so the interface can show the agents' reasoning.
import { getFires } from "./firms.ts";
import { runSentinel, type SentinelReport } from "./sentinel.ts";
import { forecastEvent, type Forecast } from "./forecaster.ts";
import { getWeather } from "./weather.ts";
import { geminiBriefing, type Briefing } from "./brief.ts";

export const REGION_LABELS: Record<string, string> = {
  abuja: "the Federal Capital Territory (Abuja), Nigeria",
  nigeria: "Nigeria",
  westafrica: "West Africa",
};

export const MAX_FORECASTS = 12;

export type RunResult = SentinelReport & {
  region: string;
  forecasts: Forecast[];
  briefing: Briefing;
  sourcesFailed: string[];
  ranAt: number;
};

export async function runVigie(region: string, firmsKey: string): Promise<RunResult> {
  // 5 days of history lets Sentinel recognise heat sources that burn every day.
  const fires = await getFires({ key: firmsKey, region, days: 5 });
  const report = runSentinel(fires.fires);

  // Forecaster: only fires that threaten people are worth the weather calls.
  const targets = report.events.filter((e) => e.threat !== "low").slice(0, MAX_FORECASTS);
  let forecasts: Forecast[] = [];
  if (targets.length) {
    try {
      const wx = await getWeather(targets.map((e) => ({ lat: e.lat, lon: e.lon })), 6);
      forecasts = targets.map((e, i) => forecastEvent(e, wx[i]));
      const inPath = forecasts.filter((f) => f.atRisk.some((a) => a.etaHours !== null || a.inZoneHours !== null));
      const worst = forecasts.reduce((m, f) => (f.gfdi > m.gfdi ? f : m), forecasts[0]);
      report.log.push({ agent: "Forecaster", step: "Weather", detail: `pulled live hourly wind, humidity and temperature for ${targets.length} threatening fires (Open-Meteo)` });
      report.log.push({
        agent: "Forecaster", step: "Project",
        detail: `projected 1, 3 and 6 h spread zones (McArthur grassland model); highest danger: ${worst.danger}, wind ${worst.weatherNow.windKmh} km/h from the ${worst.weatherNow.windFrom}`,
      });
      report.log.push({
        agent: "Forecaster", step: "Exposure",
        detail: inPath.length
          ? `${inPath.length} fire${inPath.length > 1 ? "s" : ""} could reach a watched settlement: ${inPath.slice(0, 3).map((f) => f.atRisk[0].name).join(", ")}`
          : "no watched settlement lies in the projected path of any fire",
      });
    } catch (e) {
      report.log.push({ agent: "Forecaster", step: "Weather", detail: `weather service unavailable (${(e as Error).message}); spread forecasts skipped this run` });
    }
  } else {
    report.log.push({ agent: "Forecaster", step: "Standby", detail: "no fire threatens a settlement; no forecast needed" });
  }

  const briefing = await geminiBriefing(report, REGION_LABELS[region] ?? region, { forecasts });
  report.log.push({
    agent: "Sentinel", step: "Brief",
    detail: briefing.source === "gemini"
      ? `Gemini (${briefing.model}) wrote the situation briefing from the scored events and forecasts`
      : `${briefing.note ?? "rule-based briefing"}`.slice(0, 160),
  });

  return { ...report, events: report.events.slice(0, 400), region, forecasts, briefing, sourcesFailed: fires.sourcesFailed, ranAt: Date.now() };
}
