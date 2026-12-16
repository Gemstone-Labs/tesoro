/** Browser actions on the same controls Players use. No access to app state. */
export function localOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || url.href !== url.origin + "/") {
    throw new Error("Use a local development server on loopback");
  }
  return url.origin;
}

const button = (p, name) => p.getByRole("button", { name });
export async function playTurn(page, game, bot) {
  switch (game) {
    case "holdem": {
      for (const label of [/^All-in [\d,]+$/, /^All-in$/, /^Call [\d,]+$/, /^Check$/]) {
        const action = button(page, label).and(page.locator(":enabled")).first();
        if (await action.count()) return action.click({ timeout: 1500 });
      }
      return;
    }
    case "block-puzzle":
      return page.evaluate(async (reverse) => {
        const slot = document.querySelector(".bp-slot:enabled:not(.stuck)");
        if (!slot) return;
        slot.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 20));
        const cells = Array.from(document.querySelectorAll(".bp-board button.bp-cell:enabled:not(.on)"));
        for (const cell of reverse ? cells.reverse() : cells) {
          if (!slot.classList.contains("sel")) break;
          cell.click();
          await new Promise(resolve => setTimeout(resolve, 10));
          if (cell.classList.contains("on") || slot.disabled) break;
        }
      }, bot === 1);
    case "trading-duel":
      return page.evaluate((edge) => {
        const bands = new Map();
        for (const b of document.querySelectorAll('button[aria-label^="Column "]')) {
          const col = b.ariaLabel.match(/^Column (\d+),/u)?.[1];
          if (!col) continue;
          if (!bands.has(col)) bands.set(col, []);
          bands.get(col).push(b);
        }
        const picked = window.paidBotPicks ??= new Set();
        for (const [col, cells] of bands) {
          if (picked.has(col) || cells.some(b => b.ariaLabel.includes("your pick"))) continue;
          const open = cells.filter(b => !b.disabled);
          if (!open.length) continue;
          open[edge ? 0 : Math.floor(open.length / 2)].click();
          picked.add(col);
          break;
        }
      }, bot === 1);
    case "vanguard":
      return page.evaluate(async () => {
        const pieces = [...document.querySelectorAll(".vg-piece:enabled:not(.gone)")];
        const offset = Math.floor(Math.random() * pieces.length);
        for (const piece of [...pieces.slice(offset), ...pieces.slice(0, offset)]) {
          piece.click();
          await new Promise(resolve => setTimeout(resolve, 25));
          const move = document.querySelector(".vg-mark.atk:enabled") ?? document.querySelector(".vg-mark:enabled");
          if (move) { move.click(); break; }
        }
      });
    default: throw new Error("Unknown table Game");
  }
}

/**
 * The Railcar buttons by the start of their accessible names. Each label carries a hint after it ("Step off Your 1 back",
 * "Jump last three off paid"), so match the label as a whole word: not "Boarding…", "Jumping…" or "Stepping off…".
 */
export const RAILCAR = { board: /^Board\b/, stepOff: /^Step off\b/, jump: /^Jump\b/, jumped: /^You jumped at\b/, result: "Railcar result" };

export async function ride(pages, seated = [], checkSeats) {
  // Let one wallet open the car before the other four try to board it.
  if (!seated[0]) {
    await button(pages[0], RAILCAR.board).first().click();
    await button(pages[0], RAILCAR.stepOff).waitFor();
  }
  if (checkSeats) seated = await checkSeats(false);
  await Promise.all(pages.slice(1).map((p, i) => seated[i + 1] ? undefined : button(p, RAILCAR.board).first().click()));
  if (checkSeats) await checkSeats(true);
  // Jump last wallet first, each after the one before has landed: a click returns once sent, and a slow transaction
  // could otherwise land after a later one.
  for (const p of pages.slice(2).reverse()) {
    const jump = button(p, RAILCAR.jump);
    const jumped = p.getByText(RAILCAR.jumped);
    const result = p.getByLabel(RAILCAR.result);
    await jump.or(jumped).or(result).first().waitFor({ timeout: 120000 });
    if (await result.isVisible()) return;
    if (await jumped.isVisible()) continue;
    await jump.click({ timeout: 120000 });
    if (!(await jumpLanded(p))) return;
  }
}

/** True once this wallet's Jump shows on its screen; false when the car crashed first and the ride is over. */
async function jumpLanded(page) {
  const shown = (locator) => locator.and(page.locator(":visible"));
  const refused = shown(page.getByRole("alert"));
  const retry = shown(button(page, RAILCAR.jump)).and(page.locator(":enabled"));
  for (const end = Date.now() + 120000; Date.now() < end; await page.waitForTimeout(250)) {
    if (await shown(page.getByText(RAILCAR.jumped)).count()) return true;
    if (await shown(page.getByLabel(RAILCAR.result)).count()) return false;
    if (await refused.count() && await retry.count()) throw new Error(`Jump refused: ${await refused.first().innerText()}`);
  }
  throw new Error("Jump sent but not shown after 120 s");
}

export async function claimGrand(page, bot, tournament, saveSession, session) {
  const card = page.locator(`[data-prize="${tournament}:0"]`);
  const start = button(page, /^Start the ID check$/);
  let resumed = false;
  if (session) {
    const back = page.url();
    const origin = localOrigin(new URL(back).origin);
    const query = new URLSearchParams({ session });
    const result = await page.request.get(`${origin}/api/kyc/session?${query}`);
    if (!result.ok() && result.status() !== 404) throw new Error("Could not check saved ID session");
    if (result.ok()) {
      const status = await result.json();
      if (status.status === "pending" && !status.verified) {
        query.set("return", back);
        await page.goto(`${origin}/tournament/id-check?${query}`);
        resumed = true;
      }
    }
  }
  if (!resumed) await start.or(page.getByText("Your ID check passed.", { exact: true })).waitFor();
  if (resumed || await start.isVisible()) {
    if (!resumed) await start.click();
    await page.getByRole("heading", { name: "Test ID check" }).waitFor();
    if (!resumed && saveSession) await saveSession(page);
    await page.getByLabel("Test person").fill("paid-bot-" + bot);
    await button(page, /^Approve$/).click();
  }
  await button(card, /^Claim \$/).click();
  return card.getByRole("link", { name: "See the transaction" }).getAttribute("href");
}
