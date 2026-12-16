// Settlements VIGIE watches over. Coordinates are approximate city centres.
export type Place = { name: string; lat: number; lon: number; region: string };

export const PLACES: Place[] = [
  // Federal Capital Territory and around
  { name: "Abuja (city centre)", lat: 9.0579, lon: 7.4951, region: "FCT" },
  { name: "Kubwa", lat: 9.1561, lon: 7.3222, region: "FCT" },
  { name: "Bwari", lat: 9.2833, lon: 7.3833, region: "FCT" },
  { name: "Gwagwalada", lat: 8.9428, lon: 7.0833, region: "FCT" },
  { name: "Kuje", lat: 8.8797, lon: 7.2272, region: "FCT" },
  { name: "Kwali", lat: 8.8833, lon: 7.0167, region: "FCT" },
  { name: "Abaji", lat: 8.4756, lon: 6.9433, region: "FCT" },
  { name: "Nyanya", lat: 9.0167, lon: 7.5667, region: "FCT" },
  { name: "Lugbe", lat: 8.9833, lon: 7.3667, region: "FCT" },
  { name: "Suleja", lat: 9.1806, lon: 7.1794, region: "Niger" },
  { name: "Mararaba", lat: 9.0333, lon: 7.6000, region: "Nasarawa" },
  { name: "Keffi", lat: 8.8486, lon: 7.8736, region: "Nasarawa" },
  // Major Nigerian cities
  { name: "Lagos", lat: 6.5244, lon: 3.3792, region: "Lagos" },
  { name: "Kano", lat: 12.0022, lon: 8.5920, region: "Kano" },
  { name: "Ibadan", lat: 7.3775, lon: 3.9470, region: "Oyo" },
  { name: "Kaduna", lat: 10.5105, lon: 7.4165, region: "Kaduna" },
  { name: "Port Harcourt", lat: 4.8156, lon: 7.0498, region: "Rivers" },
  { name: "Benin City", lat: 6.3350, lon: 5.6037, region: "Edo" },
  { name: "Maiduguri", lat: 11.8311, lon: 13.1510, region: "Borno" },
  { name: "Jos", lat: 9.8965, lon: 8.8583, region: "Plateau" },
  { name: "Ilorin", lat: 8.4966, lon: 4.5426, region: "Kwara" },
  { name: "Enugu", lat: 6.4584, lon: 7.5464, region: "Enugu" },
  { name: "Minna", lat: 9.6139, lon: 6.5569, region: "Niger" },
  { name: "Lokoja", lat: 7.8023, lon: 6.7333, region: "Kogi" },
  { name: "Makurdi", lat: 7.7337, lon: 8.5214, region: "Benue" },
  { name: "Lafia", lat: 8.4939, lon: 8.5153, region: "Nasarawa" },
  { name: "Sokoto", lat: 13.0059, lon: 5.2476, region: "Sokoto" },
  { name: "Bauchi", lat: 10.3158, lon: 9.8442, region: "Bauchi" },
  { name: "Yola", lat: 9.2035, lon: 12.4954, region: "Adamawa" },
  { name: "Warri", lat: 5.5167, lon: 5.7500, region: "Delta" },
  { name: "Owerri", lat: 5.4836, lon: 7.0333, region: "Imo" },
  { name: "Abeokuta", lat: 7.1475, lon: 3.3619, region: "Ogun" },
];

const R = 6371; // km
const rad = (d: number) => (d * Math.PI) / 180;

export function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = rad(bLat - aLat), dLon = rad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
/** Compass direction of point (lat,lon) as seen from the place. */
export function directionFrom(place: Place, lat: number, lon: number): string {
  const y = Math.sin(rad(lon - place.lon)) * Math.cos(rad(lat));
  const x = Math.cos(rad(place.lat)) * Math.sin(rad(lat)) - Math.sin(rad(place.lat)) * Math.cos(rad(lat)) * Math.cos(rad(lon - place.lon));
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  return DIRS[Math.round(deg / 45) % 8];
}

export function nearestPlace(lat: number, lon: number): { place: Place; km: number } {
  let best = PLACES[0], bestKm = Infinity;
  for (const p of PLACES) {
    const d = distanceKm(lat, lon, p.lat, p.lon);
    if (d < bestKm) { best = p; bestKm = d; }
  }
  return { place: best, km: bestKm };
}
