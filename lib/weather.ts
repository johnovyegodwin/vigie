// Live weather from Open-Meteo (free, no key): hourly wind, humidity and temperature
// for the next hours at each fire. One request covers many locations.
export type HourlyWeather = {
  time: string[];
  windKmh: number[]; // 10 m wind speed
  windFromDeg: number[]; // meteorological direction the wind blows FROM
  rh: number[]; // relative humidity %
  tempC: number[];
};

type Fetcher = (url: string) => Promise<unknown>;
const defaultFetcher: Fetcher = async (url) => {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  return res.json();
};

export async function getWeather(points: { lat: number; lon: number }[], hours = 6, fetcher: Fetcher = defaultFetcher): Promise<HourlyWeather[]> {
  if (!points.length) return [];
  const lat = points.map((p) => p.lat.toFixed(4)).join(",");
  const lon = points.map((p) => p.lon.toFixed(4)).join(",");
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&hourly=wind_speed_10m,wind_direction_10m,relative_humidity_2m,temperature_2m` +
    `&forecast_hours=${hours}&wind_speed_unit=kmh&timezone=UTC`;
  const json = await fetcher(url);
  const list = (Array.isArray(json) ? json : [json]) as { hourly?: Record<string, (number | string)[]> }[];
  if (list.length !== points.length) throw new Error(`Open-Meteo returned ${list.length} locations for ${points.length}`);
  return list.map((loc) => {
    const h = loc.hourly;
    if (!h?.wind_speed_10m) throw new Error("Open-Meteo reply missing hourly data");
    return {
      time: h.time as string[],
      windKmh: (h.wind_speed_10m as number[]).map(Number),
      windFromDeg: (h.wind_direction_10m as number[]).map(Number),
      rh: (h.relative_humidity_2m as number[]).map(Number),
      tempC: (h.temperature_2m as number[]).map(Number),
    };
  });
}

/**
 * Recorded weather for a past moment (Open-Meteo historical archive, ERA5 reanalysis):
 * the `hours` hourly values starting at `startMs` (rounded down to the hour, UTC).
 */
export async function getWeatherAt(points: { lat: number; lon: number }[], startMs: number, hours = 6, fetcher: Fetcher = defaultFetcher): Promise<HourlyWeather[]> {
  if (!points.length) return [];
  const start = new Date(Math.floor(startMs / 3600_000) * 3600_000);
  const day = start.toISOString().slice(0, 10);
  const end = new Date(start.getTime() + 86_400_000).toISOString().slice(0, 10);
  const lat = points.map((p) => p.lat.toFixed(4)).join(",");
  const lon = points.map((p) => p.lon.toFixed(4)).join(",");
  const url =
    `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}` +
    `&start_date=${day}&end_date=${end}` +
    `&hourly=wind_speed_10m,wind_direction_10m,relative_humidity_2m,temperature_2m&wind_speed_unit=kmh&timezone=UTC`;
  const json = await fetcher(url);
  const list = (Array.isArray(json) ? json : [json]) as { hourly?: Record<string, (number | string | null)[]> }[];
  if (list.length !== points.length) throw new Error(`Open-Meteo archive returned ${list.length} locations for ${points.length}`);
  const from = start.getUTCHours();
  return list.map((loc) => {
    const h = loc.hourly;
    if (!h?.wind_speed_10m) throw new Error("Open-Meteo archive reply missing hourly data");
    const pick = (k: string) => (h[k] as (number | null)[]).slice(from, from + hours).map((v) => (v === null ? NaN : Number(v)));
    const out = {
      time: (h.time as string[]).slice(from, from + hours),
      windKmh: pick("wind_speed_10m"),
      windFromDeg: pick("wind_direction_10m"),
      rh: pick("relative_humidity_2m"),
      tempC: pick("temperature_2m"),
    };
    if (out.windKmh.length < hours || out.windKmh.some((v) => !Number.isFinite(v))) {
      throw new Error(`no recorded weather yet for ${day} (the archive lags a few days)`);
    }
    return out;
  });
}
