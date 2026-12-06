"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { checkBackendConnection } from "@/lib/connection";

/** How often to re-probe the backend while the popup is showing. */
const RETRY_INTERVAL_MS = 10 * 1000;

/**
 * Staff-facing connection monitoring for the Connection Lost popup.
 *
 * Goes offline on any of:
 *   - the window `offline` event (airplane mode, Wi-Fi/data off),
 *   - a network-level failure of a real API call (the heartbeat sender
 *     reports in via `signalNetworkFailure`), which covers "has network
 *     but cannot reach the FARIS server".
 *
 * While offline it re-probes /api/health every RETRY_INTERVAL_MS; the
 * popup closes only once a probe actually succeeds — the browser's
 * `online` event alone is not trusted. Retry checks never overlap.
 *
 * Purely informational: it does not touch the task timer, task state,
 * or the admin heartbeat/threshold system.
 */
export function useConnectionMonitor(active: boolean) {
  const [offline, setOffline] = useState(false);
  const [checking, setChecking] = useState(false);
  /** True when the last user-initiated retry still failed. */
  const [retryFailed, setRetryFailed] = useState(false);
  const inFlight = useRef(false);

  const runCheck = useCallback(async () => {
    if (inFlight.current) return; // never overlap retry requests
    inFlight.current = true;
    setChecking(true);
    try {
      const ok = await checkBackendConnection();
      if (ok) {
        setOffline(false);
        setRetryFailed(false);
      } else {
        setRetryFailed(true);
      }
    } finally {
      inFlight.current = false;
      setChecking(false);
    }
  }, []);

  /** Called by API callers (heartbeat) when a request fails at the network level. */
  const signalNetworkFailure = useCallback(() => setOffline(true), []);

  useEffect(() => {
    if (!active) return;
    const onOffline = () => setOffline(true);
    // `online` alone is not proof — confirm with a real backend probe.
    const onOnline = () => void runCheck();
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [active, runCheck]);

  // Periodic re-probe while offline. Only mounted while the popup is
  // showing, so nothing runs once connectivity is restored.
  useEffect(() => {
    if (!active || !offline) return;
    const id = setInterval(() => void runCheck(), RETRY_INTERVAL_MS);
    return () => clearInterval(id);
  }, [active, offline, runCheck]);

  return { offline, checking, retryFailed, retry: runCheck, signalNetworkFailure };
}
