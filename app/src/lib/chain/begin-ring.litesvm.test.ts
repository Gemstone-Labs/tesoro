/**
 * `begin_match` on a reused table, executed: each Game's real chain client builds the transaction, and LiteSVM runs that
 * exact transaction against the Game's program.
 *
 * Needs the built Game programs (`pnpm build:programs --throwaway-keys`): `target/deploy/<game>.so`, or the directory in
 * TABLE_SO_DIR. A Game whose program is missing is skipped.
 *
 * The accounts are stand-ins written straight into LiteSVM through each IDL's layout. Every address comes from a fixed
 * seed, so the compute the receipt scan costs (its PDA bump searches) is the same on every run.
 */
import { BN, BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { MAGIC_PROGRAM_ID, PERMISSION_PROGRAM_ID } from "@magicblock-labs/ephemeral-rollups-sdk";
import { Keypair, PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BlockBurstChain } from "../../games/block-puzzle/live-chain";
import { HoldemChain, keypairSigner } from "../../games/holdem/chain";
import { TradingDuelChain } from "../../games/trading-duel/chain";
import { VanguardChain } from "../../games/vanguard/chain";
import { settledPda } from "./basket";
import burstIdl from "./idl/block_puzzle.json";
import holdemIdl from "./idl/holdem.json";
import coreIdl from "./idl/tesoro_core.json";
import duelIdl from "./idl/trading_duel.json";
import vanguardIdl from "./idl/vanguard.json";

const SO_DIR = process.env.TABLE_SO_DIR ?? resolve(__dirname, "../../../../target/deploy");
const CORE = new PublicKey(coreIdl.address);
/** Accepts anything: `begin_match` only checks that the magic and permission programs are programs. */
const NOOP = resolve(__dirname, "../../games/railcar/test-programs/noop.so");

const NOW = 1_800_000_000;
const EPOCH = 8;
const SLOT_DONE = 2;
/** The one slot whose Match has a receipt; the other seven Matches' receipts were closed long ago. */
const ELIGIBLE = 7;
/** `table_kit`: a receipt frees a slot once it is this old. */
const RELEASE_DELAY = 60;

type Fields = Record<string, unknown>;
type Layout = { decode(b: Buffer): Fields; encode(v: Fields, b: Buffer): number };

const fixedKey = (label: string) => Keypair.fromSeed(createHash("sha256").update(label).digest()).publicKey;
const u16 = (n: number) => Buffer.from([n & 255, n >> 8]);
const u64 = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const pdaOf = (program: PublicKey, ...seeds: (string | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === "string" ? Buffer.from(s) : s)), program);

/** The eight historical devnet Match addresses in the Block Burst table 2/1 regression. */
const previousMatches = [
  "FYkxDhhZnn7yPVNutgzy7qLoMRKT7M52Pwa1gd4crbJL",
  "CFwrzpk3GeDtu9jjiSVEkUfhDaTxHjXEHhZxeFj5JrD7",
  "8qj5GBn7JZDDa9JUokssdxf4YrYZymFBG4CUaSXP2aZu",
  "D4dBtbU5J14q9rQHq4gwTbUqjBMnEM1cErWRq8eQUhSm",
  "9XEiYN7sR9yhx6Wkuq8RYsmS5sL8Vuy6XbvAGibrHzkt",
  "556wVJbW9i1oP5Ju6hrdfVh9iSG6CnKsJvknbzibk6xo",
  "Cf6jSEa8ab6GzXJ8JTsUzz4JcwX9cbDWbSQczpgQWfwi",
  "DCPzHwKqhJjX2XqopCp4j1eejWNWhtUPcyD2CEq7Xj8J",
].map((address) => new PublicKey(address));

/** An account of `idl`'s type `name`: all zeros, then `fields` on top. */
function account(idl: unknown, name: string, fields: Fields): Buffer {
  const coder = new BorshAccountsCoder(idl as Idl);
  const { layout } = (coder as unknown as { accountLayouts: Map<string, { layout: Layout }> }).accountLayouts.get(name)!;
  const out = Buffer.alloc(16_384);
  const value = { ...layout.decode(Buffer.alloc(16_384)), ...fields };
  const len = layout.encode(value, out);
  return Buffer.concat([coder.accountDiscriminator(name), out.subarray(0, len)]);
}

interface Game {
  name: string;
  so: string;
  idl: { address: string };
  chain(): object;
  /** Seat records `begin_match` loads, beside the table. */
  seats(table: PublicKey): { name: string; seeds: (string | Uint8Array)[] }[];
  /** The table's phase before the first Match, after the Match began, and after one finished. */
  idle: number;
  begun: number;
  over: number;
}

const seat = (name: string, prefix: string, table: PublicKey, n: number) => ({ name, seeds: [prefix, table.toBuffer(), Uint8Array.of(n)] });

const GAMES: Game[] = [
  { name: "Hold'em", so: "holdem", idl: holdemIdl, chain: () => new HoldemChain(holdemIdl as never, coreIdl), seats: (t) => [seat("Hole", "hole", t, 0), seat("Hole", "hole", t, 1)], idle: 0, begun: 1, over: 3 },
  { name: "Trading Duel", so: "trading_duel", idl: duelIdl, chain: () => new TradingDuelChain(duelIdl as never, coreIdl), seats: () => [], idle: 0, begun: 1, over: 3 },
  {
    name: "Vanguard",
    so: "vanguard",
    idl: vanguardIdl,
    chain: () => new VanguardChain(vanguardIdl as never, coreIdl),
    seats: (t) => [seat("Army", "army", t, 0), seat("Army", "army", t, 1), { name: "Battle", seeds: ["battle", t.toBuffer()] }, { name: "VanguardConfig", seeds: ["config"] }],
    idle: 0,
    begun: 1,
    over: 3,
  },
  {
    name: "Block Burst",
    so: "block_puzzle",
    idl: burstIdl,
    chain: () => new BlockBurstChain(burstIdl as never, coreIdl),
    seats: (t) => [seat("Board", "board", t, 0), seat("Board", "board", t, 1), { name: "Vault", seeds: ["vault", t.toBuffer()] }],
    idle: 0,
    begun: 1,
    over: 4,
  },
];

interface Receipt {
  /** The Match whose receipt address the account sits at. */
  at: PublicKey;
  /** The Match the receipt's body names. */
  names: PublicKey;
  owner: PublicKey;
  writtenAt: number;
}

/**
 * A table and the Match assigned to it. `reused`: all eight result slots hold finished Matches, the table still shows the
 * last one, and the new Match is assigned one epoch ahead. `fresh`: a table no Match has used.
 */
async function world(game: Game, kind: "reused" | "fresh", receipt?: (eligible: PublicKey) => Partial<Receipt>) {
  const { LiteSVM, FeatureSet } = await import("litesvm");
  const program = new PublicKey(game.idl.address);
  const svm = new LiteSVM().withFeatureSet(FeatureSet.allEnabled()).withSysvars().withBuiltins().withDefaultPrograms().withSigverify(false).withBlockhashCheck(false);
  svm.addProgram(program.toBase58() as never, readFileSync(join(SO_DIR, `${game.so}.so`)));
  for (const id of [MAGIC_PROGRAM_ID, PERMISSION_PROGRAM_ID]) svm.addProgram(id.toBase58() as never, readFileSync(NOOP));
  const clock = svm.getClock();
  clock.unixTimestamp = BigInt(NOW);
  clock.slot = 1_000n;
  svm.setClock(clock);
  const put = (address: PublicKey, owner: PublicKey, data: Buffer) =>
    svm.setAccount({ address: address.toBase58() as never, lamports: 1_000_000_000n as never, data, programAddress: owner.toBase58() as never, executable: false, space: BigInt(data.length) });

  const old = previousMatches;
  const opener = fixedKey(`${game.so} opener`);
  const matchNo = 9;
  const [tesoroMatch, matchBump] = pdaOf(CORE, "match", opener.toBuffer(), u64(matchNo));
  const [table, tableBump] = pdaOf(program, "table", u16(0), u16(2));
  const [assignment, assignBump] = pdaOf(program, "assign", tesoroMatch.toBuffer());
  const players = [opener, fixedKey(`${game.so} joiner`)];
  const epoch = kind === "reused" ? EPOCH : 0;

  const free = { state: 0, match_key: PublicKey.default, epoch: new BN(0), outcome: 0, at: new BN(0) };
  const done = (m: PublicKey, i: number) => ({ state: SLOT_DONE, match_key: m, epoch: new BN(i), outcome: 1, at: new BN(NOW - 3_600 + i) });
  const ring = kind === "reused" ? old.map(done) : old.map(() => free);
  const logs = game.so === "block_puzzle" ? { logs: Array.from({ length: 8 }, () => blankType(burstIdl, "RunLog")) } : {};
  put(
    table,
    program,
    account(game.idl, "Table", {
      bump: tableBump,
      generation: 0,
      index: 2,
      epoch: new BN(kind === "reused" ? EPOCH - 1 : 0),
      phase: kind === "reused" ? game.over : game.idle,
      ...(game.so === "trading_duel" ? {} : { seats_created: true }),
      tesoro_match: kind === "reused" ? old[ELIGIBLE] : PublicKey.default,
      slot: kind === "reused" ? ELIGIBLE : 0,
      over_at: new BN(kind === "reused" ? NOW - 600 : 0),
      ring: { slots: ring },
      ...logs,
    }),
  );
  put(assignment, program, account(game.idl, "Assignment", { bump: assignBump, tesoro_match: tesoroMatch, generation: 0, index: 2, epoch: new BN(epoch), players, signers: players, start_deadline: new BN(NOW + 300), payer: opener }));

  const record = blankType(coreIdl, "MatchRecord");
  put(tesoroMatch, CORE, account(coreIdl, "MatchState", { bump: matchBump, inner: { ...record, id: { opener: [...opener.toBytes()], n: new BN(matchNo) }, game: [...program.toBytes()], stage: { Active: {} } } }));

  const [sponsor, sponsorBump] = pdaOf(program, "sponsor");
  put(sponsor, program, account(game.idl, "Sponsor", { bump: sponsorBump }));
  const seatCount = new Map<string, number>();
  for (const s of game.seats(table)) {
    const [address, bump] = pdaOf(program, ...s.seeds);
    const n = seatCount.get(s.name) ?? 0;
    seatCount.set(s.name, n + 1);
    // `status` 3: the finished Battle a reset forgets (`vanguard::STATUS_OVER`).
    put(address, program, account(game.idl, s.name, { bump, ...(s.name === "Battle" ? { status: 3 } : {}) }));
  }

  const eligible: Receipt = { at: old[ELIGIBLE], names: old[ELIGIBLE], owner: CORE, writtenAt: NOW - RELEASE_DELAY, ...receipt?.(old[ELIGIBLE]) };
  if (kind === "reused") {
    put(settledPda(eligible.at), eligible.owner, account(coreIdl, "SettlementReceipt", { match_key: eligible.names, receipt: { ...blankType(coreIdl, "Receipt"), at: new BN(eligible.writtenAt) } }));
  }

  /** The instructions the Game's client hands its rollup sender. */
  const build = async () => {
    const chain = game.chain();
    let sent: TransactionInstruction[] = [];
    Object.assign(chain, {
      sendTee: async (_step: string, ixs: TransactionInstruction[]) => ((sent = ixs), "sig"),
      readConfig: async () => ({ teeValidator: fixedKey("tee validator"), oracleQueue: fixedKey("oracle queue") }),
    });
    const payer = Keypair.fromSeed(createHash("sha256").update("begin payer").digest());
    const a = { address: assignment, tesoroMatch, generation: 0, index: 2, epoch, startDeadline: NOW + 300, payer: opener, players, speed: 0, asset: {} };
    const t = {
      seatsOpen: false,
      tesoroMatch: kind === "reused" ? old[ELIGIBLE] : PublicKey.default,
      ring: ring.map((s) => ({ state: s.state, tesoroMatch: s.match_key })),
    };
    await (chain as { beginMatch(p: unknown, a: unknown, t: unknown): Promise<string> }).beginMatch(keypairSigner(payer), a, t);
    return { payer, ixs: sent };
  };

  const send = async (payer: Keypair, ixs: TransactionInstruction[]) => {
    const { address, getTransactionDecoder } = await import("@solana/kit");
    svm.airdrop(address(payer.publicKey.toBase58()) as never, 10_000_000_000n as never);
    const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: PublicKey.default.toBase58() }).add(...ixs);
    const raw = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    const res = svm.sendTransaction(getTransactionDecoder().decode(raw) as never);
    const failed = "err" in res;
    const meta = failed ? (res as unknown as { meta(): { logs(): string[]; computeUnitsConsumed(): bigint } }).meta() : (res as unknown as { logs(): string[]; computeUnitsConsumed(): bigint });
    return { ok: !failed, logs: meta.logs().join("\n"), units: Number(meta.computeUnitsConsumed()) };
  };

  const readTable = () => {
    const data = Buffer.from((svm.getAccount(table.toBase58() as never) as unknown as { data: Uint8Array }).data);
    return new BorshAccountsCoder(game.idl as unknown as Idl).decode("Table", data) as { phase: number; epoch: BN; slot: number; tesoro_match: PublicKey; ring: { slots: { state: number; match_key: PublicKey }[] } };
  };

  return { build, send, readTable, tesoroMatch, old, eligibleReceipt: settledPda(old[ELIGIBLE]) };
}

function blankType(idl: unknown, name: string): Fields {
  const types = (idl as { types: unknown[] }).types;
  const probe = { address: (idl as { address: string }).address, metadata: { name: "probe", version: "0", spec: "0.1.0" }, instructions: [], accounts: [{ name, discriminator: [0, 0, 0, 0, 0, 0, 0, 0] }], types };
  const coder = new BorshAccountsCoder(probe as unknown as Idl);
  return (coder as unknown as { accountLayouts: Map<string, { layout: Layout }> }).accountLayouts.get(name)!.layout.decode(Buffer.alloc(16_384));
}

const withoutBudget = (ixs: TransactionInstruction[]) => ixs.filter((ix) => ix.programId.toBase58() !== "ComputeBudget111111111111111111111111111111");

for (const game of GAMES) {
  describe.skipIf(!existsSync(join(SO_DIR, `${game.so}.so`)))(`${game.name}: begin_match as the client builds it`, () => {
    it("frees the one eligible slot of a full ring and starts the new Match; the default 200,000 CU does not get there", async () => {
      const stuck = await world(game, "reused");
      const built = await stuck.build();
      const starved = await stuck.send(built.payer, withoutBudget(built.ixs));
      expect(starved.ok).toBe(false);
      expect(starved.logs).toMatch(/exceeded CUs meter|Computational budget exceeded/);
      expect(starved.units).toBeGreaterThanOrEqual(199_000);

      const w = await world(game, "reused");
      const { payer, ixs } = await w.build();
      const named = ixs.at(-1)!.keys.slice(-8);
      expect(named.map((k) => k.pubkey.toBase58()).sort()).toEqual(w.old.map((m) => settledPda(m).toBase58()).sort());
      const res = await w.send(payer, ixs);
      expect(res.ok, res.logs).toBe(true);
      console.log(`${game.name}: full-ring start used ${res.units} CU`);
      expect(res.units).toBeGreaterThan(200_000);

      const after = w.readTable();
      expect([after.phase, Number(after.epoch), after.slot]).toEqual([game.begun, EPOCH, ELIGIBLE]);
      expect(after.tesoro_match.toBase58()).toBe(w.tesoroMatch.toBase58());
      expect(after.ring.slots.map((s) => s.match_key.toBase58())).toEqual(w.old.map((m, i) => (i === ELIGIBLE ? w.tesoroMatch : m).toBase58()));
    });

    it.each<[string, (m: PublicKey) => Partial<Receipt>]>([
      ["written less than 60 s ago", () => ({ writtenAt: NOW - RELEASE_DELAY + 1 })],
      ["not owned by tesoro_core", () => ({ owner: fixedKey("someone else") })],
      ["naming another Match", () => ({ names: fixedKey("another match") })],
      ["of a Match the ring does not hold", () => ({ at: fixedKey("another match"), names: fixedKey("another match") })],
    ])("a receipt %s frees nothing", async (_why, receipt) => {
      const w = await world(game, "reused", receipt);
      const { payer, ixs } = await w.build();
      const res = await w.send(payer, ixs);
      expect(res.ok).toBe(false);
      expect(res.logs).toMatch(/RingFull/);
    });

    it("starts a fresh table by the ordinary path: no receipts, no compute budget", async () => {
      const w = await world(game, "fresh");
      const { payer, ixs } = await w.build();
      expect(ixs).toHaveLength(1);
      const res = await w.send(payer, ixs);
      expect(res.ok, res.logs).toBe(true);
      const after = w.readTable();
      expect([after.phase, after.slot, after.tesoro_match.toBase58()]).toEqual([game.begun, 0, w.tesoroMatch.toBase58()]);
    });
  });
}
