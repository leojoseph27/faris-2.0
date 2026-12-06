"use client";

import { useEffect, useState } from "react";
import { MapPin } from "lucide-react";

/**
 * Resolves coordinates into a street-level address via /api/geocode.
 * Shows the address once resolved; always keeps the coordinates visible
 * underneath — if resolution fails, nothing extra is shown.
 */
export default function GeocodeAddress({
  lat,
  lng,
}: {
  lat: number;
  lng: number;
}) {
  const [address, setAddress] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "done">("loading");

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    fetch(`/api/geocode?lat=${lat}&lng=${lng}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) {
          setAddress(d.address ?? null);
          setState("done");
        }
      })
      .catch(() => {
        if (!cancelled) setState("done");
      });
    return () => {
      cancelled = true;
    };
  }, [lat, lng]);

  return (
    <span className="mt-[3px] flex items-start gap-[6px] text-[14px] text-charcoal/70">
      <MapPin className="mt-[2px] h-[14px] w-[14px] shrink-0 text-charcoal/50" strokeWidth={2} />
      <span>
        {state === "loading"
          ? "Resolving address…"
          : address
            ? address
            : null}
      </span>
    </span>
  );
}
