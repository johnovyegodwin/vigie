// SMS delivery through eBulkSMS (server-side only).
// Credentials come from environment variables and never appear in responses, logs or browser code.
// Approved alerts go ONLY to one registered alert phone (ALERT_SMS_TO), never to the public:
// a real town-wide broadcast would go through the telecom regulator's cell-broadcast channel.

const SEND_URL = "https://api.ebulksms.com/sendsms.json";
const BALANCE_URL = "https://api.ebulksms.com/balance";
const TIMEOUT_MS = 15000;

export type SmsProvider = "ebulksms" | "none";

export type SmsTransaction = {
  reference: string; // internal reference, also used as the msgid
  provider: SmsProvider;
  state: "success" | "failed" | "uncertain" | "dry-run";
  providerStatus?: string; // e.g. SUCCESS, AUTH_FAILURE
  error?: string; // clear internal message
  totalSent?: number;
  cost?: number;
  recipients: string[]; // normalised numbers
};

type Env = Record<string, string | undefined>;

export function smsConfig(env: Env = process.env) {
  const ok = Boolean(env.EBULKSMS_USERNAME && env.EBULKSMS_API_KEY);
  return { provider: (ok ? "ebulksms" : "none") as SmsProvider, to: env.ALERT_SMS_TO || env.DEMO_SMS_TO, sender: env.EBULKSMS_SENDER || "VIGIE" };
}

// ---------- phone numbers ----------
/**
 * Nigerian mobile numbers to international format without "+":
 * 08031234567, +2348031234567, 2348031234567 and 8031234567 all become 2348031234567.
 * Returns null for anything else.
 */
export function normaliseNg(raw: string): string | null {
  const s = String(raw ?? "").replace(/[\s()\-.]/g, "");
  let d: string;
  if (/^\+234\d{10}$/.test(s)) d = s.slice(1);
  else if (/^234\d{10}$/.test(s)) d = s;
  else if (/^0\d{10}$/.test(s)) d = "234" + s.slice(1);
  else if (/^\d{10}$/.test(s)) d = "234" + s;
  else return null;
  return /^234[789][01]\d{8}$/.test(d) ? d : null; // Nigerian mobile ranges: 70x, 80x, 81x, 90x, 91x
}

export function recipients(list: string[]): { valid: string[]; invalid: string[] } {
  const valid = new Set<string>();
  const invalid: string[] = [];
  for (const r of list) {
    const n = normaliseNg(r);
    if (n) valid.add(n); // Set removes duplicates
    else invalid.push(r);
  }
  return { valid: [...valid], invalid };
}

// ---------- provider statuses ----------
const STATUS_MESSAGES: Record<string, string> = {
  SUCCESS: "SMS sent successfully",
  INVALID_JSON: "request was not valid JSON",
  MISSING_USERNAME: "eBulkSMS username missing",
  MISSING_APIKEY: "eBulkSMS API key missing",
  AUTH_FAILURE: "eBulkSMS username or API key is invalid",
  MISSING_SENDER: "sender name missing",
  MISSING_MESSAGE: "message missing",
  MISSING_RECIPIENT: "no valid recipients were supplied",
  INVALID_RECIPIENT: "at least one recipient is invalid",
  INVALID_MESSAGE: "message length or content is not supported",
  INVALID_SENDER: "sender name is invalid",
  INSUFFICIENT_CREDIT: "eBulkSMS balance is too low",
  UNKNOWN_CONTENTTYPE: "unsupported content type",
  UNKNOWN_ERROR: "eBulkSMS reported an unknown error",
};
export const describeStatus = (s: string) => STATUS_MESSAGES[s] ?? `unexpected provider status ${s}`;

/** Unique id, at most 30 characters, used as both our reference and the eBulkSMS msgid. */
export function newReference(now = Date.now()): string {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(36).padStart(2, "0")).join("");
  return `vg${now.toString(36)}${rand}`.slice(0, 30);
}

// ---------- send ----------
export async function sendSms(text: string, env: Env = process.env, doFetch: typeof fetch = fetch): Promise<SmsTransaction> {
  const cfg = smsConfig(env);
  const reference = newReference();
  const base = { reference, provider: cfg.provider };
  if (cfg.provider === "none") return { ...base, state: "dry-run", error: "no SMS provider configured", recipients: [] };

  const { valid } = recipients(cfg.to ? [cfg.to] : []);
  if (!valid.length) return { ...base, state: "failed", error: "ALERT_SMS_TO is missing or not a valid Nigerian mobile number", recipients: [] };
  const sender = cfg.sender.trim();
  if (!sender || sender.length > 11) return { ...base, state: "failed", error: "EBULKSMS_SENDER must be 1–11 characters", recipients: valid };
  if (!text.trim()) return { ...base, state: "failed", error: "message is empty", recipients: valid };

  const body = {
    SMS: {
      auth: { username: env.EBULKSMS_USERNAME, apikey: env.EBULKSMS_API_KEY },
      message: { sender, messagetext: text, flash: "0" },
      recipients: { gsm: valid.map((msidn, i) => ({ msidn, msgid: valid.length === 1 ? reference : `${reference.slice(0, 27)}-${i}` })) },
      dndsender: 1,
    },
  };

  let res: Response;
  try {
    res = await doFetch(SEND_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    // A timeout does not tell us whether the SMS went out, so we never retry automatically.
    const timedOut = (e as Error).name === "TimeoutError" || (e as Error).name === "AbortError";
    return timedOut
      ? { ...base, state: "uncertain", error: "eBulkSMS did not answer in time: the SMS may or may not have been sent, so it was not retried", recipients: valid }
      : { ...base, state: "failed", error: "eBulkSMS could not be reached", recipients: valid };
  }
  if (!res.ok) return { ...base, state: "failed", error: `eBulkSMS could not be reached (HTTP ${res.status})`, recipients: valid };

  const json = await res.json().catch(() => null);
  const r = json?.response ?? json; // eBulkSMS wraps the result in "response"
  const status: string = typeof r?.status === "string" ? r.status : "UNKNOWN_ERROR";
  const totalSent = Number(r?.totalsent);
  const cost = Number(r?.cost);
  return {
    ...base,
    state: status === "SUCCESS" ? "success" : "failed", // an HTTP 200 alone does not prove the SMS was sent
    providerStatus: status,
    error: status === "SUCCESS" ? undefined : describeStatus(status),
    totalSent: Number.isFinite(totalSent) ? totalSent : undefined,
    cost: Number.isFinite(cost) ? cost : undefined,
    recipients: valid,
  };
}

// ---------- balance ----------
export async function getBalance(env: Env = process.env, doFetch: typeof fetch = fetch): Promise<{ ok: true; units: number } | { ok: false; error: string }> {
  if (smsConfig(env).provider === "none") return { ok: false, error: "no SMS provider configured" };
  const url = `${BALANCE_URL}/${encodeURIComponent(env.EBULKSMS_USERNAME!)}/${encodeURIComponent(env.EBULKSMS_API_KEY!)}`;
  try {
    const res = await doFetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = (await res.text()).trim();
    if (/AUTH_FAILURE/.test(text)) return { ok: false, error: describeStatus("AUTH_FAILURE") };
    const n = Number(text.replace(/^"|"$/g, ""));
    if (!res.ok || !Number.isFinite(n)) return { ok: false, error: `eBulkSMS balance unavailable (${text.slice(0, 40) || `HTTP ${res.status}`})` };
    return { ok: true, units: n };
  } catch {
    return { ok: false, error: "eBulkSMS could not be reached" };
  }
}
