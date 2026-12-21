/**
 * Controls drawn smaller than a fingertip take taps on 44 x 44 px, and still work from the keyboard (paid-entry ticket 18).
 * On a 390 x 844 touch phone, each control is tapped at its centre and 20 px out on every side it is drawn under
 * 44 px, then focused and pressed with Enter (not a text field). Every point must be the control's, and every tap and
 * press must reach it.
 * Block Burst's board must still move focus with the arrow keys now that its cells sit in rows. Needs Storybook.
 *   PW=/path/to/playwright-core CHROMIUM=/usr/bin/chromium BASE=http://127.0.0.1:6006 node --test scripts/tap-area-check.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const BASE = process.env.BASE ?? "http://127.0.0.1:6006";
const story = (id) => `${BASE}/iframe.html?id=${id}&viewMode=story`;

/** [story id, selector of the control (its first match is tested)] */
const CONTROLS = [
  ["games-block-burst--play-with-seed", ".bp-board.live .bp-row:nth-child(4) .bp-cell:nth-child(4)"],
  ["games-railcar--boarding-waiting", ".rc-ibtn"],
  ["games-hold-em--preflop", ".hd-preset:not(:disabled)"],
  ["screens-account--own", ".pa-key"],
  ["screens-account--own", ".pa-chance"],
  ["screens-account--own", ".tip-btn"],
  ["screens-account--own", ".pa-all"],
  ["screens-docs--overview", ".docs-logo"],
  ["screens-docs--overview", ".docs-copy"],
  ["screens-docs--overview", ".dx-start-more"],
  ["screens-docs--overview", ".docs-search input"],
  ["screens-help--default", ".help-topics .chip"],
  ["screens-help--default", ".help-step-link"],
  ["screens-landing--dark", ".lp-logo"],
  ["screens-landing--dark", ".lp-launch"],
  ["screens-landing--dark", ".lp-footer-links a"],
  ["screens-play--block-puzzle", ".htp-tab"],
  ["screens-play--block-puzzle", ".gp-all"],
  ["screens-play--block-puzzle", ".gp-topname"],
  ["screens-play--block-puzzle", ".mb-seat-link"],
  ["screens-review--flags", ".rv-who .acc-link"],
  ["screens-tournament--running", ".tn-last .btn"],
  ["screens-tournament--running", ".tn-how summary"],
  ["screens-tournament--winners-open", ".tn-winners summary"],
  ["screens-tournament--winners-open", ".tn-winner-link"],
  ["screens-tournament--winners-open", '.tn-winner-more a[href*="explorer"]'],
  ["screens-match-flow--block-puzzle-queue-opens", ".sbf-btn:not(:disabled)"],
];

async function phone({ width, height } = { width: 390, height: 844 }) {
  const { chromium } = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
  return { browser, page: await context.newPage() };
}

/** Records which control each click reaches and stops it there, so links stay on the story and buttons change nothing. */
async function listen(page, selector) {
  await page.evaluate((sel) => {
    window.__reached = [];
    window.addEventListener("click", (e) => {
      const el = document.querySelector(sel);
      window.__reached.push(Boolean(el && e.target instanceof Node && el.contains(e.target)));
      e.preventDefault();
      e.stopPropagation();
    }, true);
  }, selector);
}

const reached = (page) => page.evaluate(() => window.__reached.splice(0));

for (const [id, selector] of CONTROLS) {
  test(`${id}: ${selector} takes taps 20 px out from its centre and Enter`, async () => {
    const { browser, page } = await phone();
    try {
      await page.goto(story(id), { waitUntil: "domcontentloaded", timeout: 180_000 });
      const control = page.locator(selector).first();
      await control.waitFor({ state: "visible", timeout: 120_000 });
      await page.waitForTimeout(500);
      await control.evaluate((el) => el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }));
      await listen(page, selector);

      const box = await control.boundingBox();
      assert.ok(box, `${selector} has no box`);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const points = [[x, y]];
      if (box.height < 44) points.push([x, y - 20], [x, y + 20]);
      if (box.width < 44) points.push([x - 20, y], [x + 20, y]);
      for (const [px, py] of points) {
        // Chromium snaps a tap to a nearby link, so the point itself must also be the control's, as the ui-baseline rule asks.
        const hit = await page.evaluate(([sel, hx, hy]) => document.querySelector(sel)?.contains(document.elementFromPoint(hx, hy)), [selector, px, py]);
        assert.ok(hit, `the point ${Math.round(px - x)}, ${Math.round(py - y)} from the centre of ${selector} (drawn ${Math.round(box.width)}x${Math.round(box.height)}) is not the control's`);
        await page.touchscreen.tap(px, py);
        assert.deepEqual(await reached(page), [true], `a tap at ${Math.round(px - x)}, ${Math.round(py - y)} from the centre of ${selector} (drawn ${Math.round(box.width)}x${Math.round(box.height)}) missed it`);
      }

      // A text field takes the keyboard by focus alone: Enter would submit, not press it.
      if ((await control.evaluate((el) => el.tagName)) === "INPUT") return;
      await control.focus();
      await page.keyboard.press("Enter");
      assert.deepEqual(await reached(page), [true], `Enter on ${selector} did not reach it`);
    } finally {
      await browser.close();
    }
  });
}

/**
 * Block Burst's board across phone sizes. Eight 44 px tap areas need a 358 px board (8 × 40 px cells, 7 × 4 px gaps, a
 * 4 px frame and a 1 px border each side). Where the screen can't give that, the size is pinned here so it can't
 * shrink unnoticed (ui-baseline checks rules at 390x844 only).
 */
const BOARD_SIZES = ["320x568", "360x540", "360x559", "360x560", "390x568", "360x586", "360x640", "360x800", "390x844", "430x932", "568x320", "667x375", "844x390", "639x900", "640x900"];
/**
 * Sizes under 44 px, accepted by the founder 2026-12-16 (paid-entry 18). Width: 320x568 is narrower than the 358 px board.
 * Height: under 550 px tall the compact stack (toolbar, score, gaps, tray: 192 px) leaves less than 358 px for the board
 * (360x540), and landscape phones keep the height cap (568x320, 667x375, 844x390).
 */
const BOARD_EXEMPT = { "320x568": 39.25, "360x540": 42.75, "568x320": 21.75, "667x375": 35.75, "844x390": 35.75 };

/** Wide enough for the desktop toolbar but narrow: its three columns must still fit the screen (the stake used to spill past 640–690 px). */
for (const size of ["640x900", "667x375", "690x900", "720x900"]) {
  const [width, height] = size.split("x").map(Number);
  test(`Block Burst at ${size}: the toolbar and board fit the screen`, async () => {
    const { browser, page } = await phone({ width, height });
    try {
      await page.goto(story("games-block-burst--play-with-seed"), { waitUntil: "domcontentloaded", timeout: 180_000 });
      await page.locator(".bp-board.live .bp-cell").first().waitFor({ state: "visible", timeout: 120_000 });
      const fit = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth,
        bar: document.querySelector(".bpx-bar").getBoundingClientRect().right,
        stake: document.querySelector(".bpx-stake").getBoundingClientRect().right,
        board: document.querySelector(".bp-board").getBoundingClientRect().right,
      }));
      for (const [what, right] of Object.entries(fit)) assert.ok(right <= width, `the ${what} ends at ${right} px on a ${width} px screen`);
    } finally {
      await browser.close();
    }
  });
}

for (const size of BOARD_SIZES) {
  const [width, height] = size.split("x").map(Number);
  const portraitPhone = width < 640 && height > width;

  test(`Block Burst at ${size}: every cell's tap area${BOARD_EXEMPT[size] ? ` stays ${BOARD_EXEMPT[size]} px (allowed)` : " is 44 px or more"}, and the board and tray fit`, async () => {
    const { browser, page } = await phone({ width, height });
    try {
      await page.goto(story("games-block-burst--play-with-seed"), { waitUntil: "domcontentloaded", timeout: 180_000 });
      const cells = page.locator(".bp-board.live .bp-cell");
      await cells.first().waitFor({ state: "visible", timeout: 120_000 });
      const targets = await cells.evaluateAll((elements) => elements.map((cell) => {
        // The absolutely positioned pseudo-element extends halfway into each gap.
        const area = getComputedStyle(cell, "::before");
        return { width: parseFloat(area.width), height: parseFloat(area.height) };
      }));
      assert.equal(targets.length, 64);
      const least = BOARD_EXEMPT[size] ?? 44;
      for (const [index, t] of targets.entries()) {
        assert.ok(t.width >= least && t.height >= least, `cell ${index + 1} takes taps on ${t.width} × ${t.height} px (needs ${least})`);
      }
      const fit = await page.evaluate(() => ({
        sideways: document.documentElement.scrollWidth - innerWidth,
        trayBottom: document.querySelector(".bp-tray").getBoundingClientRect().bottom,
        boardLeft: document.querySelector(".bp-board").getBoundingClientRect().left,
        boardRight: document.querySelector(".bp-board").getBoundingClientRect().right,
      }));
      assert.ok(fit.boardLeft >= 0 && fit.boardRight <= width, `the board runs off the screen: ${fit.boardLeft} to ${fit.boardRight}`);
      if (width < 640) assert.ok(fit.sideways <= 0, `the page scrolls sideways by ${fit.sideways} px`);
      if (portraitPhone) assert.ok(fit.trayBottom <= height, `the tray ends at ${fit.trayBottom} px, below the ${height} px screen`);
    } finally {
      await browser.close();
    }
  });

  test(`Block Burst at ${size}: the clear, ready and sweep layers sit on the board's cells`, async () => {
    const { browser, page } = await phone({ width, height });
    try {
      await page.goto(story("games-block-burst--play-with-seed"), { waitUntil: "domcontentloaded", timeout: 180_000 });
      await page.locator(".bp-board.live .bp-cell").first().waitFor({ state: "visible", timeout: 120_000 });
      const off = await page.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      const cells = [...document.querySelectorAll(".bp-board .bp-cell")].map(box);
      const visual = document.querySelector(".bp-board-visual");
      const misses = [];
      const near = (what, a, b) => {
        for (const k of ["left", "top", "width", "height"]) if (Math.abs(a[k] - b[k]) > 0.5) misses.push(`${what} ${k} ${a[k].toFixed(1)} vs cell ${b[k].toFixed(1)}`);
      };
      for (const grid of [".bp-clear-grid", ".bp-ready-grid"]) {
        const probe = document.createElement("i");
        probe.style.cssText = "grid-column: 4; grid-row: 6";
        document.querySelector(grid).append(probe);
        near(grid, box(probe), cells[5 * 8 + 3]);
        probe.remove();
      }
      for (const axis of ["row", "col"]) {
        const sweep = document.createElement("span");
        sweep.className = "bp-sweep";
        sweep.dataset.axis = axis;
        sweep.style.setProperty("--at", "5");
        visual.append(sweep);
        const s = box(sweep);
        const first = cells[axis === "row" ? 5 * 8 : 5];
        const last = cells[axis === "row" ? 5 * 8 + 7 : 7 * 8 + 5];
        near(`${axis} sweep`, s, { left: first.left, top: first.top, width: last.right - first.left, height: last.bottom - first.top });
        sweep.remove();
      }
      return misses;
    });
    assert.deepEqual(off, []);
    } finally {
      await browser.close();
    }
  });
}

/** The last-ten-seconds rim (low, then critical in the last five) must be drawn whole on the screen at every size. */
for (const size of BOARD_SIZES) {
  const [width, height] = size.split("x").map(Number);
  test(`Block Burst at ${size}: the low and critical countdown rim stays on the screen`, async () => {
    const { browser, page } = await phone({ width, height });
    try {
      await page.clock.install();
      await page.goto(story("games-block-burst--play-with-seed"), { waitUntil: "domcontentloaded", timeout: 180_000 });
      await page.locator(".bp-board.live .bp-cell").first().waitFor({ state: "visible", timeout: 120_000 });
      // Pause the page's clock (a slow load can't skip a state), then jump to 8 s left (low, from 10 s) and 3 s (critical, from 5 s).
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
      for (const [urgency, at] of [["low", 8], ["critical", 3]]) {
        const now = await page.evaluate(() => {
          const [m, sec] = document.querySelector(".bpx-ring span").textContent.split(":").map(Number);
          return m * 60 + sec;
        });
        await page.clock.runFor(Math.max(0, now - at) * 1_000);
        const rim = await page.evaluate(() => {
          const space = document.querySelector(".bp-board-space");
          const box = space.getBoundingClientRect();
          const rims = ["::before", "::after"].map((at) => {
            const cs = getComputedStyle(space, at);
            return { at, left: box.left + parseFloat(cs.left), right: box.right - parseFloat(cs.right), border: parseFloat(cs.borderLeftWidth) };
          });
          return { urgency: space.dataset.urgency, rims };
        });
        assert.equal(rim.urgency, urgency);
        for (const r of rim.rims) {
          assert.ok(r.border >= 3, `the ${urgency} rim ${r.at} is ${r.border} px wide`);
          assert.ok(r.left >= 0 && r.right <= width, `the ${urgency} rim ${r.at} runs from ${r.left} to ${r.right} on a ${width} px screen`);
        }
      }
    } finally {
      await browser.close();
    }
  });
}

test("Block Burst's board moves focus between cells with the arrow keys", async () => {
  const { browser, page } = await phone();
  try {
    await page.goto(story("games-block-burst--play-with-seed"), { waitUntil: "domcontentloaded", timeout: 180_000 });
    await page.locator(".bp-board.live").waitFor({ timeout: 120_000 });
    await page.getByRole("gridcell", { name: /^Row 1, column 1\b/ }).focus();
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    await page.keyboard.press("ArrowRight");
    assert.match(await focused(), /^Row 1, column 2\b/);
    await page.keyboard.press("ArrowDown");
    assert.match(await focused(), /^Row 2, column 2\b/);
    assert.equal(await page.getByRole("row").count(), 8);
  } finally {
    await browser.close();
  }
});
