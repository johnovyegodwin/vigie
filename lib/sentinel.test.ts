import { test } from "node:test";
import assert from "node:assert/strict";
import { runSentinel, cluster, assess } from "./sentinel.ts";
import type { Fire } from "./firms.ts";

const H = 3600_000;
const END = Date.parse("2026-12-16T12:00:00Z");
const fire = (lat: number, lon: number, hoursAgo: number, source = "VIIRS_SNPP_NRT", frp = 10, confidence = "n"): Fire => {
  const ts = END - hoursAgo * H;
  const d = new Date(ts).toISOString();
  return { lat, lon, ts, frp, confidence, source, daynight: "D", date: d.slice(0, 10), time: d.slice(11, 13) + d.slice(14, 16) };
};

test("gas flare burning every day is rejected; new fire near Kubwa is kept", () => {
  const flare = [0, 24, 48, 72, 96].map((h) => fire(5.0, 6.5, h)); // same spot, 5 days
  const kubwa = [fire(9.16, 7.33, 1), fire(9.161, 7.331, 2, "VIIRS_NOAA20_NRT"), fire(9.162, 7.33, 3, "MODIS_NRT")];
  const r = runSentinel([...flare, ...kubwa]);
  assert.equal(r.persistentSources.length, 1);
  assert.equal(r.rejectedAsPersistent, 2); // 0h and 24h detections fall in the window
  assert.equal(r.events.length, 1);
  const e = r.events[0];
  assert.equal(e.nearest.name, "Kubwa");
  assert.equal(e.threat, "high");
  assert.equal(e.satellites.length, 3);
  assert.ok(e.confidence >= 50);
  assert.ok(r.log.length >= 4);
});

test("detections far apart become separate events", () => {
  const groups = cluster([fire(9, 7, 1), fire(9.005, 7.005, 1), fire(9.5, 7.5, 1)]);
  assert.equal(groups.length, 2);
});

test("old detections outside the 24h window are not events", () => {
  const r = runSentinel([fire(9, 7, 0), fire(10, 8, 30)]);
  assert.equal(r.events.length, 1);
});

test("single faint detection is an unconfirmed hotspot", () => {
  const e = assess([fire(12.5, 4.0, 1, "VIIRS_SNPP_NRT", 2, "l")]);
  assert.equal(e.status, "unconfirmed hotspot");
  assert.equal(e.threat, "low");
});

test("empty input does not crash", () => {
  const r = runSentinel([]);
  assert.equal(r.events.length, 0);
});

test("separate bush fires 2 km apart on different days are not mistaken for a flare", () => {
  // A dry-season pattern: new fires each day, a couple of km from the previous day's.
  const fires = [0, 24, 48, 72, 96].map((h, i) => fire(9.0 + i * 0.018, 7.0, h));
  const r = runSentinel(fires);
  assert.equal(r.persistentSources.length, 0);
  assert.equal(r.rejectedAsPersistent, 0);
});

test("a flare with normal satellite position jitter (~300 m) is still caught", () => {
  const jitter = [0, 0.002, -0.002, 0.001, -0.001];
  const flare = [0, 24, 48, 72, 96].map((h, i) => fire(5.0 + jitter[i], 6.5 - jitter[i], h));
  const r = runSentinel(flare);
  assert.equal(r.persistentSources.length, 1);
});
