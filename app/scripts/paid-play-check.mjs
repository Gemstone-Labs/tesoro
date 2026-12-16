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
      <div data-prize="7:0"><button class="claim" disabled onclick="document.querySelector('a').hidden=false">Claim $58.18</button><a hidden href="/tx/abc">See the transaction</a></div>`);
    assert.equal(await claimGrand(page, 3, 7n), "/tx/abc");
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

test("claims only the pinned grand prize after verification was interrupted", async () => {
  const { chromium } = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(2500);
    let saved;
    await page.setContent(`<button onclick="document.querySelector('section').hidden=false">Start the ID check</button>
      <section hidden><h1>Test ID check</h1><label>Test person<input></label>
      <button onclick="document.body.textContent='Verified'">Approve</button></section>`);
    const interrupted = claimGrand(page, 3, 1n, async () => { saved = true; });
    const stopped = assert.rejects(interrupted, /closed/);
    await page.getByText("Verified", { exact: true }).waitFor();
    assert.ok(saved);
    await page.close();
    await stopped;

    const retry = await browser.newPage();
    retry.setDefaultTimeout(2500);
    const card = (label, key, id) => `<div data-prize="${key}" class="tn-claim-card"><p><b>${label}: $58.18</b></p>
      <button onclick="this.hidden=true; document.querySelector('#tx${id}').hidden=false">Claim $58.18</button>
      <a id="tx${id}" hidden href="/tx/${id}">See the transaction</a></div>`;
    const prizes = card("Grand prize, Tournament 12", "12:0", 12) + card("Big prize 1, Tournament 1", "1:1", 9) + card("Grand prize, Tournament 1", "1:0", 1);
    await retry.setContent(`<p>Your ID check passed.</p>${prizes}`);
    assert.equal(await claimGrand(retry, 3, 1n), "/tx/1");
    assert.deepEqual(await retry.locator("a:visible").allTextContents(), ["See the transaction"]);
  } finally {
    await browser.close();
  }
});

test("a verified retry skips ID and scopes both controls to the drawn prize", async () => {
  const links = new Map([['[data-prize="1:0"]', "/tx/one"], ['[data-prize="11:0"]', "/tx/eleven"]]);
  const clicks = [];
  const page = {
    locator: selector => ({
      getByRole: role => ({
        click: async () => clicks.push([role, selector]),
        getAttribute: async () => links.get(selector),
      }),
    }),
    getByRole: () => ({
      click: async () => { throw new Error("No ID button for a verified winner"); },
      or: () => ({ waitFor: async () => {} }),
      isVisible: async () => false,
    }),
    getByText: () => ({}),
  };
  assert.equal(await claimGrand(page, 3, 1n), "/tx/one");
  assert.deepEqual(clicks, [["button", '[data-prize="1:0"]']]);
});

test("a ride retry boards only missing riders and skips landed Jumps", async () => {
  const boarded = [];
  const pages = Array.from({ length: 5 }, (_, i) => ({
    getByRole: (_, { name }) => ({
      first() { return this; },
      or() { return this; },
      waitFor: async () => {},
      click: async () => {
        assert.ok(name.test("Board"));
        boarded.push(i);
      },
    }),
    getByText: () => ({ isVisible: async () => true }),
    getByLabel: () => ({ isVisible: async () => false }),
  }));
  await ride(pages, [true, false, false, true, false], async () => [true, true, false, true, false]);
  assert.deepEqual(boarded, [2, 4]);
});

test("a crash before Approve resumes the same pending test check and pinned prize", async () => {
  let state = "start";
  const clicks = [];
  const session = "pending-123";
  const url = "http://127.0.0.1:3391/tournament/claim?n=7&prize=0";
  const page = {
    url: () => url,
    request: { get: async address => {
      assert.equal(address, "http://127.0.0.1:3391/api/kyc/session?session=" + session);
      return { ok: () => true, json: async () => ({ status: "pending", verified: false }) };
    } },
    goto: async address => {
      const check = new URL(address);
      assert.equal(check.pathname, "/tournament/id-check");
      assert.equal(check.searchParams.get("session"), session);
      assert.equal(check.searchParams.get("return"), url);
      state = "check";
    },
    locator: selector => ({
      getByRole: () => ({
        click: async () => { assert.equal(state, "verified"); clicks.push(selector); },
        getAttribute: async () => "/tx/paid",
      }),
    }),
    getByText: () => ({}),
    getByLabel: () => ({ fill: async value => assert.equal(value, "paid-bot-3") }),
    getByRole: (role, { name }) => ({
      or: () => ({ waitFor: async () => { if (state === "pending") throw new Error("stalled on Waiting for the ID check result"); } }),
      isVisible: async () => state === "start",
      waitFor: async () => assert.equal(state, "check"),
      click: async () => {
        if (name.test("Start the ID check")) { clicks.push("start"); state = "check"; }
        else { assert.ok(name.test("Approve")); clicks.push("approve"); state = "verified"; }
      },
    }),
  };
  let saved;
  await assert.rejects(claimGrand(page, 3, 7n, async () => {
    saved = session;
    state = "pending";
    throw new Error("browser died");
  }), /browser died/);
  assert.equal(await claimGrand(page, 3, 7n, undefined, saved), "/tx/paid");
  assert.deepEqual(clicks, ["start", "approve", '[data-prize="7:0"]']);
});
