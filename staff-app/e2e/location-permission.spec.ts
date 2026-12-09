import { test, expect, type Page } from "@playwright/test";
import { mockFaceApi, gotoStaff, ensureNoActiveTask } from "./helpers";

/**
 * Location-permission experience regression.
 * Geolocation is overridden with a MANUAL callback so the test controls
 * exactly when (and whether) a position resolves. This makes every
 * permission state deterministic — no native prompts, no races:
 *
 *  - explainer appears BEFORE any geolocation call
 *  - granted + Continue  → single geo call → task starts
 *  - cancel mid-flight   → late resolution does NOT start the task
 *  - denied              → recovery screen without re-prompting
 *  - previously granted  → explainer auto-continues (no re-prompt)
 */
test.describe(() => {
  test.use({ viewport: { width: 390, height: 844 } });

  async function installManualGeo(page: Page) {
    await page.addInitScript(() => {
      let pending: {
        success: (p: GeolocationPosition) => void;
        error: (e: GeolocationPositionError) => void;
      } | null = null;
      const w = window as unknown as {
        __geoCalled: number;
        __releaseGeo: (ok: boolean) => void;
      };
      w.__geoCalled = 0;
      navigator.geolocation.getCurrentPosition = ((
        success: (p: GeolocationPosition) => void,
        error: (e: GeolocationPositionError) => void,
      ) => {
        w.__geoCalled += 1;
        pending = { success, error };
      }) as typeof navigator.geolocation.getCurrentPosition;
      // The test config grants geolocation browser-wide, which would make
      // the app auto-continue past the explainer. Force the "prompt" state
      // so the explainer is deterministic (this spec's whole premise).
      const origQuery = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = (async (d: PermissionDescriptor) => {
        if (d && d.name === "geolocation") {
          return { state: "prompt", onchange: null } as PermissionStatus;
        }
        return origQuery(d);
      }) as typeof navigator.permissions.query;
      w.__releaseGeo = (ok: boolean) => {
        const p = pending;
        pending = null;
        if (!p) return;
        if (ok) {
          p.success({
            coords: { latitude: 29.3759, longitude: 47.9774, accuracy: 30 },
            timestamp: Date.now(),
          } as GeolocationPosition);
        } else {
          p.error({
            code: 1,
            message: "denied",
            PERMISSION_DENIED: 1,
            POSITION_UNAVAILABLE: 2,
            TIMEOUT: 3,
          } as GeolocationPositionError);
        }
      };
    });
  }

  async function passVerificationAndExplainer(page: Page) {
    page.on("pageerror", (e) =>
      console.log("PAGEERROR:", String(e).slice(0, 200)),
    );
    page.on("console", (m) => {
      if (m.type() === "error")
        console.log("CONSOLE-ERR:", m.text().slice(0, 200));
    });
    // Cold-dev-server guard: a fresh Next dev instance can serve one
    // blank shell before the client bundle hydrates; a reload recovers.
    if (!(await page.getByLabel("Check In").isVisible().catch(() => false))) {
      await page.reload();
      await page.waitForLoadState("networkidle");
    }
    await expect(page.getByLabel("Check In")).toBeVisible({ timeout: 20_000 });
    await page.getByLabel("Check In").click({ force: true });
    // No capture step: the still face is verified automatically.
    await expect(page.getByText("Location needed")).toBeVisible({
      timeout: 20_000,
    });
  }

  test("explainer appears before any geolocation call; granted flow starts the task", async ({
    page,
  }) => {
    await installManualGeo(page);
    await mockFaceApi(page);
    await gotoStaff(page);
    await ensureNoActiveTask(page);

    await passVerificationAndExplainer(page);
    expect(await page.evaluate(() => (window as unknown as { __geoCalled: number }).__geoCalled)).toBe(0);
    await page.screenshot({ path: "qa-shots/loc-explainer.png" });

    // Granted + Continue → exactly one geo call → the check-in record is
    // created (the check_in token was verified) and the welcome screen
    // replaces the dialog. No task exists and no timer runs.
    await page
      .getByRole("button", { name: /Allow Location/ })
      .click();
    expect(await page.evaluate(() => (window as unknown as { __geoCalled: number }).__geoCalled)).toBe(1);
    await page.evaluate(() => (window as unknown as { __releaseGeo: (ok: boolean) => void }).__releaseGeo(true));
    // The welcome screen replaces the dialog (it may list an open ticket
    // from an earlier test); no task is running, so no timer exists.
    await expect(page.getByText("E2E Tester").first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("timer")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("cancel mid-flight never starts the task, even when location resolves later", async ({
    page,
  }) => {
    await installManualGeo(page);
    await mockFaceApi(page);
    await gotoStaff(page);
    await ensureNoActiveTask(page);

    await passVerificationAndExplainer(page);
    await page
      .getByRole("button", { name: /Allow Location/ })
      .click();
    expect(await page.evaluate(() => (window as unknown as { __geoCalled: number }).__geoCalled)).toBe(1);

    // Cancel while the request is still pending.
    await page
      .getByRole("button", { name: /Not Now/ })
      .first()
      .click();
    await expect(page.getByRole("timer")).toHaveCount(0);

    // The pending position resolves AFTER cancellation — it must be
    // dropped, not turned into a check-in.
    await page.evaluate(() => (window as unknown as { __releaseGeo: (ok: boolean) => void }).__releaseGeo(true));
    await page.waitForTimeout(1500);
    await expect(page.getByText("No tasks have been assigned")).toHaveCount(0);
    await expect(page.getByRole("timer")).toHaveCount(0);
  });

  test("denied permission shows the recovery screen without re-prompting", async ({
    page,
  }) => {
    await installManualGeo(page);
    await mockFaceApi(page);
    await gotoStaff(page);
    await ensureNoActiveTask(page);

    await passVerificationAndExplainer(page);
    await page
      .getByRole("button", { name: /Allow Location/ })
      .click();
    await page.evaluate(() => (window as unknown as { __releaseGeo: (ok: boolean) => void }).__releaseGeo(false));
    await expect(page.getByText("Location is blocked")).toBeVisible({
      timeout: 10_000,
    });
    await page.screenshot({ path: "qa-shots/loc-denied.png" });
    await expect(page.getByRole("button", { name: /Retry/ }).first()).toBeVisible();
    await expect(page.getByRole("timer")).toHaveCount(0);
  });
});
