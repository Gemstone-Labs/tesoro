import assert from "node:assert/strict";
import { it } from "node:test";
import { Keypair } from "@solana/web3.js";
import { reservePda, tournamentPda, usdoMintPda, configPda } from "../../app/src/lib/chain/core/pdas.ts";
import { decodeConfig, decodeTournament } from "../../app/src/lib/chain/core/state.ts";
import { decodeTournamentState } from "../../app/src/lib/chain/core/tournament-state.ts";
import { CoreSvm, coreBuilt } from "./core-svm.ts";
import { checkReserve, checkSetupAdmin, coreProgramData, devnetSetup, openFirstTournament, readConfigSettings, rehearsal, setSmallPrize } from "./paid-devnet.ts";

it("plans small prizes of 25 USDO", () => {
  assert.equal(rehearsal.prize_rules.small_prize, 25_000_000n);
});

it("requires a separate KYC signer", () => {
  const admin = Keypair.generate().publicKey;
  assert.throws(() => devnetSetup(admin, admin, admin.toBase58(), Keypair.generate().publicKey), /KYC/);
});

it("refuses setup by anyone but core's upgrade authority, in the client and in the program", { skip: !coreBuilt() }, () => {
  const w = CoreSvm.beforeSetup();
  const stranger = Keypair.generate();
  w.airdrop(stranger.publicKey, 10_000_000_000n);
  const programData = w.info(coreProgramData());
  checkSetupAdmin(programData, w.admin.publicKey);
  assert.throws(() => checkSetupAdmin(programData, stranger.publicKey), /upgrade authority/);
  assert.throws(() => checkSetupAdmin(null, w.admin.publicKey), /ProgramData/);
  const tx = devnetSetup(stranger.publicKey, w.kyc.publicKey, w.blockhash(), w.usdcMint);
  tx.sign([stranger]);
  assert.throws(() => w.sendSigned(tx), /Unauthorized|0x1770|6000/);
  assert.equal(w.info(configPda()), null);
});

it("initializes all accounts and opens the short Tournament atomically in one packet", { skip: !coreBuilt() }, () => {
  const w = CoreSvm.beforeSetup();
  const tx = devnetSetup(w.admin.publicKey, w.kyc.publicKey, w.blockhash(), w.usdcMint);
  assert.ok(tx.serialize().length <= 1232);
  tx.sign([w.admin]);
  w.sendSigned(tx);
  const cfg = decodeConfig(w.info(configPda())!.data);
  assert.equal(cfg.latestTournament, 1n);
  assert.equal(cfg.usdcMint.toBase58(), w.usdcMint.toBase58());
  assert.equal(cfg.purchaseFeeBps, 1500);
  assert.equal(cfg.cashoutFeeBps, 500);
  const t = decodeTournament(w.info(tournamentPda(1n))!.data);
  assert.equal(t.end - t.start, 3600);
  assert.equal(decodeTournamentState(tournamentPda(1n), w.info(tournamentPda(1n))!.data).rules.prize.smallPrize, 25_000_000n);
  const reserve = w.info(reservePda())!;
  const mint = w.info(usdoMintPda())!;
  assert.deepEqual(checkReserve(reserve, mint, w.usdcMint), { reserve: 0n, supply: 0n });
  assert.throws(() => checkReserve(null, mint, w.usdcMint), /Reserve/);
  assert.throws(() => checkReserve(reserve, null, w.usdcMint), /USDO/);
  mint.data.writeBigUInt64LE(1n, 36);
  assert.throws(() => checkReserve(reserve, mint, w.usdcMint), /below/);
  reserve.data.writeBigUInt64LE(2n, 64);
  assert.deepEqual(checkReserve(reserve, mint, w.usdcMint), { reserve: 2n, supply: 1n });
  reserve.data.fill(0, 0, 32);
  assert.throws(() => checkReserve(reserve, mint, w.usdcMint), /Reserve/);
});

it("sets the small prize for the next Tournament only, keeping every other setting, the KYC key and the fee account", { skip: !coreBuilt() }, () => {
  const w = CoreSvm.beforeSetup();
  const setup = devnetSetup(w.admin.publicKey, w.kyc.publicKey, w.blockhash(), w.usdcMint);
  setup.sign([w.admin]);
  w.sendSigned(setup);
  const before = readConfigSettings(w.info(configPda()));

  const stranger = Keypair.generate();
  assert.throws(() => setSmallPrize(w.info(configPda()), stranger.publicKey, 30_000_000n, w.blockhash()), /admin/);
  const tx = setSmallPrize(w.info(configPda()), w.admin.publicKey, 30_000_000n, w.blockhash());
  tx.sign([w.admin]);
  w.sendSigned(tx);

  const after = readConfigSettings(w.info(configPda()));
  assert.deepEqual(after, { ...before, settings: { ...before.settings, prize_rules: { ...before.settings.prize_rules, small_prize: 30_000_000n } } });
  assert.equal(decodeTournamentState(tournamentPda(1n), w.info(tournamentPda(1n))!.data).rules.prize.smallPrize, 25_000_000n, "an open Tournament keeps the rules it opened with");
});

it("sets up without a Tournament when asked, so listings and the sponsor go in before the hour starts; Tournament 1 opens later", { skip: !coreBuilt() }, () => {
  const w = CoreSvm.beforeSetup();
  const tx = devnetSetup(w.admin.publicKey, w.kyc.publicKey, w.blockhash(), w.usdcMint, { tournament: false });
  tx.sign([w.admin]);
  w.sendSigned(tx);
  assert.equal(decodeConfig(w.info(configPda())!.data).latestTournament, 0n);
  assert.equal(w.info(tournamentPda(1n)), null);
  const open = openFirstTournament(w.admin.publicKey, w.blockhash());
  open.sign([w.admin]);
  w.sendSigned(open);
  assert.equal(decodeConfig(w.info(configPda())!.data).latestTournament, 1n);
  const t = decodeTournament(w.info(tournamentPda(1n))!.data);
  assert.equal(t.end - t.start, 3600);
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
  const tx = devnetSetup(admin.publicKey, signer.publicKey, lifetime.blockhash, Keypair.generate().publicKey);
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

it("setup uses the selected test mint", { skip: !coreBuilt() }, () => {
  const w = CoreSvm.beforeSetup();
  const tx = devnetSetup(w.admin.publicKey, w.kyc.publicKey, w.blockhash(), w.usdcMint);
  tx.sign([w.admin]);
  w.sendSigned(tx);
  assert.ok(decodeConfig(w.info(configPda())!.data).usdcMint.equals(w.usdcMint));
});

it("creates six-decimal test USDC and mints to the recipient ATA", { skip: !coreBuilt() }, async () => {
  const { createTestUsdc, mintTestUsdc, units } = await import("./paid-devnet.ts");
  const { ataOf, tokenAmount } = await import("../../app/src/lib/chain/core/token.ts");
  const w = CoreSvm.beforeSetup();
  const mint = Keypair.generate();
  const to = Keypair.generate().publicKey;
  const { compileTx } = await import("../../app/src/lib/chain/tx-fit.ts");
  const tx = compileTx(w.admin.publicKey, w.blockhash(), createTestUsdc(w.admin.publicKey, mint.publicKey, 2_000_000), { units: 200_000 });
  tx.sign([w.admin, mint]);
  w.sendSigned(tx);
  const data = w.info(mint.publicKey)!.data;
  assert.equal(data[44], 6);
  assert.ok(data.subarray(4, 36).equals(w.admin.publicKey.toBuffer()));
  w.send(mintTestUsdc(w.admin.publicKey, mint.publicKey, to, units("180.000001", 6)), w.admin);
  assert.equal(tokenAmount(w.info(ataOf(to, mint.publicKey))), 180000001n);
  for (const bad of ["0", "-2", "1e6", "0.0000001", "18446744073710"]) assert.throws(() => units(bad, 6));
});

it("initializes, verifies and funds SponsorState for rent repayment", { skip: !coreBuilt() }, async () => {
  const { sponsorInstructions, checkSponsor } = await import("./sponsor-init.ts");
  const { sponsorPda } = await import("../../app/src/lib/chain/core/pdas.ts");
  const { createAccountIx } = await import("../../app/src/lib/chain/core/ix.ts");
  const w = CoreSvm.create();
  const admin = w.admin.publicKey;
  const settings = { relayer: admin, accounts_cap: 3000000000n, profiles_cap: 1000000000n };
  const info = () => w.info(sponsorPda());
  w.send(sponsorInstructions(admin, info(), settings), w.admin);
  checkSponsor(info(), settings);
  assert.throws(() => sponsorInstructions(admin, info(), settings), /exists/);
  const rent = info()!.lamports;
  const create = () => createAccountIx(Keypair.generate().publicKey, admin, true);
  assert.throws(() => w.send([create()], w.admin));
  w.send(sponsorInstructions(admin, info(), undefined, 100000000n), w.admin);
  assert.equal(info()!.lamports, rent + 100000000);
  w.send([create()], w.admin);
  assert.ok(info()!.lamports < rent + 100000000);
  assert.throws(() => checkSponsor(info(), settings), /accounts_spent/);
});

it("defaults to unsigned sponsor simulation using the Config admin", { skip: !coreBuilt() }, async (t) => {
  const { Connection } = await import("@solana/web3.js");
  const { clusterOf } = await import("./cli-args.ts");
  const w = CoreSvm.create();
  const rpc = Connection.prototype;
  t.mock.method(rpc, "getGenesisHash", async () => clusterOf("test").solana.genesisHash);
  t.mock.method(rpc, "getMultipleAccountsInfo", w.reader().getMultipleAccountsInfo);
  t.mock.method(rpc, "getAccountInfo", async () => null);
  t.mock.method(rpc, "getLatestBlockhash", async () => ({ blockhash: w.blockhash(), lastValidBlockHeight: 100 }));
  const simulate = t.mock.method(rpc, "simulateTransaction", async () => ({ value: { err: null, logs: [] } }));
  const send = t.mock.method(rpc, "sendTransaction", async () => { throw new Error("Unexpected send"); });
  t.mock.method(console, "log", () => {});
  const argv = process.argv;
  try {
    process.argv = [process.execPath, "sponsor-init-cli", "--relayer", w.kyc.publicKey.toBase58(), "--accounts-cap-sol", "3", "--profiles-cap-sol", "1"];
    await import("./sponsor-init-cli.ts");
    assert.equal(simulate.mock.callCount(), 1);
    assert.equal(send.mock.callCount(), 0);
    const [tx, options] = simulate.mock.calls[0].arguments;
    assert.ok(tx);
    assert.deepEqual(options, { sigVerify: false });
    assert.ok(tx.message.staticAccountKeys[0].equals(w.admin.publicKey));
    assert.ok(tx.signatures[0].every(b => b === 0));
  } finally {
    process.argv = argv;
  }
});

it("refuses setup without --usdc-mint before loading keys or contacting RPC", async () => {
  const argv = process.argv;
  try {
    process.argv = [process.execPath, "paid-devnet-cli", "--send", "--keypair", "unused", "--kyc", Keypair.generate().publicKey.toBase58()];
    await assert.rejects(import("./paid-devnet-cli.ts"), /--usdc-mint/);
  } finally {
    process.argv = argv;
  }
});

it("refuses --small-prize with setup flags or a bad amount before loading keys or contacting RPC", async () => {
  const argv = process.argv;
  const cli = "./paid-devnet-cli.ts";
  try {
    process.argv = [process.execPath, "paid-devnet-cli", "--small-prize", "25", "--kyc", Keypair.generate().publicKey.toBase58()];
    await assert.rejects(import(`${cli}?setup-flags`), /--small-prize takes/);
    process.argv = [process.execPath, "paid-devnet-cli", "--small-prize", "25.0000001"];
    await assert.rejects(import(`${cli}?precision`), /precision/);
  } finally {
    process.argv = argv;
  }
});
