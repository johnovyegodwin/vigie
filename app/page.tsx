"use client";
import { useEffect, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type Map as MLMap } from "maplibre-gl";
import type { FireEvent, LogEntry, PersistentSource, ThreatLevel } from "@/lib/sentinel";
import type { RunResult } from "@/lib/pipeline";
import type { Forecast } from "@/lib/forecaster";
import { DEMO_DAYS } from "@/lib/demo";
import type { EvacRoute } from "@/lib/evacuation";
import { LANGS, type Lang } from "@/lib/herald";
import type { DispatchResult } from "@/lib/dispatch";

const STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
type Region = "abuja" | "nigeria" | "westafrica";
const VIEWS: Record<Region, { center: [number, number]; zoom: number; label: string }> = {
  abuja: { center: [7.3, 9.0], zoom: 8.6, label: "Abuja (FCT)" },
  nigeria: { center: [8.2, 9.1], zoom: 5.6, label: "Nigeria" },
  westafrica: { center: [0, 11], zoom: 4, label: "West Africa" },
};
const THREAT_COLOR: Record<ThreatLevel, string> = { high: "#ff3b30", elevated: "#ff9f0a", low: "#ffd60a" };

type Report = RunResult;

function eventsGeo(events: FireEvent[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: events.map((e) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [e.lon, e.lat] },
      properties: { id: e.id, threat: e.threat, confidence: e.confidence, frp: e.totalFrp, radius: e.radiusKm },
    })),
  };
}
function zonesGeo(forecasts: Forecast[]): GeoJSON.FeatureCollection {
  // Largest first so the smaller, more urgent zones draw on top.
  return {
    type: "FeatureCollection",
    features: forecasts.flatMap((f) =>
      [...f.zones].reverse().map((z) => ({
        type: "Feature" as const,
        geometry: { type: "Polygon" as const, coordinates: [z.polygon] },
        properties: { eventId: f.eventId, hours: z.hours },
      })),
    ),
  };
}
function routesGeo(routes: EvacRoute[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: routes.flatMap((r) => [
      { type: "Feature" as const, geometry: { type: "LineString" as const, coordinates: r.geometry }, properties: { town: r.town, status: r.status } },
      { type: "Feature" as const, geometry: { type: "Point" as const, coordinates: r.geometry[r.geometry.length - 1] }, properties: { label: `Safe: ${r.destination}`, status: r.status } },
    ]),
  };
}
const ROUTE_COLOR = { clear: "#30d158", caution: "#ffd60a", unsafe: "#ff3b30" };
function persistentGeo(src: PersistentSource[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: src.map((s) => ({ type: "Feature", geometry: { type: "Point", coordinates: [s.lon, s.lat] }, properties: s })),
  };
}
const ago = (ts: number, ref = Date.now()) => {
  const h = (ref - ts) / 3600_000;
  return h < 1 ? `${Math.max(1, Math.round(h * 60))} min ago` : `${Math.round(h)} h ago`;
};

export default function Home() {
  const mapRef = useRef<MLMap | null>(null);
  const reportRef = useRef<Report | null>(null);
  const [region, setRegion] = useState<Region>("abuja");
  const [report, setReport] = useState<Report | null>(null);
  const [visibleLog, setVisibleLog] = useState<LogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [replay, setReplay] = useState<string>("");
  const [lang, setLang] = useState<Lang>("en");
  const [approver, setApprover] = useState("");
  const [dispatching, setDispatching] = useState(false);
  const [dispatched, setDispatched] = useState<DispatchResult | null>(null);
  const [dispatchError, setDispatchError] = useState("");
  const [smsStatus, setSmsStatus] = useState<{ provider: string; demoPhone: string | null } | null>(null);
  const replayRef = useRef("");

  function paint() {
    const map = mapRef.current, r = reportRef.current;
    if (!map || !r || !map.getSource("events")) return;
    (map.getSource("events") as GeoJSONSource).setData(eventsGeo(r.events));
    (map.getSource("persistent") as GeoJSONSource).setData(persistentGeo(r.persistentSources));
    (map.getSource("zones") as GeoJSONSource).setData(zonesGeo(r.forecasts));
    (map.getSource("routes") as GeoJSONSource).setData(routesGeo(r.evacuation?.routes ?? []));
  }

  async function run(r: Region = region, fresh = false, day: string = replayRef.current) {
    setLoading(true);
    setError("");
    setVisibleLog([{ agent: "Sentinel", step: "Scan", detail: day ? `Loading the NASA satellite archive for ${day} over ${VIEWS[r].label}…` : `Querying 4 NASA satellites over ${VIEWS[r].label}…` }]);
    setSelected(null);
    setDispatched(null);
    setDispatchError("");
    try {
      const res = await fetch(`/api/run?region=${r}${day ? `&replay=${day}` : ""}${fresh ? "&fresh=1" : ""}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Agent run failed");
      reportRef.current = json;
      setReport(json);
      paint();
      // Reveal the agent's steps one by one so people can follow its reasoning.
      json.log.forEach((entry: LogEntry, i: number) => setTimeout(() => setVisibleLog((l) => [...l, entry]), 350 * (i + 1)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // A shared link like ?replay=2026-01-12 opens straight into that replay.
    const q = new URLSearchParams(window.location.search).get("replay") ?? "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(q)) { replayRef.current = q; setReplay(q); }
    run("abuja", false, replayRef.current); // start fetching straight away, in parallel with the map
    fetch("/api/dispatch").then((r) => r.json()).then(setSmsStatus).catch(() => setSmsStatus(null));
    const map = new maplibregl.Map({ container: "map", style: STYLE, center: VIEWS.abuja.center, zoom: VIEWS.abuja.zoom });
    map.addControl(new maplibregl.NavigationControl(), "bottom-right");
    map.on("load", () => {
      map.addSource("persistent", { type: "geojson", data: persistentGeo([]) });
      map.addSource("events", { type: "geojson", data: eventsGeo([]) });
      map.addSource("zones", { type: "geojson", data: zonesGeo([]) });
      map.addSource("routes", { type: "geojson", data: routesGeo([]) });
      // Forecaster danger zones: 6 h faint, 1 h strongest.
      map.addLayer({
        id: "zones-fill", type: "fill", source: "zones",
        paint: { "fill-color": ["match", ["get", "hours"], 1, "#ff3b30", 3, "#ff6a2b", "#ff9f0a"], "fill-opacity": ["match", ["get", "hours"], 1, 0.35, 3, 0.2, 0.1] },
      });
      map.addLayer({
        id: "zones-line", type: "line", source: "zones",
        paint: { "line-color": ["match", ["get", "hours"], 1, "#ff3b30", 3, "#ff6a2b", "#ff9f0a"], "line-width": 1, "line-dasharray": [2, 2], "line-opacity": 0.8 },
      });
      map.addLayer({
        id: "persistent", type: "circle", source: "persistent",
        paint: { "circle-radius": 4, "circle-color": "#8e8e93", "circle-opacity": 0.7, "circle-stroke-width": 1, "circle-stroke-color": "#48484a" },
      });
      const color: maplibregl.ExpressionSpecification = ["match", ["get", "threat"], "high", THREAT_COLOR.high, "elevated", THREAT_COLOR.elevated, THREAT_COLOR.low];
      // Evacuation routes: dark casing under a bright line, green = clear of all danger zones.
      map.addLayer({
        id: "routes-casing", type: "line", source: "routes", filter: ["==", ["geometry-type"], "LineString"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#000", "line-width": 7, "line-opacity": 0.6 },
      });
      map.addLayer({
        id: "routes-line", type: "line", source: "routes", filter: ["==", ["geometry-type"], "LineString"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ["match", ["get", "status"], "clear", ROUTE_COLOR.clear, "caution", ROUTE_COLOR.caution, ROUTE_COLOR.unsafe], "line-width": 3.5 },
      });
      map.addLayer({
        id: "routes-dest", type: "circle", source: "routes", filter: ["==", ["geometry-type"], "Point"],
        paint: { "circle-radius": 6, "circle-color": "#30d158", "circle-stroke-width": 2, "circle-stroke-color": "#04140a" },
      });
      map.addLayer({
        id: "routes-label", type: "symbol", source: "routes", filter: ["==", ["geometry-type"], "Point"],
        layout: { "text-field": ["get", "label"], "text-size": 12, "text-offset": [0, 1.3], "text-font": ["Montserrat Medium"] },
        paint: { "text-color": "#30d158", "text-halo-color": "#000", "text-halo-width": 1.5 },
      });
      map.addLayer({
        id: "events-glow", type: "circle", source: "events",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, ["+", 6, ["*", 2, ["get", "radius"]]], 10, ["+", 14, ["*", 10, ["get", "radius"]]]],
          "circle-color": color, "circle-opacity": 0.22, "circle-blur": 0.9,
        },
      });
      map.addLayer({
        id: "events-core", type: "circle", source: "events",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 2.5, 10, 6],
          "circle-color": color, "circle-stroke-width": 1, "circle-stroke-color": "#000",
        },
      });
      map.on("click", "events-core", (e) => {
        const id = e.features?.[0]?.properties?.id as string | undefined;
        if (id) setSelected(id);
      });
      map.on("click", "persistent", (e) => {
        const p = e.features?.[0]?.properties as PersistentSource | undefined;
        if (!p) return;
        new maplibregl.Popup().setLngLat(e.lngLat)
          .setHTML(`<div style="color:#111;font-size:12px"><b>Persistent heat source</b><br/>Burning on ${p.days} of the last 5 days<br/>Likely a gas flare or industrial site — ignored by Sentinel</div>`)
          .addTo(map);
      });
      for (const l of ["events-core", "persistent"]) {
        map.on("mouseenter", l, () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", l, () => (map.getCanvas().style.cursor = ""));
      }
      mapRef.current = map;
      paint();
    });
    return () => map.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function changeRegion(r: Region) {
    setRegion(r);
    setSelected(null);
    mapRef.current?.flyTo({ center: VIEWS[r].center, zoom: VIEWS[r].zoom, duration: 1500 });
    run(r);
  }

  function changeReplay(day: string) {
    replayRef.current = day;
    setReplay(day);
    const url = new URL(window.location.href);
    if (day) url.searchParams.set("replay", day); else url.searchParams.delete("replay");
    window.history.replaceState(null, "", url);
    mapRef.current?.flyTo({ center: VIEWS[region].center, zoom: VIEWS[region].zoom, duration: 1200 });
    run(region, false, day);
  }

  function showRoute(r: EvacRoute) {
    const lons = r.geometry.map((c) => c[0]), lats = r.geometry.map((c) => c[1]);
    mapRef.current?.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: { top: 60, bottom: 60, left: 420, right: 360 }, duration: 1400 });
    setSelected(r.fireId);
  }

  async function approve() {
    if (!report) return;
    setDispatching(true);
    setDispatchError("");
    try {
      // Most urgent town first; each town's alert in the language selected in the Herald panel (English if missing).
      const alerts = report.plan.actions.flatMap((a) => {
        const al = report.herald.alerts.find((h) => h.town === a.town);
        const m = al?.messages[lang] ?? al?.messages.en;
        return m ? [{ town: a.town, lang: al?.messages[lang] ? lang : ("en" as Lang), text: m.text }] : [];
      }).slice(0, 4);
      if (!alerts.length) throw new Error("No checked alert to send");
      const res = await fetch("/api/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approver, alerts, replay: report.replay?.date }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Dispatch failed");
      setDispatched(json);
    } catch (e) {
      setDispatchError((e as Error).message);
    } finally {
      setDispatching(false);
    }
  }

  function focus(e: FireEvent) {
    setSelected(e.id);
    mapRef.current?.flyTo({ center: [e.lon, e.lat], zoom: 11, duration: 1400 });
  }

  const sel = report?.events.find((e) => e.id === selected);
  const fc = report?.forecasts.find((f) => f.eventId === selected);
  const watchList = report?.events.filter((e) => e.threat !== "low").slice(0, 8) ?? [];

  return (
    <>
      <div id="map" />
      <aside className="panel">
        <div className="brand">VIG<span>I</span>E</div>
        <div className="sub">Autonomous crisis command · {VIEWS[region].label}</div>
        <div className="row">
          <select value={region} onChange={(e) => changeRegion(e.target.value as Region)}>
            <option value="abuja">Abuja (FCT)</option>
            <option value="nigeria">Nigeria</option>
            <option value="westafrica">West Africa</option>
          </select>
          <button onClick={() => run(region, true)} disabled={loading}>{loading ? "Scanning…" : "Run agents"}</button>
        </div>
        <div className="row mode">
          <button className={!replay ? "on" : ""} onClick={() => changeReplay("")} disabled={loading}>● Live</button>
          <input
            type="date"
            aria-label="Replay a real past day"
            value={replay}
            min="2012-01-25"
            max={new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)}
            onChange={(e) => e.target.value && changeReplay(e.target.value)}
            disabled={loading}
          />
        </div>
        {DEMO_DAYS.length > 0 && (
          <div className="demo">
            {DEMO_DAYS.map((d) => (
              <button key={d.date} className={replay === d.date ? "on" : ""} onClick={() => changeReplay(d.date)} disabled={loading}>▶ {d.label}</button>
            ))}
          </div>
        )}
        {report?.replay && (
          <div className="replay-banner">
            REPLAY · real data recorded {new Date(report.replay.at).toUTCString().slice(5, 22)} UTC
          </div>
        )}

        {report && (
          <div className="stats">
            <div><b style={{ color: THREAT_COLOR.high }}>{report.counts.high}</b><small>high threat</small></div>
            <div><b style={{ color: THREAT_COLOR.elevated }}>{report.counts.elevated}</b><small>elevated</small></div>
            <div><b style={{ color: THREAT_COLOR.low }}>{report.counts.low}</b><small>rural fires</small></div>
            <div><b style={{ color: "#8e8e93" }}>{report.persistentSources.length}</b><small>flares ignored</small></div>
          </div>
        )}

        {report && (
          <section className="brief">
            <div className="label">Sentinel briefing {report.briefing.source === "gemini" ? "· Gemini" : "· rules"}</div>
            <div className="headline">{report.briefing.headline}</div>
            <p>{report.briefing.assessment}</p>
            {report.briefing.priorities.map((p) => {
              const ev = report.events.find((e) => e.id === p.eventId);
              return (
                <button key={p.eventId} className="prio" onClick={() => ev && focus(ev)}>
                  <span>{ev ? `${ev.nearest.km} km ${ev.nearest.direction} of ${ev.nearest.name}` : p.eventId}</span>
                  <small>{p.action}</small>
                </button>
              );
            })}
          </section>
        )}

        {report?.plan && report.plan.status === "awaiting-approval" && (
          <section className="command">
            <div className="label">
              Commander · action plan{" "}
              {dispatched ? <span className="badge ok">APPROVED</span> : <span className="badge wait">AWAITING APPROVAL</span>}
            </div>
            <p>{report.plan.summary}</p>
            {report.plan.actions.map((a) => (
              <div key={a.id} className="action">
                <div className="sms-head"><b>{a.town}</b><span className={a.kind === "evacuate" ? "evacuate" : "prepare"}>{a.kind.toUpperCase()}</span></div>
                <ol>{a.steps.map((st) => <li key={st}>{st}</li>)}</ol>
              </div>
            ))}
            {report.plan.conflicts.length > 0 && (
              <ul className="conflicts">{report.plan.conflicts.map((c) => <li key={c.detail}>⚠ {c.detail}</li>)}</ul>
            )}
            {!dispatched ? (
              <div className="approve">
                <input placeholder="Your name (duty officer)" value={approver} onChange={(e) => setApprover(e.target.value)} maxLength={40} />
                <button onClick={approve} disabled={dispatching || approver.trim().length < 2}>
                  {dispatching ? "Sending…" : `Approve plan & send alerts (${LANGS[lang]})`}
                </button>
                <small>
                  {smsStatus?.provider && smsStatus.provider !== "none"
                    ? `The most urgent alert goes by SMS to the registered demo phone ${smsStatus.demoPhone ?? ""}, labelled as a demo; other towns are logged as cell broadcasts.`
                    : "Dry run: no SMS provider connected yet, so approval is recorded but nothing is sent."}
                </small>
              </div>
            ) : (
              <div className="dispatch">
                <b>Approved by {dispatched.approvedBy} at {new Date(dispatched.approvedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</b>
                {dispatched.entries.map((e, i) => (
                  <div key={i} className={`entry ${e.status.replace(" ", "-")}`}>
                    <span>{e.status.toUpperCase()}</span> {e.town} · {LANGS[e.lang]} · {e.channel}<small>{e.detail}</small>
                  </div>
                ))}
              </div>
            )}
            {dispatchError && <div className="note err">{dispatchError}</div>}
          </section>
        )}

        {report && report.evacuation && (report.evacuation.routes.length > 0 || report.evacuation.townsWithoutRoute.length > 0) && (
          <section>
            <div className="label">Evacuation plans</div>
            {report.evacuation.routes.map((r) => (
              <button key={r.town} className="route" onClick={() => showRoute(r)}>
                <i style={{ background: ROUTE_COLOR[r.status] }} />
                <span>
                  <b>{r.town} → {r.destination}</b>
                  <small>
                    {r.distanceKm} km · ~{r.durationMin} min · {r.status === "clear" ? "clear of the fire" : "crosses a danger zone before the fire can get there"}
                    {r.leaveWithinHours !== null ? ` · leave within ${Math.max(0, r.leaveWithinHours)} h` : ""}
                  </small>
                </span>
              </button>
            ))}
            {report.evacuation.townsWithoutRoute.map((t) => (
              <div key={t} className="note err">No safe road route found for {t}: needs a human decision.</div>
            ))}
          </section>
        )}

        {report?.herald && report.herald.alerts.length > 0 && (
          <section>
            <div className="label">Herald · public alerts {report.herald.source === "gemini" ? "· Gemini" : "· templates"}</div>
            <div className="langs">
              {(Object.keys(LANGS) as Lang[]).map((l) => (
                <button key={l} className={lang === l ? "on" : ""} onClick={() => setLang(l)} title={LANGS[l]}>{l.toUpperCase()}</button>
              ))}
            </div>
            {report.herald.alerts.map((a) => {
              const m = a.messages[lang];
              return (
                <div key={a.town} className="sms">
                  <div className="sms-head">
                    <b>{a.town}</b>
                    <span className={a.severity}>{a.severity === "evacuate" ? "EVACUATE" : "PREPARE"}</span>
                  </div>
                  {m ? (
                    <>
                      <div className="bubble" lang={lang === "pcm" ? "pcm" : lang}>{m.text}</div>
                      <small>{m.chars} chars · {m.encoding} · {m.segments} SMS{m.segments > 1 ? " parts" : ""}</small>
                    </>
                  ) : (
                    <small className="err">{a.dropped.includes(lang) ? `${LANGS[lang]} draft withheld: it failed the fact check` : `No ${LANGS[lang]} draft this run`}</small>
                  )}
                </div>
              );
            })}
            <p className="fine">Drafts held for human approval. Machine translations should be checked by a native speaker before a real broadcast.</p>
          </section>
        )}

        <section className="log">
          <div className="label">Agent activity</div>
          {visibleLog.map((l, i) => (
            <div key={i} className="logline"><span className={`agent ${l.agent.toLowerCase()}`}>{l.agent}</span> <b>{l.step}</b> — {l.detail}</div>
          ))}
        </section>

        {watchList.length > 0 && (
          <section>
            <div className="label">Watch list</div>
            {watchList.map((e) => (
              <button key={e.id} className={`event ${selected === e.id ? "on" : ""}`} onClick={() => focus(e)}>
                <i style={{ background: THREAT_COLOR[e.threat] }} />
                <span>{e.nearest.km} km {e.nearest.direction} of {e.nearest.name}</span>
                <small>{e.confidence}/100</small>
              </button>
            ))}
          </section>
        )}
        {report && report.sourcesFailed.length > 0 && <div className="note">Some satellite feeds were unavailable; analysis uses the rest.</div>}
        {error && <div className="note err">{error}</div>}
      </aside>

      {sel && (
        <aside className="detail">
          <button className="close" onClick={() => setSelected(null)}>×</button>
          <div className="label" style={{ color: THREAT_COLOR[sel.threat] }}>{sel.threat} threat · {sel.status}</div>
          <div className="headline">{sel.nearest.km} km {sel.nearest.direction} of {sel.nearest.name}</div>
          <div className="kv"><span>Confidence</span><b>{sel.confidence}/100</b></div>
          <div className="kv"><span>Detections</span><b>{sel.detections}</b></div>
          <div className="kv"><span>Satellites</span><b>{sel.satellites.length}</b></div>
          <div className="kv"><span>Fire power</span><b>{sel.totalFrp} MW</b></div>
          <div className="kv"><span>Size</span><b>~{sel.radiusKm} km radius</b></div>
          <div className="kv"><span>Last seen</span><b>{ago(sel.lastSeen, report?.replay?.at ?? Date.now())}{report?.replay ? " (at the time)" : ""}</b></div>
          <div className="label" style={{ marginTop: 10 }}>Why Sentinel flagged it</div>
          <ul>{sel.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
          {fc && (
            <>
              <div className="label" style={{ marginTop: 12 }}>Forecaster · next 6 hours</div>
              <div className="kv"><span>Fire danger</span><b>{fc.danger}</b></div>
              <div className="kv"><span>Wind</span><b>{fc.weatherNow.windKmh} km/h from {fc.weatherNow.windFrom}</b></div>
              <div className="kv"><span>Humidity · temp</span><b>{fc.weatherNow.rh}% · {fc.weatherNow.tempC}°C</b></div>
              <div className="kv"><span>Spreading toward</span><b>{fc.spreadToward}</b></div>
              {fc.zones.map((z) => (
                <div className="kv" key={z.hours}><span>Worst case in {z.hours} h</span><b>{z.headKm.toFixed(1)} km</b></div>
              ))}
              <div className="label" style={{ marginTop: 10 }}>Settlements in its path</div>
              {fc.atRisk.length ? (
                <ul>{fc.atRisk.slice(0, 5).map((a) => (
                  <li key={a.name}><b>{a.name}</b> · {a.distanceKm} km{a.etaHours !== null ? ` · could be reached in ~${a.etaHours} h` : ""}{a.inZoneHours !== null ? ` · inside ${a.inZoneHours} h zone` : ""}</li>
                ))}</ul>
              ) : <p>None of the watched settlements is downwind.</p>}
              {report?.evacuation?.routes.filter((r) => r.fireId === fc.eventId).map((r) => (
                <div key={r.town} className="evac">
                  <b>Evacuate {r.town} → {r.destination}</b>
                  <span>{r.distanceKm} km by road · ~{r.durationMin} min · {r.status === "clear"
                    ? "clear of all danger zones"
                    : `${Math.round((r.exposureKm.h1 + r.exposureKm.h3 + r.exposureKm.h6) * 10) / 10} km through danger zones, passed before the fire can arrive`}</span>
                  {r.leaveWithinHours !== null && <span>Leave within <b>{Math.max(0, r.leaveWithinHours)} h</b> (safety margins included)</span>}
                </div>
              ))}
              <p className="fine">Worst-case envelope from live wind and humidity (McArthur grassland model). Assumes continuous dry grass; roads, rivers and firebreaks can stop it sooner.</p>
            </>
          )}
          {!fc && sel.threat === "low" && <p className="fine">Rural fire: Forecaster only projects fires that threaten a settlement.</p>}
        </aside>
      )}
    </>
  );
}
