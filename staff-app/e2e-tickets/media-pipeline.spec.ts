import { chromium, expect, test, type APIRequestContext, type Browser } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { ACCOUNTS, ADMIN_URL, BROWSER_TZ, STAFF, STAFF_DIR, STAFF_URL } from "./env";
import { exec, kuwaitToday, row, userIdByName } from "./db";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { adminContext, anonymousContext, createTicket, endTask, staffClient, startTicket, type StaffClient } from "./helpers";
import { extensionFor, safeNameStem, storedFileName, type UploadKind } from "../lib/mediaTypes";

/** The name a document is shown and downloaded under (sanitised like its stored name). */
const shownName = (name: string) => `${safeNameStem(name)}${name.slice(name.lastIndexOf("."))}`;

/**
 * The whole media pipeline with real media files:
 *
 *   staff device → upload → storage → database row → report API →
 *   authorisation → delivery → Admin / Super Admin viewer → refresh.
 *
 * The photo, video and audio are produced by Chromium itself (canvas JPEG,
 * MediaRecorder WebM, and MP4 audio where the browser can record it — the
 * format iOS Safari produces), the documents are a real PDF and a text file.
 *
 * Storage follows the server: when /api/uploads/direct says direct upload is
 * enabled (Blob mode), files go straight to the Blob store with a client
 * token and are registered through /api/uploads/complete; otherwise they go
 * through the upload routes to disk. Run in Blob mode with
 * playwright.media-blob.config.ts (a local Blob stand-in — never the real
 * service).
 */

test.describe.configure({ mode: "serial" });

type Kind = UploadKind;
interface Fixture {
  label: string;
  kind: Kind;
  mime: string;
  name: string;
  bytes: Buffer;
  duration?: number;
}
interface Uploaded extends Fixture {
  id: number;
  url: string;
}

const PDF = Buffer.from(
  [
    "%PDF-1.4",
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj",
    "4 0 obj<</Length 44>>stream",
    "BT /F1 18 Tf 20 70 Td (FARIS E2E) Tj ET",
    "endstream endobj",
    "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj",
    "trailer<</Root 1 0 R>>",
    "%%EOF",
    "",
  ].join("\n"),
);

/** Real media, recorded by Chromium the way a staff device records it. */
async function recordMedia(big: boolean): Promise<Record<string, { type: string; b64: string } | null>> {
  const browser = await chromium.launch({
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
    ],
  });
  try {
    const context = await browser.newContext({ permissions: ["microphone", "camera"] });
    const page = await context.newPage();
    // A secure origin (localhost) so getUserMedia is available, like the staff app.
    await page.goto(`${STAFF_URL}/api/health`);
    return await page.evaluate(async (wantBig: boolean) => {
      const toB64 = async (blob: Blob | null) => {
        if (!blob) return null;
        const buf = new Uint8Array(await blob.arrayBuffer());
        let s = "";
        for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return { type: blob.type, b64: btoa(s) };
      };
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 480;
      const g = canvas.getContext("2d")!;
      g.fillStyle = "#2a6";
      g.fillRect(0, 0, 640, 480);
      g.fillStyle = "#fff";
      g.font = "48px sans-serif";
      g.fillText("FARIS media E2E", 40, 240);
      const jpeg = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.9));

      async function record(stream: MediaStream, mimeType: string, ms: number, bits?: number, minBytes = 0) {
        const rec = new MediaRecorder(stream, { mimeType, ...(bits ? { videoBitsPerSecond: bits } : {}) });
        const parts: Blob[] = [];
        let size = 0;
        rec.ondataavailable = (e) => {
          if (e.data.size) {
            parts.push(e.data);
            size += e.data.size;
          }
        };
        const done = new Promise((r) => (rec.onstop = r));
        rec.start(250);
        const started = Date.now();
        while (Date.now() - started < ms || (size < minBytes && Date.now() - started < 15000)) {
          await new Promise((r) => setTimeout(r, 250));
        }
        rec.stop();
        await done;
        return new Blob(parts, { type: mimeType.split(";")[0] });
      }

      // Moving noise: a real, decodable video that does not compress away.
      let running = true;
      const img = g.createImageData(640, 480);
      const draw = () => {
        if (!running) return;
        for (let i = 0; i < img.data.length; i += 4) {
          const v = (Math.random() * 255) | 0;
          img.data[i] = v;
          img.data[i + 1] = (v * 7) & 255;
          img.data[i + 2] = 255 - v;
          img.data[i + 3] = 255;
        }
        g.putImageData(img, 0, 0);
        setTimeout(draw, 33);
      };
      draw();
      const vstream = canvas.captureStream(30);
      const video = await record(vstream, "video/webm;codecs=vp8", 2000, 2_000_000);
      // Over the 4.5 MB Vercel Function body limit: must go straight to storage.
      const bigVideo = wantBig ? await record(vstream, "video/webm;codecs=vp8", 3000, 40_000_000, 5_500_000) : null;
      running = false;

      // The (fake) microphone, exactly as the staff app records it.
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      const audio = await record(mic, "audio/webm;codecs=opus", 2000);
      const mp4 = MediaRecorder.isTypeSupported("audio/mp4") ? await record(mic, "audio/mp4", 2000) : null;
      mic.getTracks().forEach((t) => t.stop());

      return {
        jpeg: await toB64(jpeg),
        video: await toB64(video),
        bigVideo: await toB64(bigVideo),
        audio: await toB64(audio),
        audioMp4: await toB64(mp4),
      };
    }, big);
  } finally {
    await browser.close();
  }
}

/**
 * GET through the media route as a browser would: a photo in Blob mode
 * answers 302 to a short-lived signed address of the PRIVATE store, which
 * is then read (in tests: from the local stand-in via blob-redirect.mjs).
 */
async function fetchMedia(
  ctx: APIRequestContext,
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, string>; body: Buffer; redirected: boolean }> {
  const res = await ctx.get(url, { headers, maxRedirects: 0 });
  if (res.status() !== 302) {
    return { status: res.status(), headers: res.headers(), body: Buffer.from(await res.body()), redirected: false };
  }
  const location = res.headers()["location"] ?? "";
  const target = new URL(location);
  expect(target.hostname, "redirects only to the private store").toMatch(/[.]private[.]blob[.]vercel-storage[.]com$/);
  expect(target.searchParams.get("vercel-blob-signature"), "the address is signed").toBeTruthy();
  const signed = await fetch(location, { headers });
  const out: Record<string, string> = {};
  signed.headers.forEach((v, k) => (out[k] = v));
  return { status: signed.status, headers: out, body: Buffer.from(await signed.arrayBuffer()), redirected: true };
}

async function directUploadEnabled(staff: StaffClient): Promise<boolean> {
  const res = await staff.ctx.get("/api/uploads/direct");
  if (res.status() !== 200) return false;
  return Boolean((await res.json()).enabled);
}

/** Through the upload routes (disk mode, or small files in Blob mode). */
async function uploadViaRoute(staff: StaffClient, taskId: number, f: Fixture): Promise<Uploaded> {
  const q = new URLSearchParams({ taskId: String(taskId), clientUploadId: `e2e-${randomBytes(8).toString("hex")}` });
  if (f.duration) q.set("duration", String(f.duration));
  if (f.kind !== "audio") {
    q.set("kind", f.kind);
    q.set("name", f.name);
  }
  const route = f.kind === "audio" ? "/api/audio" : "/api/attachments";
  const res = await staff.ctx.post(`${route}?${q}`, { headers: { "content-type": f.mime }, data: f.bytes });
  const body = await res.json();
  expect(res.status(), `${f.label}: ${JSON.stringify(body)}`).toBe(200);
  const dto = f.kind === "audio" ? body.audio : body.attachment;
  return { ...f, id: Number(dto.id), url: String(dto.url) };
}

/** Straight to Blob storage with a client token, then registered. */
async function uploadDirect(staff: StaffClient, taskId: number, f: Fixture): Promise<Uploaded> {
  const ext = extensionFor(f.kind, f.mime);
  expect(ext, `${f.label}: extension for ${f.mime}`).toBeTruthy();
  const pathname = storedFileName(taskId, f.kind, ext!, randomBytes(6).toString("hex"), f.kind === "document" ? f.name : undefined);
  const tokenRes = await staff.ctx.post("/api/uploads/direct", {
    data: {
      type: "blob.generate-client-token",
      payload: { pathname, clientPayload: JSON.stringify({ taskId, kind: f.kind }), multipart: false },
    },
  });
  const tokenBody = await tokenRes.json();
  expect(tokenRes.status(), `${f.label} token: ${JSON.stringify(tokenBody)}`).toBe(200);
  const { put } = await import("@vercel/blob");
  const blob = await put(pathname, f.bytes, {
    access: "private",
    token: String(tokenBody.clientToken),
    contentType: f.mime,
    addRandomSuffix: false,
  });
  const res = await staff.ctx.post("/api/uploads/complete", {
    data: { taskId, kind: f.kind, url: blob.url, duration: f.duration, clientUploadId: `e2e-${randomBytes(8).toString("hex")}` },
  });
  const body = await res.json();
  expect(res.status(), `${f.label} complete: ${JSON.stringify(body)}`).toBe(200);
  const dto = f.kind === "audio" ? body.audio : body.attachment;
  return { ...f, id: Number(dto.id), url: String(dto.url) };
}

test.describe("media pipeline: real files from capture to the Admin and Super Admin viewer", () => {
  let staff: StaffClient;
  let adminA: APIRequestContext;
  let adminB: APIRequestContext;
  let superadmin: APIRequestContext;
  let taskId = 0;
  let staffId = 0;
  let direct = false;
  const uploaded: Uploaded[] = [];
  const fixtures: Fixture[] = [];

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    if (process.env.TICKETS_BLOB_STANDIN_URL) await import("./blob-redirect.mjs");
    adminA = await adminContext("adminA");
    adminB = await adminContext("adminB");
    superadmin = await adminContext("superadmin");
    staffId = await userIdByName(STAFF.a2);
    staff = await staffClient(STAFF.a2);
    direct = await directUploadEnabled(staff);

    const media = await recordMedia(direct);
    const buf = (k: string) => Buffer.from(media[k]!.b64, "base64");
    fixtures.push(
      { label: "photo (JPEG)", kind: "photo", mime: "image/jpeg", name: "site.jpg", bytes: buf("jpeg") },
      { label: "video (WebM)", kind: "video", mime: "video/webm", name: "walkthrough.webm", bytes: buf("video"), duration: 2 },
      { label: "audio (WebM/Opus)", kind: "audio", mime: "audio/webm", name: "note.webm", bytes: buf("audio"), duration: 2 },
      { label: "document (PDF)", kind: "document", mime: "application/pdf", name: "Inspection report.pdf", bytes: PDF },
      { label: "document (text)", kind: "document", mime: "text/plain", name: "Site notes.txt", bytes: Buffer.from("Pump room checked.\n") },
    );
    if (media.audioMp4) {
      fixtures.push({ label: "audio (MP4/AAC, iOS format)", kind: "audio", mime: "audio/mp4", name: "ios.m4a", bytes: buf("audioMp4"), duration: 2 });
    }
    if (media.bigVideo) {
      fixtures.push({ label: "large video (> 4.5 MB)", kind: "video", mime: "video/webm", name: "large.webm", bytes: buf("bigVideo"), duration: 3 });
    }

    const day = await kuwaitToday();
    const now = Date.now();
    const hhmm = (ms: number) =>
      new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuwait", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
    const created = await createTicket(adminA, {
      staffId,
      date: day,
      startTime: hhmm(now - 5 * 60_000),
      endTime: hhmm(now + 60 * 60_000),
      description: "media pipeline e2e",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const started = await startTicket(staff, Number(created.body.ticket!.id));
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    taskId = Number(started.body.task!.id);
  });

  test.afterAll(async () => {
    await adminA?.dispose();
    await adminB?.dispose();
    await superadmin?.dispose();
  });

  test("staff uploads a photo, video, audio and documents to the running task", async () => {
    test.setTimeout(180_000);
    console.log(`storage path under test: ${direct ? "Blob (direct upload + register)" : "disk (upload routes)"}`);
    for (const f of fixtures) {
      expect(f.bytes.length, `${f.label} recorded`).toBeGreaterThan(0);
      const u = direct ? await uploadDirect(staff, taskId, f) : await uploadViaRoute(staff, taskId, f);
      expect(u.url, `${f.label} is served by reference only`).toMatch(/^\/api\/media-source\?ref=[al]\d+$/);
      uploaded.push(u);
      console.log(`uploaded ${f.label}: ${f.bytes.length} bytes`);
    }
    if (direct) {
      const big = fixtures.find((f) => f.bytes.length > 4.5 * 1024 * 1024);
      expect(big, "a > 4.5 MB file was recorded for the direct path").toBeTruthy();
    }
    // A page disguised as a recording (legacy multipart path) is refused, and nothing is recorded.
    const audioRows = await row<{ n: string }>(`SELECT count(*)::text AS n FROM audio_logs WHERE task_id = $1`, [taskId]);
    const evil = await staff.ctx.post(`/api/audio?taskId=${taskId}`, {
      multipart: { file: { name: "x.html", mimeType: "text/html", buffer: Buffer.from("<script>alert(1)</script>") } },
    });
    expect(evil.status(), "HTML sent as audio").toBe(400);
    const audioAfter = await row<{ n: string }>(`SELECT count(*)::text AS n FROM audio_logs WHERE task_id = $1`, [taskId]);
    expect(audioAfter!.n).toBe(audioRows!.n);

    const end = await endTask(staff, taskId);
    expect(end.status, JSON.stringify(end.body)).toBe(200);
  });

  test("a stored file of an unexpected type is never rendered: opaque download only", async () => {
    test.skip(direct, "disk fixture");
    const name = `e2e-guard-${randomBytes(4).toString("hex")}.html`;
    const dir = path.join(STAFF_DIR, "public", "uploads");
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, name), "<script>alert(1)</script>");
    const r = await row<{ id: string }>(
      `INSERT INTO attachments (task_id, file_path, file_type) VALUES ($1, $2, 'document') RETURNING id::text AS id`,
      [taskId, `/uploads/${name}`],
    );
    try {
      const res = await adminA.get(`/api/media-source?ref=a${r!.id}`);
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toBe("application/octet-stream");
      expect((res.headers()["content-disposition"] ?? "").startsWith("attachment")).toBe(true);
      expect(res.headers()["x-content-type-options"]).toBe("nosniff");
    } finally {
      // Only the fixture row and file this test created.
      await exec(`DELETE FROM attachments WHERE id = $1`, [Number(r!.id)]);
      await fsp.unlink(path.join(dir, name)).catch(() => undefined);
    }
  });

  test("an upload to an ended task is refused, and nothing is recorded", async () => {
    const before = await row<{ n: string }>(`SELECT count(*)::text AS n FROM attachments WHERE task_id = $1`, [taskId]);
    const res = await staff.ctx.post(`/api/attachments?taskId=${taskId}&kind=photo&name=late.jpg`, {
      headers: { "content-type": "image/jpeg" },
      data: fixtures[0].bytes,
    });
    expect(res.status()).toBe(409);
    const after = await row<{ n: string }>(`SELECT count(*)::text AS n FROM attachments WHERE task_id = $1`, [taskId]);
    expect(after!.n).toBe(before!.n);
  });

  type ReportJson = {
    media: Array<{ id: string; kind: string; url: string; downloadUrl: string; fileName: string }>;
    audio: Array<{ id: string; url: string }>;
  };

  async function reportOf(ctx: APIRequestContext): Promise<ReportJson | undefined> {
    const res = await ctx.get(`/api/admin/tasks`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    const list = (Array.isArray(body) ? body : body.reports) as Array<Record<string, unknown>>;
    return list.find((t) => t.id === `task-${taskId}`) as ReportJson | undefined;
  }

  for (const role of ["adminA", "superadmin"] as const) {
    test(`${role === "adminA" ? "Department Admin" : "Super Admin"}: every file is listed, served intact, and survives a refresh`, async () => {
      test.setTimeout(120_000);
      const ctx = role === "adminA" ? adminA : superadmin;
      for (const pass of ["first load", "after refresh"]) {
        // A fresh session each pass is what a reload of the portal does.
        const session = pass === "first load" ? ctx : await adminContext(role);
        const report = await reportOf(session);
        expect(report, `task listed (${pass})`).toBeTruthy();
        const attachments = uploaded.filter((u) => u.kind !== "audio");
        const recordings = uploaded.filter((u) => u.kind === "audio");
        expect(report!.media.length, `attachments (${pass})`).toBe(attachments.length);
        expect(report!.audio.length, `recordings (${pass})`).toBe(recordings.length);

        for (const u of uploaded) {
          const listed =
            u.kind === "audio" ? report!.audio.find((a) => a.url === u.url) : report!.media.find((m) => m.url === u.url);
          expect(listed, `${u.label} listed (${pass})`).toBeTruthy();
          if (u.kind !== "audio") {
            const m = listed as unknown as { kind: string; fileName: string };
            expect(m.kind, `${u.label} kind`).toBe(u.kind);
            if (u.kind === "document") expect(m.fileName).toBe(shownName(u.name));
          }
          const res = await fetchMedia(session, u.url);
          expect(res.status, `${u.label} served (${pass})`).toBe(200);
          const body = res.body;
          expect(body.length, `${u.label} complete, not truncated (${pass})`).toBe(u.bytes.length);
          expect(body.equals(u.bytes), `${u.label} byte-identical (${pass})`).toBe(true);
          const type = res.headers["content-type"] ?? "";
          expect(type.split(";")[0], `${u.label} content type`).toBe(u.mime);
        }
        if (session !== ctx) await session.dispose();
      }
    });
  }

  test("players can seek: audio and video answer byte ranges", async () => {
    for (const u of uploaded.filter((x) => x.kind === "audio" || x.kind === "video")) {
      const res = await adminA.get(u.url, { headers: { Range: "bytes=10-99" } });
      expect(res.status(), u.label).toBe(206);
      expect(res.headers()["content-range"], u.label).toBe(`bytes 10-99/${u.bytes.length}`);
      expect(Buffer.from(await res.body()).equals(u.bytes.subarray(10, 100)), u.label).toBe(true);
    }
  });

  test("documents keep their name; PDF/text open inline; downloads are attachments", async () => {
    for (const u of uploaded.filter((x) => x.kind === "document")) {
      const inline = await adminA.get(u.url);
      const cd = inline.headers()["content-disposition"] ?? "";
      expect(cd, u.label).toContain(`filename*=UTF-8''${encodeURIComponent(shownName(u.name))}`);
      expect(cd.startsWith("inline"), u.label).toBe(true);
      expect(inline.headers()["x-content-type-options"]).toBe("nosniff");
      const dl = await adminA.get(`${u.url}&download=1`);
      expect((dl.headers()["content-disposition"] ?? "").startsWith("attachment"), u.label).toBe(true);
    }
  });

  test("unauthorised callers are refused: other department, other staff, no session", async () => {
    const anonymous = await anonymousContext();
    const stranger = await staffClient(STAFF.b1);
    expect(await reportOf(adminB), "other department does not see the task").toBeUndefined();
    for (const u of uploaded) {
      expect((await adminB.get(u.url, { maxRedirects: 0 })).status(), `${u.label}: other department`).toBe(404);
      expect((await stranger.ctx.get(u.url, { maxRedirects: 0 })).status(), `${u.label}: other staff`).toBe(404);
      expect((await anonymous.get(u.url, { maxRedirects: 0 })).status(), `${u.label}: no session`).toBe(401);
    }
    await anonymous.dispose();
    await stranger.ctx.dispose();
  });

  test("the owner still sees the files after the task (staff refresh)", async () => {
    const res = await staff.ctx.get(`/api/tasks/${taskId}`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.attachments.length).toBe(uploaded.filter((u) => u.kind !== "audio").length);
    expect(body.audioLogs.length).toBe(uploaded.filter((u) => u.kind === "audio").length);
    for (const a of [...body.attachments, ...body.audioLogs]) {
      expect((await fetchMedia(staff.ctx, a.url)).status).toBe(200);
    }
  });

  for (const role of ["adminA", "superadmin"] as const) {
    test(`${role === "adminA" ? "Admin" : "Super Admin"} portal renders the photo, plays video and audio, lists documents`, async () => {
      test.skip(process.env.TICKETS_NO_ADMIN === "1", "Admin server not started");
      test.setTimeout(300_000);
      const browser: Browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
      try {
        const context = await browser.newContext({
          baseURL: ADMIN_URL,
          timezoneId: BROWSER_TZ,
          locale: "en-US",
          viewport: { width: 1440, height: 900 },
        });
        const standin = process.env.TICKETS_BLOB_STANDIN_URL;
        if (standin) {
          // Signed private-store addresses are served by the local stand-in, never the real service.
          // Playwright does not intercept the target of a redirect, so the media
          // route is intercepted itself: its 302 to a signed private-store
          // address is answered from the stand-in.
          await context.route((url) => url.pathname.endsWith("/api/media-source"), async (route) => {
            const resp = await route.fetch({ maxRedirects: 0 });
            const location = resp.headers()["location"];
            if (resp.status() !== 302 || !location) return route.fulfill({ response: resp });
            const u = new URL(location);
            if (!u.hostname.endsWith(".private.blob.vercel-storage.com")) throw new Error("redirect outside the private store");
            const res = await fetch(`${standin}/__blob/${u.host}${u.pathname}${u.search}`);
            const headers: Record<string, string> = {};
            res.headers.forEach((v, k) => (headers[k] = v));
            await route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
          });
        }
        const page = await context.newPage();
        page.setDefaultNavigationTimeout(240_000);
        const account = ACCOUNTS[role];
        await page.goto("/admin/login");
        await page.fill("#admin-email", account.email);
        await page.fill("#admin-password", account.password);
        await page.locator('button[type="submit"]').click();
        await page.waitForURL((url) => !url.pathname.endsWith("/login"), { timeout: 240_000 });
        const base = role === "superadmin" ? "/admin/super/reports" : "/admin/reports";

        for (const pass of ["first load", "after reload"]) {
          if (pass === "first load") await page.goto(`${base}?staff=${staffId}&task=task-${taskId}`);
          else await page.reload();
          const card = page.locator(".surface", { has: page.getByRole("heading", { name: "Attachments" }) });
          await expect(card, `attachments card (${pass})`).toBeVisible({ timeout: 240_000 });

          // Photos & videos: the photo decodes, the video loads its metadata.
          const img = card.locator("img").first();
          await expect
            .poll(() => img.evaluate((el: HTMLImageElement) => (el.complete ? el.naturalWidth : 0)), { timeout: 30_000 })
            .toBeGreaterThan(0);
          const video = card.locator("video").first();
          await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState), { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
          await expect(card.getByText("This file could not be loaded.")).toHaveCount(0);

          // Full-size photo modal.
          await card.getByRole("button", { name: /Preview Photo/ }).first().click();
          const modalImg = page.getByRole("dialog").locator("img");
          await expect.poll(() => modalImg.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 30_000 }).toBe(640);
          await page.getByRole("button", { name: "Close preview" }).click();

          // Documents.
          await card.getByRole("button", { name: /Documents/ }).click();
          for (const d of uploaded.filter((u) => u.kind === "document")) {
            await expect(card.getByText(shownName(d.name))).toBeVisible();
          }

          // Audio: every recording actually plays.
          await card.getByRole("button", { name: /Audio Recordings/ }).click();
          const audios = card.locator("audio");
          await expect(audios).toHaveCount(uploaded.filter((u) => u.kind === "audio").length);
          for (let i = 0; i < (await audios.count()); i++) {
            const played = await audios.nth(i).evaluate(async (el: HTMLAudioElement) => {
              el.muted = true;
              try {
                await el.play();
                await new Promise((r) => setTimeout(r, 800));
                const t = el.currentTime;
                el.pause();
                return { ok: t > 0, error: null as string | null };
              } catch (e) {
                return { ok: false, error: String(e) };
              }
            });
            expect(played, `recording ${i + 1} plays (${pass})`).toEqual({ ok: true, error: null });
          }
          await expect(card.getByText("This recording could not be played.")).toHaveCount(0);
        }
        await context.close();
      } finally {
        await browser.close();
      }
    });
  }
});
