import { test } from "node:test";
import assert from "node:assert/strict";
import { geminiBriefing } from "./brief.ts";
import { runSentinel } from "./sentinel.ts";
import type { Fire } from "./firms.ts";

const ts = Date.parse("2026-12-16T12:00:00Z");
const f: Fire = { lat: 9.16, lon: 7.33, ts, frp: 30, confidence: "n", source: "VIIRS_SNPP_NRT", daynight: "D", date: "2026-12-16", time: "1200" };
const report = runSentinel([f, { ...f, lat: 9.161, source: "MODIS_NRT" }]);

test("no API key: rule-based briefing", async () => {
  const b = await geminiBriefing(report, "Abuja", { apiKey: "" });
  assert.equal(b.source, "rules");
});

test("Gemini reply is parsed and invented event ids are dropped", async () => {
  const id = report.events[0].id;
  const fake = (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({
    headline: "Fire near Kubwa", assessment: "One fire.", priorities: [{ eventId: id, action: "Send a team" }, { eventId: "F-made-up", action: "x" }],
  }) }] } }] }))) as typeof fetch;
  const b = await geminiBriefing(report, "Abuja", { apiKey: "k", fetcher: fake });
  assert.equal(b.source, "gemini");
  assert.equal(b.priorities.length, 1);
});

test("Gemini error falls back to rules after retries", async () => {
  let calls = 0;
  const fake = (async () => { calls++; return new Response("quota", { status: 429 }); }) as typeof fetch;
  const b = await geminiBriefing(report, "Abuja", { apiKey: "k", fetcher: fake, retryDelayMs: 1 });
  assert.equal(b.source, "rules");
  assert.match(b.note ?? "", /429/);
  assert.equal(calls, 3); // main model once, lighter model twice
});

test("overloaded primary model falls over to the lighter model", async () => {
  const id = report.events[0].id;
  const ok = JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ headline: "h", assessment: "a", priorities: [{ eventId: id, action: "x" }] }) }] } }] });
  const fake = (async (url: RequestInfo | URL) =>
    String(url).includes("lite") ? new Response(ok) : new Response(JSON.stringify({ error: { message: "This model is currently experiencing high demand. Try later" } }), { status: 503 })) as typeof fetch;
  const b = await geminiBriefing(report, "Abuja", { apiKey: "k", fetcher: fake, retryDelayMs: 1 });
  assert.equal(b.source, "gemini");
  assert.match(b.model ?? "", /lite/);
});

test("bad request is not retried", async () => {
  let calls = 0;
  const fake = (async () => { calls++; return new Response("{}", { status: 400 }); }) as typeof fetch;
  await geminiBriefing(report, "Abuja", { apiKey: "k", fetcher: fake, retryDelayMs: 1 });
  assert.equal(calls, 2); // one try per model, no retries
});
