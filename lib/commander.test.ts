import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlan } from "./commander.ts";
import type { Forecast } from "./forecaster.ts";
import type { EvacPlan, EvacRoute } from "./evacuation.ts";
import type { HeraldResult, Alert } from "./herald.ts";

const fc = (id: string, at: { name: string; eta: number }[]): Forecast => ({
  eventId: id, origin: { lat: 9.3, lon: 7.4 }, weatherNow: { windKmh: 15, windFrom: "NE", windFromDeg: 45, rh: 10, tempC: 35 },
  gfdi: 15, danger: "high", rosKmh: 1.5, spreadToward: "SW", spreadTowardDeg: 225, zones: [],
  atRisk: at.map((a) => ({ name: a.name, region: "FCT", distanceKm: 8, etaHours: a.eta, inZoneHours: 6 })), summary: "",
});
const route = (town: string, destination: string, geometry: [number, number][] = []): EvacRoute => ({
  town, destination, fireId: "F1", distanceKm: 20, durationMin: 25, status: "clear", exposureKm: { h1: 0, h3: 0, h6: 0 },
  slackHours: null, fireEtaHours: 4, leaveWithinHours: 2, geometry, alternativesChecked: 3,
});
const msg = { text: "x", chars: 1, segments: 1, encoding: "GSM-7" as const };
const alert = (town: string, langs: string[]): Alert => ({
  town, severity: "evacuate", fireKm: 8, fireFrom: "north-east", etaHours: 4, danger: "high", destination: "Lugbe", routeKm: 20, routeMin: 25,
  leaveBy: "17:49", issuedAt: "15:25", messages: Object.fromEntries(langs.map((l) => [l, msg])), dropped: [],
});

test("nothing threatened: nothing to approve", () => {
  const p = buildPlan([fc("F1", [])], { routes: [], townsWithoutRoute: [], routerErrors: [] }, { alerts: [], source: "templates" });
  assert.equal(p.status, "nothing-to-do");
});

test("evacuation order per town, most urgent first, waiting for approval", () => {
  const evac: EvacPlan = { routes: [route("Bwari", "Lugbe"), route("Abuja (city centre)", "Lugbe")], townsWithoutRoute: [], routerErrors: [] };
  const herald: HeraldResult = { alerts: [alert("Bwari", ["en", "ha", "yo", "ig", "pcm"]), alert("Abuja (city centre)", ["en", "pcm"])], source: "gemini" };
  const p = buildPlan([fc("F1", [{ name: "Bwari", eta: 4.5 }]), fc("F2", [{ name: "Abuja (city centre)", eta: 6.3 }])], evac, herald);
  assert.equal(p.status, "awaiting-approval");
  assert.deepEqual(p.actions.map((a) => a.town), ["Bwari", "Abuja (city centre)"]);
  assert.equal(p.actions[0].kind, "evacuate");
  assert.ok(p.actions[0].steps.some((s) => s.includes("17:49")));
  // Both towns go to Lugbe: flagged.
  assert.ok(p.conflicts.some((c) => c.kind === "shared-destination" && c.detail.includes("Lugbe")));
  // Abuja has no Hausa/Yoruba/Igbo alert: flagged.
  assert.ok(p.conflicts.some((c) => c.kind === "missing-language" && c.detail.startsWith("Abuja")));
});

test("town with no safe route becomes a human decision", () => {
  const p = buildPlan([fc("F1", [{ name: "Kubwa", eta: 2 }])], { routes: [], townsWithoutRoute: ["Kubwa"], routerErrors: [] }, { alerts: [], source: "templates" });
  assert.equal(p.actions[0].kind, "decide");
  assert.ok(p.conflicts.some((c) => c.kind === "no-route"));
});

test("town threatened by two fires plans for the earliest", () => {
  const p = buildPlan([fc("F1", [{ name: "Bwari", eta: 5 }]), fc("F2", [{ name: "Bwari", eta: 3 }])], { routes: [route("Bwari", "Lugbe")], townsWithoutRoute: [], routerErrors: [] }, { alerts: [], source: "templates" });
  assert.equal(p.actions[0].etaHours, 3);
  assert.deepEqual(p.actions[0].fireIds, ["F2", "F1"]);
  assert.ok(p.conflicts.some((c) => c.kind === "multiple-fires"));
});

test("escape route through another threatened town is flagged", () => {
  const throughKubwa: [number, number][] = [[7.3833, 9.2833], [7.3222, 9.1561], [7.3667, 8.9833]];
  const p = buildPlan(
    [fc("F1", [{ name: "Bwari", eta: 4 }]), fc("F2", [{ name: "Kubwa", eta: 5 }])],
    { routes: [route("Bwari", "Lugbe", throughKubwa)], townsWithoutRoute: ["Kubwa"], routerErrors: [] },
    { alerts: [], source: "templates" },
  );
  assert.ok(p.conflicts.some((c) => c.kind === "route-through-threat" && c.detail.includes("Kubwa")));
});
