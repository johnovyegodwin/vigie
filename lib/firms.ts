// NASA FIRMS client: live satellite fire detections.
export type Fire = {
  lat: number;
  lon: number;
  frp: number; // fire radiative power, MW
  confidence: string;
  date: string;
  time: string;
  daynight: string;
  source: string;
  ts: number; // acquisition time, ms since epoch (UTC)
};

export type FiresResult = {
  region: string;
  bbox: string;
  count: number;
  fires: Fire[];
  sourcesFailed: string[];
  fetchedAt: number;
};

// west,south,east,north
export const REGIONS: Record<string, string> = {
  abuja: "6.6,8.4,7.9,9.6", // Federal Capital Territory and surroundings
  nigeria: "2.6,4.2,14.7,13.9",
  westafrica: "-18,4,16,18",
  world: "world",
};

// Three VIIRS satellites + MODIS: more passes means faster detection.
export const SOURCES = ["VIIRS_SNPP_NRT", "VIIRS_NOAA20_NRT", "VIIRS_NOAA21_NRT", "MODIS_NRT"];
// Older days come from NASA's standard-processing archive instead of near-real-time feeds.
export const SOURCES_ARCHIVE = ["VIIRS_SNPP_SP", "VIIRS_NOAA20_SP", "VIIRS_NOAA21_SP", "MODIS_SP"];
const NRT_DAYS = 55;

export function sourcesFor(date?: string, now = Date.now()): string[] {
  if (!date) return SOURCES;
  const age = (now - Date.parse(`${date}T00:00:00Z`)) / 86_400_000;
  return age > NRT_DAYS ? SOURCES_ARCHIVE : SOURCES;
}

const FIRMS_URL = "https://firms.modaps.eosdis.nasa.gov/api/area/csv";

export function parseFirmsCsv(text: string, source: string): Fire[] {
  const trimmed = text.trim();
  if (/^(invalid|error|<)/i.test(trimmed)) throw new Error(trimmed.slice(0, 200));
  const lines = trimmed.split(/\r?\n/);
  if (lines.length < 2) return [];
  const header = lines[0].split(",");
  const col = (name: string) => header.indexOf(name);
  const iLat = col("latitude"), iLon = col("longitude"), iFrp = col("frp"), iConf = col("confidence"),
    iDate = col("acq_date"), iTime = col("acq_time"), iDn = col("daynight");
  if (iLat < 0 || iLon < 0) throw new Error("Unexpected FIRMS format: no latitude/longitude columns");

  const fires: Fire[] = [];
  for (const line of lines.slice(1)) {
    const c = line.split(",");
    const lat = Number(c[iLat]), lon = Number(c[iLon]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || c[iLat] === "" || c[iLon] === "") continue; // skip bad rows
    const date = c[iDate] ?? "";
    const time = (c[iTime] ?? "").padStart(4, "0"); // FIRMS sends "20" for 00:20
    const ts = Date.parse(`${date}T${time.slice(0, 2)}:${time.slice(2, 4)}:00Z`);
    fires.push({
      lat, lon, ts: Number.isFinite(ts) ? ts : 0,
      frp: Number(c[iFrp]) || 0,
      confidence: c[iConf] ?? "",
      date,
      time,
      daynight: c[iDn] ?? "",
      source,
    });
  }
  return fires;
}

type Fetcher = (url: string) => Promise<string>;

const defaultFetcher: Fetcher = async (url) => {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
};

export async function getFires(opts: {
  key: string;
  region: string;
  days: number;
  date?: string;
  fetcher?: Fetcher;
}): Promise<FiresResult> {
  const area = REGIONS[opts.region];
  if (!area) throw new Error(`Unknown region. Use one of: ${Object.keys(REGIONS).join(", ")}`);
  const fetcher = opts.fetcher ?? defaultFetcher;

  const query = async (sources: string[]) => {
    // Query all satellites in parallel; one failing feed must not kill the response.
    const results = await Promise.allSettled(
      sources.map(async (source) => {
        let url = `${FIRMS_URL}/${opts.key}/${source}/${area}/${opts.days}`;
        if (opts.date) url += `/${opts.date}`;
        return parseFirmsCsv(await fetcher(url), source);
      }),
    );
    const fires: Fire[] = [];
    const sourcesFailed: string[] = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") fires.push(...r.value);
      else sourcesFailed.push(`${sources[i]}: ${(r.reason as Error)?.message ?? r.reason}`);
    });
    return { fires, sourcesFailed, allFailed: sourcesFailed.length === sources.length };
  };

  const first = sourcesFor(opts.date);
  let res = await query(first);
  // For past days NASA moves data from the near-real-time feeds to the archive over time:
  // if the first set has nothing, try the other one.
  if (opts.date && (res.allFailed || res.fires.length === 0)) {
    const other = first === SOURCES ? SOURCES_ARCHIVE : SOURCES;
    const alt = await query(other);
    if (!alt.allFailed && alt.fires.length) res = alt;
  }
  if (res.allFailed) throw new Error(`All satellite feeds failed: ${res.sourcesFailed.join(" | ")}`);
  return { region: opts.region, bbox: area, count: res.fires.length, fires: res.fires, sourcesFailed: res.sourcesFailed, fetchedAt: Date.now() };
}
