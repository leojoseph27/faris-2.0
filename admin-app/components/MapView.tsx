"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import "maplibre-gl/dist/maplibre-gl.css";
import type { GeoPoint } from "@/lib/data";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import type { Feature, Polygon } from "geojson";
import type * as MaplibreNS from "maplibre-gl";
import { Tooltip } from "@/components/Tooltip";

/**
 * MapLibre GL map showing the session locations: green start marker, red
 * end marker and the end-position radius circle on a satellite basemap
 * (Esri World Imagery + transparent street/place label overlays — free,
 * no API key, no Google/Mapbox).
 *
 * UX: the card shows a small preview; clicking it opens an expanded
 * popup overlay above the page so the admin can clearly see the start
 * and stop positions. The worker is served from /public (see
 * setWorkerUrl — MapLibre v6's relative worker URL breaks under
 * Next.js bundling).
 */

/**
 * Satellite style: real aerial imagery (Esri World Imagery — free public
 * tile endpoint, no API key) with transparent street-name / place-name
 * reference layers on top so labels stay readable over the imagery.
 */
const SATELLITE_STYLE: MaplibreNS.StyleSpecification = {
  version: 8,
  sources: {
    sat_imagery: {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 19,
    },
    sat_roads: {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 19,
    },
    sat_places: {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 19,
    },
  },
  layers: [
    { id: "background", type: "background", paint: { "background-color": "#0b1020" } },
    { id: "satellite", type: "raster", source: "sat_imagery" },
    { id: "roads-labels", type: "raster", source: "sat_roads" },
    { id: "places-labels", type: "raster", source: "sat_places" },
  ],
};

/**
 * Approximate circle polygon (64 segments) around a point at a given
 * radius in metres — used to show the staff member's location radius.
 */
function circlePolygon(
  lng: number,
  lat: number,
  radiusMeters: number,
): Feature<Polygon> {
  const coords: Array<[number, number]> = [];
  const dx = radiusMeters / (111320 * Math.cos((lat * Math.PI) / 180)); // deg per metre, longitude
  const dy = radiusMeters / 110540; // deg per metre, latitude
  for (let i = 0; i <= 64; i++) {
    const t = (i / 64) * 2 * Math.PI;
    coords.push([lng + Math.cos(t) * dx, lat + Math.sin(t) * dy]);
  }
  return {
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [coords] },
  };
}

/** Radius of the staff member's location circle, in metres. */
const LOCATION_RADIUS_M = 120;

/** Radius circle around the staff member's end position. */
function addRadiusCircle(m: MaplibreNS.Map, end: GeoPoint) {
  if (!m.getSource("radius")) {
    m.addSource("radius", {
      type: "geojson",
      data: circlePolygon(end.lng, end.lat, LOCATION_RADIUS_M),
    });
  }
  if (!m.getLayer("radius-fill")) {
    m.addLayer({
      id: "radius-fill",
      type: "fill",
      source: "radius",
      paint: {
        "fill-color": "#1D6FE0",
        "fill-opacity": 0.12,
      },
    });
  }
  if (!m.getLayer("radius-outline")) {
    m.addLayer({
      id: "radius-outline",
      type: "line",
      source: "radius",
      paint: {
        "line-color": "#1D6FE0",
        "line-width": 2,
        "line-dasharray": [2, 2],
        "line-opacity": 0.8,
      },
    });
  }
}

function pinElement(color: string): HTMLDivElement {
  const el = document.createElement("div");
  el.innerHTML = `<svg width="30" height="42" viewBox="0 0 30 42" xmlns="http://www.w3.org/2000/svg" style="display:block">
    <path d="M15 0 C6.7 0 0 6.7 0 15 C0 26 15 42 15 42 C15 42 30 26 30 15 C30 6.7 23.3 0 15 0 Z" fill="${color}"/>
    <circle cx="15" cy="15" r="6" fill="#fff"/>
  </svg>`;
  return el;
}

/** Great-circle distance between two points, in metres. */
function distanceM(a: GeoPoint, b: GeoPoint): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(h));
}

/**
 * A pin is 30px wide. When start and end are this close (a task started
 * and stopped in the same place), the End pin — added last — would cover
 * the Start pin completely, so the Start pin is shifted to sit beside it.
 */
const OVERLAP_DISTANCE_M = 30;
const SIDE_BY_SIDE_OFFSET_PX = 38;

/** One map instance (used for both the card preview and the popup). */
function RouteMap({
  start,
  end,
  onMapClick,
  focusEnd = false,
}: {
  start: GeoPoint;
  /** null: the task ended without an end location (stopped by the Superadmin) — start pin only. */
  end: GeoPoint | null;
  onMapClick?: () => void;
  /** Popup mode: zoom tightly onto the staff member's (end) position
   * and show a radius around it instead of the whole route. */
  focusEnd?: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MaplibreNS.Map | null>(null);
  const { t } = useAdminI18n();
  // Pin popup captions, read when the map is built.
  const labels = { start: t("common.start"), end: t("common.end") };

  useEffect(() => {
    if (!ref.current || mapRef.current) return;
    let cancelled = false;
    let map: MaplibreNS.Map | null = null;

    // MapLibre touches `window` at import time, so load it client-side only.
    void (async () => {
      const maplibregl = await import("maplibre-gl");
      if (cancelled || !ref.current) return;

      // MapLibre v6 locates its worker relative to the main module, which
      // Next.js bundling breaks (the browser then receives the HTML 404
      // page as the "worker script"). Serve the worker from /public and
      // point at it explicitly — under the app's assetPrefix, because on
      // the shared production domain this app's static assets are served
      // from /admin-assets/* (see next.config.mjs and the root
      // vercel.json): a bare /maplibre-gl-worker.mjs hits the Staff
      // service there and 404s ("Worker failed to load"). In dev the
      // beforeFiles rewrite maps /admin-assets/* back to this app's own
      // static handler, so the same URL works in both environments.
      maplibregl.setWorkerUrl("/admin-assets/maplibre-gl-worker.mjs");

      map = new maplibregl.Map({
        container: ref.current,
        style: SATELLITE_STYLE,
        center:
          end ? [(start.lng + end.lng) / 2, (start.lat + end.lat) / 2] : [start.lng, start.lat],
        zoom: 15,
        attributionControl: false, // attribution display hidden per request
      });
      const m = map;
      m.addControl(new maplibregl.NavigationControl(), "bottom-right");

      // The MapLibre canvas swallows plain clicks before they reach the
      // wrapping button, so the preview listens on the map itself.
      if (onMapClick) m.on("click", onMapClick);

      // Location radius circle; re-applied after every style switch
      // (setStyle replaces sources/layers).
      const ensureRoute = () => {
        // The location radius is shown in both the card preview and the popup.
        if (!cancelled && end) addRadiusCircle(m, end);
      };
      m.on("load", ensureRoute);
      m.on("styledata", ensureRoute);

      // Coloured pin markers with popups — green Start pin and red End
      // pin are ALWAYS shown, even when the two GPS readings are close
      // together, so both locations stay visible.
      const pin = (color: string, text: string, offset: [number, number] = [0, 0]) =>
        new maplibregl.Marker({ element: pinElement(color), offset }).setPopup(
          new maplibregl.Popup({ offset: 30 }).setText(text),
        );

      const pinsOverlap = end !== null && distanceM(start, end) < OVERLAP_DISTANCE_M;
      pin("#1FA33A", `${labels.start} — ${start.lat.toFixed(4)}, ${start.lng.toFixed(4)} (${start.time})`, [
        -SIDE_BY_SIDE_OFFSET_PX,
        0,
      ])
        .setLngLat([start.lng, start.lat])
        .addTo(m);
      if (end) {
        pin("#E5231B", `${labels.end} — ${end.lat.toFixed(4)}, ${end.lng.toFixed(4)} (${end.time})`)
          .setLngLat([end.lng, end.lat])
          .addTo(m);
      }

      if (focusEnd) {
        // Popup mode: focus tightly on where the person is (end point),
        // close enough to see the immediate surroundings (street level).
        const focus = end ?? start;
        m.jumpTo({ center: [focus.lng, focus.lat], zoom: 17.5 });
      } else {
        // Card preview: frame the route AND the location radius, so the
        // recorded position and its radius are visible immediately. The
        // bounds are built with extend() on purpose: passing the two GPS
        // points as a fixed "south-west, north-east" pair breaks whenever
        // the start point is east of the end point — the library then
        // reads the box as wrapping the whole globe and shows the world.
        const bounds = new maplibregl.LngLatBounds().extend([start.lng, start.lat]);
        if (end) {
          bounds.extend([end.lng, end.lat]);
          const radius = circlePolygon(end.lng, end.lat, LOCATION_RADIUS_M);
          for (const [lng, lat] of radius.geometry.coordinates[0]) {
            bounds.extend([lng, lat]);
          }
        }
        m.fitBounds(bounds, { padding: 32, maxZoom: 17 });
      }
      mapRef.current = m;
    })();

    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, [start.lat, start.lng, start.time, end?.lat, end?.lng, end?.time]);

  return (
    <div className="relative h-full w-full">
      <div ref={ref} className="h-full w-full" />
    </div>
  );
}

export default function MapView({
  start,
  end,
  height = 180,
}: {
  start: GeoPoint;
  /** null: no end location was recorded (stopped by the Superadmin) — the start pin only. */
  end: GeoPoint | null;
  height?: number;
}) {
  const { t } = useAdminI18n();
  const [expanded, setExpanded] = useState(false);

  // Escape closes the expanded popup.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  return (
    <>
      {/* Card preview — click to expand into the popup. A div with the
          button role: the map style switcher inside contains real
          <button>s, and HTML forbids nested buttons (React hydration
          error). Keyboard users get Enter/Space handling below. */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded(true);
          }
        }}
        title={t("checkins.clickToEnlargeMap")}
        aria-label={t("checkins.clickToEnlargeMap")}
        className="block w-full cursor-pointer overflow-hidden rounded-[10px] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D6FE0]"
        style={{ height }}
      >
        <RouteMap start={start} end={end} onMapClick={() => setExpanded(true)} />
      </div>

      {/* Expanded popup overlay above the page. */}
      {expanded && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/70 p-6"
          onClick={() => setExpanded(false)}
        >
          <div
            className="relative w-[min(1100px,94vw)] rounded-[16px] bg-white p-[10px] shadow-[0_20px_60px_rgba(0,0,0,0.45)]"
            style={{ height: "min(78vh, 720px)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <Tooltip label={t("checkins.closeMap")}>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                aria-label={t("checkins.closeMap")}
                className="absolute end-[170px] top-[14px] z-[10000] flex h-[34px] w-[34px] items-center justify-center rounded-full bg-white/95 text-charcoal shadow-md hover:bg-white"
              >
                <X className="h-[18px] w-[18px]" strokeWidth={2.5} />
              </button>
            </Tooltip>
            <div className="h-full w-full overflow-hidden rounded-[12px]">
              <RouteMap start={start} end={end} focusEnd />
            </div>
            <div className="pointer-events-none absolute bottom-[18px] start-[18px] z-[10000] flex gap-[16px] rounded-[10px] border border-black/10 bg-white/90 px-[12px] py-[7px] text-[13px] font-semibold text-charcoal shadow-[0_2px_10px_rgba(0,0,0,0.15)] backdrop-blur-sm">
              <span className="flex items-center gap-[7px]">
                <span className="h-[10px] w-[10px] rounded-full bg-[#1FA33A] ring-2 ring-white" /> {t("common.start")}
              </span>
              {end && (
                <span className="flex items-center gap-[7px]">
                  <span className="h-[10px] w-[10px] rounded-full bg-[#E5231B] ring-2 ring-white" /> {t("common.end")}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
