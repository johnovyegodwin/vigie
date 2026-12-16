// COMMANDER — last agent in the VIGIE chain.
// Merges what the other agents produced into ONE action plan, resolves the conflicts between them,
// and stops: nothing is sent until a human approves the plan.
//
// Conflicts it looks for:
//  * one destination town receiving evacuees from several towns (reception capacity)
//  * a town threatened by more than one fire (plan for the earliest arrival)
//  * a threatened town with no safe road route (needs a human decision, never a guess)
//  * an alert draft missing or withheld in a language (flag before broadcast)
//  * a fire threatening a town that sits on another town's evacuation route
import type { Forecast } from "./forecaster.ts";
import type { EvacPlan } from "./evacuation.ts";
import type { HeraldResult, Lang } from "./herald.ts";
import { LANGS } from "./herald.ts";
import { PLACES } from "./places.ts";

export type ActionKind = "evacuate" | "prepare" | "decide";

export type Action = {
  id: string;
  town: string;
  kind: ActionKind;
  fireIds: string[];
  etaHours: number | null;
  leaveBy: string | null;
  destination: string | null;
  routeSummary: string | null;
  alertLanguages: Lang[];
  steps: string[];
};

export type Conflict = { kind: "shared-destination" | "multiple-fires" | "no-route" | "missing-language" | "route-through-threat"; detail: string };

export type CommandPlan = {
  status: "awaiting-approval" | "nothing-to-do";
  actions: Action[];
  conflicts: Conflict[];
  summary: string;
};

export function buildPlan(forecasts: Forecast[], evac: EvacPlan, herald: HeraldResult): CommandPlan {
  // Every fire that threatens each town, earliest arrival first.
  const threats = new Map<string, { fireId: string; eta: number | null }[]>();
  for (const f of forecasts) {
    for (const a of f.atRisk) {
      const list = threats.get(a.name) ?? [];
      list.push({ fireId: f.eventId, eta: a.etaHours ?? a.inZoneHours });
      threats.set(a.name, list);
    }
  }
  if (!threats.size) {
    return { status: "nothing-to-do", actions: [], conflicts: [], summary: "No town lies in a fire's projected path. Keep watching; no action needed." };
  }

  const conflicts: Conflict[] = [];
  const actions: Action[] = [];
  const order = [...threats.entries()].sort((a, b) => Math.min(...a[1].map((t) => t.eta ?? 99)) - Math.min(...b[1].map((t) => t.eta ?? 99)));

  for (const [town, list] of order) {
    list.sort((a, b) => (a.eta ?? 99) - (b.eta ?? 99));
    const eta = list[0].eta;
    const route = evac.routes.find((r) => r.town === town);
    const alert = herald.alerts.find((a) => a.town === town);
    const langs = alert ? (Object.keys(alert.messages) as Lang[]) : [];
    if (list.length > 1) {
      conflicts.push({ kind: "multiple-fires", detail: `${town} is threatened by ${list.length} fires; the plan uses the earliest arrival (~${eta ?? "?"} h).` });
    }
    const kind: ActionKind = route ? "evacuate" : evac.townsWithoutRoute.includes(town) ? "decide" : "prepare";
    if (kind === "decide") {
      conflicts.push({ kind: "no-route", detail: `No safe road route out of ${town}: choose shelter-in-place or an escorted convoy.` });
    }
    const missing = (Object.keys(LANGS) as Lang[]).filter((l) => !langs.includes(l));
    if (alert && missing.length) {
      conflicts.push({ kind: "missing-language", detail: `${town}: no checked alert in ${missing.map((l) => LANGS[l]).join(", ")}; arrange a human translation or radio announcement.` });
    }

    const steps: string[] = [];
    if (kind === "evacuate" && route) {
      steps.push(`Send the evacuation alert to ${town} (${langs.length} language${langs.length === 1 ? "" : "s"}).`);
      steps.push(`Open the route to ${route.destination}: ${route.distanceKm} km, ~${route.durationMin} min${route.status === "clear" ? ", clear of the fire" : ", crosses a danger zone ahead of the fire"}.`);
      if (alert?.leaveBy) steps.push(`Everyone on the road before ${alert.leaveBy} (West Africa Time).`);
      steps.push(`Alert ${route.destination} to receive evacuees.`);
    } else if (kind === "decide") {
      steps.push(`Decide: shelter in place or escorted convoy for ${town}.`);
      steps.push(`Send the warning to ${town} so people get ready.`);
    } else {
      steps.push(`Send the warning to ${town} so people get ready to leave.`);
      steps.push("Re-run VIGIE on the next satellite pass to confirm.");
    }
    steps.push(`Send a team to confirm the fire${list.length > 1 ? "s" : ""} on the ground.`);

    actions.push({
      id: `A-${town.replace(/\W+/g, "-").toLowerCase()}`,
      town, kind, fireIds: list.map((t) => t.fireId), etaHours: eta,
      leaveBy: alert?.leaveBy ?? null,
      destination: route?.destination ?? null,
      routeSummary: route ? `${town} → ${route.destination}, ${route.distanceKm} km, ~${route.durationMin} min` : null,
      alertLanguages: langs, steps,
    });
  }

  // Several towns sent to the same place: that reception centre needs warning and capacity.
  const byDest = new Map<string, string[]>();
  for (const a of actions) if (a.destination) byDest.set(a.destination, [...(byDest.get(a.destination) ?? []), a.town]);
  for (const [dest, towns] of byDest) {
    if (towns.length > 1) {
      conflicts.push({ kind: "shared-destination", detail: `${dest} receives evacuees from ${towns.join(" and ")}: open a second reception point or stagger departures.` });
    }
  }
  // A threatened town lying on another town's escape route.
  for (const r of evac.routes) {
    for (const other of actions) {
      if (other.town === r.town) continue;
      const crosses = r.geometry.some(([lon, lat]) => Math.abs(lat - placeLat(other.town)) < 0.01 && Math.abs(lon - placeLon(other.town)) < 0.01);
      if (crosses) conflicts.push({ kind: "route-through-threat", detail: `The ${r.town} → ${r.destination} route passes through ${other.town}, which is also threatened: coordinate traffic.` });
    }
  }

  const ev = actions.filter((a) => a.kind === "evacuate").length;
  const summary =
    `${actions.length} town${actions.length === 1 ? "" : "s"} in a fire's path: ${ev} evacuation order${ev === 1 ? "" : "s"}` +
    `${actions.length - ev ? `, ${actions.length - ev} warning${actions.length - ev === 1 ? "" : "s"} or decisions` : ""}; ` +
    `${conflicts.length} issue${conflicts.length === 1 ? "" : "s"} resolved or flagged. Awaiting human approval.`;
  return { status: "awaiting-approval", actions, conflicts, summary };
}

const placeLat = (n: string) => PLACES.find((p) => p.name === n)?.lat ?? 999;
const placeLon = (n: string) => PLACES.find((p) => p.name === n)?.lon ?? 999;
