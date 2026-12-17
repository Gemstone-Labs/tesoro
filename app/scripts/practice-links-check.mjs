/**
 * Practice free on each Game page is on screen above the bottom navigation when the page first opens, a tap on it opens
 * that Game's Practice, and Back returns to the Game page with the link still clear. Small phones (the Seeker's Brave is
 * 400 × 701 CSS px with its bars) and 390 px. Demo wallet only: nothing is signed and no Gemas move.
 *   PW=/path/to/playwright-core BASE=http://localhost:3317 [ONLY=400x701,375x548] node scripts/practice-links-check.mjs [--shots=dir]
 * The app runs with NEXT_PUBLIC_DEV_WALLET=1 and NEXT_PUBLIC_SHOW_RAILCAR=1.
 */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW ?? "playwright-core");
const BASE = process.env.BASE ?? "http://localhost:3317";
const shots = process.argv.find((a) => a.startsWith("--shots="))?.slice(8);
if (shots) mkdirSync(shots, { recursive: true });

const VIEWPORTS = [
  { width: 400, height: 701 },
  { width: 390, height: 701 },
  { width: 390, height: 844 },
  { width: 360, height: 640 },
  { width: 375, height: 667 },
  { width: 412, height: 732 },
  { width: 375, height: 548 },
  // Too short for the panel under the name: the page scrolls, so only check the hero does not cover what follows it.
  { width: 320, height: 480, scrolls: true },
];
/** Game page slug -> the name its first Practice guide carries. */
const GAMES = {
  "block-puzzle": "Block Burst",
  holdem: "Buckshot Hold'em",
  "trading-duel": "Trading Duel",
  vanguard: "Vanguard",
  railcar: "Railcar",
};
/** Space kept between the link and the navigation, so a thumb on the link's lower edge does not land on the bar. */
const CLEAR = 4;

/** The Game a Practice URL opens: no `game` means Block Burst. */
const practiceGame = (search) => new URLSearchParams(search).get("game") ?? "block-puzzle";

/** The Practice link's box, the band it must sit in, and whether a tap at its centre reaches it. */
async function measure(page) {
  return page.evaluate(() => {
    const link = [...document.querySelectorAll("main a[href^='/play/practice']")].find((a) => a.textContent.includes("Practice free"));
    const nav = document.querySelector(".bottom-nav");
    if (!link) return null;
    const r = link.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      href: link.getAttribute("href"),
      top: r.top, bottom: r.bottom, cx: r.x + r.width / 2, cy: r.y + r.height / 2,
      topbarBottom: document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0,
      navTop: nav?.clientHeight ? nav.getBoundingClientRect().top : null,
      reaches: link.contains(hit), scrollY: window.scrollY,
      // Game pages: how far the hero's panel runs over the section after it (Railcar has neither).
      covers: (document.querySelector(".gp-hero-body")?.getBoundingClientRect().bottom ?? 0) - (document.querySelector(".gp-grid")?.getBoundingClientRect().top ?? Infinity),
    };
  });
}

function problemsOf(m, game, vp) {
  if (!m) return ["no Practice free link"];
  const out = [];
  if (m.covers > 0) out.push(`the panel covers ${m.covers.toFixed(0)}px of Recent Matches`);
  if (vp.scrolls) return out;
  if (m.navTop === null) out.push("no bottom navigation");
  else if (m.bottom > m.navTop - CLEAR) out.push(`link bottom ${m.bottom.toFixed(0)} not clear of navigation at ${m.navTop.toFixed(0)}`);
  if (m.top < m.topbarBottom) out.push(`link top ${m.top.toFixed(0)} under the top bar`);
  if (!m.reaches) out.push("a tap at its centre lands on something else");
  if (m.scrollY !== 0) out.push(`page scrolled to ${m.scrollY}`);
  if (practiceGame(m.href.split("?")[1] ?? "") !== game) out.push(`links to ${m.href}`);
  return out;
}

async function waitForLink(page) {
  await page.locator("main a[href^='/play/practice']", { hasText: "Practice free" }).waitFor({ timeout: 90000 });
  await page.locator(".acct-btn").waitFor({ timeout: 90000 });
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? join(homedir(), ".cache/ms-playwright/chromium-1228/chrome-linux64/chrome"),
  args: ["--no-sandbox"],
});
let failed = 0;
try {
  for (const vp of VIEWPORTS.filter((v) => !process.env.ONLY || process.env.ONLY.split(",").includes(`${v.width}x${v.height}`))) {
    for (const [game, name] of Object.entries(GAMES)) {
      const label = `${vp.width}x${vp.height} ${game}`;
      // A fresh context per Game: first open, no stored "guide seen", nothing scrolled. Reduced motion stills the panel's
      // entrance, so the link is measured where it settles.
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: true, hasTouch: true, deviceScaleFactor: 3, reducedMotion: "reduce" });
      const page = await ctx.newPage();
      const problems = [];
      try {
        await page.goto(`${BASE}/play/${game}?dev=demo`, { waitUntil: "domcontentloaded", timeout: 120000 });
        await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
        await waitForLink(page);
        const first = await measure(page);
        problems.push(...problemsOf(first, game, vp).map((p) => `first open: ${p}`));
        if (shots) await page.screenshot({ path: join(shots, `${game}-${vp.width}x${vp.height}.png`) });
        if (first && !vp.scrolls) {
          // Raw coordinates: a locator tap would scroll a covered link into view and hide the bug.
          await page.touchscreen.tap(first.cx, first.cy);
          await page.waitForURL((u) => u.pathname === "/play/practice" && practiceGame(u.search) === game, { timeout: 60000 })
            .catch(() => problems.push(`tap did not open ${game} Practice (at ${page.url()})`));
          if (new URL(page.url()).pathname === "/play/practice") {
            await page.locator(`.fx-arena[data-game="${game}"]`).waitFor({ timeout: 60000 })
              .catch(() => problems.push("Practice opened without this Game's arena"));
            await page.getByRole("dialog", { name: `How to play ${name}` }).waitFor({ timeout: 30000 })
              .catch(() => problems.push(`first Practice did not open the ${name} guide`));
            if (shots) await page.screenshot({ path: join(shots, `${game}-${vp.width}x${vp.height}-practice.png`) });
            await page.goBack({ waitUntil: "domcontentloaded" });
            await page.waitForURL((u) => u.pathname === `/play/${game}`, { timeout: 60000 })
              .catch(() => problems.push(`Back went to ${page.url()}`));
            await waitForLink(page);
            problems.push(...problemsOf(await measure(page), game, vp).map((p) => `after Back: ${p}`));
          }
        }
      } catch (e) {
        problems.push(String(e.message ?? e).split("\n")[0]);
      }
      console.log(`${problems.length ? "FAIL" : "PASS"} ${label}${problems.length ? `: ${problems.join("; ")}` : ""}`);
      if (problems.length) failed++;
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
