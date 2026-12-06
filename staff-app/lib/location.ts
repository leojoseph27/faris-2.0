"use client";

/**
 * Centralised geolocation handling for the staff app.
 *
 * The browser owns the native permission prompt — we never try to bypass
 * or fake it. Callers SHOULD first show the LocationPermission explainer
 * (components/LocationPermission.tsx) so the native prompt only appears
 * after an explicit user tap. All geolocation calls in the app go
 * through requestLocation() so permission is never requested from
 * multiple places at once.
 */

export type LocationFailureReason =
  | "denied"
  | "unavailable"
  | "timeout"
  | "insecure"
  | "unsupported";

export type LocationResult =
  | { ok: true; pos: GeolocationPosition }
  | { ok: false; reason: LocationFailureReason };

/** Human-transparent classification of a GeolocationPositionError. */
function classify(e: GeolocationPositionError): LocationFailureReason {
  switch (e.code) {
    case e.PERMISSION_DENIED:
      return "denied";
    case e.POSITION_UNAVAILABLE:
      return "unavailable";
    case e.TIMEOUT:
      return "timeout";
    default:
      return "unavailable";
  }
}

/**
 * Requests the current position once. Keep-alive: no caching, no
 * watchPosition — every caller gets one explicit request, so GPS is
 * never sampled repeatedly in the background.
 */
export async function requestLocation(
  timeoutMs = 12_000,
): Promise<LocationResult> {
  if (typeof window === "undefined") return { ok: false, reason: "unsupported" };
  if (!window.isSecureContext) return { ok: false, reason: "insecure" };
  if (!navigator.geolocation) return { ok: false, reason: "unsupported" };

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ ok: true, pos }),
      (e) => resolve({ ok: false, reason: classify(e) }),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
    );
  });
}

/**
 * Best-effort permission state (no prompt is shown by querying).
 * "unsupported" means the browser does not expose Permissions for
 * geolocation (older iOS Safari) — callers must treat that as
 * "unknown, will find out on request".
 */
export async function locationPermissionState(): Promise<
  "granted" | "denied" | "prompt" | "unsupported"
> {
  if (typeof navigator === "undefined" || !navigator.permissions) {
    return "unsupported";
  }
  try {
    const status = await navigator.permissions.query({ name: "geolocation" });
    return status.state as "granted" | "denied" | "prompt";
  } catch {
    return "unsupported";
  }
}
