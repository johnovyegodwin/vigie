import { test } from "node:test";
import assert from "node:assert/strict";
import { validateDispatch, makeLimiter, dispatch } from "./dispatch.ts";
import { smsConfig } from "./sms.ts";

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
  const r = await dispatch(v, { allowSms: () => true, env: {}, send: async () => { called = true; return { reference: "x", provider: "none", state: "dry-run", recipients: [] }; } });
  assert.equal(called, false);
  assert.equal(r.entries[0].status, "dry run");
  assert.equal(r.approvedBy, "Duty officer Ovye");
});

test("eBulkSMS configured: first town by SMS with a demo label, others queued", async () => {
  const v = validateDispatch({ ...ok, replay: "2025-02-11", alerts: [...ok.alerts, { town: "Abuja (city centre)", lang: "pcm", text: "VIGIE: Abuja (city centre) comot. Call 112." }] }) as Exclude<ReturnType<typeof validateDispatch>, string>;
  let sent = "";
  const env = { EBULKSMS_USERNAME: "u", EBULKSMS_API_KEY: "k", DEMO_SMS_TO: "08031234567" };
  assert.equal(smsConfig(env).provider, "ebulksms");
  const r = await dispatch(v, { allowSms: () => true, env, send: async (text) => { sent = text; return { reference: "vgref", provider: "ebulksms", state: "success", providerStatus: "SUCCESS", totalSent: 1, cost: 2, recipients: ["2348031234567"] }; } });
  assert.match(sent, /^\[DEMO replay 2025-02-11, not real\] VIGIE/);
  assert.equal(r.entries[0].status, "sent");
  assert.equal(r.entries[0].sms?.providerStatus, "SUCCESS");
  assert.equal(r.entries[1].status, "queued");
});

test("eBulkSMS rejection shows as failed, never as sent", async () => {
  const v = validateDispatch(ok) as Exclude<ReturnType<typeof validateDispatch>, string>;
  const env = { EBULKSMS_USERNAME: "u", EBULKSMS_API_KEY: "k", DEMO_SMS_TO: "08031234567" };
  const r = await dispatch(v, { allowSms: () => true, env, send: async () => ({ reference: "vgref", provider: "ebulksms", state: "failed", providerStatus: "INSUFFICIENT_CREDIT", error: "eBulkSMS balance is too low", recipients: [] }) });
  assert.equal(r.entries[0].status, "failed");
  assert.match(r.entries[0].detail, /balance is too low/);
});
