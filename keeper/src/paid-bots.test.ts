import railcarIdl from "../../app/src/lib/chain/idl/railcar.json" with { type: "json" };
import anchor from "@coral-xyz/anchor";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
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
  run(2n).saveSession(0, "verified-session");
  assert.equal(run(2n).session(0), "verified-session");
  assert.equal(run(2n).session(1), null);
  assert.equal(run(2n).paired(20n), 4);
  assert.equal(run(3n).paired(20n), 0);
  assert.equal(run(2n).matchNumber(1, 18n), 17n);
  assert.ok(run(2n).done("ride"));
  assert.ok(!run(3n).done("ride"));
  assert.ok(!botRun(dir, keys.slice().reverse(), keys[0], 2n).done("ride"));
  assert.equal(grandClaimPath(2n, 0), "/tournament/claim?n=2&prize=0");
  assert.equal(grandClaimPath(2n, 1), null);
});

it("rejects a second 16-Match rehearsal an hour later before buying", async () => {
  const { checkPairCapacity } = await import("./paid-bots.ts");
  const { encodeWith } = await import("../../app/src/lib/chain/core/idl-fixture.ts");
  const { CORE_ID, pairPda } = await import("../../app/src/lib/chain/core/pdas.ts");
  const opener = Keypair.generate().publicKey;
  const joiner = Keypair.generate().publicKey;
  const start = 1800000000;
  const data = await encodeWith("PairState", { opener, joiner, count: 16, window_start: new anchor.BN(start) });
  const read = async (key: typeof opener) => key.equals(pairPda(opener, joiner)) ? { owner: CORE_ID, data } : null;
  await checkPairCapacity(read, opener, joiner, start, 0);
  await assert.rejects(checkPairCapacity(read, opener, joiner, start + 3600, 16), /4.*16.*fresh wallets/);
  await checkPairCapacity(read, opener, joiner, start + 3600, 4);
  await checkPairCapacity(read, joiner, opener, start + 3600, 16);
  await checkPairCapacity(read, opener, joiner, start + 86400, 16);
});

it("guide creates and funds test USDC and pins every rehearsal action including the grand claim", async () => {
  const { readFileSync } = await import("node:fs");
  const guide = readFileSync(new URL("../../docs/deployments.md", import.meta.url), "utf8").split("## Paid entry 05 · Devnet rehearsal")[1].split("\n## ")[0];
  const setup = guide.split("\n").find(line => line.includes("paid-devnet-cli.ts --send"));
  assert.match(setup ?? "", /--usdc-mint "\$USDC_MINT"/);
  for (const cmd of ["--create-test-usdc", "--mint-test-usdc", "sponsor-init-cli.ts --send", "--fund", "--claim-grand"]) assert.ok(guide.includes(cmd), cmd);
  assert.ok(!guide.includes("4zMMC9"));
  for (const line of guide.split("\n").filter(l => /(?:paid-bots-cli.ts|paid-play.mjs) --send/.test(l))) assert.match(line, /--tournament "\$TOURNAMENT"/);
});

it("a settled ride without the local success marker cannot board another car", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { botRun } = await import("./paid-bots.ts");
  const { CORE_ID, matchPda, receiptPda } = await import("../../app/src/lib/chain/core/pdas.ts");
  const { encodeWith } = await import("../../app/src/lib/chain/core/idl-fixture.ts");
  const keys = Array.from({ length: 5 }, () => Keypair.generate().publicKey);
  const dir = mkdtempSync(join(tmpdir(), "tesoro-ride-"));
  const run = () => botRun(dir, keys, keys[0], 2n);
  const match = matchPda(keys[0], 16n);
  const car = { carNo: "23", table: 1, match: match.toBase58(), matchKey: keys[0] + "-16" };
  run().startRide(car);
  const resumed = run();
  assert.equal(resumed.done("ride"), false);
  assert.deepEqual(resumed.ride(), car);
  assert.throws(() => resumed.startRide({ ...car, carNo: "24" }));
  const { recoverRide } = await import("./paid-ride.ts");
  const data = await encodeWith("SettlementReceipt", { match_key: match });
  const info = { owner: CORE_ID, data, lamports: 1, executable: false, rentEpoch: 0 };
  const read = { many: async (addresses: typeof keys) => addresses.map(k => k.equals(receiptPda(match)) ? info : null) };
  await assert.rejects(recoverRide(read, car, keys, 2n, 100, resumed.boarding), /participation/);
  const { carLen, carFieldAt, seatPagePda } = await import("../../app/src/lib/chain/many-seat.ts");
  const { RAILCAR_PROGRAM_ID } = await import("../../app/src/games/railcar/chain.ts");
  const record = Buffer.alloc(carLen());
  keys[0].toBuffer().copy(record, carFieldAt("opener"));
  RAILCAR_PROGRAM_ID.toBuffer().copy(record, carFieldAt("game"));
  record.writeBigUInt64LE(16n, carFieldAt("n"));
  record[carFieldAt("seated")] = 5;
  record[carFieldAt("pages")] = 1;
  const page = Buffer.alloc(880);
  match.toBuffer().copy(page, 8);
  for (const [i, player] of keys.entries()) {
    page[80 + i * 80] = 1;
    player.toBuffer().copy(page, 96 + i * 80);
  }
  const live = { many: async (addresses: PublicKey[]) => addresses.map(k => {
    if (k.equals(match)) return { ...info, data: record };
    if (k.equals(seatPagePda(match, 0))) return { ...info, data: page };
    return null;
  }) };
  // A seat can land between RPC reads. The car, pages and receipt must come from one bank.
  const snapshot = { many: async (addresses: PublicKey[]) => {
    assert.ok(addresses.some(k => k.equals(match)) && addresses.some(k => k.equals(seatPagePda(match, 0))) &&
      addresses.some(k => k.equals(receiptPda(match))), "mixed boarding snapshots");
    return live.many(addresses);
  } };
  assert.equal((await recoverRide(snapshot, car, keys, 2n, 100, resumed.boarding)).kind, "resume");
  // A new process can still verify the same five riders after the keeper closes all seat pages.
  assert.equal((await recoverRide(read, car, keys, 2n, 100, run().boarding)).kind, "settled");
  await assert.rejects(recoverRide(read, car, keys.slice().reverse(), 2n, 100, run().boarding), /different ride/);
  await assert.rejects(recoverRide({ many: async () => [null] }, car, keys, 2n, 100), /unconfirmed/);
});

it("recovers partial boarding only while the saved car is still taking seats", async () => {
  const { planRide, recoverRide } = await import("./paid-ride.ts");
  const { CORE_ID, matchPda } = await import("../../app/src/lib/chain/core/pdas.ts");
  const { carLen, carFieldAt, seatPagePda } = await import("../../app/src/lib/chain/many-seat.ts");
  const { configPda, carPda, RAILCAR_PROGRAM_ID } = await import("../../app/src/games/railcar/chain.ts");
  const keys = Array.from({ length: 5 }, () => Keypair.generate().publicKey);
  const match = matchPda(keys[0], 16n);
  const info = (data: Buffer, owner = CORE_ID) => ({ owner, data, lamports: 1, executable: false, rentEpoch: 0 });
  const rows = new Map<string, ReturnType<typeof info>>();
  const read = { many: async (addresses: typeof keys) => addresses.map(k => rows.get(String(k)) ?? null) };
  const coder = new anchor.BorshAccountsCoder(railcarIdl as unknown as anchor.Idl);
  async function queue(next: number, boarding: typeof match) {
    const data = await coder.encode("RailcarConfig", { bump: 1, operator: keys[0], next_car: new anchor.BN(next), tables: 2, boarding_match: boarding });
    rows.set(String(configPda()), info(data, RAILCAR_PROGRAM_ID));
  }
  await queue(23, PublicKey.default);
  const saved = await planRide(read, keys[0], 16n, 100);
  assert.equal(saved.match, String(match));
  assert.equal(saved.carNo, "23");
  await queue(24, match);
  const car = Buffer.alloc(carLen());
  keys[0].toBuffer().copy(car, carFieldAt("opener"));
  RAILCAR_PROGRAM_ID.toBuffer().copy(car, carFieldAt("game"));
  car.writeBigUInt64LE(16n, carFieldAt("n"));
  car.writeBigInt64LE(10000n, carFieldAt("deadline_abs"));
  car[carFieldAt("max_seats")] = 100;
  car[carFieldAt("pages")] = 1;
  car[carFieldAt("seated")] = 2;
  rows.set(String(match), info(car));
  const page = Buffer.alloc(880);
  match.toBuffer().copy(page, 8);
  for (const [i, player] of [keys[0], keys[3]].entries()) {
    page[80 + i * 80] = 1;
    player.toBuffer().copy(page, 96 + i * 80);
  }
  rows.set(String(seatPagePda(match, 0)), info(page));
  const carAccount = await coder.encode("Car", {
    bump: 1, car_no: new anchor.BN(23), tesoro_match: match, table: 1, tables: 2,
    opened_at: new anchor.BN(1), payer: keys[0], revealed: false,
  });
  rows.set(String(carPda(23)), info(carAccount, RAILCAR_PROGRAM_ID));
  assert.deepEqual(await planRide(read, keys[1], 0n, 100), saved);
  assert.deepEqual(await recoverRide(read, saved, keys, 2n, 100), { kind: "resume", seated: [true, false, false, true, false] });
  await queue(25, keys[4]);
  await assert.rejects(recoverRide(read, saved, keys, 2n, 100), /no longer takes/);
});

it("rejects a stranger's settlement after a crash before the first Board", async () => {
  const { recoverRide } = await import("./paid-ride.ts");
  const { CORE_ID, matchPda, receiptPda } = await import("../../app/src/lib/chain/core/pdas.ts");
  const { encodeWith } = await import("../../app/src/lib/chain/core/idl-fixture.ts");
  const accounts = Array.from({ length: 5 }, () => Keypair.generate().publicKey);
  const stranger = Keypair.generate().publicKey;
  const match = matchPda(stranger, 7n);
  const saved = { carNo: "30", table: 0, match: String(match), matchKey: stranger + "-7" };
  const data = await encodeWith("SettlementReceipt", { match_key: match });
  const receipt = { owner: CORE_ID, data, lamports: 1, executable: false, rentEpoch: 0 };
  const read = { many: async (keys: PublicKey[]) => keys.map(k => k.equals(receiptPda(match)) ? receipt : null) };
  await assert.rejects(recoverRide(read, saved, accounts, 2n, 100), /participation/);
});

it("plans car 22 after Table 1 passed over car 21 without reading its orphaned Match", async () => {
  const { planRide } = await import("./paid-ride.ts");
  const { passedOver21 } = await import("../../app/src/games/railcar/pass-over.fixture.ts");
  const { matchPda } = await import("../../app/src/lib/chain/core/pdas.ts");
  const f = await passedOver21();
  const expected = { carNo: "22", table: 0, match: String(matchPda(f.opener, 0n)), matchKey: f.opener + "-0" };
  const read = { many: async (keys: PublicKey[]) => {
    assert.ok(!keys.some(k => k.equals(f.match)), "Car 21 is closed");
    return f.many(keys);
  } };
  assert.deepEqual(await planRide(read, f.opener, 0n, 100), expected);
  await f.restoreCar();
  assert.deepEqual(await planRide(f, f.opener, 0n, 100), expected);
});

/** A stand-in for the rehearsal app's sponsor routes: builds relayer-paid messages, adds an operator-signed assignment to a join when it can. */
async function fakeSponsor(o: { tableOnJoin: boolean; paused?: boolean }) {
  const { createServer } = await import("node:http");
  const { TransactionInstruction, TransactionMessage, VersionedMessage, VersionedTransaction } = await import("@solana/web3.js");
  const { default: coreIdl } = await import("../../app/src/lib/chain/idl/tesoro_core.json", { with: { type: "json" } });
  const relayer = Keypair.generate().publicKey;
  const operator = Keypair.generate().publicKey;
  const nameOf = (data: Buffer) => coreIdl.instructions.find(i => Buffer.from(i.discriminator).equals(data.subarray(0, 8)))?.name ?? "assign";
  const calls: { route: string; step?: string; address?: string; names?: string[]; payers?: string[]; signed?: boolean }[] = [];
  const landed: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    const reply = (status: number, json: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    if (req.url === "/api/age") {
      calls.push({ route: "age", step: body.step, address: body.address });
      return reply(200, { confirmed: true });
    }
    if (req.url === "/api/sponsor") return reply(200, { relayer: relayer.toBase58(), paused: !!o.paused, low: false });
    if (req.url === "/api/sponsor/build" && body.step === "table") {
      calls.push({ route: "build", step: "table", address: body.address });
      landed.push("assign");
      return reply(200, { message: Buffer.from(new TransactionMessage({ payerKey: relayer, recentBlockhash: relayer.toBase58(), instructions: [] }).compileToV0Message().serialize()).toString("base64"), meta: "t", mac: "t" });
    }
    if (req.url === "/api/sponsor/build") {
      const intent = JSON.parse(body.intent);
      const ixs = intent.ixs.map((ix: { program: string; keys: { pubkey: string; signer: boolean; writable: boolean }[]; data: string }) => new TransactionInstruction({
        programId: new PublicKey(ix.program), data: Buffer.from(ix.data, "base64"),
        keys: ix.keys.map(k => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.signer, isWritable: k.writable })),
      }));
      const names = ixs.map((ix: InstanceType<typeof TransactionInstruction>) => nameOf(ix.data));
      calls.push({ route: "build", step: body.step, address: body.address, names, payers: ixs.map((ix: InstanceType<typeof TransactionInstruction>) => ix.keys[0].pubkey.toBase58()) });
      const join = names.includes("join_match");
      const assign = join && o.tableOnJoin;
      if (assign) ixs.push(new TransactionInstruction({ programId: ixs[0].keys[0].pubkey, keys: [{ pubkey: operator, isSigner: true, isWritable: true }], data: Buffer.alloc(20) }));
      const message = new TransactionMessage({ payerKey: relayer, recentBlockhash: relayer.toBase58(), instructions: ixs }).compileToV0Message();
      return reply(200, { message: Buffer.from(message.serialize()).toString("base64"), meta: join ? (assign ? "join+assign" : "join") : "open", mac: "m", ...(join && !assign ? { table: true } : {}) });
    }
    if (req.url === "/api/sponsor/submit") {
      const tx = VersionedTransaction.deserialize(Buffer.from(body.tx, "base64"));
      const keys = tx.message.staticAccountKeys;
      const required = tx.message.header.numRequiredSignatures;
      // Only the Player's slots are signed: the relayer (and the operator) sign on the server.
      const signed = keys.slice(0, required).every((k, i) => k.equals(relayer) || k.equals(operator) || tx.signatures[i].some(b => b !== 0));
      calls.push({ route: "submit", step: body.meta, signed });
      if (body.meta !== "t") landed.push(body.meta === "open" ? "open" : body.meta === "join+assign" ? "join+assign" : "join");
      VersionedMessage.deserialize(tx.message.serialize());
      return reply(200, { signature: `sig-${calls.length}` });
    }
    reply(404, { error: "not found", code: "error" });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  return { origin: `http://127.0.0.1:${port}`, relayer, calls, landed, close: () => new Promise(r => server.close(r)) };
}

it("pairs through the app's sponsor routes: the opener's open, then the join carrying its table", async () => {
  const { sponsoredPair, assignmentOf } = await import("./paid-bots.ts");
  const { matchPda, accountPda } = await import("../../app/src/lib/chain/core/pdas.ts");
  const bots: [Keypair, Keypair] = [Keypair.generate(), Keypair.generate()];
  const s = await fakeSponsor({ tableOnJoin: true });
  const match = matchPda(accountPda(bots[0].publicKey), 7n);
  try {
    const exists = async (key: PublicKey) =>
      key.equals(match) ? s.landed.includes("open") : key.equals(assignmentOf("holdem", match)) ? s.landed.includes("join+assign") : false;
    const r = await sponsoredPair({ origin: s.origin, bots, index: 4, n: 7n, from: "open", exists, waitMs: 1 });
    // Both wallets confirm they are 18 or older first: the server builds no entry without it.
    assert.deepEqual(s.calls.splice(0, 2).map(c => [c.route, c.step, c.address]), bots.map(b => ["age", "confirm", b.publicKey.toBase58()]));
    assert.deepEqual(s.calls.map(c => [c.route, c.step, c.names?.join() ?? ""]), [
      ["build", "build", "open_match"], ["submit", "open", ""], ["build", "build", "join_match"], ["submit", "join+assign", ""],
    ]);
    assert.equal(s.calls[0].address, bots[0].publicKey.toBase58());
    assert.equal(s.calls[2].address, bots[1].publicKey.toBase58());
    assert.deepEqual([s.calls[0].payers, s.calls[2].payers], [[s.relayer.toBase58()], [s.relayer.toBase58()]]);
    assert.ok(s.calls.filter(c => c.route === "submit").every(c => c.signed));
    assert.deepEqual(r, { match, open: "sig-4", join: "sig-6", table: assignmentOf("holdem", match) });
  } finally {
    await s.close();
  }
});

it("asks for the table when the join travelled alone, resumes a landed open, and stops on a paused sponsor", async () => {
  const { sponsoredPair, assignmentOf } = await import("./paid-bots.ts");
  const { matchPda, accountPda } = await import("../../app/src/lib/chain/core/pdas.ts");
  const bots: [Keypair, Keypair] = [Keypair.generate(), Keypair.generate()];
  const match = matchPda(accountPda(bots[0].publicKey), 3n);
  const s = await fakeSponsor({ tableOnJoin: false });
  try {
    const exists = async (key: PublicKey) => key.equals(match) || (key.equals(assignmentOf("block-puzzle", match)) && s.landed.includes("assign"));
    const r = await sponsoredPair({ origin: s.origin, bots, index: 0, n: 3n, from: "join", exists, waitMs: 1 });
    assert.deepEqual(s.calls.splice(0, 2).map(c => c.route), ["age", "age"]);
    assert.deepEqual(s.calls.map(c => [c.route, c.step]), [["build", "build"], ["submit", "join"], ["build", "table"], ["submit", "t"]]);
    assert.equal(s.calls[2].address, bots[1].publicKey.toBase58());
    assert.equal(r.open, null);
    // A join that landed untabled in an earlier run: only the table is asked for.
    s.calls.length = 0;
    s.landed.length = 0;
    assert.equal((await sponsoredPair({ origin: s.origin, bots, index: 0, n: 3n, from: "table", exists, waitMs: 1 })).join, null);
    assert.deepEqual(s.calls.map(c => [c.route, c.step]), [["build", "table"], ["submit", "t"]]);
  } finally {
    await s.close();
  }
  const untabled = await fakeSponsor({ tableOnJoin: false });
  try {
    const never = async (key: PublicKey) => key.equals(match);
    await assert.rejects(sponsoredPair({ origin: untabled.origin, bots, index: 0, n: 3n, from: "join", exists: never, waitMs: 1, tries: 2 }), /no table/);
  } finally {
    await untabled.close();
  }
  const paused = await fakeSponsor({ tableOnJoin: true, paused: true });
  try {
    await assert.rejects(sponsoredPair({ origin: paused.origin, bots, index: 0, n: 3n, from: "open", exists: async () => false, waitMs: 1 }), /paused/);
    assert.equal(paused.calls.length, 0);
  } finally {
    await paused.close();
  }
});

it("counts only the rounds this rehearsal pairs", async () => {
  const { checkPairCapacity, pairsNeeded } = await import("./paid-bots.ts");
  const { encodeWith } = await import("../../app/src/lib/chain/core/idl-fixture.ts");
  const { CORE_ID, pairPda } = await import("../../app/src/lib/chain/core/pdas.ts");
  assert.equal(pairsNeeded(16, 0, false), 16);
  assert.equal(pairsNeeded(4, 0, false), 4);
  assert.equal(pairsNeeded(4, 2, false), 2);
  assert.equal(pairsNeeded(4, 6, true), 1);
  assert.equal(pairsNeeded(4, 6, false), 0);
  assert.throws(() => pairsNeeded(17, 0, false), /1 to 16/);
  assert.throws(() => pairsNeeded(0, 0, false), /1 to 16/);
  const opener = Keypair.generate().publicKey;
  const joiner = Keypair.generate().publicKey;
  const start = 1800000000;
  const data = await encodeWith("PairState", { opener, joiner, count: 16, window_start: new anchor.BN(start) });
  const read = async (key: typeof opener) => key.equals(pairPda(opener, joiner)) ? { owner: CORE_ID, data } : null;
  await checkPairCapacity(read, opener, joiner, start + 60, pairsNeeded(4, 0, false));
  await assert.rejects(checkPairCapacity(read, opener, joiner, start + 60, pairsNeeded(5, 0, false)), /4.*need 5/);
});
