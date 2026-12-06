/**
 * Session-scoped cache for staff audio recordings.
 *
 * Media clips are fetched once per session and stored in the browser
 * Cache API under a per-staff-user cache name. Playback uses stable
 * blob: object URLs created from the cached copy — so React re-renders
 * and repeated playbacks never re-download or reload the audio.
 *
 * The cache is:
 *   - scoped to the authenticated staff user (setAudioCacheScope)
 *   - kept across page refreshes during the session (Cache API persists)
 *   - cleared on logout (clearAudioCache — called by both the explicit
 *     logout and the automatic completed-task logout)
 */

const CACHE_PREFIX = "faris-staff-audio";
const urlMap = new Map<string, string>(); // media URL → stable object URL

let scope: string | null = null;

/** Sets the per-user cache scope; different users never share clips. */
export function setAudioCacheScope(userKey: string): void {
  if (typeof caches === "undefined") return;
  const next = `${CACHE_PREFIX}:${userKey}`;
  if (scope === next) return;
  // Switching user: forget object URLs (a different user's cache is a
  // different Cache API bucket entirely).
  for (const objUrl of urlMap.values()) URL.revokeObjectURL(objUrl);
  urlMap.clear();
  scope = next;
}

/** Returns a stable playback URL for the media, cached per session. */
export async function cachedAudioUrl(mediaUrl: string): Promise<string> {
  if (typeof caches === "undefined" || scope === null) return mediaUrl;

  // Already resolved this clip during this session → reuse the blob URL.
  const existing = urlMap.get(mediaUrl);
  if (existing) return existing;

  try {
    const cache = await caches.open(scope);
    const hit = await cache.match(mediaUrl);
    if (hit) {
      const blob = await hit.blob();
      const objUrl = URL.createObjectURL(blob);
      urlMap.set(mediaUrl, objUrl);
      return objUrl;
    }

    const res = await fetch(mediaUrl);
    if (!res.ok) return mediaUrl; // download failed → use the network URL
    await cache.put(mediaUrl, res.clone());
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    urlMap.set(mediaUrl, objUrl);
    return objUrl;
  } catch {
    return mediaUrl; // graceful fallback: play from the network URL
  }
}

/** Clears the staff audio cache (logout / automatic logout). */
export async function clearAudioCache(): Promise<void> {
  for (const objUrl of urlMap.values()) URL.revokeObjectURL(objUrl);
  urlMap.clear();
  scope = null;
  if (typeof caches === "undefined") return;
  const names = await caches.keys();
  for (const name of names) {
    if (name.startsWith(`${CACHE_PREFIX}:`)) await caches.delete(name);
  }
}
