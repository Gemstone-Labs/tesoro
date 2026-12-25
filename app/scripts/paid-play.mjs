/** Start with pnpm --filter @tesoro/keeper exec tsx ../app/scripts/paid-play.mjs --dry-run */
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Connection } from "@solana/web3.js";
import bs58 from "bs58";
import { assertCluster, clusterOf, loadKeypair } from "../../keeper/src/cli-args.ts";
import { botRun, confirmBots, grandClaimPath, requireOpen, tournamentNumber, BOT_PURCHASES, configFor, rounds } from "../../keeper/src/paid-bots.ts";
import { planRide, recoverRide } from "../../keeper/src/paid-ride.ts";
import { connReader } from "../src/lib/chain/tx-fit.ts";
import { accountPda, matchPda } from "../src/lib/chain/core/pdas.ts";
import { decodeMatch, readWallet } from "../src/lib/chain/core/state.ts";
import { bigClaimable, readTournaments } from "../src/lib/chain/core/tournament-state.ts";
import { GAME_IDS } from "../src/lib/chain/games.ts";
import { RAILCAR, claimGrand, localOrigin, playTurn, ride } from "./paid-controls.mjs";

const { values: a } = parseArgs({ options: {
  send: { type: "boolean" }, "dry-run": { type: "boolean" }, app: { type: "string" }, keys: { type: "string" },
  tournament: { type: "string" }, play: { type: "string" }, ride: { type: "boolean" }, "claim-grand": { type: "boolean" },
} });
if (!a.send) {
  if (Object.keys(a).some(k => k !== "dry-run" && k !== "tournament")) throw new Error("Offline plan needs no keys or actions");
  console.log("Tournament", a.tournament === undefined ? "active" : String(tournamentNumber(a.tournament)));
  console.table(rounds);
  console.log("Board five riders, attempt three Jumps, then claim the drawn grand prize through the test ID check.");
} else {
  if (a["dry-run"] || !a.app || !a.keys || [a.play !== undefined, a.ride, a["claim-grand"]].filter(Boolean).length !== 1) {
    throw new Error("Use --send --app http://127.0.0.1:PORT --keys DIR and one of --play I, --ride or --claim-grand");
  }
  const origin = localOrigin(a.app);
  const conn = new Connection("https://rpc.magicblock.app/devnet", "confirmed");
  await assertCluster(conn, clusterOf("test"));
  const bots = BOT_PURCHASES.map((_, i) => loadKeypair(join(a.keys, `bot-${i}.json`)));
  const accounts = bots.map(b => accountPda(b.publicKey));
  if (new Set(accounts.map(k => k.toBase58())).size !== bots.length) throw new Error("Use five distinct test wallets");
  const before = await readWallet(conn, bots[0].publicKey);
  const config = configFor(before);
  const n = tournamentNumber(a.tournament, before.tournament?.n);
  const [t] = await readTournaments(conn, [n]);
  if (!t) throw new Error("Missing rehearsal Tournament");
  const run = botRun(a.keys, bots.map(b => b.publicKey), config.usdcMint, n);
  const round = rounds[a.play];
  if (a.play !== undefined && (!/^\d+$/.test(a.play) || !round)) throw new Error("Invalid round");
  const step = a.ride ? "ride" : a["claim-grand"] ? "claim-grand" : "play-" + a.play;
  const claimPath = grandClaimPath(n, t.bigPaid);
  if (a.ride && run.done(step) && !run.ride()) throw new Error("Missing saved Railcar Match. Inspect the old receipt.");
  if ((!a.ride && run.done(step)) || (a["claim-grand"] && !claimPath)) {
    console.log("Already complete", step, "Tournament", n);
    process.exit(0);
  }
  let address, match;
  if (round) {
    if (!before.account) throw new Error("Buy Gemas first");
    match = run.matchNumber(Number(a.play), before.account.nextMatch);
    address = matchPda(accounts[0], match);
    const info = await conn.getAccountInfo(address);
    const m = info && decodeMatch(info.data);
    if (!m && before.account.nextMatch > match) {
      console.log("Match already closed", match);
      process.exit(0);
    }
    if (!m || m.tournament !== n || !m.game.equals(GAME_IDS[round.game]) ||
        m.private !== round.privateMatch || !m.a.signer.equals(bots[0].publicKey) || !m.b?.signer.equals(bots[1].publicKey)) {
      throw new Error("Pair the two rehearsal wallets for this round first");
    }
    if (m.stage === "closed") {
      console.log("Match already settled", match);
      process.exit(0);
    }
    if (m.stage !== "active") throw new Error("Expected an active Match");
  }
  const slot = await conn.getSlot();
  const read = connReader(conn);
  let car = a.ride && run.ride();
  let seated = [];
  const checkRide = async () => {
    const now = await conn.getBlockTime(await conn.getSlot());
    if (now === null) throw new Error("No cluster clock");
    return recoverRide(read, car, accounts, n, now, run.boarding);
  };
  if (car) {
    const recovered = await checkRide();
    if (recovered.kind === "settled") {
      if (!run.done(step)) run.record(step, slot);
      console.log("Already settled", car);
      process.exit(0);
    }
    if (run.done(step)) throw new Error("Local ride receipt conflicts with chain state");
    seated = recovered.seated;
  }
  if (!a["claim-grand"]) {
    const now = await conn.getBlockTime(slot);
    if (now === null) throw new Error("No cluster clock");
    requireOpen(before, n, now);
  }
  const { chromium } = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const watched = new Map();
  const watch = key => watched.set(key.toBase58(), key);
  async function open(i, path, extra = []) {
    // Disposable dev wallets only. Isolate each browser and never persist the context.
    watch(accounts[i]);
    watch(bots[i].publicKey);
    const page = await browser.newPage({ storageState: { cookies: [], origins: [{
      origin, localStorage: [{ name: "tesoro-dev-wallet:1", value: bs58.encode(bots[i].secretKey) }, ...extra],
    }] } });
    await page.goto(origin + path, { waitUntil: "domcontentloaded", timeout: 90000 });
    return page;
  }
  try {
    if (a["claim-grand"]) {
      const winner = accounts.findIndex(k => t.bigWinners[0]?.equals(k));
      if (winner < 0 || !bigClaimable(t, 0)) throw new Error(`No claimable Tournament ${n} grand prize for these bots`);
      watch(t.address);
      const name = "tesoro-kyc-session:" + bots[winner].publicKey;
      const value = run.session(winner);
      const page = await open(winner, claimPath, value ? [{ name, value }] : []);
      const link = await claimGrand(page, winner, n, async check => {
        const session = await check.evaluate(key => localStorage.getItem(key), name);
        if (!session) throw new Error("Missing test ID session");
        run.saveSession(winner, session);
      }, value);
      console.log("test claim", winner, link);
      const [paid] = await readTournaments(conn, [n]);
      if (!(paid.bigPaid & 1)) throw new Error("Grand prize payment not confirmed");
    } else if (a.ride) {
      if (!before.account) throw new Error("Buy Gemas first");
      const fresh = !car;
      if (fresh) {
        const now = await conn.getBlockTime(await conn.getSlot());
        if (now === null) throw new Error("No cluster clock");
        requireOpen(before, n, now);
        car = await planRide(read, accounts[0], before.account.nextMatch, now);
      }
      console.log("Railcar", car);
      const target = `${car.carNo}:${car.match}`;
      const pages = await Promise.all(bots.map(async (_, i) => {
        const page = await open(i, "/play/railcar?boardTarget=" + encodeURIComponent(target), seated[i]
          ? [{ name: "railcar:car:" + accounts[i], value: JSON.stringify(car) }] : []);
        if (new URL(page.url()).searchParams.get("boardTarget") !== target) throw new Error("Missing Railcar boarding target");
        return page;
      }));
      if (fresh) run.startRide(car);
      await confirmBots(origin, bots);
      await ride(pages, seated, async (waitForAll) => {
        const deadline = Date.now() + 30000;
        do {
          const current = await checkRide();
          if (current.kind === "settled") throw new Error("Ride settled during boarding. Retry to reconcile.");
          if (!waitForAll || current.seated.every(Boolean)) return current.seated;
          await sleep(400);
        } while (Date.now() < deadline);
        throw new Error("Not all five seats confirmed on the saved Railcar Match");
      });
      await Promise.all(pages.map(p => p.getByRole("button", { name: /Play again/i }).first().waitFor({ timeout: 180000 })));
      if ((await checkRide()).kind !== "settled") throw new Error("Awaiting Railcar receipt. Retry with the same Tournament.");
      console.log("Ride results", await Promise.all(pages.map(p => p.getByLabel(RAILCAR.result).innerText())));
    } else {
      watch(address);
      const pages = await Promise.all([0, 1].map(i => open(i, `/play/match/${accounts[0]}-${match}`)));
      const deadline = Date.now() + 600000;
      for (let step = 0; ; step++) {
        if (Date.now() > deadline) throw new Error("Match did not settle within ten minutes");
        if (step % 6 === 0) {
          const current = await conn.getAccountInfo(address);
          if (!current || decodeMatch(current.data).stage === "closed") break;
        }
        await Promise.all(pages.map((p, i) => playTurn(p, round.game, i)));
        await sleep(round.game === "block-puzzle" ? 240 : 650);
      }
      console.log("Closed Match", address.toBase58());
    }
    run.record(step, await conn.getSlot());
    for (const bot of bots) {
      const { txp, usdo, account } = await readWallet(conn, bot.publicKey);
      console.log(bot.publicKey.toBase58(), { txp, usdo, gemas: account?.gemas });
    }
  } finally {
    await browser.close();
    // Include failed attempts and sponsored transactions. Cross-check with the keeper and rollup logs.
    const seen = new Set();
    for (const key of watched.values()) {
      for (const r of await conn.getSignaturesForAddress(key, { limit: 1000 }, "confirmed")) {
        if (r.slot < slot || seen.has(r.signature)) continue;
        seen.add(r.signature);
        console.log("devnet", r.slot, r.signature, r.err ?? "ok");
      }
    }
  }
}
