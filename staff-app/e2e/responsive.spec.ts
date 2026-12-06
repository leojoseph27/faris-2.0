import { test, expect } from "@playwright/test";
import { mockFaceApi, gotoStaff, expectNoHorizontalOverflow } from "./helpers";

/**
 * Responsive layouts + language/RTL at every viewport, including
 * small mobile and tablet (desktop runs via the desktop project).
 */
const VIEWPORTS = [
  { name: "small-mobile", width: 360, height: 800 },
  { name: "mobile", width: 390, height: 844 },
  { name: "tablet", width: 768, height: 1024 },
];

for (const vp of VIEWPORTS) {
  test.describe(`responsive ${vp.name} (${vp.width}x${vp.height})`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("idle home has no horizontal overflow", async ({ page }) => {
      await mockFaceApi(page);
      await gotoStaff(page);
      await expectNoHorizontalOverflow(page);
      await expect(page.getByLabel("Check In")).toBeVisible();
    });

    test("Arabic RTL home has no overflow and correct direction", async ({
      page,
    }) => {
      await mockFaceApi(page);
      await gotoStaff(page);
      await page.getByRole("button", { name: "Select language" }).click();
      await page
        .locator("div.h-\\[60dvh\\]")
        .locator("button")
        .filter({ hasText: "العربية" })
        .click();
      await page.getByRole("button", { name: "Apply" }).click();
      await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
      await expectNoHorizontalOverflow(page);
      // Restore English. The language button's own label is translated,
      // so the old English-label click no longer exists — switch back via
      // the same preference the language sheet writes, then reload.
      await page.evaluate((l) => localStorage.setItem("blk-lang", l), "en");
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
    });
  });
}
