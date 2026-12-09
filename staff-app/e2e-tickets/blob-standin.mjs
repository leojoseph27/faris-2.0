#!/usr/bin/env node
/**
 * Local stand-in for the Vercel Blob service, used only by the isolated
 * task-ticket tests. It answers the part of the Blob API that the installed
 * @vercel/blob client speaks, so the migration scripts and the signed-address
 * code run against the real client — and never against a real store. It
 * keeps its objects in memory and listens on 127.0.0.1 only.
 *
 * Two kinds of address reach it (blob-redirect.mjs sends both here):
 *   - the API:   /?url=…                 head
 *                /?pathname=…            upload (PUT, body)
 *                /?pathname=…&fromUrl=…  copy (PUT)
 *                /                       list (GET)
 *                /delete                 delete (POST)
 *                /signed-token           issue a delegation (POST)
 *   - objects:   /__blob/<store id>.<public|private>.blob.vercel-storage.com/<pathname>
 *
 * What it insists on, as the real service does:
 *   - API calls carry the read-write token;
 *   - a private object is read only with that token, or with an address that
 *     was signed for exactly that pathname, for a GET, and has not expired;
 *   - a public object is read by anyone who knows its address.
 *
 * Tests steer it with (test process only):
 *   GET  /_test/state                   the objects with access, size and SHA-256
 *   POST /_test/corrupt   { pathname }  changes an object's bytes
 *   POST /_test/remove    { pathname }  deletes an object
 *   POST /_test/fail-copy { times }     the next copy calls are refused
 *   POST /_test/hold-copy { times }     the next copy calls wait for /_test/release
 *   POST /_test/release                 lets the held copies finish
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const b64url = (buffer) => Buffer.from(buffer).toString("base64url");

export function startBlobStandin({ token, storeId, pageSize = 2, port = 0 } = {}) {
  const id = storeId ?? `store${randomBytes(4).toString("hex")}`;
  const secret = token ?? `vercel_blob_rw_${id}_${randomBytes(16).toString("hex")}`;
  /** pathname → { data, contentType, access, uploadedAt, etag } */
  const objects = new Map();
  /** delegation token → the key its addresses are signed with */
  const delegations = new Map();
  const counters = { copies: 0, copiesRefused: 0, copiesHeld: 0, deletes: 0 };
  let refuseCopies = 0;
  let holdCopies = 0;
  const held = new Set();

  const pathnameOf = (value) =>
    value.startsWith("http") ? decodeURIComponent(new URL(value).pathname.slice(1)) : value;
  const address = (pathname, access) =>
    `https://${id}.${access}.blob.vercel-storage.com/${pathname.split("/").map(encodeURIComponent).join("/")}`;

  function keep(pathname, data, contentType, access) {
    const obj = {
      data: Buffer.from(data),
      contentType,
      access,
      uploadedAt: new Date(),
      etag: `"${createHash("sha256").update(data).digest("hex").slice(0, 32)}"`,
    };
    objects.set(pathname, obj);
    return obj;
  }

  function describe(pathname, obj) {
    const url = address(pathname, obj.access);
    return {
      url,
      downloadUrl: `${url}?download=1`,
      pathname,
      size: obj.data.length,
      contentType: obj.contentType,
      contentDisposition: "",
      cacheControl: obj.access === "public" ? "public, max-age=31536000, immutable" : "private, no-store",
      uploadedAt: obj.uploadedAt.toISOString(),
      etag: obj.etag,
    };
  }

  function json(res, status, body) {
    const text = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
    res.end(text);
  }

  async function readBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks);
  }

  /** The check the real store makes on a signed address (the client's own canonical form). */
  function signedAccess(pathname, params, operation) {
    const delegation = params.get("vercel-blob-delegation");
    const key = delegations.get(delegation);
    if (!key || !params.get("vercel-blob-signature")) return { ok: false, status: 401, code: "auth_required" };
    let scope;
    try {
      scope = JSON.parse(Buffer.from(delegation.split(".")[0], "base64url").toString("utf8"));
    } catch {
      return { ok: false, status: 403, code: "forbidden" };
    }
    if (scope.storeId !== id) return { ok: false, status: 403, code: "forbidden" };
    if (scope.pathname && scope.pathname !== "*" && scope.pathname !== pathname) return { ok: false, status: 403, code: "forbidden" };
    if (!Array.isArray(scope.operations) || !scope.operations.includes(operation)) return { ok: false, status: 403, code: "forbidden" };
    const validUntil = params.get("vercel-blob-valid-until");
    if (Date.now() > Number(scope.validUntil)) return { ok: false, status: 403, code: "forbidden" };
    if (validUntil && Date.now() > Number(validUntil)) return { ok: false, status: 403, code: "forbidden" };
    const lines = [`operation=${operation}`, `pathname=${pathname}`];
    if (validUntil) lines.push(`vercel-blob-valid-until=${validUntil}`);
    lines.sort((a, b) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8")));
    const expected = b64url(createHmac("sha256", key).update(lines.join("\n")).digest());
    return expected === params.get("vercel-blob-signature")
      ? { ok: true }
      : { ok: false, status: 403, code: "forbidden" };
  }

  /** Reading an object: /__blob/<store id>.<access>.blob.vercel-storage.com/<pathname> */
  function content(req, res, url) {
    const route = /^\/__blob\/([^.]+)\.(public|private)\.blob\.vercel-storage\.com\/(.+)$/.exec(url.pathname);
    if (!route || route[1] !== id) return json(res, 404, { error: { code: "store_not_found" } });
    const pathname = decodeURIComponent(route[3]);
    const obj = objects.get(pathname);
    if (!obj) return json(res, 404, { error: { code: "not_found" } });
    // The object's own visibility decides, whichever address was used.
    if (obj.access === "private" && req.headers.authorization !== `Bearer ${secret}`) {
      const check = signedAccess(pathname, url.searchParams, "get");
      if (!check.ok) return json(res, check.status, { error: { code: check.code } });
    }
    let start = 0;
    let end = obj.data.length - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    if (range) {
      start = range[1] === "" ? Math.max(0, obj.data.length - Number(range[2])) : Number(range[1]);
      if (range[2] !== "") end = Math.min(Number(range[2]), end);
      if (start > end || start >= obj.data.length) {
        res.writeHead(416, { "content-range": `bytes */${obj.data.length}` });
        res.end();
        return;
      }
      status = 206;
    }
    const body = obj.data.subarray(start, end + 1);
    res.writeHead(status, {
      "content-type": obj.contentType,
      "content-length": body.length,
      "accept-ranges": "bytes",
      etag: obj.etag,
      "cache-control": obj.access === "public" ? "public, max-age=31536000, immutable" : "private, no-store",
      ...(status === 206 ? { "content-range": `bytes ${start}-${end}/${obj.data.length}` } : {}),
    });
    res.end(req.method === "HEAD" ? undefined : body);
  }

  /** The API the client talks to. */
  /**
   * A client token (what handleUpload hands a browser) as the real service
   * reads it: vercel_blob_client_<store>_<base64("<hmac hex>.<payload b64>")>,
   * signed with the read-write token. Returns its payload, or null.
   */
  function clientTokenPayload(authorization) {
    const m = /^Bearer vercel_blob_client_([^_]+)_(.+)$/.exec(authorization ?? "");
    if (!m || m[1] !== id) return null;
    const [mac, payload] = Buffer.from(m[2], "base64").toString("utf8").split(".");
    if (!mac || !payload) return null;
    const expected = createHmac("sha256", secret).update(payload).digest("hex");
    if (expected !== mac) return null;
    try {
      return JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
    } catch {
      return null;
    }
  }

  async function api(req, res, url) {
    const pathname = url.searchParams.get("pathname");
    const client = req.method === "PUT" && pathname && !url.searchParams.get("fromUrl")
      ? clientTokenPayload(req.headers.authorization)
      : null;
    if (client) {
      // A direct upload from a device: only what the token allows.
      if (req.headers["x-vercel-blob-store-id"] !== id) return json(res, 403, { error: { code: "forbidden" } });
      if (client.pathname !== pathname || Date.now() > Number(client.validUntil)) {
        return json(res, 403, { error: { code: "forbidden", message: "Client token does not allow this upload." } });
      }
      const type = req.headers["x-content-type"] ?? "application/octet-stream";
      if (Array.isArray(client.allowedContentTypes) && !client.allowedContentTypes.includes(String(type).split(";")[0])) {
        return json(res, 400, { error: { code: "bad_request", message: "Content type not allowed." } });
      }
      if (objects.has(pathname) && !client.allowOverwrite) {
        return json(res, 400, { error: { code: "bad_request", message: `The blob at "${pathname}" already exists.` } });
      }
      const data = await readBody(req);
      if (client.maximumSizeInBytes && data.length > client.maximumSizeInBytes) {
        return json(res, 400, { error: { code: "bad_request", message: "File too large." } });
      }
      counters.clientUploads = (counters.clientUploads ?? 0) + 1;
      return json(res, 200, describe(pathname, keep(pathname, data, type, req.headers["x-vercel-blob-access"] ?? "public")));
    }
    if (req.headers["x-vercel-blob-store-id"] !== id || req.headers.authorization !== `Bearer ${secret}`) {
      return json(res, 403, { error: { code: "forbidden", message: "Store access denied." } });
    }
    const from = url.searchParams.get("fromUrl");

    if (req.method === "PUT" && pathname && from) {
      counters.copies += 1;
      if (refuseCopies > 0) {
        refuseCopies -= 1;
        counters.copiesRefused += 1;
        return json(res, 412, { error: { code: "precondition_failed", message: "The copy was refused." } });
      }
      if (holdCopies > 0) {
        // The copy waits until the test releases it, so a row can be changed meanwhile.
        holdCopies -= 1;
        counters.copiesHeld = (counters.copiesHeld ?? 0) + 1;
        await new Promise((release) => held.add(release));
      }
      const source = objects.get(pathnameOf(from));
      if (!source) return json(res, 404, { error: { code: "not_found" } });
      const access = req.headers["x-vercel-blob-access"] ?? "public";
      if (objects.has(pathname) && req.headers["x-allow-overwrite"] !== "1") {
        return json(res, 400, { error: { code: "bad_request", message: `The blob at "${pathname}" already exists.` } });
      }
      return json(res, 200, describe(pathname, keep(pathname, source.data, req.headers["x-content-type"] ?? source.contentType, access)));
    }

    if (req.method === "PUT" && pathname) {
      const access = req.headers["x-vercel-blob-access"] ?? "public";
      const suffix = req.headers["x-add-random-suffix"] === "1" ? `-${randomBytes(14).toString("hex")}` : "";
      const dot = suffix ? pathname.lastIndexOf(".") : -1;
      const finalPathname = suffix ? (dot > 0 ? `${pathname.slice(0, dot)}${suffix}${pathname.slice(dot)}` : `${pathname}${suffix}`) : pathname;
      if (objects.has(finalPathname) && req.headers["x-allow-overwrite"] !== "1") {
        return json(res, 400, { error: { code: "bad_request", message: `The blob at "${finalPathname}" already exists.` } });
      }
      const data = await readBody(req);
      return json(res, 200, describe(finalPathname, keep(finalPathname, data, req.headers["x-content-type"] ?? "application/octet-stream", access)));
    }

    const subject = url.searchParams.get("url");
    if (req.method === "GET" && subject) {
      const obj = objects.get(pathnameOf(subject));
      return obj ? json(res, 200, describe(pathnameOf(subject), obj)) : json(res, 404, { error: { code: "not_found" } });
    }

    if (req.method === "GET") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const offset = Number(url.searchParams.get("cursor") ?? 0);
      const all = [...objects].filter(([name]) => name.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1));
      const more = offset + pageSize < all.length;
      return json(res, 200, {
        blobs: all.slice(offset, offset + pageSize).map(([name, obj]) => describe(name, obj)),
        cursor: more ? String(offset + pageSize) : null,
        hasMore: more,
      });
    }

    if (req.method === "POST" && url.pathname === "/delete") {
      counters.deletes += 1;
      const { urls = [] } = JSON.parse((await readBody(req)).toString("utf8"));
      for (const value of urls) objects.delete(pathnameOf(value));
      return json(res, 200, {});
    }

    if (req.method === "POST" && url.pathname === "/signed-token") {
      const body = JSON.parse((await readBody(req)).toString("utf8"));
      const payload = {
        storeId: id,
        type: "VercelBlobSignedToken",
        pathname: body.pathname ?? "*",
        operations: body.operations ?? ["get"],
        validUntil: body.validUntil,
      };
      const clientSigningToken = randomBytes(32).toString("base64url");
      const delegationToken = `${b64url(Buffer.from(JSON.stringify(payload), "utf8"))}.${randomBytes(32).toString("base64url")}`;
      delegations.set(delegationToken, clientSigningToken);
      return json(res, 200, { delegationToken, clientSigningToken });
    }

    return json(res, 405, { error: { code: "bad_request", message: `Unsupported request ${req.method} ${url.pathname}` } });
  }

  /** What the tests use to look at and to disturb the store. */
  async function control(req, res, url) {
    const body = url.pathname === "/_test/state" ? {} : JSON.parse((await readBody(req)).toString("utf8") || "{}");
    if (url.pathname === "/_test/state") {
      return json(res, 200, {
        storeId: id,
        counters: { ...counters },
        objects: [...objects].map(([pathname, obj]) => ({
          pathname,
          access: obj.access,
          size: obj.data.length,
          contentType: obj.contentType,
          sha256: createHash("sha256").update(obj.data).digest("hex"),
        })),
      });
    }
    const obj = objects.get(body.pathname);
    if (url.pathname === "/_test/corrupt" && obj) {
      obj.data = Buffer.concat([obj.data, Buffer.from("corrupted")]);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/_test/remove") {
      objects.delete(body.pathname);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/_test/fail-copy") {
      refuseCopies += Number(body.times ?? 1);
      return json(res, 200, { ok: true, refuseCopies });
    }
    if (url.pathname === "/_test/hold-copy") {
      holdCopies += Number(body.times ?? 1);
      return json(res, 200, { ok: true, holdCopies });
    }
    if (url.pathname === "/_test/release") {
      for (const release of held) release();
      held.clear();
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: { message: `unknown test route ${url.pathname}` } });
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://standin");
    if (url.pathname.startsWith("/_test/")) return control(req, res, url);
    if (url.pathname.startsWith("/__blob/")) return content(req, res, url);
    return api(req, res, url);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      json(res, 500, { error: { code: "internal_server_error", message: String(error?.message ?? error) } });
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const origin = `http://127.0.0.1:${server.address().port}`;
      resolve({
        origin,
        token: secret,
        storeId: id,
        /**
         * Puts an object in the store directly — what the application uploaded
         * while the store was public. Returns the object's address.
         * @param {string} pathname
         * @param {Buffer|Uint8Array|string} data
         * @param {{ access?: "public" | "private", contentType?: string }} [options]
         * @returns {string}
         */
        upload(pathname, data, { access = "public", contentType = "application/octet-stream" } = {}) {
          keep(pathname, data, contentType, access);
          return address(pathname, access);
        },
        async test(route, body) {
          const response = await fetch(`${origin}/_test/${route}`, {
            method: body === undefined ? "GET" : "POST",
            headers: body === undefined ? {} : { "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
          return response.json();
        },
        async close() {
          server.closeAllConnections?.();
          await new Promise((done) => server.close(done));
          objects.clear();
          delegations.clear();
        },
      });
    });
  });
}

/* Run on its own as a test server (BLOB_STANDIN_MAIN=1): BLOB_STANDIN_PORT and BLOB_STANDIN_TOKEN fix the address and token. */
if (process.env.BLOB_STANDIN_MAIN === "1") {
  const token = process.env.BLOB_STANDIN_TOKEN;
  const storeId = token ? token.split("_")[3] : undefined;
  startBlobStandin({ token, storeId, pageSize: 1000, port: Number(process.env.BLOB_STANDIN_PORT ?? 0) }).then((s) => {
    console.log(`blob stand-in listening on ${s.origin}`);
  });
}
