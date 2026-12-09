/**
 * Keeps a Node process that talks to Vercel Blob away from the real service:
 * everything addressed to *.blob.vercel-storage.com is sent to the local
 * stand-in (blob-standin.mjs) instead. Used only by the isolated task-ticket
 * tests, as a preload of a script's process:
 *
 *   TICKETS_BLOB_STANDIN_URL=http://127.0.0.1:<port> \
 *   VERCEL_BLOB_API_URL=http://127.0.0.1:<port> \
 *   node --import e2e-tickets/blob-redirect.mjs scripts/migrate-blobs-to-private.mjs
 *
 * VERCEL_BLOB_API_URL is the client's own switch for the API address. The
 * addresses of the objects themselves (…/private/x.jpg, also in a signed
 * address) are built by the client, so every request to such an address is
 * rewritten here — both the client's downloads and a plain fetch() — to
 * /__blob/<host>/<pathname> on the stand-in.
 */
import { Agent, Dispatcher, setGlobalDispatcher } from "undici";

const MARKER = "/__blob/";

function redirectUrl(url, target) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!parsed.hostname.endsWith(".blob.vercel-storage.com")) return null;
  return `${target}${MARKER}${parsed.hostname}${parsed.pathname}${parsed.search}`;
}

export function installBlobRedirect(standinOrigin) {
  const target = new URL(standinOrigin).origin.replace(/\/+$/, "");
  const inner = new Agent();

  // The Blob client downloads with undici's fetch, which uses the global dispatcher.
  class BlobRedirect extends Dispatcher {
    dispatch(options, handler) {
      const origin = typeof options.origin === "string" ? options.origin : options.origin?.href ?? "";
      const redirected = origin ? redirectUrl(new URL(options.path, origin).href, target) : null;
      if (!redirected) return inner.dispatch(options, handler);
      const url = new URL(redirected);
      return inner.dispatch({ ...options, origin: target, path: `${url.pathname}${url.search}` }, handler);
    }
  }
  setGlobalDispatcher(new BlobRedirect());

  // Plain fetch() calls (a request without credentials) take the same road.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const redirected = redirectUrl(url, target);
    if (!redirected) return originalFetch(input, init);
    return originalFetch(input instanceof Request ? new Request(redirected, input) : redirected, init);
  };
}

if (process.env.TICKETS_BLOB_STANDIN_URL) {
  installBlobRedirect(process.env.TICKETS_BLOB_STANDIN_URL);
}
