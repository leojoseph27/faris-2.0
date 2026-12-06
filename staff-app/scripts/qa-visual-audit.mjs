/* Visual UI audit: captures every key screen in all 6 languages at
 * 390px + 360px, records DOM overflow for nowrap labels, and saves a
 * findings JSON. Run: node --env-file=.env.local scripts/qa-visual-audit.mjs */
import { chromium } from "@playwright/test";
import { Pool } from "pg";
import fs from "node:fs";

const BASE = "https://localhost:3300";
const SHOTS = "qa-visual";
fs.mkdirSync(SHOTS, { recursive: true });
const LANGS = ["en", "ml", "hi", "ta", "ar", "te"];
const WIDTHS = [390, 360];

const L = {
  en: { video: "Video", start: "Start recording", stop: "Stop recording", end: "End", cancel: "Cancel" },
  ml: { video: "വീഡിയോ", start: "റെക്കോർഡിംഗ് ആരംഭിക്കുക", stop: "റെക്കോർഡിംഗ് നിർത്തുക", end: "അവസാനിപ്പിക്കുക", cancel: "റദ്ദാക്കുക" },
  hi: { video: "वीडियो", start: "रिकॉर्डिंग शुरू करें", stop: "रिकॉर्डिंग रोकें", end: "समाप्त करें", cancel: "रद्द करें" },
  ta: { video: "வீடியோ", start: "பதிவைத் தொடங்கு", stop: "பதிவை நிறுத்து", end: "முடிக்கவும்", cancel: "ரத்து செய்" },
  ar: { video: "فيديو", start: "بدء التسجيل", stop: "إيقاف التسجيل", end: "إنهاء", cancel: "إلغاء" },
  te: { video: "వీడియో", start: "రికార్డింగ్ ప్రారంభించు", stop: "రికార్డింగ్ ఆపు", end: "ముగించు", cancel: "రద్దు చేయి" },
};
const findings = [];

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const u = await pool.query("SELECT id FROM users WHERE name='QA Tester' LIMIT 1");
const userId = u.rows[0].id;
await pool.query(
  `UPDATE tasks SET status='active', end_time=NULL
   WHERE labor_id=$1 AND id=(SELECT max(id) FROM tasks WHERE labor_id=$1)`,
  [userId],
);

const browser = await chromium.launch({
  headless: true,
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
});

/* DOM check: any nowrap/label element whose rendered text is wider than
 * its box (clipped) or outside its parent (overflowing). */
async function labelLeaks(page) {
  return page.evaluate(() => {
    const out = [];
    document
      .querySelectorAll("main span, main p, main h1, main h2, main button, div span")
      .forEach((el) => {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") return;
        const ownText = [...el.childNodes].some(
          (n) => n.nodeType === 3 && n.textContent.trim(),
        );
        if (!ownText) return;
        const r = el.getBoundingClientRect();
        if (!r.width) return;
        const parent = el.parentElement;
        const pr = parent.getBoundingClientRect();
        const tag = el.tagName.toLowerCase();
        const text = (el.innerText || "").trim().slice(0, 24);
        if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== "visible")
          out.push(`clip ${tag} "${text}" sw=${el.scrollWidth} cw=${el.clientWidth}`);
        else if (cs.overflowX === "visible" && el.scrollWidth > r.width + 1)
          out.push(`unfit ${tag} "${text}" text=${el.scrollWidth} box=${Math.round(r.width)}`);
        if (r.left < pr.left - 1 || r.right > pr.right + 1)
          out.push(`outside ${tag} "${text}" el=${Math.round(r.left)}..${Math.round(r.right)} parent=${Math.round(pr.left)}..${Math.round(pr.right)}`);
      });
    return out;
  });
}

async function audit(ctx, lang, w, lbl) {
  const page = await ctx.newPage();
  const tag = `${lang}-${w}`;
  try {
    await page.goto(`${BASE}/staff`);
    await page.evaluate((l) => localStorage.setItem("blk-lang", l), lang);
    await page.evaluate((id) => localStorage.setItem("blk-users-user", JSON.stringify({ id, name: "QA Tester" })), userId);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(lang === "en" ? 800 : 2200);

    // home
    await page.screenshot({ path: `${SHOTS}/${tag}-home.png` });
    findings.push(...(await labelLeaks(page)).map((s) => `${tag} home ${s}`));

    // language sheet
    await page.locator('button[aria-label="Select Language"], button[aria-label*="anguage"], button[aria-label*="ഭാഷ"], button[aria-label*="भाषा"], button[aria-label*="மொழி"], button[aria-label*="اللغة"], button[aria-label*="భాష"]').first().click();
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${SHOTS}/${tag}-lang.png` });
    await page.keyboard.press("Escape");
    await page.mouse.click(8, 8);
    await page.waitForTimeout(600);

    // active task
    await page.screenshot({ path: `${SHOTS}/${tag}-task.png` });
    findings.push(...(await labelLeaks(page)).map((s) => `${tag} task ${s}`));

    // camera (photo) — screenshot top area with heading + segments + timer
    // Language-independent: click the camera-icon tile in the strip
    await page.locator("main button:has(svg.lucide-camera)").first().click();
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${SHOTS}/${tag}-camera.png` });
    findings.push(...(await labelLeaks(page)).map((s) => `${tag} camera ${s}`));

    // video mode + recording
    const videoSeg = page.locator(`button[aria-label="${lbl.video}"]`);
    if (await videoSeg.count()) {
      await videoSeg.click();
      await page.waitForTimeout(500);
      await page.locator(`button[aria-label="${lbl.start}"]`).click().catch(() => undefined);
      await page.waitForTimeout(2500);
      await page.screenshot({ path: `${SHOTS}/${tag}-video-rec.png` });
      findings.push(...(await labelLeaks(page)).map((s) => `${tag} video ${s}`));
      await page.locator(`button[aria-label="${lbl.stop}"]`).click().catch(() => undefined);
      await page.waitForTimeout(4000);
    }

    // close capture overlay, audio player via gallery
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    await page.locator('button[aria-label="Close capture"]').click().catch(() => undefined);
    await page.waitForTimeout(900);

    // audio record screen
    const rec = page.locator('button[aria-label="Record"], button[aria-label="Start recording"], button[aria-label="Resume recording"], button[aria-label="Pause recording"]').first();
    if (await rec.count()) {
      await page.screenshot({ path: `${SHOTS}/${tag}-audio.png` });
      findings.push(...(await labelLeaks(page)).map((s) => `${tag} audio ${s}`));
    }

    // end dialog
    const end = page.getByText(lbl.end).first();
    if (await end.isVisible().catch(() => false)) {
      await end.click();
      await page.waitForTimeout(900);
      await page.screenshot({ path: `${SHOTS}/${tag}-end.png` });
      findings.push(...(await labelLeaks(page)).map((s) => `${tag} end ${s}`));
      const cancel = page.getByText(lbl.cancel).first();
      if (await cancel.isVisible().catch(() => false)) await cancel.click();
      await page.waitForTimeout(600);
    }
  } catch (e) {
    findings.push(`${tag} SCRIPT-ERR ${String(e).slice(0, 90)}`);
  }
  await page.close();
}

for (const w of WIDTHS) {
  for (const lang of LANGS) {
    const ctx = await browser.newContext({
      viewport: { width: w, height: 844 },
      ignoreHTTPSErrors: true,
      permissions: ["camera", "microphone", "geolocation"],
    });
    await audit(ctx, lang, w, L[lang]);
    await ctx.close();
    console.log("done", lang, w);
  }
}

// completed + registration + admin (en + ml only, 390px)
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  for (const lang of ["en", "ml"]) {
    await page.goto(`${BASE}/staff`);
    await page.evaluate((l) => localStorage.setItem("blk-lang", l), lang);
    await page.evaluate(() => localStorage.removeItem("blk-users-user"));
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(2000);
    await page.screenshot({ path: `${SHOTS}/${lang}-390-register.png` });
    findings.push(...(await labelLeaks(page)).map((s) => `${lang}-390 register ${s}`));
  }
  const p2 = await ctx.newPage();
  await p2.goto("http://172.20.10.4:3220/admin/login");
  await p2.waitForLoadState("networkidle");
  await p2.screenshot({ path: `${SHOTS}/en-390-admin-login.png` });
  await p2.fill("input[type=email]", "blk@gmail.com");
  await p2.fill("input[type=password]", "BlkAdmin#2026");
  await p2.locator("button[type=submit]").first().click();
  await p2.waitForTimeout(6000);
  await p2.screenshot({ path: `${SHOTS}/en-390-admin-dash.png` });
  await ctx.close();
}

await browser.close();
await pool.end();
fs.writeFileSync(`${SHOTS}/findings.json`, JSON.stringify(findings, null, 1));
console.log(`done — ${findings.length} findings`);
findings.slice(0, 40).forEach((f) => console.log(" -", f));
