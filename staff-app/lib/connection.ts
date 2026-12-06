/**
 * Lightweight same-origin connectivity probe.
 *
 * `navigator.onLine` only says whether the device has a network
 * interface — not whether the FARIS backend is actually reachable.
 * This check hits the staff app's own health endpoint so "connected
 * Wi-Fi but no internet" and "server unreachable" both register as
 * offline.
 */
export async function checkBackendConnection(
  timeoutMs = 8000,
): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch("/api/health", {
        cache: "no-store",
        signal: ctrl.signal,
      });
      if (!res.ok) return false;
      const data = (await res.json().catch(() => null)) as { ok?: boolean } | null;
      return Boolean(data?.ok);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}
