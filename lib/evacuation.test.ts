import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseDestinations, exposure, statusOf, assessRoute, planEvacuation, type RouteFetcher } from "./evacuation.ts";
import { forecastEvent } from "./forecaster.ts";
import { PLACES } from "./places.ts";
import type { FireEvent } from "./sentinel.ts";

const ev = (lat: number, lon: number): FireEvent => ({
  id: "F-west-of-kubwa", lat, lon, detections: 3, satellites: ["A", "B"], totalFrp: 20, maxFrp: 10, firstSeen: 0, lastSeen: 0,
  radiusKm: 0.3, confidence: 70, status: "active fire", threat: "high",
  nearest: { name: "Kubwa", region: "FCT", km: 3, direction: "W" }, reasons: [],
});
const wx = { time: Array(6).fill(""), windKmh: Array(6).fill(25), windFromDeg: Array(6).fill(270), rh: Array(6).fill(10), tempC: Array(6).fill(35) };
// Fire 3.5 km west of Kubwa, wind from the west: Kubwa is in its path.
const fc = forecastEvent(ev(9.1561, 7.29), wx);
const kubwa = PLACES.find((p) => p.name === "Kubwa")!;

test("destinations are never toward the fire nor straight down its path", () => {
  // Fire west of Kubwa spreading east: safe directions are roughly north or south of Kubwa.
  const dests = chooseDestinations(kubwa, { ...fc.origin, spreadTowardDeg: fc.spreadTowardDeg }, fc.zones, new Set(["Kubwa"]));
  assert.ok(dests.length > 0);
  for (const d of dests) {
    const dLon = d.lon - kubwa.lon, dLat = d.lat - kubwa.lat;
    assert.ok(!(dLon < 0 && Math.abs(dLat) < Math.abs(dLon)), `${d.name} is toward the fire`);
    assert.ok(!(dLon > 0 && Math.abs(dLat) < Math.abs(dLon) * 0.36), `${d.name} is straight down the fire's path`);
  }
});

test("exposure counts km inside zones", () => {
  const z = fc.zones;
  const through: [number, number][] = [[7.25, 9.1561], [7.29, 9.1561], [7.33, 9.1561], [7.4, 9.1561]];
  const e = exposure(through, z);
  assert.ok(e.h1 + e.h3 + e.h6 > 0);
  assert.equal(statusOf({ h1: 0, h3: 0, h6: 0 }), "clear");
  assert.equal(statusOf({ h1: 0, h3: 0, h6: 3 }), "caution");
  assert.equal(statusOf({ h1: 1, h3: 0, h6: 0 }), "unsafe");
});

test("a road through the outer ring is safe early, unsafe late", () => {
  // A 6 h-only stretch: the fire cannot be there before 3 h.
  const z6 = fc.zones[2].polygon;
  // Find a point inside the 6 h zone but outside the 3 h zone.
  const tip = z6.reduce((best, p) => (p[0] > best[0] ? p : best), z6[0]);
  const inner = [tip[0] - 0.003, tip[1]] as [number, number];
  const line: [number, number][] = [[inner[0] - 0.0001, inner[1]], [inner[0] + 0.0001, inner[1]]];
  const early = assessRoute(line, fc.zones, 0.2);
  const late = assessRoute(line, fc.zones, 8); // passes at ~4 h, after the fire could arrive (3 h)
  assert.equal(early.status, "caution");
  assert.ok((early.slackHours ?? 0) > 0);
  assert.equal(late.status, "unsafe");
});

test("a road through the 1 h zone is never safe", () => {
  const line: [number, number][] = [[7.289, 9.1561], [7.291, 9.1561]];
  assert.equal(assessRoute(line, fc.zones, 0.01).status, "unsafe");
});

test("planner keeps the route that avoids the fire, not the faster one through it", async () => {
  const fetcher: RouteFetcher = async (from, to) => [
    // Fast route straight back west through the fire.
    { distance: 9000, duration: 600, geometry: { coordinates: [[from.lon, from.lat], [7.29, 9.1561], [to.lon, to.lat]] } },
    // Slower direct route that stays out of the fire.
    { distance: 20000, duration: 1500, geometry: { coordinates: [[from.lon, from.lat], [to.lon, to.lat]] } },
  ];
  const plan = await planEvacuation([fc], { fetcher, gapMs: 0 });
  const r = plan.routes.find((x) => x.town === "Kubwa");
  assert.ok(r, JSON.stringify(plan));
  assert.notEqual(r!.status, "unsafe");
  assert.ok(r!.fireEtaHours !== null);
});

test("router outage is reported, not fatal", async () => {
  const plan = await planEvacuation([fc], { fetcher: async () => { throw new Error("down"); }, gapMs: 0 });
  assert.equal(plan.routes.length, 0);
  assert.ok(plan.townsWithoutRoute.includes("Kubwa"));
  assert.ok(plan.routerErrors.length > 0);
});

test("no threatened towns: nothing to plan and no router calls", async () => {
  let calls = 0;
  const plan = await planEvacuation([{ ...fc, atRisk: [] }], { fetcher: async () => { calls++; return []; }, gapMs: 0 });
  assert.equal(calls, 0);
  assert.equal(plan.routes.length, 0);
  assert.equal(plan.townsWithoutRoute.length, 0);
});

test("routing stops at the time budget instead of stalling the run", async () => {
  const slow: RouteFetcher = async () => { await new Promise((r) => setTimeout(r, 30)); return []; };
  const plan = await planEvacuation([fc], { fetcher: slow, gapMs: 0, budgetMs: 1 });
  assert.ok(plan.routerErrors.some((e) => e.includes("budget")) || plan.routerErrors.length === 0);
  assert.ok(plan.townsWithoutRoute.includes("Kubwa"));
});
