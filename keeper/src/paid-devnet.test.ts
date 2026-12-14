import assert from "node:assert/strict";
import { it } from "node:test";
import { Keypair } from "@solana/web3.js";
import { reservePda, tournamentPda, usdoMintPda, configPda } from "../../app/src/lib/chain/core/pdas.ts";
import { decodeConfig, decodeTournament } from "../../app/src/lib/chain/core/state.ts";
import { CoreSvm, coreBuilt } from "./core-svm.ts";
import { checkReserve, checkSetupAdmin, coreProgramData, devnetSetup, USDC } from "./paid-devnet.ts";

it("requires a separate KYC signer", () => {
  const admin = Keypair.generate().publicKey;
  assert.throws(() => devnetSetup(admin, admin, admin.toBase58()), /KYC/);
});

it("refuses setup by anyone but core's upgrade authority, in the client and in the program", { skip: !coreBuilt() }, () => {
  const w = CoreSvm.beforeSetup(USDC);
  const stranger = Keypair.generate();
  w.airdrop(stranger.publicKey, 10_000_000_000n);
  const programData = w.info(coreProgramData());
  checkSetupAdmin(programData, w.admin.publicKey);
  assert.throws(() => checkSetupAdmin(programData, stranger.publicKey), /upgrade authority/);
  assert.throws(() => checkSetupAdmin(null, w.admin.publicKey), /ProgramData/);
  const tx = devnetSetup(stranger.publicKey, w.kyc.publicKey, w.blockhash());
  tx.sign([stranger]);
  assert.throws(() => w.sendSigned(tx), /Unauthorized|0x1770|6000/);
  assert.equal(w.info(configPda()), null);
});

it("initializes all accounts and opens the short Tournament atomically in one packet", { skip: !coreBuilt() }, () => {
  const w = CoreSvm.beforeSetup(USDC);
  const tx = devnetSetup(w.admin.publicKey, w.kyc.publicKey, w.blockhash());
  assert.ok(tx.serialize().length <= 1232);
  tx.sign([w.admin]);
  w.sendSigned(tx);
  const cfg = decodeConfig(w.info(configPda())!.data);
  assert.equal(cfg.latestTournament, 1n);
  assert.equal(cfg.usdcMint.toBase58(), USDC.toBase58());
  assert.equal(cfg.purchaseFeeBps, 1500);
  assert.equal(cfg.cashoutFeeBps, 500);
  const t = decodeTournament(w.info(tournamentPda(1n))!.data);
  assert.equal(t.end - t.start, 3600);
  const reserve = w.info(reservePda())!;
  const mint = w.info(usdoMintPda())!;
  assert.deepEqual(checkReserve(reserve, mint), { reserve: 0n, supply: 0n });
  assert.throws(() => checkReserve(null, mint), /Reserve/);
  assert.throws(() => checkReserve(reserve, null), /USDO/);
  mint.data.writeBigUInt64LE(1n, 36);
  assert.throws(() => checkReserve(reserve, mint), /below/);
  reserve.data.writeBigUInt64LE(2n, 64);
  assert.deepEqual(checkReserve(reserve, mint), { reserve: 2n, supply: 1n });
  reserve.data.fill(0, 0, 32);
  assert.throws(() => checkReserve(reserve, mint), /Reserve/);
});

it("prepares 12 public and four private two-signer Matches, each inside one packet", async () => {
  const { botPair, rounds } = await import("./paid-bots.ts");
  const { compileTx } = await import("../../app/src/lib/chain/tx-fit.ts");
  const a = Keypair.generate();
  const b = Keypair.generate();
  assert.equal(rounds.length, 16);
  for (const game of ["block-puzzle", "holdem", "trading-duel", "vanguard"]) {
    assert.deepEqual(rounds.filter(r => r.game === game).map(r => r.privateMatch), [false, false, false, true]);
  }
  for (const index of rounds.keys()) {
    const tx = compileTx(a.publicKey, a.publicKey.toBase58(), botPair([a.publicKey, b.publicKey], index), { units: 500_000 });
    tx.sign([a, b]);
    assert.ok(tx.serialize().length <= 1232);
  }
});

it("reports the transaction's slot and rejects failed confirmations", async () => {
  const { sendRehearsal } = await import("./paid-devnet.ts");
  const [admin, signer] = [Keypair.generate(), Keypair.generate()];
  const lifetime = { blockhash: admin.publicKey.toBase58(), lastValidBlockHeight: 100 };
  const tx = devnetSetup(admin.publicKey, signer.publicKey, lifetime.blockhash);
  tx.sign([admin]);
  const conn = {
    sendTransaction: async () => "test-signature",
    confirmTransaction: async () => ({ context: { slot: 90 }, value: { err: null } }),
    getSignatureStatus: async () => ({ context: { slot: 91 }, value: { slot: 87, confirmations: 1, err: null } }),
  };
  assert.equal(await sendRehearsal(conn, tx, lifetime, "setup"), 87);
  await assert.rejects(sendRehearsal({ ...conn, confirmTransaction: async () => ({
    context: { slot: 90 }, value: { err: "test failure" },
  }) }, tx, lifetime, "setup"), /test failure/);
});
