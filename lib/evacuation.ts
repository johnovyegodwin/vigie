// EVACUATION — third agent in the VIGIE chain.
// For every town the Forecaster puts in a fire's path, it:
//   1. picks safe destination towns that lie away from the fire and outside every danger zone
//   2. asks a road router (OSRM, OpenStreetMap roads) for the real driving routes there, with alternatives
//   3. measures how much of each route runs through the 1 h / 3 h / 6 h danger zones
//   4. keeps the safest route and says when people must leave by
import type { Forecast } from "./forecaster.ts";
import { pointInPolygon } from "./forecaster.ts";
import { PLACES, distanceKm, type Place } from "./places.ts";

export type RouteStatus = "clear" | "caution" | "unsafe";

export type EvacRoute = {
  town: string;
  destination: string;
  fireId: string;
  distanceKm: number;
  durationMin: number;
  status: RouteStatus;
  exposureKm: { h1: number; h3: number; h6: number };
  slackHours: number | null; // spare time before the fire could reach the most exposed stretch of road (null: never in a zone)
  fireEtaHours: number | null;
  leaveWithinHours: number | null; // time left before people must be on the road
  geometry: [number, number][]; // [lon, lat]
  alternativesChecked: number;
};

export type EvacPlan = { routes: EvacRoute[]; townsWithoutRoute: string[]; routerErrors: string[] };

export const EVAC = {
  maxTowns: 4,
  destinationsPerTown: 3,
  minDestKm: 8,
  maxDestKm: 70,
  safetyMarginHours: 1, // leave at least this long before the fire could reach the town
  roadMarginHours: 0.5, // pass any stretch of road at least this long before the fire could reach it
  requestGapMs: 400, // be polite to the public routing server
  budgetMs: 20000, // never let routing hold up the whole emergency run
};

type Zone = { hours: number; polygon: [number, number][] };

const rad = (d: number) => (d * Math.PI) / 180;
function bearing(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const y = Math.sin(rad(bLon - aLon)) * Math.cos(rad(bLat));
  const x = Math.cos(rad(aLat)) * Math.sin(rad(bLat)) - Math.sin(rad(aLat)) * Math.cos(rad(bLat)) * Math.cos(rad(bLon - aLon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const insideAny = (lon: number, lat: number, zones: Zone[]) => zones.some((z) => pointInPolygon(lon, lat, z.polygon));

/**
 * Safe destinations: never toward the fire and never straight down its path (running ahead of a
 * wind-driven fire keeps people inside its spread zone). The best direction is crosswind, out of the
 * projected path. Destinations must also be outside every danger zone and not threatened themselves.
 */
export function chooseDestinations(
  town: Place,
  fire: { lat: number; lon: number; spreadTowardDeg: number },
  zones: Zone[],
  threatened: Set<string>,
): Place[] {
  const toFire = bearing(town.lat, town.lon, fire.lat, fire.lon);
  const diff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
  return PLACES.filter((p) => p.name !== town.name && !threatened.has(p.name) && !insideAny(p.lon, p.lat, zones))
    .map((p) => {
      const d = distanceKm(town.lat, town.lon, p.lat, p.lon);
      const dir = bearing(town.lat, town.lon, p.lat, p.lon);
      return { p, d, vsPath: diff(dir, fire.spreadTowardDeg), vsFire: diff(dir, toFire) };
    })
    // Hard limits only: not toward the fire, not straight down its path. Every route is then
    // checked against the fire's timing, so the ranking below just prefers crosswind escapes.
    .filter((x) => x.d >= EVAC.minDestKm && x.d <= EVAC.maxDestKm && x.vsFire >= 45 && x.vsPath >= 20)
    .sort((a, b) => Math.abs(a.vsPath - 90) / 30 + a.d / 25 - (Math.abs(b.vsPath - 90) / 30 + b.d / 25))
    .slice(0, EVAC.destinationsPerTown)
    .map((x) => x.p);
}

/**
 * Time-aware check of a route against the danger zones (zones nest: 1 h ⊂ 3 h ⊂ 6 h).
 * A stretch of road inside the 3 h zone but outside the 1 h zone cannot burn before ~1 h, so it is
 * safe to drive through in the first half hour, but not later. For each stretch we compare when the
 * car would pass it (leaving now, constant speed) with the earliest time the fire could be there.
 */
export function assessRoute(line: [number, number][], zones: Zone[], durationHours: number) {
  const km = { h1: 0, h3: 0, h6: 0 };
  const segs: { len: number; mid: [number, number] }[] = [];
  let total = 0;
  for (let i = 1; i < line.length; i++) {
    const [lon0, lat0] = line[i - 1], [lon1, lat1] = line[i];
    const len = distanceKm(lat0, lon0, lat1, lon1);
    segs.push({ len, mid: [(lon0 + lon1) / 2, (lat0 + lat1) / 2] });
    total += len;
  }
  const horizons = [...new Set(zones.map((z) => z.hours))].sort((a, b) => a - b);
  let slack = Infinity, done = 0;
  for (const sg of segs) {
    const passAt = total > 0 ? ((done + sg.len / 2) / total) * durationHours : 0;
    done += sg.len;
    const hit = zones.filter((z) => pointInPolygon(sg.mid[0], sg.mid[1], z.polygon)).map((z) => z.hours);
    if (!hit.length) continue;
    const h = Math.min(...hit);
    if (h <= 1) km.h1 += sg.len; else if (h <= 3) km.h3 += sg.len; else km.h6 += sg.len;
    const earliest = horizons.filter((x) => x < h).pop() ?? 0; // fire cannot reach this ring before the previous horizon
    slack = Math.min(slack, earliest - passAt - EVAC.roadMarginHours);
  }
  const r = (v: number) => Math.round(v * 10) / 10;
  const exposureKm = { h1: r(km.h1), h3: r(km.h3), h6: r(km.h6) };
  const slackHours = Number.isFinite(slack) ? r(slack) : null;
  const status: RouteStatus = slackHours === null ? "clear" : slackHours >= 0 ? "caution" : "unsafe";
  return { exposureKm, slackHours, status };
}

/** Kilometres of a route inside each danger-zone horizon. */
export function exposure(line: [number, number][], zones: Zone[]) {
  return assessRoute(line, zones, 1).exposureKm;
}

export function statusOf(e: { h1: number; h3: number; h6: number }): RouteStatus {
  if (e.h1 > 0.2) return "unsafe";
  if (e.h3 > 0.2 || e.h6 > 0.2) return "caution";
  return "clear";
}

type OsrmRoute = { distance: number; duration: number; geometry: { coordinates: [number, number][] } };
export type RouteFetcher = (from: Place, to: Place) => Promise<OsrmRoute[]>;

export const osrmFetcher: RouteFetcher = async (from, to) => {
  const url =
    `https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}` +
    `?alternatives=3&overview=full&geometries=geojson`;
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000), headers: { "User-Agent": "VIGIE crisis-command demo" } });
  if (!res.ok) throw new Error(`router HTTP ${res.status}`);
  const json = await res.json();
  if (json.code !== "Ok") throw new Error(`router: ${json.code}`);
  return json.routes as OsrmRoute[];
};

const SCORE = (s: RouteStatus) => (s === "clear" ? 0 : s === "caution" ? 1 : 2);

export async function planEvacuation(forecasts: Forecast[], opts: { fetcher?: RouteFetcher; gapMs?: number; budgetMs?: number } = {}): Promise<EvacPlan> {
  const fetcher = opts.fetcher ?? osrmFetcher;
  const deadline = Date.now() + (opts.budgetMs ?? EVAC.budgetMs);
  const gap = opts.gapMs ?? EVAC.requestGapMs;
  const zones: Zone[] = forecasts.flatMap((f) => f.zones);
  const byName = new Map(PLACES.map((p) => [p.name, p]));

  // Threatened towns, most urgent first, each tied to the fire that threatens it soonest.
  const threats = new Map<string, { fire: Forecast; eta: number | null }>();
  for (const f of forecasts) {
    for (const a of f.atRisk) {
      const urgency = a.etaHours ?? a.inZoneHours ?? 99;
      const cur = threats.get(a.name);
      if (!cur || urgency < (cur.eta ?? 99)) threats.set(a.name, { fire: f, eta: a.etaHours ?? a.inZoneHours });
    }
  }
  const ordered = [...threats.entries()].sort((a, b) => (a[1].eta ?? 99) - (b[1].eta ?? 99)).slice(0, EVAC.maxTowns);
  const threatened = new Set(threats.keys());

  const routes: EvacRoute[] = [];
  const townsWithoutRoute: string[] = [];
  const routerErrors: string[] = [];
  let first = true;

  for (const [name, { fire, eta }] of ordered) {
    const town = byName.get(name);
    if (!town) continue;
    const fireCentre = { ...fire.origin, spreadTowardDeg: fire.spreadTowardDeg };
    const candidates: EvacRoute[] = [];
    for (const dest of chooseDestinations(town, fireCentre, zones, threatened)) {
      if (Date.now() > deadline) {
        routerErrors.push(`${name} → ${dest.name}: skipped, routing time budget used up`);
        continue;
      }
      if (!first && gap) await new Promise((r) => setTimeout(r, gap));
      first = false;
      try {
        const alts = await fetcher(town, dest);
        for (const r of alts) {
          const geometry = r.geometry.coordinates;
          const durationMin = Math.round(r.duration / 60);
          const { exposureKm: exp, slackHours, status } = assessRoute(geometry, zones, r.duration / 3600);
          // Leave-by: before the fire reaches the town (with margin) and before the road closes.
          const townLimit = eta === null ? Infinity : eta - durationMin / 60 - EVAC.safetyMarginHours;
          const limit = Math.min(townLimit, slackHours ?? Infinity);
          const leave = Number.isFinite(limit) ? Math.round(limit * 10) / 10 : null;
          candidates.push({
            town: name, destination: dest.name, fireId: fire.eventId,
            distanceKm: Math.round(r.distance / 100) / 10, durationMin, status, exposureKm: exp, slackHours,
            fireEtaHours: eta, leaveWithinHours: leave, geometry, alternativesChecked: alts.length,
          });
        }
      } catch (e) {
        routerErrors.push(`${name} → ${dest.name}: ${(e as Error).message}`);
      }
    }
    // Safest first, then fastest.
    candidates.sort((a, b) => SCORE(a.status) - SCORE(b.status) || (b.slackHours ?? 99) - (a.slackHours ?? 99) || a.durationMin - b.durationMin);
    const best = candidates[0];
    if (best && best.status !== "unsafe") routes.push({ ...best, alternativesChecked: candidates.length });
    else townsWithoutRoute.push(name);
  }
  return { routes, townsWithoutRoute, routerErrors };
}
