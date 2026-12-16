// SMS delivery for approved alerts.
// Supports Africa's Talking (built for Nigerian networks) or Twilio, whichever is configured.
// For the demo, messages go ONLY to one registered phone (DEMO_SMS_TO), never to the public:
// a real town-wide broadcast would go through the telecom regulator's cell-broadcast channel.
export type SmsProvider = "africastalking" | "twilio" | "none";

export type SmsResult = { provider: SmsProvider; ok: boolean; id?: string; error?: string };

export function smsConfig(env: Record<string, string | undefined> = process.env) {
  const to = env.DEMO_SMS_TO;
  if (env.AT_API_KEY && env.AT_USERNAME) return { provider: "africastalking" as const, to };
  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM) return { provider: "twilio" as const, to };
  return { provider: "none" as const, to };
}

export async function sendSms(text: string, env: Record<string, string | undefined> = process.env, doFetch: typeof fetch = fetch): Promise<SmsResult> {
  const { provider, to } = smsConfig(env);
  if (provider === "none") return { provider, ok: false, error: "no SMS provider configured (dry run)" };
  if (!to || !/^\+\d{8,15}$/.test(to)) return { provider, ok: false, error: "DEMO_SMS_TO missing or not in +234… format" };
  try {
    if (provider === "africastalking") {
      const sandbox = env.AT_USERNAME === "sandbox";
      const body = new URLSearchParams({ username: env.AT_USERNAME!, to, message: text });
      if (env.AT_SENDER_ID) body.set("from", env.AT_SENDER_ID);
      const res = await doFetch(`https://api.${sandbox ? "sandbox." : ""}africastalking.com/version1/messaging`, {
        method: "POST",
        headers: { apiKey: env.AT_API_KEY!, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(10000),
      });
      const json = await res.json().catch(() => ({}));
      const r = json?.SMSMessageData?.Recipients?.[0];
      if (!res.ok || !r || !/success/i.test(r.status ?? "")) return { provider, ok: false, error: r?.status ?? json?.SMSMessageData?.Message ?? `HTTP ${res.status}` };
      return { provider, ok: true, id: r.messageId };
    }
    const sid = env.TWILIO_ACCOUNT_SID!;
    const res = await doFetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: { Authorization: `Basic ${btoa(`${sid}:${env.TWILIO_AUTH_TOKEN}`)}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: to, From: env.TWILIO_FROM!, Body: text }),
      signal: AbortSignal.timeout(10000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return { provider, ok: false, error: json?.message ?? `HTTP ${res.status}` };
    return { provider, ok: true, id: json.sid };
  } catch (e) {
    return { provider, ok: false, error: (e as Error).message };
  }
}
