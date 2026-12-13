/**
 * The rehearsal bots' Railcar ride on the real Railcar screen: five pages of the Storybook story Games/Railcar/Five Wallet
 * Rehearsal share one car, and the same `ride()` that paid-play.mjs runs boards them and makes three Jump. Needs Storybook.
 *   PW=/path/to/playwright-core CHROMIUM=/usr/bin/chromium BASE=http://127.0.0.1:6006 [OUT=dir] node --test scripts/railcar-rehearsal-check.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { RAILCAR, ride } from "./paid-controls.mjs";

const BASE = process.env.BASE ?? "http://127.0.0.1:6006";
const STORY = `${BASE}/iframe.html?id=games-railcar--five-wallet-rehearsal&viewMode=story`;
// paid-play.mjs opens Playwright's default page; the Seeker's Brave showed 400 x 701 CSS pixels.
const VIEWPORTS = [{ width: 1280, height: 720 }, { width: 400, height: 701 }];

for (const viewport of VIEWPORTS) {
  test(`five rehearsal wallets board, wait for Step off and Jump last to first at ${viewport.width}x${viewport.height}`, async () => {
    const { chromium } = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
    try {
      const context = await browser.newContext({ viewport });
      const pages = [];
      for (let i = 0; i < 5; i++) {
        const page = await context.newPage();
        await page.goto(STORY, { waitUntil: "domcontentloaded", timeout: 180_000 });
        await page.locator(".rc").waitFor({ timeout: 120_000 });
        if (i === 0) await page.evaluate(() => localStorage.removeItem("railcar-rehearsal"));
        pages.push(page);
      }

      await ride(pages);

      const car = () => pages[0].evaluate(() => JSON.parse(localStorage.getItem("railcar-rehearsal")));
      for (let t = 0; (await car()).jumped.length < 3; t++) {
        assert.ok(t < 50, "three Jumps never landed");
        await pages[0].waitForTimeout(100);
      }
      const seats = await Promise.all(pages.map(p => p.evaluate(() => Number(sessionStorage.getItem("railcar-rehearsal")))));
      const { jumped, log } = await car();
      assert.equal(seats[0], 0, "the first wallet opens the car");
      assert.deepEqual([...seats].sort(), [0, 1, 2, 3, 4], "each wallet holds its own seat");
      assert.deepEqual(jumped, [seats[4], seats[3], seats[2]], "the last three wallets Jump in order");
      assert.deepEqual(log.filter(l => !/ (board|jump)$/.test(l)), [], "no other control was touched");
      assert.equal(log.length, 8, "five boards and three Jumps");
      for (const p of pages) assert.equal(p.url(), STORY, "no page left the Railcar screen");
      for (const p of pages.slice(0, 2)) assert.equal(await p.getByRole("button", { name: RAILCAR.jump }).isEnabled(), true, "the first two stay aboard");
      for (const p of pages.slice(2)) await p.getByText(RAILCAR.jumped).waitFor({ timeout: 5_000 });

      if (process.env.OUT) {
        const dir = join(process.env.OUT, `${viewport.width}x${viewport.height}`);
        mkdirSync(dir, { recursive: true });
        const names = await Promise.all(pages.map(p => p.getByRole("button").evaluateAll(bs => bs.map(b => b.innerText.replace(/\s+/g, " ").trim()))));
        writeFileSync(join(dir, "result.json"), JSON.stringify({ viewport, seats, jumped, log, buttons: names }, null, 2) + "\n");
        await Promise.all(pages.map((p, i) => p.screenshot({ path: join(dir, `wallet-${i}.png`) })));
      }
    } finally {
      await browser.close();
    }
  });
}
