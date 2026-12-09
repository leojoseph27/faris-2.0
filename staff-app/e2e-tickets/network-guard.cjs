/**
 * Preloaded into the two servers of the isolated test stack (NODE_OPTIONS,
 * set in e2e-tickets/env.ts). Nothing here is part of either application.
 *
 * Every external service the apps call needs a key, and the stack starts
 * with every key empty — except the public geocoder, which needs none. It
 * is refused here, so no test can reach the network by accident. The
 * geocoder then answers "no address", exactly as it does without a network,
 * and remembers that answer in its cache.
 */

const BLOCKED = /(^|\.)nominatim\.openstreetmap\.org$/i;

const realFetch = globalThis.fetch;

globalThis.fetch = function guardedFetch(input, init) {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  let host = "";
  try {
    host = new URL(raw).hostname;
  } catch {
    /* not a URL we can read: handed to fetch, which reports it */
  }
  if (host && BLOCKED.test(host)) {
    return Promise.reject(new Error(`network guard: ${host} is not reachable from the isolated test stack`));
  }
  return realFetch.call(this, input, init);
};
