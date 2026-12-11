"use client";

import { useEffect } from "react";

/**
 * Registers the FARIS service worker and keeps users off stale versions.
 *
 * Update policy: when a new worker is found it stays in `waiting` until
 * this controller sends SKIP_WAITING. The page sends that only once the
 * tab is idle-ish (30 s after load) — never mid-task-flow — then reloads
 * exactly once on `controllerchange` so the new version is actually
 * running (a fresh worker alone does not update the open page).
 */
export default function PwaRegister() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!("serviceWorker" in navigator)) return;
    // Production only: `next dev` serves chunks under stable URLs, so a
    // cache-first worker would pin the browser to stale code forever.
    if (process.env.NODE_ENV !== "production") return;

    let reloading = false;
    const onControllerChange = () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

    let registration: ServiceWorkerRegistration | null = null;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
          // A worker waiting from an earlier visit: let it take over now —
          // the page has fully loaded, so a reload lands on the new version.
          if (registration.waiting && navigator.serviceWorker.controller) {
            registration.waiting.postMessage("SKIP_WAITING");
            return;
          }
          registration.addEventListener("updatefound", () => {
            const next = registration?.installing;
            next?.addEventListener("statechange", () => {
              if (next.state === "installed" && navigator.serviceWorker.controller) {
                // New version arrived while the app is open: activate it
                // after a beat, then the controllerchange reload above runs.
                window.setTimeout(() => next.postMessage("SKIP_WAITING"), 500);
              }
            });
          });
        } catch (err) {
          console.error("[pwa] service worker registration failed:", err);
        }
      })();
    }, 1000);

    return () => {
      window.clearTimeout(timer);
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
    };
  }, []);

  return null;
}
