/**
 * Tiny request cache for the admin portals (no dependency).
 *
 * Two jobs, both purely client-side and per browser tab:
 *
 * 1. De-duplication — while a request for a key is in flight, every other
 *    caller of the same key gets that same promise instead of a second
 *    network round trip (e.g. the header badge and the Daily Tasks page
 *    both asking for today's ticket summary at the same moment).
 *
 * 2. Stale-while-revalidate — the last good response for a key is kept in
 *    memory. A page that is opened again paints it immediately (`peek`)
 *    while its normal load refreshes it in the background, so moving
 *    between pages never shows an empty skeleton for data already seen.
 *
 * Nothing is persisted; signing out reloads the login page and clears it.
 * The server still authorises and scopes every request as before — this
 * only changes when the browser asks and what it shows while waiting.
 */

interface Entry {
  data?: unknown;
  /** Time the data was stored (ms since epoch). */
  at: number;
  inflight?: Promise<unknown>;
}

const store = new Map<string, Entry>();

/** The last stored value for `key`, if any (any age). */
export function peek<T>(key: string): T | undefined {
  return store.get(key)?.data as T | undefined;
}

/**
 * Runs `fetcher` for `key`, sharing one in-flight request between callers.
 * With `maxAgeMs > 0`, a stored value younger than that is returned without
 * a request (used for the header badge, which refreshes on a timer anyway).
 */
export function cached<T>(key: string, fetcher: () => Promise<T>, maxAgeMs = 0): Promise<T> {
  const entry = store.get(key);
  if (maxAgeMs > 0 && entry && entry.data !== undefined && Date.now() - entry.at < maxAgeMs) {
    return Promise.resolve(entry.data as T);
  }
  if (entry?.inflight) return entry.inflight as Promise<T>;
  const p = fetcher().then(
    (data) => {
      store.set(key, { data, at: Date.now() });
      return data;
    },
    (err) => {
      const e = store.get(key);
      if (e) delete e.inflight;
      throw err;
    },
  );
  store.set(key, { ...(entry ?? { at: 0 }), inflight: p });
  return p;
}

/** Drops stored values whose key starts with `prefix` (after a change). */
export function invalidate(prefix: string): void {
  for (const key of [...store.keys()]) if (key.startsWith(prefix)) store.delete(key);
}
