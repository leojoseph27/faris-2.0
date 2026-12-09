import { expect, test } from "@playwright/test";
import {
  DELEGATION_LIFETIME_MS,
  MEDIA_WINDOW_BYTES,
  SIGNED_IMAGE_TTL_MS,
  SignedUrlMinter,
  BlobInfoCache,
  WINDOW_TTL_MS,
  blobPathnameOf,
  diskFileNameOf,
  fetchBlobWindow,
  imageTtlMs,
  isImageMime,
  mediaRefString,
  mediaSourcePath,
  mimeForName,
  parseByteRange,
  parseMediaRef,
  signedUrlTtlOverrideMs,
  windowEnd,
  windowTtlMs,
} from "../lib/mediaUrls";
import {
  MediaStorageError,
  mediaStorageHealth,
  mediaStorageStatus,
  requireMediaStorage,
} from "../lib/mediaStorage";

/**
 * C3 — where media may be stored — and the pure logic behind C2 and the
 * signed-URL handling, with no server and no network: a fake clock and fake
 * signers stand in for the Blob service. The real Blob store is not
 * reachable from here; that part is listed as not verified.
 */

test.describe("storage mode (C3): disk is local development only", () => {
  test("local development without a Blob token stores on disk", () => {
    expect(mediaStorageStatus({})).toEqual({ mode: "disk", runtime: "local", configured: true });
    expect(mediaStorageStatus({ VERCEL_ENV: "development" })).toEqual({
      mode: "disk",
      runtime: "vercel:development",
      configured: true,
    });
  });

  test("Vercel production and preview without a Blob token are not configured", () => {
    for (const runtime of ["production", "preview"] as const) {
      expect(mediaStorageStatus({ VERCEL_ENV: runtime })).toEqual({
        mode: "disk",
        runtime: `vercel:${runtime}`,
        configured: false,
      });
      // An empty token is no token.
      expect(mediaStorageStatus({ VERCEL_ENV: runtime, BLOB_READ_WRITE_TOKEN: "" }).configured).toBe(false);
    }
  });

  test("a Blob token selects Blob storage in every runtime", () => {
    for (const runtime of [undefined, "development", "preview", "production"] as const) {
      const status = mediaStorageStatus({ VERCEL_ENV: runtime, BLOB_READ_WRITE_TOKEN: "vercel.blob.x.y.z" });
      expect(status).toEqual({ mode: "blob", runtime: runtime ? `vercel:${runtime}` : "local", configured: true });
    }
  });

  test("uploads are refused clearly when storage is not configured", () => {
    let caught: unknown;
    try {
      requireMediaStorage({ VERCEL_ENV: "production" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(MediaStorageError);
    expect((caught as MediaStorageError).status).toBe(503);
    expect((caught as MediaStorageError).code).toBe("media_storage_not_configured");
    expect((caught as MediaStorageError).message).toContain("BLOB_READ_WRITE_TOKEN");
    expect(requireMediaStorage({})).toBe("disk");
    expect(requireMediaStorage({ BLOB_READ_WRITE_TOKEN: "t" })).toBe("blob");
  });

  test("the health report names the mode and never the token", () => {
    const token = "vercel.blob.secret-secret-secret";
    const report = JSON.stringify(mediaStorageHealth({ BLOB_READ_WRITE_TOKEN: token, VERCEL_ENV: "production" }));
    expect(report).toContain('"mode":"blob"');
    expect(report).toContain('"configured":true');
    expect(report).not.toContain(token);
    expect(report).not.toContain("secret");
  });

  test("signature validity: one hour for images and ten minutes per window, overridable for tests", () => {
    expect(signedUrlTtlOverrideMs({})).toBeNull();
    expect(imageTtlMs({})).toBe(SIGNED_IMAGE_TTL_MS);
    expect(windowTtlMs({})).toBe(WINDOW_TTL_MS);
    expect(imageTtlMs({ BLOB_SIGNED_URL_TTL_SECONDS: "120" })).toBe(120_000);
    expect(windowTtlMs({ BLOB_SIGNED_URL_TTL_SECONDS: "120" })).toBe(120_000);
    expect(signedUrlTtlOverrideMs({ BLOB_SIGNED_URL_TTL_SECONDS: "abc" })).toBeNull();
    expect(signedUrlTtlOverrideMs({ BLOB_SIGNED_URL_TTL_SECONDS: "" })).toBeNull();
    expect(signedUrlTtlOverrideMs({ BLOB_SIGNED_URL_TTL_SECONDS: "5" })).toBe(30_000);
    expect(signedUrlTtlOverrideMs({ BLOB_SIGNED_URL_TTL_SECONDS: "99999" })).toBe(3_600_000);
  });
});

test.describe("media references and stored values (C2)", () => {
  test("only the four reference forms are accepted", () => {
    expect(parseMediaRef("a12")).toEqual({ kind: "attachment", id: 12 });
    expect(parseMediaRef("o12")).toEqual({ kind: "attachment_optimized", id: 12 });
    expect(parseMediaRef("l3")).toEqual({ kind: "audio_log", id: 3 });
    expect(parseMediaRef("p7")).toEqual({ kind: "staff_photo", id: 7 });
    for (const bad of [
      "https://example.com/x.jpg",
      "/uploads/x.jpg",
      "a0",
      "a-1",
      "a1.2",
      "a 1",
      " a1",
      "a1 ",
      "a01",
      "a1/../../etc/passwd",
      "x1",
      "",
      null,
      undefined,
      12,
      { ref: "a1" },
    ]) {
      expect(parseMediaRef(bad), String(bad)).toBeNull();
    }
  });

  test("the route path is built from a reference and carries nothing else", () => {
    expect(mediaSourcePath("attachment", 12)).toBe("/api/media-source?ref=a12");
    expect(mediaSourcePath("staff_photo", 7, { inline: true })).toBe("/api/media-source?ref=p7&inline=1");
    expect(mediaSourcePath("audio_log", 3, { download: true })).toBe("/api/media-source?ref=l3&download=1");
    expect(mediaRefString("attachment_optimized", 9)).toBe("o9");
  });

  test("a stored value is either a Blob pathname or a file name — nothing in between", () => {
    expect(blobPathnameOf("https://store.public.blob.vercel-storage.com/media/face1-abc.jpg")).toBe("media/face1-abc.jpg");
    expect(blobPathnameOf("https://store.private.blob.vercel-storage.com/a%20b/c.mp4")).toBe("a b/c.mp4");
    expect(blobPathnameOf("https://example.com/media/x.jpg")).toBeNull();
    expect(blobPathnameOf("https://blob.vercel-storage.com.evil.test/x")).toBeNull();
    expect(blobPathnameOf("/uploads/x.jpg")).toBeNull();
    expect(blobPathnameOf("not a url")).toBeNull();

    expect(diskFileNameOf("/uploads/task3-photo-1.jpg")).toBe("task3-photo-1.jpg");
    expect(diskFileNameOf("/api/media/task3-audio-1.webm")).toBe("task3-audio-1.webm");
    for (const bad of ["/uploads/../.env.local", "/uploads/../../etc/passwd", "/uploads/", "/uploads/a/b.jpg", "/uploads/..", "/uploads/.", "/uploads/a\\b.jpg", "/uploads/a b.jpg", "/etc/passwd", "uploads/x.jpg", "/other/x.jpg", "https://x/uploads/a.jpg"]) {
      expect(diskFileNameOf(bad), bad).toBeNull();
    }
  });

  test("content types follow the file and what it is", () => {
    expect(mimeForName("a.webm", "audio")).toBe("audio/webm");
    expect(mimeForName("a.webm")).toBe("video/webm");
    expect(mimeForName("a.mp4", "audio")).toBe("audio/mp4");
    expect(mimeForName("a.mp4")).toBe("video/mp4");
    expect(mimeForName("a.JPG", "image")).toBe("image/jpeg");
    expect(mimeForName("a.heic", "image")).toBe("image/heic");
    expect(mimeForName("a.unknown", "image")).toBe("image/octet-stream");
    expect(isImageMime("image/webp")).toBe(true);
    expect(isImageMime("video/webm")).toBe(false);
  });
});

test.describe("byte ranges and bounded windows", () => {
  test("range headers are parsed against the file size", () => {
    expect(parseByteRange(null, 1000)).toEqual({ start: 0, end: 999 });
    expect(parseByteRange("bytes=0-99", 1000)).toEqual({ start: 0, end: 99 });
    expect(parseByteRange("bytes=100-", 1000)).toEqual({ start: 100, end: 999 });
    expect(parseByteRange("bytes=-10", 1000)).toEqual({ start: 990, end: 999 });
    expect(parseByteRange("bytes=0-99999", 1000)).toEqual({ start: 0, end: 999 });
    expect(parseByteRange("bytes=999-", 1000)).toEqual({ start: 999, end: 999 });
    expect(parseByteRange("bytes=1000-", 1000)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=500-499", 1000)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=-", 1000)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=-0", 1000)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=0-1,5-9", 1000)).toBe("unsatisfiable");
    expect(parseByteRange("items=0-1", 1000)).toBe("unsatisfiable");
    expect(parseByteRange(null, 0)).toBe("unsatisfiable");
  });

  test("a window is at most 4 MB and never past the end", () => {
    expect(MEDIA_WINDOW_BYTES).toBe(4 * 1024 * 1024);
    const tenMb = 10 * 1024 * 1024;
    expect(windowEnd(0, tenMb)).toBe(MEDIA_WINDOW_BYTES - 1);
    expect(windowEnd(MEDIA_WINDOW_BYTES, tenMb)).toBe(2 * MEDIA_WINDOW_BYTES - 1);
    expect(windowEnd(tenMb - 10, tenMb)).toBe(tenMb - 1);
    expect(windowEnd(0, 100)).toBe(99);
    expect(windowEnd(tenMb - 1, tenMb) - (tenMb - 1) + 1).toBeLessThanOrEqual(MEDIA_WINDOW_BYTES);
  });
});

test.describe("signing with a re-mint cache (fake clock, fake signer)", () => {
  function harness(delegationLifetimeMs = 5 * 60_000) {
    let now = 1_000_000;
    const issued: Array<{ pathname: string; validUntil: number }> = [];
    const signed: Array<{ pathname: string; validUntil: number; delegation: number }> = [];
    const minter = new SignedUrlMinter(
      async (pathname, validUntil) => {
        issued.push({ pathname, validUntil });
        return { delegationToken: `d${issued.length}`, clientSigningToken: `k${issued.length}`, validUntil };
      },
      async (delegation, pathname, validUntil) => {
        signed.push({ pathname, validUntil, delegation: Number(delegation.delegationToken.slice(1)) });
        return `https://blob/${pathname}?sig=${delegation.delegationToken}&until=${validUntil}`;
      },
      () => now,
      delegationLifetimeMs,
    );
    return {
      minter,
      issued,
      signed,
      advance: (ms: number) => {
        now += ms;
      },
      now: () => now,
    };
  }

  test("a delegation outlives the URLs and is reused until it can no longer cover a request", async () => {
    const h = harness();
    const first = await h.minter.urlFor("media/a.webm", 60_000);
    // The delegation lives five minutes (server-side secret); the URL one minute.
    expect(h.issued).toEqual([{ pathname: "media/a.webm", validUntil: 1_300_000 }]);
    expect(first.validUntil).toBe(1_060_000);

    h.advance(30_000);
    const second = await h.minter.urlFor("media/a.webm", 60_000);
    // 1_090_000 is covered by the delegation valid until 1_300_000: no new issuance.
    expect(h.issued).toHaveLength(1);
    expect(second.validUntil).toBe(1_090_000);
    expect(h.signed[1].delegation).toBe(1);

    // A request for more time than the delegation has left forces a new one.
    h.advance(10_000);
    const longer = await h.minter.urlFor("media/a.webm", 300_000);
    expect(h.issued).toHaveLength(2);
    expect(h.issued[1].validUntil).toBe(1_340_000);
    expect(longer.validUntil).toBe(1_340_000);
    expect(h.signed[2].delegation).toBe(2);
    expect(h.minter.issuedCount).toBe(2);

    // Another pathname has its own delegation.
    const other = await h.minter.urlFor("media/b.webm", 10_000);
    expect(h.issued).toHaveLength(3);
    expect(other.validUntil).toBe(1_050_000);
  });

  test("thirty minutes of playback with two-minute signatures: every URL valid when handed out, ten delegations", async () => {
    const h = harness();
    const twoMinutes = 120_000;
    const urls: string[] = [];
    // A window request every 10 seconds for 30 minutes; each asks for a URL
    // valid for two minutes from the moment it is answered.
    for (let t = 0; t < 30 * 60; t += 10) {
      const { url, validUntil } = await h.minter.urlFor("media/long.mp4", twoMinutes);
      expect(validUntil, `t=${t}s`).toBe(h.now() + twoMinutes);
      urls.push(url);
      h.advance(10_000);
    }
    // 180 requests, ten delegations (a new one each time the five-minute
    // delegation could no longer cover the next two minutes).
    expect(h.signed).toHaveLength(180);
    expect(h.issued).toHaveLength(10);
    expect(h.issued.every((d) => d.pathname === "media/long.mp4")).toBe(true);
    expect(new Set(h.signed.map((s) => s.delegation)).size).toBe(10);
  });

  test("with the production lifetime one delegation serves an hour of playback", async () => {
    const h = harness(DELEGATION_LIFETIME_MS);
    for (let t = 0; t < 3 * 60 * 60; t += 10) {
      const { validUntil } = await h.minter.urlFor("media/long.mp4", WINDOW_TTL_MS);
      expect(validUntil, `t=${t}s`).toBe(h.now() + WINDOW_TTL_MS);
      h.advance(10_000);
    }
    // 1080 window requests over three hours. A one-hour delegation covers
    // fifty minutes of ten-minute requests, so four are needed.
    expect(h.signed).toHaveLength(1080);
    expect(h.issued).toHaveLength(4);
  });

  test("an image asks for one hour and gets exactly that", async () => {
    const h = harness();
    const { validUntil } = await h.minter.urlFor("media/face.jpg", SIGNED_IMAGE_TTL_MS);
    expect(validUntil).toBe(h.now() + SIGNED_IMAGE_TTL_MS);
    // A request longer than the delegation lifetime gets a delegation that covers it.
    expect(h.issued[0].validUntil).toBe(h.now() + SIGNED_IMAGE_TTL_MS);
    h.minter.forget("media/face.jpg");
    await h.minter.urlFor("media/face.jpg", 1000);
    expect(h.issued).toHaveLength(2);
  });
});

test.describe("object metadata cache (fake clock)", () => {
  test("size and content type are fetched once per pathname and refreshed after the TTL", async () => {
    let now = 0;
    const fetched: string[] = [];
    const cache = new BlobInfoCache(
      async (pathname) => {
        fetched.push(pathname);
        return { size: 100 + fetched.length, contentType: "video/mp4" };
      },
      () => now,
      1000,
    );
    expect(await cache.get("a")).toEqual({ size: 101, contentType: "video/mp4" });
    expect(await cache.get("a")).toEqual({ size: 101, contentType: "video/mp4" });
    expect(await cache.get("b")).toEqual({ size: 102, contentType: "video/mp4" });
    expect(fetched).toEqual(["a", "b"]);
    now = 999;
    expect((await cache.get("a")).size).toBe(101);
    now = 1000;
    expect((await cache.get("a")).size).toBe(103);
    cache.invalidate("a");
    expect((await cache.get("a")).size).toBe(104);
    expect(fetched).toEqual(["a", "b", "a", "a"]);
  });
});

test.describe("one bounded read from storage (fake fetch)", () => {
  test("a matching 206 is returned as is; anything else is refused and its body cancelled", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      const ok = new Response("x", { status: 206 });
      ok.headers.set("content-range", "bytes 100-199/1000");
      return ok;
    }) as typeof fetch;
    const served = await fetchBlobWindow("https://blob/x?sig=1", 100, 199, 1000, fetchImpl);
    expect(served.status).toBe(206);
    expect(calls[0].url).toBe("https://blob/x?sig=1");
    expect((calls[0].init.headers as Record<string, string>).Range).toBe("bytes=100-199");
    expect(calls[0].init.cache).toBe("no-store");

    for (const [status, range] of [
      [200, null],
      [206, "bytes 100-999/1000"],
      [206, "bytes 0-99/1000"],
      [206, null],
      [403, null],
    ] as const) {
      let cancelled = false;
      const bad = (async () => {
        const r = new Response("y", { status });
        if (range) r.headers.set("content-range", range);
        Object.defineProperty(r, "body", { value: { cancel: async () => (cancelled = true) } });
        return r;
      }) as typeof fetch;
      await expect(fetchBlobWindow("https://blob/x?sig=2", 100, 199, 1000, bad)).rejects.toThrow();
      expect(cancelled, `${status} ${range}`).toBe(true);
    }
  });
});
