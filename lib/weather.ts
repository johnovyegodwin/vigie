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
