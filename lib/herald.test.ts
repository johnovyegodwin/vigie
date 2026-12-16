import { test } from "node:test";
import assert from "node:assert/strict";
import { clean, smsInfo, alertFacts, templateMessages, checkMessage, runHerald, watClock, type AlertFacts } from "./herald.ts";
import { forecastEvent } from "./forecaster.ts";
import type { FireEvent } from "./sentinel.ts";
import type { EvacPlan } from "./evacuation.ts";

test("SMS sizing: GSM-7 vs UCS-2", () => {
  assert.deepEqual([smsInfo("a".repeat(160)).segments, smsInfo("a".repeat(161)).segments], [1, 2]);
  const yo = smsInfo("Ẹ jáde kúrò ní Bwari");
  assert.equal(yo.encoding, "UCS-2");
  assert.equal(smsInfo("x".repeat(71) + "ẹ").segments, 2);
  assert.equal(smsInfo("{").chars, 2); // GSM extension character
});

test("West Africa Time clock", () => {
  assert.equal(watClock(Date.parse("2025-02-11T14:25:00Z")), "15:25");
});

const ev: FireEvent = {
  id: "F1", lat: 9.333, lon: 7.443, detections: 4, satellites: ["A", "B"], totalFrp: 42, maxFrp: 20, firstSeen: 0, lastSeen: 0,
  radiusKm: 0.5, confidence: 55, status: "active fire", threat: "high", nearest: { name: "Bwari", region: "FCT", km: 8, direction: "NE" }, reasons: [],
};
const wx = { time: Array(6).fill(""), windKmh: Array(6).fill(15), windFromDeg: Array(6).fill(55), rh: Array(6).fill(9), tempC: Array(6).fill(36) };
const fc = forecastEvent(ev, wx);
const ref = Date.parse("2025-02-11T14:25:00Z");
const evac: EvacPlan = {
  routes: [{ town: "Bwari", destination: "Lugbe", fireId: "F1", distanceKm: 46.4, durationMin: 45, status: "caution", exposureKm: { h1: 0, h3: 0, h6: 4 },
    slackHours: 2.4, fireEtaHours: 4.5, leaveWithinHours: 2.4, geometry: [], alternativesChecked: 3 }],
  townsWithoutRoute: [], routerErrors: [],
};

test("facts: Bwari evacuates to Lugbe, fire to the north-east, leave-by in WAT", () => {
  const facts = alertFacts([fc], evac, ref);
  const b = facts.find((f) => f.town === "Bwari")!;
  assert.equal(b.severity, "evacuate");
  assert.equal(b.destination, "Lugbe");
  assert.equal(b.fireFrom, "north-east");
  assert.equal(b.leaveBy, "17:49"); // 15:25 WAT + 2.4 h
  assert.equal(b.issuedAt, "15:25");
});

test("templates pass their own checks and fit one SMS", () => {
  for (const f of alertFacts([fc], evac, ref)) {
    const t = templateMessages(f);
    for (const lang of ["en", "pcm"] as const) {
      assert.equal(checkMessage(t[lang], f, lang), null, `${lang}: ${t[lang]}`);
      assert.equal(smsInfo(t[lang]!).segments, 1);
    }
  }
});

test("a translation that changes the leave-by time is dropped", () => {
  const f = alertFacts([fc], evac, ref).find((x) => x.town === "Bwari")!;
  assert.match(checkMessage("VIGIE Bwari: ku tafi Lugbe kafin 17:50. 112", f, "ha") ?? "", /leave-by/);
  assert.equal(checkMessage("VIGIE Bwari: ku tafi Lugbe kafin 17:49. 112", f, "ha"), null);
});

const facts = alertFacts([fc], evac, ref);
const gem = (alerts: unknown) => (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ alerts }) }] } }] }))) as typeof fetch;

test("Gemini alerts are checked language by language", async () => {
  const bad = "VIGIE Bwari: go Lugbe at 18:00. 112"; // wrong time
  const good = (lang: string) => `VIGIE ${lang} Bwari: Lugbe 17:49. 112`;
  const res = await runHerald(facts, { apiKey: "k", fetcher: gem([{ town: "Bwari", en: good("en"), ha: good("ha"), yo: "VIGIE Bwari: ẹ lọ sí Lugbe kí 17:49 tó dé. 112", ig: bad, pcm: good("pcm") }]) });
  const b = res.alerts.find((a) => a.town === "Bwari")!;
  assert.equal(res.source, "gemini");
  assert.ok(b.messages.en && b.messages.ha && b.messages.yo && b.messages.pcm);
  assert.equal(b.messages.yo!.encoding, "UCS-2");
  assert.ok(!b.messages.ig);
  assert.deepEqual(b.dropped, ["ig"]);
});

test("missing English from Gemini falls back to the template", async () => {
  const res = await runHerald(facts, { apiKey: "k", fetcher: gem([{ town: "Bwari", ha: "VIGIE Bwari Lugbe 17:49 112" }]) });
  assert.match(res.alerts.find((a) => a.town === "Bwari")!.messages.en!.text, /^VIGIE FIRE ALERT Bwari/);
});

test("Gemini down: English and Pidgin templates", async () => {
  const res = await runHerald(facts, { apiKey: "k", retryDelayMs: 1, fetcher: (async () => new Response("{}", { status: 503 })) as typeof fetch });
  assert.equal(res.source, "templates");
  assert.ok(res.alerts.every((a) => a.messages.en && a.messages.pcm));
});

test("nothing to announce", async () => {
  assert.deepEqual((await runHerald([])).alerts, []);
});

test("stray accent marks not attached to a letter are removed", () => {
  assert.equal(clean("Ẹ lọ sí Lugbe lójú \u0323nà 46 km"), "Ẹ lọ sí Lugbe lójú nà 46 km");
  assert.equal(clean("ọ̀nà"), "ọ̀nà".normalize("NFC"));
});
