// HERALD — fourth agent in the VIGIE chain.
// Writes the public alert for every threatened town, sized for SMS, in the languages people in
// the FCT actually read: English, Hausa, Yoruba, Igbo and Nigerian Pidgin.
//
// Safety rules:
//  * The facts (town, direction, arrival time, route, leave-by time) are computed here, not by the LLM.
//  * Gemini only words and translates them. Every message is then checked: it must keep the town and
//    destination names, the leave-by clock time and the 112 emergency number, and fit SMS length.
//    A message that fails is dropped rather than sent wrong.
//  * Without Gemini, fixed English and Pidgin templates are used.
//  * Machine translations are drafts: the interface says they should be checked by a native speaker
//    before a real broadcast.
import type { Forecast } from "./forecaster.ts";
import type { EvacPlan } from "./evacuation.ts";
import { PLACES } from "./places.ts";
import { geminiJson, type GeminiOpts } from "./gemini.ts";

export const LANGS = { en: "English", ha: "Hausa", yo: "Yoruba", ig: "Igbo", pcm: "Nigerian Pidgin" } as const;
export type Lang = keyof typeof LANGS;

export type AlertFacts = {
  town: string;
  severity: "evacuate" | "prepare";
  fireKm: number;
  fireFrom: string; // direction of the fire as seen from the town, e.g. "north-east"
  etaHours: number | null;
  danger: string;
  destination: string | null;
  routeKm: number | null;
  routeMin: number | null;
  leaveBy: string | null; // HH:MM, West Africa Time
  issuedAt: string; // HH:MM, West Africa Time
};

export type Message = { text: string; chars: number; segments: number; encoding: "GSM-7" | "UCS-2" };

export type Alert = AlertFacts & { messages: Partial<Record<Lang, Message>>; dropped: Lang[] };

export type HeraldResult = { alerts: Alert[]; source: "gemini" | "templates"; model?: string; note?: string };

export const EMERGENCY_NUMBER = "112"; // Nigeria's national emergency number

// ---------- SMS sizing ----------
const GSM = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXT = "^{}\\[~]|€";

export function smsInfo(text: string): Message {
  const chars = [...text];
  const gsm = chars.every((c) => GSM.includes(c) || GSM_EXT.includes(c));
  if (gsm) {
    const units = chars.reduce((n, c) => n + (GSM_EXT.includes(c) ? 2 : 1), 0);
    return { text, chars: units, segments: units <= 160 ? 1 : Math.ceil(units / 153), encoding: "GSM-7" };
  }
  const units = chars.reduce((n, c) => n + (c.codePointAt(0)! > 0xffff ? 2 : 1), 0); // UTF-16 code units
  return { text, chars: units, segments: units <= 70 ? 1 : Math.ceil(units / 67), encoding: "UCS-2" };
}

// ---------- facts ----------
const rad = (d: number) => (d * Math.PI) / 180;
const DIR8 = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
function directionWord(fromLat: number, fromLon: number, toLat: number, toLon: number): string {
  const y = Math.sin(rad(toLon - fromLon)) * Math.cos(rad(toLat));
  const x = Math.cos(rad(fromLat)) * Math.sin(rad(toLat)) - Math.sin(rad(fromLat)) * Math.cos(rad(toLat)) * Math.cos(rad(toLon - fromLon));
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  return DIR8[Math.round(deg / 45) % 8];
}

/** HH:MM in West Africa Time (UTC+1, no daylight saving). */
export const watClock = (ms: number) => new Date(ms + 3600_000).toISOString().slice(11, 16);

export function alertFacts(forecasts: Forecast[], evac: EvacPlan, refMs: number, maxTowns = 4): AlertFacts[] {
  const places = new Map(PLACES.map((p) => [p.name, p]));
  const best = new Map<string, { f: Forecast; eta: number | null; km: number }>();
  for (const f of forecasts) {
    for (const a of f.atRisk) {
      const eta = a.etaHours ?? a.inZoneHours;
      const cur = best.get(a.name);
      if (!cur || (eta ?? 99) < (cur.eta ?? 99)) best.set(a.name, { f, eta, km: a.distanceKm });
    }
  }
  return [...best.entries()]
    .sort((a, b) => (a[1].eta ?? 99) - (b[1].eta ?? 99))
    .slice(0, maxTowns)
    .flatMap(([town, { f, eta, km }]) => {
      const p = places.get(town);
      if (!p) return [];
      const route = evac.routes.find((r) => r.town === town);
      const leave = route?.leaveWithinHours ?? null;
      return [{
        town,
        severity: route ? "evacuate" as const : "prepare" as const,
        fireKm: Math.round(km),
        fireFrom: directionWord(p.lat, p.lon, f.origin.lat, f.origin.lon),
        etaHours: eta,
        danger: f.danger,
        destination: route?.destination ?? null,
        routeKm: route ? Math.round(route.distanceKm) : null,
        routeMin: route?.durationMin ?? null,
        leaveBy: route && leave !== null ? watClock(refMs + Math.max(0, leave) * 3600_000) : null,
        issuedAt: watClock(refMs),
      }];
    });
}

// ---------- templates (no LLM) ----------
const hrs = (h: number | null) => (h === null ? "a few" : h < 1 ? "under 1" : `${Math.round(h)}`);

export function templateMessages(f: AlertFacts): Partial<Record<Lang, string>> {
  if (f.severity === "evacuate" && f.destination && f.leaveBy) {
    return {
      en: `VIGIE FIRE ALERT ${f.town}: bushfire ${f.fireKm}km ${f.fireFrom} could reach you in ~${hrs(f.etaHours)}h. Go to ${f.destination} by road before ${f.leaveBy}. Emergency: ${EMERGENCY_NUMBER}`,
      pcm: `VIGIE FIRE ALERT ${f.town}: bush fire dey ${f.fireKm}km ${f.fireFrom}, fit reach una in ~${hrs(f.etaHours)}h. Comot go ${f.destination} before ${f.leaveBy}. Emergency: ${EMERGENCY_NUMBER}`,
    };
  }
  return {
    en: `VIGIE FIRE WARNING ${f.town}: bushfire ${f.fireKm}km ${f.fireFrom} could reach you in ~${hrs(f.etaHours)}h. Get ready to leave and follow official instructions. Emergency: ${EMERGENCY_NUMBER}`,
    pcm: `VIGIE FIRE WARNING ${f.town}: bush fire dey ${f.fireKm}km ${f.fireFrom}, fit reach una in ~${hrs(f.etaHours)}h. Make una ready to comot, follow wetin government talk. Emergency: ${EMERGENCY_NUMBER}`,
  };
}

// ---------- validation ----------
const MAX_UNITS: Record<Lang, number> = { en: 160, pcm: 160, ha: 320, yo: 320, ig: 320 };

export function checkMessage(text: unknown, f: AlertFacts, lang: Lang): string | null {
  if (typeof text !== "string" || !text.trim()) return "empty";
  const t = text.normalize("NFC");
  if (!t.includes(f.town)) return `missing town name "${f.town}"`;
  if (f.destination && !t.includes(f.destination)) return `missing destination "${f.destination}"`;
  if (f.leaveBy && !t.includes(f.leaveBy)) return `missing leave-by time ${f.leaveBy}`;
  if (!t.includes(EMERGENCY_NUMBER)) return "missing emergency number";
  const info = smsInfo(t);
  if (info.chars > MAX_UNITS[lang]) return `too long (${info.chars} > ${MAX_UNITS[lang]})`;
  return null;
}

/** Tidy model output: NFC, and drop stray accent marks that are not attached to a letter. */
export const clean = (t: string) => t.normalize("NFC").replace(/(^|\s)[\u0300-\u036f]+/g, "$1").replace(/\s+/g, " ").trim();

function build(f: AlertFacts, texts: Partial<Record<Lang, unknown>>): Alert {
  const messages: Partial<Record<Lang, Message>> = {};
  const dropped: Lang[] = [];
  for (const lang of Object.keys(LANGS) as Lang[]) {
    const t = texts[lang];
    if (t === undefined) continue;
    if (checkMessage(t, f, lang) === null) messages[lang] = smsInfo(clean(t as string));
    else dropped.push(lang);
  }
  return { ...f, messages, dropped };
}

export async function runHerald(facts: AlertFacts[], opts: GeminiOpts & { regionLabel?: string } = {}): Promise<HeraldResult> {
  if (!facts.length) return { alerts: [], source: "templates" };
  const templates = () => facts.map((f) => build(f, templateMessages(f)));
  if (!(opts.apiKey ?? process.env.GEMINI_API_KEY)) return { alerts: templates(), source: "templates", note: "GEMINI_API_KEY not set" };

  const prompt = `You are HERALD, the public-alert agent of VIGIE, a wildfire emergency system for ${opts.regionLabel ?? "Nigeria"}.
Write one SMS alert per town in each of these languages: en (English), ha (Hausa), yo (Yoruba with correct tone marks), ig (Igbo with correct diacritics), pcm (Nigerian Pidgin).
Facts per town (JSON). Use ONLY these facts:
${JSON.stringify(facts.map(({ issuedAt: _i, ...f }) => f))}

Rules:
- Start every message with "VIGIE".
- severity "evacuate": tell people to leave now for the destination by road and to leave before the leaveBy time. severity "prepare": tell people to get ready to leave and follow official instructions.
- Say how far the fire is, its direction and the approximate arrival time in hours.
- Copy the town name, the destination name and the leaveBy clock time EXACTLY as written (digits and colon unchanged), even inside non-English text.
- End with the emergency number ${EMERGENCY_NUMBER}.
- en and pcm: at most 160 characters. ha, yo, ig: at most 300 characters.
- Calm, clear, no exclamation marks, no extra facts, no phone numbers other than ${EMERGENCY_NUMBER}, no links.
Reply with JSON only: {"alerts": [{"town": "...", "en": "...", "ha": "...", "yo": "...", "ig": "...", "pcm": "..."}]}`;

  try {
    const { value, model } = await geminiJson(prompt, (parsed, m) => {
      const list = (parsed as { alerts?: unknown }).alerts;
      if (!Array.isArray(list)) throw new Error(`${m} reply missing alerts`);
      return list as Record<string, unknown>[];
    }, { timeoutMs: 15000, ...opts });
    const tmpl = new Map(facts.map((f) => [f.town, templateMessages(f)]));
    const alerts = facts.map((f) => {
      const got = value.find((a) => a.town === f.town) ?? {};
      const a = build(f, got as Partial<Record<Lang, unknown>>);
      // If a checked Gemini message is missing for English or Pidgin, use the fixed template instead.
      for (const lang of ["en", "pcm"] as Lang[]) {
        const t = tmpl.get(f.town)?.[lang];
        if (!a.messages[lang] && t && checkMessage(t, f, lang) === null) a.messages[lang] = smsInfo(t);
      }
      return a;
    });
    return { alerts, source: "gemini", model };
  } catch (e) {
    return { alerts: templates(), source: "templates", note: `Gemini unavailable (${(e as Error).message}); English and Pidgin templates used` };
  }
}
