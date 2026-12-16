import { test } from "node:test";
import assert from "node:assert/strict";
import { validateDispatch, makeLimiter, dispatch } from "./dispatch.ts";
import { sendSms, smsConfig } from "./sms.ts";

const ok = { approver: "Duty officer Ovye", alerts: [{ town: "Bwari", lang: "en", text: "VIGIE: Evacuate Bwari now. Go to Lugbe before 17:49. Call 112." }] };

test("only well-formed VIGIE alerts can be dispatched", () => {
  assert.equal(typeof validateDispatch(ok), "object");
  assert.match(String(validateDispatch({ ...ok, approver: "" })), /approver/);
  assert.match(String(validateDispatch({ ...ok, alerts: [{ town: "Bwari", lang: "en", text: "Buy cheap phones now" }] })), /format/);
  assert.match(String(validateDispatch({ ...ok, alerts: [{ town: "Atlantis", lang: "en", text: "VIGIE Atlantis 112" }] })), /unknown town/);
});

test("limiter allows 3 per window", () => {
  let t = 0;
  const lim = makeLimiter(3, 1000, () => t);
  assert.deepEqual([lim(), lim(), lim(), lim()], [true, true, true, false]);
  t = 2000;
  assert.equal(lim(), true);
});

test("no provider: dry run, nothing sent", async () => {
  const v = validateDispatch(ok) as Exclude<ReturnType<typeof validateDispatch>, string>;
  let called = false;
  const r = await dispatch(v, { allowSms: () => true, env: {}, send: async () => { called = true; return { provider: "none", ok: true }; } });
  assert.equal(called, false);
  assert.equal(r.entries[0].status, "dry run");
  assert.equal(r.approvedBy, "Duty officer Ovye");
});

test("provider configured: first town by SMS with a demo label, others queued", async () => {
  const v = validateDispatch({ ...ok, replay: "2025-02-11", alerts: [...ok.alerts, { town: "Abuja (city centre)", lang: "pcm", text: "VIGIE: Abuja (city centre) comot. Call 112." }] }) as Exclude<ReturnType<typeof validateDispatch>, string>;
  let sent = "";
  const env = { AT_API_KEY: "k", AT_USERNAME: "sandbox", DEMO_SMS_TO: "+2348000000000" };
  const r = await dispatch(v, { allowSms: () => true, env, send: async (text) => { sent = text; return { provider: "africastalking", ok: true, id: "m1" }; } });
  assert.match(sent, /^\[VIGIE DEMO - replay of 2025-02-11/);
  assert.equal(r.entries[0].status, "sent");
  assert.equal(r.entries[1].status, "queued");
});

test("Africa's Talking request and response", async () => {
  let url = "", headers: Record<string, string> = {};
  const env = { AT_API_KEY: "k", AT_USERNAME: "sandbox", DEMO_SMS_TO: "+2348000000000" };
  assert.equal(smsConfig(env).provider, "africastalking");
  const r = await sendSms("hi", env, (async (u: RequestInfo | URL, init?: RequestInit) => {
    url = String(u); headers = init?.headers as Record<string, string>;
    return new Response(JSON.stringify({ SMSMessageData: { Recipients: [{ status: "Success", messageId: "ATX1" }] } }));
  }) as typeof fetch);
  assert.match(url, /api\.sandbox\.africastalking\.com/);
  assert.equal(headers.apiKey, "k");
  assert.deepEqual(r, { provider: "africastalking", ok: true, id: "ATX1" });
});

test("Twilio error is reported", async () => {
  const env = { TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_FROM: "+15550000000", DEMO_SMS_TO: "+2348000000000" };
  const r = await sendSms("hi", env, (async () => new Response(JSON.stringify({ message: "unverified number" }), { status: 400 })) as typeof fetch);
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /unverified/);
});

test("bad demo number is refused", async () => {
  const r = await sendSms("hi", { AT_API_KEY: "k", AT_USERNAME: "u", DEMO_SMS_TO: "0803" });
  assert.equal(r.ok, false);
});
