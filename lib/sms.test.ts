import { test } from "node:test";
import assert from "node:assert/strict";
import { normaliseNg, recipients, sendSms, getBalance, newReference, describeStatus } from "./sms.ts";

const ENV = { EBULKSMS_USERNAME: "user@example.com", EBULKSMS_API_KEY: "secret-key-123", EBULKSMS_SENDER: "VIGIE", ALERT_SMS_TO: "0803 123-4567" };
const reply = (obj: unknown, status = 200) => (async () => new Response(JSON.stringify(obj), { status })) as typeof fetch;

test("Nigerian number formats are normalised", () => {
  for (const n of ["08031234567", "+2348031234567", "2348031234567", "8031234567", "(0803) 123-4567"]) assert.equal(normaliseNg(n), "2348031234567", n);
  for (const n of ["", "12345", "0803123456", "+447911123456", "05031234567", "abc"]) assert.equal(normaliseNg(n), null, n);
});

test("recipients are deduplicated and invalid ones reported", () => {
  const r = recipients(["08031234567", "+2348031234567", "08051234567", "bad"]);
  assert.deepEqual(r.valid, ["2348031234567", "2348051234567"]);
  assert.deepEqual(r.invalid, ["bad"]);
});

test("references are unique and at most 30 characters", () => {
  const a = newReference(), b = newReference();
  assert.notEqual(a, b);
  assert.ok(a.length <= 30);
});

test("request body follows the eBulkSMS format, with dndsender and flash 0", async () => {
  let sent: any;
  await sendSms("VIGIE test 112", ENV, (async (_u: RequestInfo | URL, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ response: { status: "SUCCESS", totalsent: 1, cost: 2 } }));
  }) as typeof fetch);
  assert.equal(sent.SMS.message.sender, "VIGIE");
  assert.equal(sent.SMS.message.flash, "0");
  assert.equal(sent.SMS.dndsender, 1);
  assert.deepEqual(sent.SMS.recipients.gsm.map((g: { msidn: string }) => g.msidn), ["2348031234567"]);
  assert.ok(sent.SMS.recipients.gsm[0].msgid.length <= 30);
});

test("only status SUCCESS counts as sent", async () => {
  const ok = await sendSms("VIGIE x 112", ENV, reply({ response: { status: "SUCCESS", totalsent: 1, cost: 2 } }));
  assert.equal(ok.state, "success");
  assert.equal(ok.totalSent, 1);
  const credit = await sendSms("VIGIE x 112", ENV, reply({ response: { status: "INSUFFICIENT_CREDIT" } }));
  assert.equal(credit.state, "failed");
  assert.equal(credit.error, "eBulkSMS balance is too low");
  const garbage = await sendSms("VIGIE x 112", ENV, reply({ hello: 1 }));
  assert.equal(garbage.state, "failed");
  assert.equal(describeStatus("AUTH_FAILURE"), "eBulkSMS username or API key is invalid");
});

test("HTTP error and network failure are reported as unreachable", async () => {
  assert.match((await sendSms("VIGIE x 112", ENV, reply({}, 500))).error ?? "", /could not be reached/);
  const net = await sendSms("VIGIE x 112", ENV, (async () => { throw new TypeError("fetch failed"); }) as typeof fetch);
  assert.match(net.error ?? "", /could not be reached/);
});

test("a timeout is 'uncertain' and is not retried", async () => {
  let calls = 0;
  const t = await sendSms("VIGIE x 112", ENV, (async () => { calls++; throw Object.assign(new Error("t"), { name: "TimeoutError" }); }) as typeof fetch);
  assert.equal(t.state, "uncertain");
  assert.equal(calls, 1);
});

test("bad sender, empty message, bad alert number and missing credentials are refused before calling", async () => {
  const never = (async () => { throw new Error("should not call"); }) as typeof fetch;
  assert.match((await sendSms("VIGIE x", { ...ENV, EBULKSMS_SENDER: "VIGIE-ALERTS-NG" }, never)).error ?? "", /1–11/);
  assert.match((await sendSms("   ", ENV, never)).error ?? "", /empty/);
  assert.match((await sendSms("VIGIE x", { ...ENV, ALERT_SMS_TO: "12345" }, never)).error ?? "", /ALERT_SMS_TO/);
  assert.equal((await sendSms("VIGIE x", {}, never)).state, "dry-run");
});

test("credentials never appear in the transaction record", async () => {
  const t = await sendSms("VIGIE x 112", ENV, reply({ response: { status: "AUTH_FAILURE" } }));
  const s = JSON.stringify(t);
  assert.ok(!s.includes("secret-key-123") && !s.includes("user@example.com"));
});

test("balance: numeric, auth failure, non-numeric", async () => {
  let url = "";
  const num = await getBalance(ENV, (async (u: RequestInfo | URL) => { url = String(u); return new Response("1250"); }) as typeof fetch);
  assert.deepEqual(num, { ok: true, units: 1250 });
  assert.match(url, /balance\/user%40example\.com\/secret-key-123$/);
  const auth = await getBalance(ENV, (async () => new Response("AUTH_FAILURE")) as typeof fetch);
  assert.equal(auth.ok, false);
  const odd = await getBalance(ENV, (async () => new Response("maintenance")) as typeof fetch);
  assert.equal(odd.ok, false);
  if (!odd.ok) assert.ok(!odd.error.includes("secret-key-123"));
});
