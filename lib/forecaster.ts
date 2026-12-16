// FORECASTER — second agent in the VIGIE chain.
// For each fire that threatens people, it pulls live hourly weather and projects
// where the fire could be in 1, 3 and 6 hours, then lists the settlements in its path.
//
// Model (deliberately simple and explainable):
//  * Rate of spread: McArthur Mk5 Grassland Fire Danger Meter (Noble, Bary & Gill, 1980).
//    Harmattan savanna grass is highly cured, which is exactly what this meter was built for.
//      GFDI = 2·exp(−23.6 + 5.01·ln C + 0.0281·T − 0.226·√RH + 0.633·√V)
//      ROS (km/h) = 0.13 · GFDI   (C = curing %, T = °C, RH = %, V = 10 m wind km/h)
//  * Shape: wind-driven ellipse from the ignition point (Anderson, 1983, length-to-breadth ratio).
//  * Limitations: assumes continuous grass fuel and flat ground; ignores roads, rivers and
//    firebreaks. It is a worst-case planning envelope, not a prediction of the exact perimeter.
import type { FireEvent } from "./sentinel.ts";
import type { HourlyWeather } from "./weather.ts";
import { PLACES, distanceKm } from "./places.ts";

export const FORECAST = {
  horizons: [1, 3, 6],
  curingPct: 90, // dry-season savanna grass
  maxRosKmh: 12, // physical cap for grass fires
  midflameFactor: 0.4, // 10 m wind → mid-flame wind over open grass
  maxLB: 8,
  etaWindowDeg: 35, // a settlement is "in the path" if within this angle of the head direction
  etaMaxHours: 12,
};

export type Danger = "low–moderate" | "high" | "very high" | "severe" | "catastrophic";

export type Zone = { hours: number; headKm: number; polygon: [number, number][] };

export type AtRisk = { name: string; region: string; distanceKm: number; etaHours: number | null; inZoneHours: number | null };

export type Forecast = {
  eventId: string;
  origin: { lat: number; lon: number };
  weatherNow: { windKmh: number; windFrom: string; windFromDeg: number; rh: number; tempC: number };
  gfdi: number;
  danger: Danger;
  rosKmh: number; // current head rate of spread
  spreadToward: string;
  spreadTowardDeg: number;
  zones: Zone[];
  atRisk: AtRisk[];
  summary: string;
};

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export const compass = (d: number) => COMPASS[Math.round((((d % 360) + 360) % 360) / 22.5) % 16];

export function gfdi(tempC: number, rh: number, windKmh: number, curingPct = FORECAST.curingPct): number {
  const C = Math.max(20, Math.min(100, curingPct));
  const v = 2 * Math.exp(-23.6 + 5.01 * Math.log(C) + 0.0281 * tempC - 0.226 * Math.sqrt(Math.max(0, rh)) + 0.633 * Math.sqrt(Math.max(0, windKmh)));
  return Math.round(v * 10) / 10;
}
export const rosKmh = (g: number) => Math.min(FORECAST.maxRosKmh, 0.13 * g);

export function dangerOf(g: number): Danger {
  if (g < 12) return "low–moderate";
  if (g < 25) return "high";
  if (g < 50) return "very high";
  if (g < 100) return "severe";
  return "catastrophic";
}

/** Anderson (1983) length-to-breadth ratio from mid-flame wind in mph. */
export function lengthToBreadth(windKmh10m: number): number {
  const u = (windKmh10m * FORECAST.midflameFactor) / 1.609;
  const lb = 0.936 * Math.exp(0.2566 * u) + 0.461 * Math.exp(-0.1548 * u) - 0.397;
  return Math.max(1, Math.min(FORECAST.maxLB, lb));
}

/** Offset a lat/lon by (east, north) kilometres. */
function offset(lat: number, lon: number, eastKm: number, northKm: number): [number, number] {
  return [lon + eastKm / (111.32 * Math.cos(rad(lat))), lat + northKm / 111.32];
}

export function pointInPolygon(lon: number, lat: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Ellipse with the ignition point at its rear focus, head pointing along bearingDeg. */
export function ellipse(lat: number, lon: number, headKm: number, lb: number, bearingDeg: number, r0Km: number, steps = 48): [number, number][] {
  const sq = Math.sqrt(Math.max(0, lb * lb - 1));
  const hb = lb > 1 ? (lb + sq) / (lb - sq) : 1; // head-to-back ratio
  const backKm = headKm / hb;
  const a = (headKm + backKm) / 2 + r0Km;
  const b = (headKm + backKm) / 2 / lb + r0Km;
  const centreAlong = headKm - (headKm + backKm) / 2; // ellipse centre ahead of ignition
  const th = rad(bearingDeg);
  const ux = Math.sin(th), uy = Math.cos(th); // unit vector toward the head (east, north)
  const px = Math.cos(th), py = -Math.sin(th); // perpendicular
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = (2 * Math.PI * i) / steps;
    const along = centreAlong + a * Math.cos(t);
    const across = b * Math.sin(t);
    pts.push(offset(lat, lon, along * ux + across * px, along * uy + across * py));
  }
  return pts;
}

function bearing(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const y = Math.sin(rad(bLon - aLon)) * Math.cos(rad(bLat));
  const x = Math.cos(rad(aLat)) * Math.sin(rad(bLat)) - Math.sin(rad(aLat)) * Math.cos(rad(bLat)) * Math.cos(rad(bLon - aLon));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

export function forecastEvent(ev: FireEvent, wx: HourlyWeather): Forecast {
  const n = Math.min(wx.windKmh.length, Math.max(...FORECAST.horizons));
  // Per hour: spread distance along that hour's downwind direction.
  const hourly = Array.from({ length: n }, (_, h) => {
    const g = gfdi(wx.tempC[h], wx.rh[h], wx.windKmh[h]);
    const toward = (wx.windFromDeg[h] + 180) % 360;
    const km = rosKmh(g);
    return { g, km, toward, wind: wx.windKmh[h] };
  });

  let prevHead = 0;
  const zones: Zone[] = FORECAST.horizons.filter((H) => H <= n).map((H) => {
    let e = 0, nn = 0, windSum = 0;
    for (let h = 0; h < H; h++) {
      e += hourly[h].km * Math.sin(rad(hourly[h].toward));
      nn += hourly[h].km * Math.cos(rad(hourly[h].toward));
      windSum += hourly[h].wind;
    }
    // A worst-case envelope never shrinks, even if the wind turns back on itself.
    const headKm = Math.max(0.05, Math.hypot(e, nn), prevHead);
    prevHead = headKm;
    const dir = (deg(Math.atan2(e, nn)) + 360) % 360;
    const lb = lengthToBreadth(windSum / H);
    return { hours: H, headKm: Math.round(headKm * 100) / 100, polygon: ellipse(ev.lat, ev.lon, headKm, lb, dir, ev.radiusKm) };
  });

  const now = hourly[0];
  const peak = hourly.reduce((m, h) => (h.g > m.g ? h : m), now);
  const avgRos = hourly.reduce((s, h) => s + h.km, 0) / n;

  const atRisk: AtRisk[] = [];
  for (const p of PLACES) {
    const d = distanceKm(ev.lat, ev.lon, p.lat, p.lon);
    if (d > 80) continue;
    const zone = zones.find((z) => pointInPolygon(p.lon, p.lat, z.polygon));
    const off = Math.abs(((bearing(ev.lat, ev.lon, p.lat, p.lon) - now.toward + 540) % 360) - 180);
    let eta: number | null = null;
    if (off <= FORECAST.etaWindowDeg && avgRos > 0) {
      const t = Math.max(0, d - ev.radiusKm) / avgRos;
      if (t <= FORECAST.etaMaxHours) eta = Math.round(t * 10) / 10;
    }
    if (zone || eta !== null) {
      atRisk.push({ name: p.name, region: p.region, distanceKm: Math.round(d * 10) / 10, etaHours: eta, inZoneHours: zone?.hours ?? null });
    }
  }
  atRisk.sort((a, b) => (a.etaHours ?? 99) - (b.etaHours ?? 99));

  const six = zones[zones.length - 1];
  const summary =
    `Wind ${Math.round(now.wind)} km/h from the ${compass(wx.windFromDeg[0])}, humidity ${Math.round(wx.rh[0])}%: ` +
    `${dangerOf(peak.g)} fire danger. Could spread up to ${six ? six.headKm.toFixed(1) : "?"} km ${compass(now.toward)} in ${six?.hours ?? "?"} h` +
    (atRisk.length ? `; ${atRisk[0].name} ${atRisk[0].etaHours !== null ? `could be reached in ~${atRisk[0].etaHours} h` : "lies inside the danger zone"}.` : "; no watched settlement in its path.");

  return {
    eventId: ev.id,
    origin: { lat: ev.lat, lon: ev.lon },
    weatherNow: { windKmh: Math.round(now.wind), windFrom: compass(wx.windFromDeg[0]), windFromDeg: wx.windFromDeg[0], rh: Math.round(wx.rh[0]), tempC: Math.round(wx.tempC[0]) },
    gfdi: peak.g,
    danger: dangerOf(peak.g),
    rosKmh: Math.round(now.km * 100) / 100,
    spreadToward: compass(now.toward),
    spreadTowardDeg: Math.round(now.toward),
    zones,
    atRisk,
    summary,
  };
}
