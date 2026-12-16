import { test } from "node:test";
import assert from "node:assert/strict";
import { runVigie } from "./pipeline.ts";

const now = new Date();
const d = now.toISOString().slice(0, 10);
const t = now.toISOString().slice(11, 13) + "00";
// A fire 3.5 km west of Kubwa, seen by every satellite.
const CSV = `latitude,longitude,acq_date,acq_time,confidence,frp\n9.1561,7.29,${d},${t},n,15\n9.157,7.291,${d},${t},n,12\n`;
const wxLoc = { hourly: { time: Array(6).fill(""), wind_speed_10m: Array(6).fill(25), wind_direction_10m: Array(6).fill(270), relative_humidity_2m: Array(6).fill(12), temperature_2m: Array(6).fill(34) } };

function mockFetch(weatherOk: boolean) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("firms")) return new Response(CSV);
    if (url.includes("open-meteo")) return weatherOk ? new Response(JSON.stringify(wxLoc)) : new Response("down", { status: 503 });
    throw new Error("unexpected " + url);
  }) as typeof fetch;
}

test("full chain: Sentinel finds the fire, Forecaster puts Kubwa in its path", async () => {
  mockFetch(true);
  delete process.env.GEMINI_API_KEY;
  const r = await runVigie("abuja", "k");
  assert.equal(r.events.length, 1);
  assert.equal(r.forecasts.length, 1);
  assert.ok(r.forecasts[0].atRisk.some((a) => a.name === "Kubwa"));
  assert.ok(r.log.some((l) => l.agent === "Forecaster" && l.step === "Exposure" && l.detail.includes("Kubwa")));
  assert.equal(r.briefing.source, "rules");
});

test("weather outage does not break the run", async () => {
  mockFetch(false);
  const r = await runVigie("abuja", "k");
  assert.equal(r.forecasts.length, 0);
  assert.ok(r.log.some((l) => l.agent === "Forecaster" && l.detail.includes("unavailable")));
  assert.equal(r.events.length, 1);
});
