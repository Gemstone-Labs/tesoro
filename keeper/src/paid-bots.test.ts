import assert from "node:assert/strict";
import { it } from "node:test";
import { Keypair } from "@solana/web3.js";
import { readWallet } from "../../app/src/lib/chain/core/state.ts";
import { CoreSvm, coreBuilt } from "./core-svm.ts";
import { botPurchase, botCashOut } from "./paid-bots.ts";
import { devnetSetup } from "./paid-devnet.ts";

it("buys in Tournament 2 and skips a funded returning bot and empty cash-out", { skip: !coreBuilt() }, async () => {
  const w = CoreSvm.beforeSetup();
  const tx = devnetSetup(w.admin.publicKey, w.kyc.publicKey, w.blockhash(), w.usdcMint);
  tx.sign([w.admin]);
  w.sendSigned(tx);
  w.setTime(w.now + 3600);
  w.open(2n);
  const player = w.player();
  const wallet = player.wallet.publicKey;
  w.fundUsdc(wallet, 180000000n);
  const before = await readWallet(w.reader(), wallet);
  assert.throws(() => botPurchase(before, wallet, 0, w.now, 1n), /not open/);
  w.send(botPurchase(before, wallet, 0, w.now), player.wallet);
  const state = await readWallet(w.reader(), wallet);
  assert.equal(state.tournament?.n, 2n);
  assert.equal(state.account?.gemas, 180000000n);
  assert.deepEqual(botPurchase(state, wallet, 0, w.now), []);
  assert.deepEqual(botCashOut(state, wallet), []);
  w.setTime(w.now + 3600);
  w.open(3n);
  w.fundUsdc(wallet, 180000000n);
  const later = await readWallet(w.reader(), wallet);
  later.account!.gemas = 5_000_000n; // Remainder after playing the previous Tournament.
  assert.ok(botPurchase(later, wallet, 0, w.now).length);
});

it("both dry runs accept --tournament 2", async (t) => {
  const argv = process.argv;
  const log = t.mock.method(console, "log", () => {});
  t.mock.method(console, "table", () => {});
  try {
    for (const cli of ["./paid-bots-cli.ts", "../../app/scripts/paid-play.mjs"]) {
      process.argv = [process.execPath, cli, "--dry-run", "--tournament", "2"];
      log.mock.resetCalls();
      await import(cli);
      assert.deepEqual(log.mock.calls[0].arguments, ["Tournament", "2"]);
    }
  } finally {
    process.argv = argv;
  }
});

it("resumes Match numbering and receipts only for the same Tournament and bots", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { botRun, tournamentNumber, grandClaimPath } = await import("./paid-bots.ts");
  const dir = mkdtempSync(join(tmpdir(), "tesoro-bots-"));
  const keys = [Keypair.generate().publicKey, Keypair.generate().publicKey];
  const run = (n: bigint) => botRun(dir, keys, keys[0], n);
  assert.equal(tournamentNumber(undefined, 2n), 2n);
  assert.equal(tournamentNumber("2", 3n), 2n);
  assert.throws(() => tournamentNumber("0", 3n));
  assert.equal(run(2n).matchNumber(0, 16n), 16n);
  run(2n).record("ride", 90);
  assert.equal(run(2n).matchNumber(1, 18n), 17n);
  assert.ok(run(2n).done("ride"));
  assert.ok(!run(3n).done("ride"));
  assert.ok(!botRun(dir, keys.slice().reverse(), keys[0], 2n).done("ride"));
  assert.equal(grandClaimPath(2n, 0), "/tournament/claim?n=2&prize=0");
  assert.equal(grandClaimPath(2n, 1), null);
});
