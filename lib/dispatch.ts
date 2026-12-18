// Human approval → dispatch. The Commander's plan only goes out after a named person approves it.
// Every approval is logged. The most urgent town's alert is sent by SMS to ONE
// registered phone; the other towns are logged as the broadcasts that would follow.
import { PLACES } from "./places.ts";
import { EMERGENCY_NUMBER, LANGS, smsInfo, type Lang } from "./herald.ts";
import { sendSms, smsConfig, type SmsTransaction } from "./sms.ts";

export type DispatchRequest = { approver: string; alerts: { town: string; lang: Lang; text: string }[]; replay?: string };
export type DispatchLogEntry = {
  at: string; town: string; lang: Lang; channel: string;
  status: "sent" | "dry run" | "failed" | "uncertain" | "queued";
  detail: string;
  // Sanitised SMS transaction record (never contains credentials).
  sms?: Pick<SmsTransaction, "reference" | "providerStatus" | "totalSent" | "cost">;
};
export type DispatchResult = { approvedBy: string; approvedAt: string; entries: DispatchLogEntry[] };

const TOWNS = new Set(PLACES.map((p) => p.name));

export function validateDispatch(body: unknown): DispatchRequest | string {
  const b = body as Partial<DispatchRequest> | null;
  if (!b || typeof b !== "object") return "invalid request";
  const approver = typeof b.approver === "string" ? b.approver.trim() : "";
  if (approver.length < 2 || approver.length > 40) return "approver name required (2–40 characters)";
  if (!Array.isArray(b.alerts) || b.alerts.length < 1 || b.alerts.length > 4) return "1 to 4 alerts required";
  for (const a of b.alerts) {
    if (!a || !TOWNS.has(a.town)) return "unknown town";
    if (!(a.lang in LANGS)) return "unknown language";
    // Only VIGIE alerts can be sent: this endpoint must never become a free SMS relay.
    if (typeof a.text !== "string" || !a.text.startsWith("VIGIE") || !a.text.includes(a.town) || !a.text.includes(EMERGENCY_NUMBER)) return "alert text failed the VIGIE format check";
    if (smsInfo(a.text).segments > 4) return "alert too long";
  }
  const replay = typeof b.replay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.replay) ? b.replay : undefined;
  return { approver, alerts: b.alerts, replay };
}

/** Simple limiter: at most `max` real SMS per window, so the public site cannot spam the phone. */
export function makeLimiter(max = 3, windowMs = 10 * 60_000, now = () => Date.now()) {
  const hits: number[] = [];
  return () => {
    const t = now();
    while (hits.length && t - hits[0] > windowMs) hits.shift();
    if (hits.length >= max) return false;
    hits.push(t);
    return true;
  };
}

export async function dispatch(req: DispatchRequest, opts: { allowSms: () => boolean; env?: Record<string, string | undefined>; send?: typeof sendSms } = { allowSms: () => true }): Promise<DispatchResult> {
  const env = opts.env ?? process.env;
  const send = opts.send ?? sendSms;
  const at = new Date().toISOString();
  const cfg = smsConfig(env);
  const entries: DispatchLogEntry[] = [];
  const [first, ...rest] = req.alerts;
  // A short label makes sure a replayed or test message can never be mistaken for a current alert.
  const prefix = req.replay ? `[REPLAY ${replayLabel(req.replay)}] ` : "[VIGIE TEST] ";

  if (cfg.provider === "none") {
    entries.push({ at, town: first.town, lang: first.lang, channel: "SMS", status: "dry run", detail: "No SMS provider configured: message recorded, not sent." });
  } else if (!opts.allowSms()) {
    entries.push({ at, town: first.town, lang: first.lang, channel: "SMS", status: "failed", detail: "SMS limit reached (3 per 10 minutes). Try again later." });
  } else {
    const t: SmsTransaction = await send(prefix + first.text, env);
    const status = t.state === "success" ? "sent" : t.state === "uncertain" ? "uncertain" : t.state === "dry-run" ? "dry run" : "failed";
    entries.push({
      at, town: first.town, lang: first.lang, channel: "SMS via eBulkSMS to the alert phone", status,
      detail: t.state === "success"
        ? `accepted by eBulkSMS (${t.totalSent ?? 1} sent${t.cost !== undefined ? `, cost ${t.cost}` : ""}, ref ${t.reference})`
        : `${t.error ?? "not sent"} (ref ${t.reference})`,
      sms: { reference: t.reference, providerStatus: t.providerStatus, totalSent: t.totalSent, cost: t.cost },
    });
  }
  for (const a of rest) {
    entries.push({ at, town: a.town, lang: a.lang, channel: "cell broadcast", status: "queued", detail: "Would go out through the telecom regulator's cell-broadcast channel (not connected yet)." });
  }
  return { approvedBy: req.approver, approvedAt: at, entries };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2025-02-11" -> "11 Feb 2025" (plain ASCII, so the SMS stays GSM-7). */
export function replayLabel(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}
