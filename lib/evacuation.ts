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
  fireEtaHours: number | null;
  leaveWithinHours: number | null; // time left before people must be on the road
  geometry: [number, number][]; // [lon, lat]
  alternativesChecked: number;
};

export type EvacPlan = { routes: EvacRoute[]; townsWithoutRoute: string[]; routerErrors: string[] };

export const EVAC = {
  maxTowns: 4,
  destinationsPerTown: 2,
  minDestKm: 8,
  maxDestKm: 70,
  safetyMarginHours: 1, // leave at least this long before the fire could arrive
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
    .filter((x) => x.d >= EVAC.minDestKm && x.d <= EVAC.maxDestKm && x.vsFire >= 60 && x.vsPath >= 35)
    .sort((a, b) => Math.abs(a.vsPath - 90) / 30 + a.d / 25 - (Math.abs(b.vsPath - 90) / 30 + b.d / 25))
    .slice(0, EVAC.destinationsPerTown)
    .map((x) => x.p);
}

/** Kilometres of a route inside each danger-zone horizon (zones nest: 1 h ⊂ 3 h ⊂ 6 h). */
export function exposure(line: [number, number][], zones: Zone[]): { h1: number; h3: number; h6: number } {
  const out = { h1: 0, h3: 0, h6: 0 };
  for (let i = 1; i < line.length; i++) {
    const [lon0, lat0] = line[i - 1], [lon1, lat1] = line[i];
    const seg = distanceKm(lat0, lon0, lat1, lon1);
    const mLon = (lon0 + lon1) / 2, mLat = (lat0 + lat1) / 2;
    const hit = zones.filter((z) => pointInPolygon(mLon, mLat, z.polygon)).map((z) => z.hours);
    if (!hit.length) continue;
    const h = Math.min(...hit);
    if (h <= 1) out.h1 += seg;
    else if (h <= 3) out.h3 += seg;
    else out.h6 += seg;
  }
  const r = (v: number) => Math.round(v * 10) / 10;
  return { h1: r(out.h1), h3: r(out.h3), h6: r(out.h6) };
}

export function statusOf(e: { h1: number; h3: number; h6: number }): RouteStatus {
  if (e.h1 > 0.2 || e.h3 > 0.2) return "unsafe";
  if (e.h6 > 0.2) return "caution";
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
          const exp = exposure(geometry, zones);
          const durationMin = Math.round(r.duration / 60);
          const status = statusOf(exp);
          const leave = eta === null ? null : Math.round((eta - durationMin / 60 - EVAC.safetyMarginHours) * 10) / 10;
          candidates.push({
            town: name, destination: dest.name, fireId: fire.eventId,
            distanceKm: Math.round(r.distance / 100) / 10, durationMin, status, exposureKm: exp,
            fireEtaHours: eta, leaveWithinHours: leave, geometry, alternativesChecked: alts.length,
          });
        }
      } catch (e) {
        routerErrors.push(`${name} → ${dest.name}: ${(e as Error).message}`);
      }
    }
    // Safest first, then fastest.
    candidates.sort((a, b) => SCORE(a.status) - SCORE(b.status) || a.durationMin - b.durationMin);
    const best = candidates[0];
    if (best && best.status !== "unsafe") routes.push({ ...best, alternativesChecked: candidates.length });
    else townsWithoutRoute.push(name);
  }
  return { routes, townsWithoutRoute, routerErrors };
}
