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

test("browser bots use controls for all four Games and a test claim", async () => {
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
    await page.setContent(`<button onclick="document.querySelector('section').hidden=false">Start the ID check</button>
      <section hidden><h1>Test ID check</h1><label>Test person<input></label><button onclick="document.querySelector('button:last-of-type.claim').disabled=false">Approve</button></section>
      <button class="claim" disabled onclick="document.querySelector('a').hidden=false">Claim $58.18</button><a hidden href="/tx/abc">See the transaction</a>`);
    assert.equal(await claimGrand(page, 3), "/tx/abc");
    assert.equal(await page.locator("input").inputValue(), "paid-bot-3");
  } finally {
    await browser.close();
  }
});

/**
 * Five riders on the Railcar buttons as the Players' screen marks them up: the label, then its hint in a <small> (a phone
 * reads "Step off Your 1 back" and "Jump last three off paid"), beside controls the bots must leave alone. A Jump lands
 * after `landMs` (the first one sent slowest, as on a busy network), or the car crashes, or the Jump is refused.
 */
const rider = (landMs, outcome = "landed") => `<style>small { display: block }</style>
  <button class="board" onclick="this.hidden=true; document.querySelector('.off').hidden=false">Board · 1</button>
  <a href="/practice/railcar" role="button">Practice free</a>
  <button class="off" hidden onclick="document.body.dataset.touched='step off'">Step off <small>Your 1 back</small></button>
  <button class="jump" hidden>Jump <small>last three off paid</small></button>
  <p class="landed" hidden>You jumped at 0:05</p>
  <button class="brake" hidden onclick="document.body.dataset.touched='brake'">Brake <small>5s</small></button>
  <p class="error" role="alert" hidden>The Jump did not go through. Try again.</p>
  <script>
    const $ = s => document.querySelector(s);
    $('.board').addEventListener('click', () => setTimeout(() => { $('.off').hidden = true; $('.jump').hidden = false; $('.brake').hidden = false; }, 300));
    $('.jump').onclick = () => {
      document.body.dataset.sent = Date.now();
      $('.jump').disabled = true;
      setTimeout(() => {
        if (${JSON.stringify(outcome)} === "crash") document.body.innerHTML = '<section aria-label="Railcar result">Boom</section>';
        else if (${JSON.stringify(outcome)} === "refused") { $('.error').hidden = false; $('.jump').disabled = false; }
        else { document.body.dataset.landed = Date.now(); $('.jump').hidden = true; $('.landed').hidden = false; }
      }, ${landMs});
    };
  </script>`;

test("a five-wallet ride boards, waits for Step off and Jumps the last three wallets in order", async (t) => {
  const { chromium } = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const riders = (html) => Promise.all(html.map(async h => {
    const p = await browser.newPage();
    await p.setContent(h);
    return p;
  }));
  const body = (pages, key) => Promise.all(pages.map(p => p.evaluate(k => document.body?.dataset[k] ?? null, key)));
  try {
    await t.test("each Jump is sent after the one before has landed", async () => {
      const pages = await riders([100, 100, 100, 100, 800].map(ms => rider(ms)));
      await ride(pages);
      await Promise.all(pages.slice(2).map(p => p.waitForFunction(() => document.body.dataset.landed)));
      const [sent, landed] = [await body(pages, "sent"), await body(pages, "landed")];
      assert.deepEqual(sent.slice(0, 2), [null, null], "the first two wallets stay aboard");
      assert.ok(Number(sent[3]) >= Number(landed[4]) && Number(sent[2]) >= Number(landed[3]), `Jumps overlapped: sent ${sent}, landed ${landed}`);
      assert.deepEqual(await body(pages, "touched"), [null, null, null, null, null], "no Step off or Brake tapped");
    });
    await t.test("a crash before the Jump lands ends the ride without more Jumps", async () => {
      const pages = await riders([100, 100, 100, 100, 100].map((ms, i) => rider(ms, i === 4 ? "crash" : "landed")));
      const started = Date.now();
      await ride(pages);
      assert.ok(Date.now() - started < 10_000, "ride() waited for a Jump the crash ended");
      assert.deepEqual(await body(pages.slice(2, 4), "sent"), [null, null]);
    });
    await t.test("a refused Jump fails the ride with the screen's message", async () => {
      const pages = await riders([100, 100, 100, 100, 100].map((ms, i) => rider(ms, i === 4 ? "refused" : "landed")));
      await assert.rejects(ride(pages), /The Jump did not go through/);
      assert.deepEqual(await body(pages.slice(2, 4), "sent"), [null, null]);
    });
  } finally {
    await browser.close();
  }
});
