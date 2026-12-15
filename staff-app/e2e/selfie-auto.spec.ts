import { test, expect, type Page } from "@playwright/test";
import { mockFaceApi, gotoStaff, ensureNoActiveTask } from "./helpers";

/**
 * Automatic live face verification on the task-start screen.
 *
 * The camera opens by itself, frames are polled through the (mocked) YuNet
 * detector, and a face that sits still inside the oval guide is captured
 * and verified without any capture button. The face service is mocked at
 * the network level (see helpers.mockFaceApi); everything else — camera
 * lifecycle, the detection loop, the cooldowns and the task-start flow —
 * is the real app code.
 */
/**
 * Records every camera stream the app opens, so tests can prove the
 * tracks are really stopped and detached — independently of how the app
 * reports it.
 */
async function recordCameraStreams(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __cam: { stream: MediaStream; endedEvents: number }[] };
    w.__cam = [];
    const md = navigator.mediaDevices;
    if (!md?.getUserMedia) return; // not a secure context (initial about:blank)
    const original = md.getUserMedia.bind(md);
    md.getUserMedia = (async (constraints: MediaStreamConstraints) => {
      const stream = await original(constraints);
      const rec = { stream, endedEvents: 0 };
      stream.getTracks().forEach((t) => {
        t.addEventListener("ended", () => {
          rec.endedEvents += 1;
        });
      });
      w.__cam.push(rec);
      return stream;
    }) as typeof md.getUserMedia;
  });
}

/** Exactly one live stream — the most recently opened; all earlier ones released. */
function expectOneLiveStream(streams: { tracks: string[] }[]) {
  expect(streams.length).toBeGreaterThan(0);
  for (const s of streams.slice(0, -1)) {
    expect(s.tracks.length).toBeGreaterThan(0);
    expect(s.tracks.every((t) => t === "ended")).toBe(true);
  }
  const latest = streams.at(-1)?.tracks ?? [];
  expect(latest.length).toBeGreaterThan(0);
  expect(latest.every((t) => t === "live")).toBe(true);
}

/** Track state of every stream the app opened, plus what is still attached. */
async function cameraState(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as { __cam: { stream: MediaStream; endedEvents: number }[] };
    return {
      streams: (w.__cam ?? []).map((r) => ({
        tracks: r.stream.getTracks().map((t) => t.readyState),
        endedEvents: r.endedEvents,
      })),
      videosAttached: Array.from(document.querySelectorAll("video")).filter(
        (v) => v.srcObject !== null,
      ).length,
    };
  });
}

test.describe("Automatic live face verification", () => {
  const status = (page: Page) => page.getByRole("status");
  const openSelfie = async (page: Page) => {
    await page.getByLabel("Check In").click();
    await expect(page.getByRole("heading", { name: "Take a Selfie" })).toBeVisible();
  };
  /** True when every stream the app ever opened is fully ended and detached. */
  const allReleased = async (page: Page) => {
    const state = await cameraState(page);
    return (
      state.videosAttached === 0 &&
      state.streams.length > 0 &&
      state.streams.every((s) => s.tracks.length > 0 && s.tracks.every((t) => t === "ended"))
    );
  };
  /** True once the camera element has a real video frame. */
  const videoIsLive = (page: Page) =>
    page.evaluate(() => {
      const v = document.querySelector("video");
      return !!v && v.videoWidth > 0 && v.readyState >= 2;
    });

  // Surface page errors, crashes and failed requests in the report, so a
  // stalled test shows what the browser actually saw.
  test.beforeEach(async ({ page }) => {
    const t0 = Date.now();
    const at = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5) + "s";
    page.on("pageerror", (e) => console.log(`[${at()}] PAGEERROR:`, String(e).slice(0, 300)));
    page.on("crash", () => console.log(`[${at()}] PAGE CRASH`));
    page.on("response", (r) => {
      if (r.status() >= 400) console.log(`[${at()}] HTTP ${r.status()}:`, r.url().slice(0, 110));
    });
  });

  test.afterEach(async ({ page }) => {
    await ensureNoActiveTask(page);
  });

  test("camera starts on its own, there is no capture button, and a still face is verified automatically", async ({
    page,
  }) => {
    await mockFaceApi(page);
    await gotoStaff(page);
    await ensureNoActiveTask(page);
    await openSelfie(page);

    // Nothing to tap: the preview is live on its own.
    await expect
      .poll(() => videoIsLive(page), { timeout: 15_000 })
      .toBe(true);
    await expect(page.getByRole("button", { name: "Capture", exact: true })).toHaveCount(0);

    // Live status: searching → holding (the mocked face is already centred).
    await expect(status(page)).toHaveText("Hold still", { timeout: 15_000 });
    await expect(page.getByText(/^Welcome, /)).toBeVisible({ timeout: 15_000 });
    // After the match the location step completes on its own (permission
    // already granted in this browser) and Check In lands on the welcome
    // screen — or, when an earlier test left a running task, that task's
    // screen is restored. Either way the flow advanced past the selfie.
    await expect(
      page.getByTestId("task-list").or(page.getByRole("button", { name: /^End$/ })).first(),
    ).toBeVisible({ timeout: 20_000 });
  });

  test("a face outside the guide is reported live but never verified", async ({
    page,
  }) => {
    const face = await mockFaceApi(page, { face: "offCentre" });
    await gotoStaff(page);
    await ensureNoActiveTask(page);
    await openSelfie(page);

    await expect(status(page)).toHaveText("Face detected", { timeout: 15_000 });
    // Several detection passes later still no verification request.
    await page.waitForTimeout(3000);
    expect(face.requests.detect).toBeGreaterThan(3);
    expect(face.requests.verify).toBe(0);
    await expect(page.getByRole("button", { name: /^End$/ })).toHaveCount(0);

    // Moving into the guide → hold → exactly one verification.
    face.setFace("centre");
    await expect(status(page)).toHaveText("Hold still", { timeout: 15_000 });
    await expect(page.getByText(/^Welcome, /)).toBeVisible({ timeout: 15_000 });
    expect(face.requests.verify).toBe(1);
  });

  test("no face in frame keeps asking to position and sends no verification", async ({
    page,
  }) => {
    const face = await mockFaceApi(page, { face: "none" });
    await gotoStaff(page);
    await ensureNoActiveTask(page);
    await openSelfie(page);

    await expect
      .poll(() => videoIsLive(page), { timeout: 15_000 })
      .toBe(true);
    await expect(status(page)).toHaveText("Detecting face…");
    await page.waitForTimeout(2500);
    expect(face.requests.detect).toBeGreaterThan(2);
    expect(face.requests.verify).toBe(0);
    await expect(page.getByRole("button", { name: /^End$/ })).toHaveCount(0);
  });

  test("an unverified face is rejected and retried automatically, never concurrently", async ({
    page,
  }) => {
    const face = await mockFaceApi(page, { unmatchedEmbedding: true });
    await gotoStaff(page);
    await ensureNoActiveTask(page);
    await openSelfie(page);

    await expect(page.getByText(/not recognised/i).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole("button", { name: /^End$/ })).toHaveCount(0);

    // No tap: after the cooldown the still face is verified again.
    await expect
      .poll(() => face.requests.verify, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(2);
    expect(face.requests.maxVerifyInFlight).toBe(1);
    await expect(page.getByRole("button", { name: /^End$/ })).toHaveCount(0);
    await expect(page.getByRole("status")).toBeVisible(); // camera screen still up
  });

  test("leaving the screen stops the camera and the detection loop", async ({
    page,
  }) => {
    await recordCameraStreams(page);
    const face = await mockFaceApi(page, { face: "none" });
    await gotoStaff(page);
    await ensureNoActiveTask(page);
    await openSelfie(page);
    await expect
      .poll(() => face.requests.detect, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);
    // Build-agnostic: React Strict Mode double-mounts in development, so
    // the camera hook may open and immediately release a first stream there;
    // in a production build it opens exactly one. Either way exactly one
    // stream must be live — the latest — and every earlier one released.
    const opened = (await cameraState(page)).streams.length;
    expectOneLiveStream((await cameraState(page)).streams);

    await page.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("heading", { name: "Take a Selfie" })).toHaveCount(0);
    // Every track the app opened is ended and detached from the element,
    // and no further stream was opened.
    await expect.poll(() => allReleased(page)).toBe(true);
    expect((await cameraState(page)).streams).toHaveLength(opened);

    const afterClose = face.requests.detect;
    await page.waitForTimeout(2000);
    expect(face.requests.detect).toBe(afterClose);
    expect(face.requests.verify).toBe(0);
  });

  test("verification success releases the camera when the task flow advances", async ({
    page,
  }) => {
    await recordCameraStreams(page);
    const face = await mockFaceApi(page);
    await gotoStaff(page);
    await ensureNoActiveTask(page);
    await openSelfie(page);

    await expect(page.getByText(/^Welcome, /)).toBeVisible({ timeout: 15_000 });
    // The parent replaces the selfie screen once verification succeeds
    // (the location dialog of Check In follows).
    await expect(page.getByRole("heading", { name: "Take a Selfie" })).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect.poll(() => allReleased(page)).toBe(true);
    expect(face.requests.verify).toBe(1);
    // No detection after success.
    const afterSuccess = face.requests.detect;
    await page.waitForTimeout(1500);
    expect(face.requests.detect).toBe(afterSuccess);
  });

  test("re-entering verification opens a fresh stream with a single detection loop", async ({
    page,
  }) => {
    await recordCameraStreams(page);
    const face = await mockFaceApi(page, { face: "none" });
    await gotoStaff(page);
    await ensureNoActiveTask(page);

    await openSelfie(page);
    await expect
      .poll(() => face.requests.detect, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);
    expectOneLiveStream((await cameraState(page)).streams);
    const firstVisit = (await cameraState(page)).streams.length;
    expect(firstVisit).toBeLessThanOrEqual(2); // one stream (two only under Strict Mode)
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("heading", { name: "Take a Selfie" })).toHaveCount(0);
    await expect.poll(() => allReleased(page)).toBe(true);

    const beforeReentry = (await cameraState(page)).streams.length;
    await openSelfie(page);
    await expect
      .poll(() => cameraState(page).then((s) => s.streams.length))
      .toBeGreaterThan(beforeReentry);
    // A fresh, live stream — every earlier one stays released and is
    // never reused; exactly one stream is live.
    expectOneLiveStream((await cameraState(page)).streams);
    // One loop waits ~60 ms between passes and the (mocked) reply is
    // instant: over 2.4 s that is ~25-30 passes. Two loops would roughly
    // double it (50+).
    const from = face.requests.detect;
    await page.waitForTimeout(2400);
    const passes = face.requests.detect - from;
    console.log("detection passes in 2.4 s after re-entering:", passes);
    expect(passes).toBeGreaterThanOrEqual(3);
    expect(passes).toBeLessThanOrEqual(42);
    expect(face.requests.verify).toBe(0);
  });
});
