"use client";
import { useEffect, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type Map as MLMap } from "maplibre-gl";
import type { Fire, FiresResult } from "@/lib/firms";

const STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
type Region = "provence" | "mediterranean" | "world";
const VIEWS: Record<Region, { center: [number, number]; zoom: number }> = {
  provence: { center: [5.45, 43.53], zoom: 7.5 }, // Aix-en-Provence
  mediterranean: { center: [12, 39], zoom: 4 },
  world: { center: [10, 15], zoom: 1.6 },
};

function toGeoJSON(fires: Fire[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: fires.map((f) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [f.lon, f.lat] },
      properties: f,
    })),
  };
}

export default function Home() {
  const mapRef = useRef<MLMap | null>(null);
  const [region, setRegion] = useState<Region>("provence");
  const [days, setDays] = useState(1);
  const [data, setData] = useState<FiresResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function load(r: Region = region, d: number = days) {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/fires?region=${r}&days=${d}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Request failed");
      setData(json);
      (mapRef.current?.getSource("fires") as GeoJSONSource | undefined)?.setData(toGeoJSON(json.fires));
    } catch (e) {
      setError((e as Error).message || "Could not load fire data");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const map = new maplibregl.Map({ container: "map", style: STYLE, ...VIEWS.provence });
    map.addControl(new maplibregl.NavigationControl(), "bottom-right");
    map.on("load", () => {
      map.addSource("fires", { type: "geojson", data: toGeoJSON([]) });
      map.addLayer({
        id: "fires-glow", type: "circle", source: "fires",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["get", "frp"], 0, 8, 50, 16, 300, 28],
          "circle-color": "#ff4d00", "circle-opacity": 0.25, "circle-blur": 1,
        },
      });
      map.addLayer({
        id: "fires-core", type: "circle", source: "fires",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["get", "frp"], 0, 2.5, 300, 6],
          "circle-color": ["interpolate", ["linear"], ["get", "frp"], 0, "#ffb347", 50, "#ff6a2b", 300, "#ff2020"],
        },
      });
      map.on("click", "fires-core", (e) => {
        const p = e.features?.[0]?.properties as Fire | undefined;
        if (!p) return;
        new maplibregl.Popup()
          .setLngLat(e.lngLat)
          .setHTML(`<div style="color:#111;font-size:12px"><b>${p.source}</b><br/>${p.date} ${p.time} UTC (${p.daynight === "D" ? "day" : "night"})<br/>Fire power: ${p.frp} MW<br/>Confidence: ${p.confidence}</div>`)
          .addTo(map);
      });
      map.on("mouseenter", "fires-core", () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", "fires-core", () => (map.getCanvas().style.cursor = ""));
      mapRef.current = map;
      load("provence", 1);
    });
    return () => map.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function changeRegion(r: Region) {
    setRegion(r);
    mapRef.current?.flyTo({ ...VIEWS[r], duration: 1500 });
    load(r, days);
  }

  return (
    <>
      <div id="map" />
      <div className="panel">
        <div className="brand">VIG<span>I</span>E</div>
        <div className="sub">Autonomous crisis command · live satellite watch</div>
        <div className="row">
          <select value={region} onChange={(e) => changeRegion(e.target.value as Region)}>
            <option value="provence">Provence</option>
            <option value="mediterranean">Mediterranean</option>
            <option value="world">World</option>
          </select>
          <select value={days} onChange={(e) => { const d = Number(e.target.value); setDays(d); load(region, d); }}>
            <option value={1}>Last 24 h</option>
            <option value={2}>Last 48 h</option>
            <option value={5}>Last 5 days</option>
          </select>
        </div>
        <div className="row"><button onClick={() => load()}>{loading ? "Scanning…" : "Refresh"}</button></div>
        <div className="stat">{data ? data.count.toLocaleString() : "—"}<small>active fire detections (NASA FIRMS)</small></div>
        {data?.count === 0 && <div className="note">No fires here right now. Try Mediterranean or World.</div>}
        {data && data.sourcesFailed.length > 0 && <div className="note">Some satellite feeds were unavailable; showing the rest.</div>}
        {error && <div className="note err">{error}</div>}
      </div>
    </>
  );
}
