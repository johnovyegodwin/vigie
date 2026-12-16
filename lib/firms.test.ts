import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFirmsCsv, getFires, sourcesFor, SOURCES, SOURCES_ARCHIVE } from "./firms.ts";

const CSV = `latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight
43.5,5.4,330.1,0.4,0.4,2026-12-16,1205,N,VIIRS,n,2.0NRT,290,12.3,D
bad,row,,,,,,,,,,,,`;

test("parses rows and skips malformed ones", () => {
  const f = parseFirmsCsv(CSV, "VIIRS_SNPP_NRT");
  assert.equal(f.length, 1);
  assert.equal(f[0].frp, 12.3);
  assert.equal(f[0].ts, Date.parse("2026-12-16T12:05:00Z"));
});

test("rejects FIRMS error text", () => {
  assert.throws(() => parseFirmsCsv("Invalid MAP_KEY.", "X"));
});

test("one failed satellite feed does not fail the request", async () => {
  const r = await getFires({
    key: "k", region: "abuja", days: 1,
    fetcher: async (url) => { if (url.includes("MODIS")) throw new Error("down"); return CSV; },
  });
  assert.equal(r.count, 3);
  assert.equal(r.sourcesFailed.length, 1);
});

test("all feeds failing throws", async () => {
  await assert.rejects(getFires({ key: "k", region: "abuja", days: 1, fetcher: async () => { throw new Error("x"); } }));
});

test("unknown region throws", async () => {
  await assert.rejects(getFires({ key: "k", region: "mars", days: 1, fetcher: async () => CSV }));
});

test("pads short acquisition times", () => {
  const f = parseFirmsCsv("latitude,longitude,acq_date,acq_time,frp\n9,7,2026-12-16,20,1", "X");
  assert.equal(f[0].time, "0020");
  assert.equal(f[0].ts, Date.parse("2026-12-16T00:20:00Z"));
});

test("old dates use the archive feeds, recent dates the near-real-time feeds", () => {
  const now = Date.parse("2026-12-16T00:00:00Z");
  assert.equal(sourcesFor(undefined, now), SOURCES);
  assert.equal(sourcesFor("2026-12-01", now), SOURCES);
  assert.equal(sourcesFor("2026-01-15", now), SOURCES_ARCHIVE);
});

test("replay falls back to the other feed set when the first has no data", async () => {
  const urls: string[] = [];
  const r = await getFires({
    key: "k", region: "abuja", days: 5, date: "2020-01-10",
    fetcher: async (url) => { urls.push(url); return url.includes("_SP") ? "latitude,longitude\n" : CSV; },
  });
  assert.equal(r.count, 4);
  assert.ok(urls.some((u) => u.includes("_SP")) && urls.some((u) => u.includes("_NRT")));
  assert.ok(urls[0].endsWith("/2020-01-10"));
});
