/** PW=/path/to/playwright-core node --test scripts/paid-play-check.mjs */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { playTurn, ride, claimGrand, localOrigin } from "./paid-controls.mjs";

test("only a local rehearsal app can receive disposable dev wallets", () => {
  assert.equal(localOrigin("http://127.0.0.1:3391"), "http://127.0.0.1:3391");
  for (const url of ["https://www.playtesoro.com", "http://localhost.example", "http://localhost@other.test", "http://localhost/a"]) {
    assert.throws(() => localOrigin(url));
  }
});

test("browser bots use controls for all four Games, a five-wallet ride and a test claim", async () => {
  const { chromium } = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const page = await browser.newPage();
    for (const [game, html] of Object.entries({
      "block-puzzle": '<button class="bp-slot" onkeydown="this.classList.add(\'sel\')"></button><div class="bp-board"><button class="bp-cell" onclick="if(document.querySelector(\'.sel\')) this.classList.add(\'on\')"></button></div>',
      holdem: '<button class="hdx-btn">Call 24</button>',
      "trading-duel": '<button aria-label="Column 1, $100 to $101"></button>',
      vanguard: '<button class="vg-piece" onclick="document.querySelector(\'.vg-mark\').disabled=false"></button><button class="vg-mark" disabled></button>',
    })) {
      await page.setContent(html + '<script>document.onclick = e => e.target.dataset.clicked = "yes"</script>');
      await playTurn(page, game, 0);
      assert.equal(await page.locator("button").last().getAttribute("data-clicked"), "yes", game);
    }
    const riders = await Promise.all(Array.from({ length: 5 }, () => browser.newPage()));
    await Promise.all(riders.map(p => p.setContent('<button onclick="this.textContent=\'Step off\'; this.nextSibling.hidden=false">Board · 1</button><button hidden onclick="this.textContent=\'Off\'">Jump</button>')));
    await ride(riders);
    assert.deepEqual(await Promise.all(riders.map(p => p.locator("button").last().textContent())), ["Jump", "Jump", "Off", "Off", "Off"]);
    await page.setContent(`<button onclick="document.querySelector('section').hidden=false">Start the ID check</button>
      <section hidden><h1>Test ID check</h1><label>Test person<input></label><button onclick="document.querySelector('button:last-of-type.claim').disabled=false">Approve</button></section>
      <button class="claim" disabled onclick="document.querySelector('a').hidden=false">Claim $58.18</button><a hidden href="/tx/abc">See the transaction</a>`);
    assert.equal(await claimGrand(page, 3), "/tx/abc");
    assert.equal(await page.locator("input").inputValue(), "paid-bot-3");
  } finally {
    await browser.close();
  }
});
