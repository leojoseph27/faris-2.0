"use client";

/**
 * The ONE place the staff app reads the device location.
 *
 * Why this is more than a thin wrapper around getCurrentPosition():
 *
 *  - iOS Home Screen web apps (standalone PWAs) can leave
 *    navigator.geolocation.getCurrentPosition() hanging FOREVER — no prompt,
 *    no success, no error, and the native `timeout` never fires (the
 *    timeout only starts once permission is decided). A request made
 *    outside a user tap, or while Safari Websites is set to "Ask Next
 *    Time", ends up there. Safari itself works, which is why the bug only
 *    shows when installed. A JavaScript watchdog therefore ends every
 *    request, whatever the browser does.
 *  - navigator.permissions.query({name:"geolocation"}) is unreliable on
 *    iOS (it keeps saying "prompt" after a grant or a denial, and may be
 *    missing entirely). It is only a hint here; the request itself is the
 *    truth.
 *  - A fix must be fresh and usable: a cached/old position or a position
 *    accurate only to several kilometres (iOS "Precise Location" off) is
 *    reported as such instead of being saved as the task location.
 *
 * One explicit read per call: no caching, no watchPosition, no background
 * tracking. Callers show the in-app explainer first and call this from the
 * member's tap (components/LocationPermission.tsx).
 */

export type LocationFailureReason =
  | "denied" // permission refused (or blocked in device settings)
  | "unavailable" // the device could not determine a position (e.g. Location Services off)
  | "timeout" // the device tried and did not produce a fix in time
  | "no_response" // the browser never answered (iOS standalone prompt not shown)
  | "stale" // a position arrived but it was old
  | "inaccurate" // a position arrived but far too imprecise to use
  | "insecure" // not a secure (HTTPS) context
  | "unsupported"; // no Geolocation API

export type LocationResult =
  | { ok: true; pos: GeolocationPosition }
  | { ok: false; reason: LocationFailureReason };

/** A position older than this is not "where the member is now". */
export const MAX_FIX_AGE_MS = 2 * 60_000;
/** Worse than this (metres) is an approximate/cell fix, not a work location. */
export const MAX_ACCURACY_M = 2_000;

/** Native timeout of the first (high-accuracy) read and of the fallback. */
const HIGH_ACCURACY_TIMEOUT_MS = 8_000;
const FALLBACK_TIMEOUT_MS = 8_000;
/**
 * Extra time beyond the native timeout before the watchdog gives up on a
 * browser that never answers. Long enough for someone to read and answer
 * the system prompt, short enough that nobody stares at a spinner.
 */
const WATCHDOG_GRACE_MS = 8_000;

/* --------------------------------------------------------- environment */

export function isIOS(): boolean {
  if (typeof navigator === "undefined") return false;
  // iPadOS 13+ reports itself as "MacIntel" with touch points.
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/** Running as an installed app (iOS Home Screen or Android/desktop PWA). */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    (window.navigator as unknown as { standalone?: boolean }).standalone === true ||
    window.matchMedia?.("(display-mode: standalone)").matches === true
  );
}

/* ------------------------------------------------------------- reading */

type Raw =
  | { ok: true; pos: GeolocationPosition }
  | { ok: false; reason: LocationFailureReason };

function classify(e: GeolocationPositionError): LocationFailureReason {
  // Compare with the numeric codes: some WebViews do not expose the
  // PERMISSION_DENIED constants on the error instance.
  switch (e.code) {
    case 1:
      return "denied";
    case 3:
      return "timeout";
    default:
      return "unavailable";
  }
}

/** One getCurrentPosition() call that is GUARANTEED to settle. */
function readOnce(highAccuracy: boolean, timeoutMs: number): Promise<Raw> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: Raw) => {
      if (settled) return; // a late browser callback after the watchdog is ignored
      settled = true;
      clearTimeout(watchdog);
      resolve(r);
    };
    const watchdog = setTimeout(
      () => finish({ ok: false, reason: "no_response" }),
      timeoutMs + WATCHDOG_GRACE_MS,
    );
    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => finish({ ok: true, pos }),
        (e) => finish({ ok: false, reason: classify(e) }),
        { enableHighAccuracy: highAccuracy, timeout: timeoutMs, maximumAge: 0 },
      );
    } catch {
      finish({ ok: false, reason: "unsupported" });
    }
  });
}

/** A usable, fresh fix — or the reason it is not one. */
export function validateFix(pos: GeolocationPosition, now = Date.now()): LocationFailureReason | null {
  const c = pos?.coords;
  if (
    !c ||
    !Number.isFinite(c.latitude) ||
    !Number.isFinite(c.longitude) ||
    Math.abs(c.latitude) > 90 ||
    Math.abs(c.longitude) > 180
  ) {
    return "unavailable";
  }
  if (typeof pos.timestamp === "number" && now - pos.timestamp > MAX_FIX_AGE_MS) return "stale";
  if (Number.isFinite(c.accuracy) && c.accuracy > MAX_ACCURACY_M) return "inaccurate";
  return null;
}

/**
 * Reads the current position once.
 *
 * 1. High-accuracy read. 2. Only when that ends in "timeout" or
 * "unavailable" (typical indoors or on a cold GPS), one network-based
 * fallback read — the fix is still validated, so a poor fallback is never
 * passed off as a good one. "denied" and "no_response" end immediately: a
 * second request would only repeat them.
 */
export async function requestLocation(): Promise<LocationResult> {
  if (typeof window === "undefined") return { ok: false, reason: "unsupported" };
  if (!window.isSecureContext) return { ok: false, reason: "insecure" };
  if (!navigator.geolocation) return { ok: false, reason: "unsupported" };

  let raw = await readOnce(true, HIGH_ACCURACY_TIMEOUT_MS);
  if (!raw.ok && (raw.reason === "timeout" || raw.reason === "unavailable")) {
    const retry = await readOnce(false, FALLBACK_TIMEOUT_MS);
    // Keep the first failure's reason unless the fallback says something
    // more definite (e.g. permission was withdrawn in between).
    raw = retry.ok || retry.reason === "denied" ? retry : raw;
  }
  if (!raw.ok) return raw;

  const problem = validateFix(raw.pos);
  if (problem) return { ok: false, reason: problem };
  granted = true;
  return { ok: true, pos: raw.pos };
}

/* ---------------------------------------------------------- permission */

/** A read already succeeded in this page session: permission is evidently on. */
let granted = false;

/**
 * Best-effort permission state (querying never shows a prompt).
 * "unsupported" = the Permissions API is missing or does not cover
 * geolocation (older iOS) → "unknown, find out on the tap".
 */
export async function locationPermissionState(): Promise<
  "granted" | "denied" | "prompt" | "unsupported"
> {
  if (granted) return "granted";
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
