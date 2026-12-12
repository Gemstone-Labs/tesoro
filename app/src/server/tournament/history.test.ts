import * as anchor from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import coreIdl from "../../lib/chain/idl/tesoro_core.json";
import { CORE_ID, tournamentPda } from "../../lib/chain/core/pdas";
import type { TxpRecordState } from "../../lib/chain/core/tournament-state";
import { testDb } from "../history/test-db";
import { indexTournament, keepSealedRecords, keptRecords, prizesOf, tournamentEvents, tournamentEventsOfLogs, tournamentScan, type TournamentChain } from "./history";

const idl = coreIdl as anchor.Idl;
const types = new anchor.BorshCoder(idl).types;
const CORE = CORE_ID.toBase58();
const OTHER = Keypair.generate().publicKey.toBase58();
const TOKEN = "TokenkegQfeZyiNwAJbNbGqPFXCWuBvf9Ss623VQ5DA";

/** The "Program data:" line tesoro_core's `emit!` prints for an event. */
function data(name: string, fields: Record<string, unknown>): string {
  const disc = idl.events!.find((e) => e.name === name)!.discriminator;
  return "Program data: " + Buffer.concat([Buffer.from(disc), types.encode(name, fields)]).toString("base64");
}
const bn = (v: number | bigint) => new anchor.BN(v.toString());
const ana = Keypair.generate().publicKey;
const ben = Keypair.generate().publicKey;
const paid = (prize: number, account: PublicKey, toRollover = false) => data("SmallPrizePaid", { n: bn(3), prize, point: bn(prize * 10), account, amount: bn(100_000_000), to_rollover: toRollover });

/** One transaction's logs: a compute-budget instruction, then core's `ixs`, each with its own lines. */
const logs = (...ixs: string[][]) => [
  "Program ComputeBudget111111111111111111111111111111 invoke [1]",
  "Program ComputeBudget111111111111111111111111111111 success",
  ...ixs.flatMap((lines) => [`Program ${CORE} invoke [1]`, "Program log: Instruction: PaySmall", ...lines, `Program ${CORE} consumed 30000 of 200000 compute units`, `Program ${CORE} success`]),
];

describe("Tournament events from logs", () => {
  it("keeps every event tesoro_core logged, by instruction position", () => {
    const { events, truncated } = tournamentEventsOfLogs(logs([paid(0, ana)], [paid(1, ben), paid(2, ana, true)]));
    expect(truncated).toBe(false);
    expect(events.map((e) => [e.name, e.ix, e.seq, e.payload.prize, e.payload.account])).toEqual([
      ["SmallPrizePaid", 1, 0, 0, ana.toBase58()],
      ["SmallPrizePaid", 2, 0, 1, ben.toBase58()],
      ["SmallPrizePaid", 2, 1, 2, ana.toBase58()],
    ]);
    expect(events[0].n).toBe(3n);
    expect(events[2].payload).toMatchObject({ point: "20", amount: "100000000", to_rollover: true });
  });

  it("ignores the same bytes logged by any other program, including one core called", () => {
    const forged = [`Program ${OTHER} invoke [1]`, paid(0, ana), `Program ${OTHER} success`];
    const insideCpi = [`Program ${CORE} invoke [1]`, `Program ${TOKEN} invoke [2]`, paid(1, ana), `Program ${TOKEN} success`, paid(2, ben), `Program ${CORE} success`];
    const { events } = tournamentEventsOfLogs([...forged, ...insideCpi]);
    expect(events.map((e) => [e.ix, e.payload.prize])).toEqual([[1, 2]]);
  });

  it("decodes enums and byte arrays, and says when the runtime cut the logs", () => {
    const randomness = Array.from({ length: 32 }, (_, i) => i);
    const { events, truncated } = tournamentEventsOfLogs([`Program ${CORE} invoke [1]`, data("DrawAsked", { n: bn(3), window: bn(24), provider: { Orao: {} } }), data("TournamentDrawn", { n: bn(3), randomness }), "Log truncated"]);
    expect(truncated).toBe(true);
    expect(events.map((e) => e.payload)).toEqual([
      { n: "3", window: "24", provider: "orao" },
      { n: "3", randomness: Buffer.from(randomness).toString("hex") },
    ]);
  });
});

describe("indexing a Tournament", () => {
  function chain(txs: { signature: string; logs: string[]; err?: unknown }[]): TournamentChain & { asked: (string | null)[] } {
    const asked: (string | null)[] = [];
    return {
      asked,
      async signatures(address, until) {
        expect(address.equals(tournamentPda(3n))).toBe(true);
        asked.push(until);
        const newestFirst = [...txs].reverse().map((t) => t.signature);
        return until ? newestFirst.slice(0, newestFirst.indexOf(until)) : newestFirst;
      },
      async transaction(signature) {
        const t = txs.find((x) => x.signature === signature)!;
        return { slot: txs.indexOf(t) + 100, blockTime: 1_000 + txs.indexOf(t), err: t.err ?? null, logs: t.logs };
      },
    };
  }

  it("stores each event once, resumes after the newest transaction read, and finishes", async () => {
    const { rpc } = await testDb();
    const txs = [
      { signature: "s1", logs: logs([paid(0, ana)]) },
      { signature: "s2", logs: logs([paid(1, ben)]), err: { InstructionError: [1, "x"] } },
      { signature: "s3", logs: logs([paid(1, ben), paid(2, ana)]) },
    ];
    const c = chain(txs);
    expect(await indexTournament(c, rpc, 3n, { finished: false })).toBe(3);
    expect((await tournamentScan(rpc, 3n)).newest).toBe("s3");
    expect(await indexTournament(c, rpc, 3n, { finished: false })).toBe(0);
    expect(c.asked).toEqual([null, "s3"]);

    txs.push({ signature: "s4", logs: logs([data("TournamentRolledOver", { n: bn(3), amount: bn(5) })]) });
    expect(await indexTournament(c, rpc, 3n, { finished: true })).toBe(1);
    expect((await tournamentScan(rpc, 3n)).done).toBe(true);
    expect(await indexTournament(c, rpc, 3n, { finished: true })).toBe(0);
    expect(c.asked).toEqual([null, "s3", "s3"]);

    const stored = await tournamentEvents(rpc, 3n);
    expect(stored.map((e) => [e.signature, e.ix, e.seq, e.name])).toEqual([
      ["s1", 1, 0, "SmallPrizePaid"],
      ["s3", 1, 0, "SmallPrizePaid"],
      ["s3", 1, 1, "SmallPrizePaid"],
      ["s4", 1, 0, "TournamentRolledOver"],
    ]);
    expect((await prizesOf(rpc, ana.toBase58())).map((p) => [p.n, p.kind, p.prize, p.signature])).toEqual([
      [3n, "small-paid", 2, "s3"],
      [3n, "small-paid", 0, "s1"],
    ]);
  });

  it("stops at a transaction not readable yet and keeps its place", async () => {
    const { rpc } = await testDb();
    const c = chain([{ signature: "s1", logs: logs([paid(0, ana)]) }]);
    c.transaction = async () => null;
    await expect(indexTournament(c, rpc, 3n, { finished: true })).rejects.toThrow(/not readable yet/);
    expect(await tournamentScan(rpc, 3n)).toEqual({ newest: null, done: false, records: null });
  });

  it("keeps the sealed records once, with u64 values whole", async () => {
    const { rpc } = await testDb();
    const big = 2n ** 60n;
    const rec = (account: PublicKey, txp: bigint, sealedStart: bigint, excluded = false): TxpRecordState => ({ address: Keypair.generate().publicKey, n: 3n, account, txp, sealedStart, sealed: true, excluded, payer: ana });
    const rows = [rec(ben, 7n, big), rec(ana, big, 0n, true)];
    expect(await keepSealedRecords(rpc, 3n, rows)).toBe(2);
    expect(await keepSealedRecords(rpc, 3n, rows)).toBe(2);
    expect((await tournamentScan(rpc, 3n)).records).toBe(2);
    expect((await keptRecords(rpc, 3n)).map((r) => [r.account, r.txp, r.sealedStart, r.excluded])).toEqual([
      [ana.toBase58(), big, 0n, true],
      [ben.toBase58(), 7n, big, false],
    ]);
  });
});
