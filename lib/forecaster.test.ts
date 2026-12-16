import { test } from "node:test";
import assert from "node:assert/strict";
import { gfdi, rosKmh, dangerOf, lengthToBreadth, ellipse, pointInPolygon, forecastEvent } from "./forecaster.ts";
import { getWeather, getWeatherAt, type HourlyWeather } from "./weather.ts";
import type { FireEvent } from "./sentinel.ts";

test("GFDI rises with wind and falls with humidity", () => {
  assert.ok(gfdi(33, 15, 30) > gfdi(33, 15, 10));
  assert.ok(gfdi(33, 15, 15) > gfdi(33, 60, 15));
  const g = gfdi(33, 15, 15); // typical Harmattan afternoon
  assert.ok(g > 5 && g < 15, `got ${g}`);
  assert.ok(rosKmh(g) > 0.5 && rosKmh(g) < 2);
  assert.equal(dangerOf(30), "very high");
});

test("ellipse gets longer and thinner as wind rises", () => {
  assert.ok(lengthToBreadth(40) > lengthToBreadth(10));
  assert.ok(lengthToBreadth(0) >= 1);
});

test("ellipse contains the ignition point and extends downwind", () => {
  const poly = ellipse(9, 7, 5, 2, 90, 0.2); // head 5 km toward the east
  assert.ok(pointInPolygon(7, 9, poly));
  assert.ok(pointInPolygon(7 + 4 / 111, 9, poly)); // 4 km east: inside
  assert.ok(!pointInPolygon(7 - 4 / 111, 9, poly)); // 4 km west: outside
});

const ev = (lat: number, lon: number): FireEvent => ({
  id: "F-test", lat, lon, detections: 3, satellites: ["A", "B"], totalFrp: 20, maxFrp: 10, firstSeen: 0, lastSeen: 0,
  radiusKm: 0.3, confidence: 70, status: "active fire", threat: "high",
  nearest: { name: "Kubwa", region: "FCT", km: 3, direction: "W" }, reasons: [],
});
const wx = (fromDeg: number, wind = 25): HourlyWeather => ({
  time: Array(6).fill(""), windKmh: Array(6).fill(wind), windFromDeg: Array(6).fill(fromDeg), rh: Array(6).fill(12), tempC: Array(6).fill(34),
});

test("fire west of Kubwa with a west wind threatens Kubwa", () => {
  const f = forecastEvent(ev(9.1561, 7.29), wx(270)); // 3.5 km west of Kubwa, wind FROM the west
  assert.equal(f.spreadToward, "E");
  assert.equal(f.zones.length, 3);
  assert.ok(f.zones[2].headKm > f.zones[0].headKm);
  const kubwa = f.atRisk.find((p) => p.name === "Kubwa");
  assert.ok(kubwa && kubwa.etaHours !== null && kubwa.etaHours < 12, JSON.stringify(f.atRisk));
});

test("same fire with an east wind does not threaten Kubwa", () => {
  const f = forecastEvent(ev(9.1561, 7.29), wx(90));
  assert.ok(!f.atRisk.some((p) => p.name === "Kubwa" && p.etaHours !== null));
});

test("Open-Meteo multi-location reply is parsed", async () => {
  const loc = { hourly: { time: ["t"], wind_speed_10m: [10], wind_direction_10m: [45], relative_humidity_2m: [20], temperature_2m: [30] } };
  const r = await getWeather([{ lat: 9, lon: 7 }, { lat: 9.1, lon: 7.1 }], 1, async () => [loc, loc]);
  assert.equal(r.length, 2);
  assert.equal(r[1].windFromDeg[0], 45);
  await assert.rejects(getWeather([{ lat: 9, lon: 7 }, { lat: 9, lon: 8 }], 1, async () => loc));
});

test("zones never shrink when the wind reverses", () => {
  const w: HourlyWeather = { time: Array(6).fill(""), windKmh: Array(6).fill(25), windFromDeg: [270, 270, 270, 90, 90, 90], rh: Array(6).fill(12), tempC: Array(6).fill(34) };
  const f = forecastEvent(ev(9, 7), w);
  assert.ok(f.zones[2].headKm >= f.zones[1].headKm && f.zones[1].headKm >= f.zones[0].headKm);
});

test("archive weather is sliced from the replayed hour", async () => {
  const hours = Array.from({ length: 48 }, (_, i) => i);
  const loc = { hourly: { time: hours.map(String), wind_speed_10m: hours, wind_direction_10m: hours, relative_humidity_2m: hours, temperature_2m: hours } };
  let url = "";
  const r = await getWeatherAt([{ lat: 9, lon: 7 }], Date.parse("2026-01-10T13:40:00Z"), 6, async (u) => { url = u; return loc; });
  assert.deepEqual(r[0].windKmh, [13, 14, 15, 16, 17, 18]);
  assert.match(url, /archive-api.*start_date=2026-01-10&end_date=2026-01-11/);
});

test("archive gaps are reported, not silently used", async () => {
  const nulls = Array(48).fill(null);
  const loc = { hourly: { time: nulls.map(String), wind_speed_10m: nulls, wind_direction_10m: nulls, relative_humidity_2m: nulls, temperature_2m: nulls } };
  await assert.rejects(getWeatherAt([{ lat: 9, lon: 7 }], Date.parse("2026-12-15T10:00:00Z"), 6, async () => loc), /archive lags/);
});
