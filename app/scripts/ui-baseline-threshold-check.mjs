/**
 * ui-baseline.json's colour threshold for Block Burst must see the change paid-entry 18 made: the board frame went from
 * 8 to 4 px on phones. Its empty cells are dark wells on a dark board, and at Playwright's default threshold (0.2) the
 * two screenshots compare equal. Compares the 8 px PNG (fixture) with the approved 4 px baseline using Playwright's own
 * comparator, as `toHaveScreenshot` does with maxDiffPixelRatio 0.
 *   PW=/path/to/playwright-core node --test scripts/ui-baseline-threshold-check.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const here = (path) => new URL(path, import.meta.url);
const { getComparator } = createRequire(import.meta.url)(`${process.env.PW ?? "playwright-core"}/lib/coreBundle.js`).utils;
const compare = getComparator("image/png");
const STORY = "games-block-burst--play-with-seed";
const before = readFileSync(here("./fixtures/block-burst-8px-frame-390x844.png"));
const after = readFileSync(here(`../ui-baselines/${STORY}-390x844.png`));
const manifest = JSON.parse(readFileSync(here("../ui-baseline.json"), "utf8"));
const threshold = (manifest.thresholds ?? []).find((t) => new RegExp(t.screen).test(STORY))?.threshold;

test("Block Burst's threshold in ui-baseline.json flags the 8 to 4 px frame change", () => {
  assert.equal(typeof threshold, "number", `ui-baseline.json gives ${STORY} no "thresholds" entry`);
  const result = compare(after, before, { threshold, maxDiffPixelRatio: manifest.maxDiffPixelRatio ?? 0 });
  assert.ok(result, `at threshold ${threshold} the 8 px and 4 px boards compare equal`);
  assert.match(result.errorMessage, /pixels .* are different/);
});

test("Playwright's default threshold misses it, which is why the entry exists", () => {
  assert.equal(compare(after, before, { maxDiffPixelRatio: 0 }), null);
});
