/* Quick universal text-containment check — standalone script (no test runner).
 * Checks: home circle label chord, page horizontal overflow, generic
 * span/p leaks across 6 languages × 4 mobile widths + tablet + desktop.
 * Run: node scripts/quick-containment-check.mjs
 */
import { chromium } from "@playwright/test";

const LANGS = ["en", "ml", "hi", "ta", "ar", "te"];
const VIEWPORTS = [[360, 800], [375, 812], [390, 844], [414, 896], [768, 1024], [1440, 900]];
const BASE = "https://localhost:3300";

const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
let fails = 0, checks = 0;

for (const [w, h] of VIEWPORTS) {
  for (const lang of LANGS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, ignoreHTTPSErrors: true, permissions: ["camera", "microphone"] });
    const p = await ctx.newPage();
    const tag = `${lang}@${w}`;
    try {
      await p.goto(`${BASE}/staff`, { timeout: 60000 });
      await p.evaluate((l) => localStorage.setItem("blk-lang", l), lang);
      await p.reload();
      await p.waitForLoadState("networkidle");
      await p.waitForTimeout(lang === "en" ? 800 : 2500);

      const leaks = await p.evaluate(() => {
        const out = [];
        const vw = window.innerWidth;
        const doc = document.documentElement;
        if (doc.scrollWidth > vw + 1) out.push(`page-overflow sw=${doc.scrollWidth} vw=${vw}`);
        // Circle label chord check
        document.querySelectorAll(".action-circle").forEach((btn) => {
          const br = btn.getBoundingClientRect();
          if (!br.width) return;
          const inset = br.width * 0.12;
          btn.querySelectorAll("span").forEach((el) => {
            const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
            if (!own) return;
            const r = el.getBoundingClientRect();
            if (r.left < br.left + inset - 1 || r.right > br.right - inset + 1)
              out.push(`circle-leak "${(el.innerText || "").trim().slice(0, 14)}" ${Math.round(r.left)}..${Math.round(r.right)} btn ${Math.round(br.left)}..${Math.round(br.right)}`);
          });
        });
        // Generic spill check (skip scrollables)
        document.querySelectorAll("main span, main p, main h1, main h2, main button").forEach((el) => {
          const cs = getComputedStyle(el);
          if (cs.display === "none") return;
          for (let pa = el.parentElement; pa; pa = pa.parentElement) {
            const s = getComputedStyle(pa);
            if (/(auto|scroll)/.test(s.overflowY + s.overflowX)) return;
          }
          if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX === "visible")
            out.push(`h-spill "${(el.innerText || "").trim().slice(0, 20)}" sw=${el.scrollWidth} cw=${el.clientWidth}`);
        });
        return out;
      });
      checks++;
      if (leaks.length) {
        fails++;
        console.log(`FAIL ${tag}: ${leaks.join(" | ")}`);
      } else {
        console.log(`ok   ${tag}`);
      }
    } catch (e) {
      fails++;
      console.log(`ERR  ${tag}: ${String(e).slice(0, 90)}`);
    }
    await ctx.close();
  }
}
await browser.close();
console.log(`\n${checks} combinations checked, ${fails} failed`);
process.exit(fails ? 1 : 0);
