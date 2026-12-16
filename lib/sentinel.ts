// SENTINEL — first agent in the VIGIE chain.
// Turns thousands of raw satellite hotspots into a short list of real fire events:
//   1. rejects persistent heat sources (gas flares, industrial sites) seen day after day in the same spot
//   2. clusters the remaining recent detections into fire events
//   3. scores each event's confidence (how sure we are it is a real, active fire)
//   4. rates its threat to people (how close it is to a watched settlement)
import type { Fire } from "./firms.ts";
import { distanceKm, directionFrom, nearestPlace } from "./places.ts";

export type ThreatLevel = "high" | "elevated" | "low";

export type FireEvent = {
  id: string;
  lat: number;
  lon: number;
  detections: number;
  satellites: string[];
  totalFrp: number;
  maxFrp: number;
  firstSeen: number;
  lastSeen: number;
  radiusKm: number;
  confidence: number; // 0-100
  status: "active fire" | "unconfirmed hotspot";
  threat: ThreatLevel;
  nearest: { name: string; region: string; km: number; direction: string };
  reasons: string[];
};

export type PersistentSource = { lat: number; lon: number; days: number; detections: number };

export type LogEntry = { agent: string; step: string; detail: string };

export type SentinelReport = {
  windowEnd: number;
  rawDetections: number;
  recentDetections: number;
  persistentSources: PersistentSource[];
  rejectedAsPersistent: number;
  events: FireEvent[];
  counts: Record<ThreatLevel, number>;
  log: LogEntry[];
};

export const CONFIG = {
  recentHours: 24,
  persistentMinDays: 4, // seen on at least this many separate days in the 5-day window
  // Gas flares are fixed points, so the persistence check uses a tight ~450 m grid (3x3 ≈ 1.3 km).
  // A wider window wrongly swallowed real bush fires that burn near each other for days in peak season.
  cellDeg: 0.004,
  linkKm: 1.5, // detections closer than this belong to the same fire
  highThreatKm: 10,
  elevatedThreatKm: 30,
};

const cellKey = (lat: number, lon: number, size: number) => `${Math.floor(lat / size)}:${Math.floor(lon / size)}`;

function neighbourKeys(lat: number, lon: number, size: number): string[] {
  const i = Math.floor(lat / size), j = Math.floor(lon / size);
  const keys: string[] = [];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) keys.push(`${i + a}:${j + b}`);
  return keys;
}

/** Find spots that burn on most days: flares and industry, not wildfires. */
export function findPersistent(fires: Fire[]) {
  const daysByCell = new Map<string, Set<string>>();
  const countByCell = new Map<string, number>();
  for (const f of fires) {
    const k = cellKey(f.lat, f.lon, CONFIG.cellDeg);
    if (!daysByCell.has(k)) daysByCell.set(k, new Set());
    daysByCell.get(k)!.add(f.date);
    countByCell.set(k, (countByCell.get(k) ?? 0) + 1);
  }
  const isPersistent = (f: Fire) => {
    const days = new Set<string>();
    for (const k of neighbourKeys(f.lat, f.lon, CONFIG.cellDeg)) daysByCell.get(k)?.forEach((d) => days.add(d));
    return days.size >= CONFIG.persistentMinDays;
  };
  const sources: PersistentSource[] = [];
  const seen = new Set<string>();
  for (const f of fires) {
    if (!isPersistent(f)) continue;
    const k = cellKey(f.lat, f.lon, CONFIG.cellDeg * 3); // one marker per ~3 km
    if (seen.has(k)) continue;
    seen.add(k);
    const days = new Set<string>();
    let detections = 0;
    for (const nk of neighbourKeys(f.lat, f.lon, CONFIG.cellDeg)) {
      daysByCell.get(nk)?.forEach((d) => days.add(d));
      detections += countByCell.get(nk) ?? 0;
    }
    sources.push({ lat: f.lat, lon: f.lon, days: days.size, detections });
  }
  return { isPersistent, sources };
}

/** Group detections closer than CONFIG.linkKm into the same fire (union-find on a spatial grid). */
export function cluster(fires: Fire[]): Fire[][] {
  const parent = fires.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const grid = new Map<string, number[]>();
  const size = 0.02; // grid cell larger than link distance
  fires.forEach((f, i) => {
    const k = cellKey(f.lat, f.lon, size);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k)!.push(i);
  });
  fires.forEach((f, i) => {
    for (const k of neighbourKeys(f.lat, f.lon, size)) {
      for (const j of grid.get(k) ?? []) {
        if (j <= i) continue;
        if (distanceKm(f.lat, f.lon, fires[j].lat, fires[j].lon) <= CONFIG.linkKm) parent[find(i)] = find(j);
      }
    }
  });
  const groups = new Map<number, Fire[]>();
  fires.forEach((f, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(f);
  });
  return [...groups.values()];
}

export function assess(group: Fire[]): FireEvent {
  const n = group.length;
  const lat = group.reduce((s, f) => s + f.lat, 0) / n;
  const lon = group.reduce((s, f) => s + f.lon, 0) / n;
  const satellites = [...new Set(group.map((f) => f.source))].sort();
  const totalFrp = group.reduce((s, f) => s + f.frp, 0);
  const maxFrp = Math.max(...group.map((f) => f.frp));
  const firstSeen = Math.min(...group.map((f) => f.ts));
  const lastSeen = Math.max(...group.map((f) => f.ts));
  const radiusKm = Math.max(0.2, ...group.map((f) => distanceKm(lat, lon, f.lat, f.lon)));
  const allLow = group.every((f) => f.confidence === "l" || (/^\d+$/.test(f.confidence) && Number(f.confidence) < 30));

  const reasons: string[] = [];
  let confidence = 20;
  confidence += Math.min(30, n * 3);
  reasons.push(`${n} detection${n > 1 ? "s" : ""}`);
  if (satellites.length > 1) {
    confidence += Math.min(30, (satellites.length - 1) * 15);
    reasons.push(`confirmed by ${satellites.length} independent satellites`);
  } else {
    reasons.push("seen by a single satellite");
  }
  confidence += Math.min(20, totalFrp / 5);
  if (totalFrp >= 50) reasons.push(`intense: ${Math.round(totalFrp)} MW total fire power`);
  if (allLow) {
    confidence -= 15;
    reasons.push("all detections flagged low-confidence by NASA");
  }
  if (lastSeen - firstSeen >= 6 * 3600_000) {
    confidence += 10;
    reasons.push(`still burning ${Math.round((lastSeen - firstSeen) / 3600_000)} h after first detection`);
  }
  confidence = Math.max(0, Math.min(100, Math.round(confidence)));
  const status: FireEvent["status"] = n === 1 && satellites.length === 1 && maxFrp < 5 ? "unconfirmed hotspot" : "active fire";

  const { place, km } = nearestPlace(lat, lon);
  const nearKm = Math.max(0, km - radiusKm);
  let threat: ThreatLevel = "low";
  if (nearKm <= CONFIG.highThreatKm && confidence >= 50) threat = "high";
  else if (nearKm <= CONFIG.elevatedThreatKm) threat = "elevated";

  return {
    id: `F-${lat.toFixed(3)}-${lon.toFixed(3)}`,
    lat, lon, detections: n, satellites, totalFrp: Math.round(totalFrp * 10) / 10, maxFrp,
    firstSeen, lastSeen, radiusKm: Math.round(radiusKm * 10) / 10,
    confidence, status, threat,
    nearest: { name: place.name, region: place.region, km: Math.round(nearKm * 10) / 10, direction: directionFrom(place, lat, lon) },
    reasons,
  };
}

const THREAT_RANK: Record<ThreatLevel, number> = { high: 0, elevated: 1, low: 2 };

export function runSentinel(fires: Fire[], now = Date.now()): SentinelReport {
  const log: LogEntry[] = [];
  const valid = fires.filter((f) => f.ts > 0);
  const windowEnd = valid.length ? Math.max(...valid.map((f) => f.ts)) : now;
  const sats = new Set(valid.map((f) => f.source)).size;
  log.push({ agent: "Sentinel", step: "Ingest", detail: `${valid.length.toLocaleString("en")} satellite detections from ${sats} satellites over 5 days` });

  const { isPersistent, sources } = findPersistent(valid);
  const recent = valid.filter((f) => f.ts >= windowEnd - CONFIG.recentHours * 3600_000);
  const fresh = recent.filter((f) => !isPersistent(f));
  const rejected = recent.length - fresh.length;
  log.push({
    agent: "Sentinel", step: "Filter",
    detail: `${recent.length.toLocaleString("en")} detections in the last ${CONFIG.recentHours} h; rejected ${rejected.toLocaleString("en")} at ${sources.length} persistent heat sources (likely gas flares or industry, burning ${CONFIG.persistentMinDays}+ days)`,
  });

  const events = cluster(fresh).map(assess);
  events.sort((a, b) => THREAT_RANK[a.threat] - THREAT_RANK[b.threat] || b.confidence - a.confidence);
  const counts = { high: 0, elevated: 0, low: 0 } as Record<ThreatLevel, number>;
  events.forEach((e) => counts[e.threat]++);
  log.push({ agent: "Sentinel", step: "Cluster", detail: `grouped ${fresh.length.toLocaleString("en")} detections into ${events.length.toLocaleString("en")} distinct fire events` });
  log.push({
    agent: "Sentinel", step: "Assess",
    detail: `${counts.high} high-threat (≤${CONFIG.highThreatKm} km from a settlement), ${counts.elevated} elevated (≤${CONFIG.elevatedThreatKm} km), ${counts.low} rural`,
  });

  return {
    windowEnd, rawDetections: valid.length, recentDetections: recent.length,
    persistentSources: sources, rejectedAsPersistent: rejected, events, counts, log,
  };
}
