/**
 * Railcar fits the screen: the controls a Player needs (Board, Practice free, Step off, Jump, Brake) are on screen with no
 * page scroll in the shell and under the game cover. Opens Storybook stories (a built Storybook or the dev server).
 *   PW=/path/to/playwright-core BASE=http://localhost:6006 node scripts/railcar-fit.mjs [--shots=dir]
 */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW ?? "playwright-core");
const BASE = process.env.BASE ?? "http://localhost:6006";
const shots = process.argv.find((a) => a.startsWith("--shots="))?.slice(8);
if (shots) mkdirSync(shots, { recursive: true });

const VIEWPORTS = [
  { name: "390x844", width: 390, height: 844 },
  { name: "400x701", width: 400, height: 701 },
  { name: "390x701", width: 390, height: 701 },
  { name: "1512x725", width: 1512, height: 725 },
  { name: "1440x900", width: 1440, height: 900 },
];
/** Story id -> the buttons that must be visible without scrolling. */
const STORIES = {
  "games-railcar--boarding-not-aboard": ["Board", "Practice free"],
  "games-railcar--boarding-waiting": ["Step off"],
  "games-railcar--boarding-countdown": ["Step off"],
  "games-railcar--riding-brake-ready": ["Jump", "Brake"],
  "games-railcar--riding-brake-sign-first": ["Jump", "Brake"],
  "games-railcar--practice-riding": ["Jump", "Brake"],
};

// Use raw coordinates. Locator clicks would scroll a clipped control into view.
async function check(page, vp, id, buttons, cover, riding) {
  const label = `${vp.name} ${id} ${cover ? "cover" : "shell"}`;
  const problems = [];
  const { top, bottom, scroll, client } = await page.evaluate(() => {
    const arena = document.querySelector(".fx-arena");
    const nav = document.querySelector(".bottom-nav");
    const full = document.documentElement.classList.contains("game-full");
    return {
      top: full ? 0 : document.querySelector(".topbar").getBoundingClientRect().bottom,
      bottom: !full && nav?.clientHeight ? nav.getBoundingClientRect().top : innerHeight,
      scroll: full ? arena.scrollHeight : document.querySelector(".rc").getBoundingClientRect().bottom,
      client: full ? arena.clientHeight : innerHeight,
    };
  });
  if (scroll > client + 1) problems.push(`does not fit (${scroll} > ${client})`);
  if (!cover && vp.width < 1024 && bottom === vp.height) problems.push("missing navigation");
  const row = await page.locator(".rc-acts").boundingBox();
  if (!row || row.y < top || row.y + row.height > bottom) problems.push(`actions outside ${top}–${bottom}`);
  if (riding) {
    const tells = await page.locator(".rc-tell").evaluateAll((chips, bounds) => chips.map((chip) => {
      const r = chip.getBoundingClientRect();
      return r.top >= bounds.top && r.bottom <= bounds.bottom && r.left >= 0 && r.right <= innerWidth &&
        chip.scrollWidth <= chip.clientWidth && chip.scrollHeight <= chip.clientHeight &&
        parseFloat(getComputedStyle(chip).fontSize) >= 12 && chip.querySelector("img")?.naturalWidth &&
        chip.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) ? chip.textContent : "";
    }), { top, bottom });
    if (tells.join("|") !== "Glow|Hot seams|White-hot") problems.push("missing or clipped Tells");
  }
  if (shots) await page.screenshot({ path: join(shots, `${id.replace("games-railcar--", "")}-${vp.name}${cover ? "-cover" : ""}.png`) });
  for (const name of buttons) {
    const control = page.locator(".rc-acts").getByRole(name === "Practice free" ? "link" : "button", { name: new RegExp(`^${name}\\b`) });
    const box = await control.boundingBox({ timeout: 3000 });
    if (!box || box.x < 0 || box.x + box.width > vp.width || box.y < top || box.y + box.height > bottom || !await control.isEnabled()) {
      problems.push(`${name} unavailable`);
      continue;
    }
    await control.evaluate((el) => {
      delete el.dataset.tapped;
      el.addEventListener("click", (event) => {
        event.preventDefault();
        el.dataset.tapped = "yes";
      }, { once: true });
    });
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    if (!await control.getAttribute("data-tapped")) problems.push(`${name} missed`);
  }
  console.log(problems.length ? "FAIL" : "ok  ", label, problems.join("; "));
  if (problems.length) process.exitCode = 1;
}

const browser = await chromium.launch({ executablePath: process.env.BROWSER });
const page = await browser.newPage({ hasTouch: true });
for (const [id, buttons] of Object.entries(STORIES)) {
  await page.goto(`${BASE}/iframe.html?id=${id}&viewMode=story`, { waitUntil: "domcontentloaded", timeout: 180_000 });
  await page.waitForSelector(".rc", { timeout: 120_000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.querySelectorAll(".rc-tell img")].map((img) => img.decode()));
    await Promise.all(document.querySelector(".rc-top").getAnimations({ subtree: true })
      .filter((animation) => animation.effect.getTiming().iterations !== Infinity)
      .map((animation) => animation.finished));
  });
  const riding = id.includes("riding");
  for (const cover of riding ? [true, false] : [false]) {
    if (!cover && riding) await page.keyboard.press("Escape");
    await page.waitForSelector(cover ? "html.game-full" : "html:not(.game-full)");
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await check(page, vp, id, buttons, cover, riding);
    }
  }
}
await browser.close();
