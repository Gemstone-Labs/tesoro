import { BN, BorshCoder, type Idl } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import railcarIdl from "@/lib/chain/idl/railcar.json";
import { RULES_CURRENT, ride } from "@/games/railcar/engine";
import { replayRide } from "@/games/railcar/replay";
import { amountText, bannerLine } from "@/lib/chain/history";
import { rideRecordOf } from "@/lib/chain/ride-history";
import { decodeMatchRecords, type InnerInstruction } from "./events";
import { ingestMatchRecords } from "./ingest";
import { accountHistory, matchPage, recentWins, winCard } from "./reads";
import { testDb } from "./test-db";
import type { Rpc } from "./rpc";

// A fresh in-process Postgres takes several seconds to start when the machine is busy.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const CORE = new PublicKey((coreIdl as { address: string }).address);
const RAILCAR = new PublicKey((railcarIdl as { address: string }).address);
const authorityOf = (program: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], program)[0];
const TAG = Buffer.from("e445a52e51cb9a1d", "hex");
const coders = new Map<string, BorshCoder>([
  [CORE.toBase58(), new BorshCoder(coreIdl as Idl)],
  [RAILCAR.toBase58(), new BorshCoder(railcarIdl as Idl)],
]);
const idls = new Map<string, Idl>([
  [CORE.toBase58(), coreIdl as Idl],
  [RAILCAR.toBase58(), railcarIdl as Idl],
]);

/** One event-CPI inner instruction as `program` emits it, under `authority` (its own event authority by default). */
function cpi(program: PublicKey, name: string, body: Record<string, unknown>, authority = authorityOf(program), as = program): InnerInstruction {
  const wire = (v: unknown): unknown => (typeof v === "bigint" ? new BN(v.toString()) : Array.isArray(v) ? v.map(wire) : v && typeof v === "object" && !(v instanceof PublicKey) && !(v instanceof Uint8Array) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, wire(x)])) : v);
  const bytes = coders.get(program.toBase58())!.types.encode(name, wire(body));
  const disc = Buffer.from((idls.get(program.toBase58()) as any).events.find((e: any) => e.name === name).discriminator);
  return { programId: as.toBase58(), accounts: [authority.toBase58()], data: Buffer.concat([TAG, disc, bytes]) };
}

const key = (seed: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : (seed * 13 + i) % 251)));
const [ANA, BEN, CY, DEE, EVE] = [11, 12, 13, 14, 15].map(key);
const OPENER = ANA;
const T0 = 1_762_000_000;
const MATCH = (n: number) => PublicKey.findProgramAddressSync([Buffer.from("v2"), Buffer.from("match"), OPENER.toBuffer(), new BN(n).toArrayLike(Buffer, "le", 8)], CORE)[0];

/** A draw whose wall stands at or after `minMs` under the current rules. */
function drawFrom(minMs: number): Uint8Array {
  for (let i = 1; i < 10_000; i++) {
    const d = Uint8Array.from({ length: 32 }, (_, k) => (i * 31 + k * 7) % 256);
    if (ride(d, { rules: RULES_CURRENT }).crashMs >= minMs) return d;
  }
  throw new Error("no draw");
}

interface Rider {
  who: PublicKey;
  order?: number;
  jumpMs?: number;
}
interface Run {
  draw: Uint8Array;
  kind?: number;
  /** The places core recorded, first place first, with their TXP. */
  places?: { seat: number; txp: bigint }[];
  outcome?: number;
  reason?: number;
  brakes?: { seat: number; ms: number }[];
}

/** `reveal_ride`'s transaction: Railcar's RideRevealed. */
const reveal = (n: number, riders: Rider[], o: Run): InnerInstruction[] => [
  cpi(RAILCAR, "RideRevealed", {
    opener: OPENER,
    n: BigInt(n),
    car_no: BigInt(n),
    tesoro_match: MATCH(n),
    outcome: o.outcome ?? 1,
    reason: o.reason ?? 1,
    draw: Array.from(o.draw),
    brakes: o.brakes ?? [],
    seats: riders.map((r, i) => ({ seat: i, order: r.order ?? 0, jump_ms: r.jumpMs ?? 0, player: r.who })),
    rules: RULES_CURRENT,
  }),
];

/** `finalize`'s (or core's refund's) transaction: core's ManySeatSettled, with each place and its TXP. */
const settle = (n: number, riders: Rider[], o: Run): InnerInstruction[] => [
  cpi(CORE, "ManySeatSettled", {
    car: MATCH(n),
    opener: OPENER,
    n: BigInt(n),
    game: RAILCAR,
    entry: 1_000_000n,
    aboard: riders.length,
    kind: o.kind ?? 7,
    tournament: 3n,
    places: (o.places ?? []).map((p) => ({ seat: p.seat, player: riders[p.seat].who, txp: p.txp })),
    ts: BigInt(T0 + 400),
  }),
];

const gameOf = () => null;
async function ingest(rpc: Rpc, txs: InnerInstruction[][]) {
  for (const inner of txs) await ingestMatchRecords(rpc, decodeMatchRecords(inner), { gameOf, signature: "sig", slot: 1 });
}
const rowsOf = async (rpc: Rpc, who: PublicKey) => (await accountHistory(rpc, who.toBase58(), 1, 50)).rows;
const rowIn = async (rpc: Rpc, who: PublicKey, n: number) => (await rowsOf(rpc, who)).filter((r) => r.id.endsWith(`-${n}`));

// The worked example: Ana off at 8 s, Cy, Ben, Dee off at 27-29 s, Eve aboard. Five Players at 1 Gema: 250 TXP, 151 / 62 / 37.
const workedRiders = (): Rider[] => [{ who: ANA, order: 1, jumpMs: 8_000 }, { who: BEN, order: 3, jumpMs: 28_000 }, { who: CY, order: 2, jumpMs: 27_000 }, { who: DEE, order: 4, jumpMs: 29_000 }, { who: EVE }];
const workedRun = (draw: Uint8Array): Run => ({ draw, places: [{ seat: 3, txp: 151n }, { seat: 1, txp: 62n }, { seat: 2, txp: 37n }] });
/** `kind` 6: the Game refunded the car. */
const refundRun = (draw: Uint8Array): Run => ({ draw, kind: 6, outcome: 2, reason: 2 });

describe("Railcar rides in the Match history, from the reveal and core's settled event", () => {
  let rpc: Rpc;
  const draw = drawFrom(30_000);

  beforeAll(async () => {
    ({ rpc } = await testDb());
    const riders = workedRiders();
    await ingest(rpc, [reveal(1, riders, workedRun(draw)), settle(1, riders, workedRun(draw))]);
  }, 120_000);

  it("every Player of the worked example has the ride in their history: the entry burned, and the TXP a place earned", async () => {
    const row = async (who: PublicKey) => {
      const [r] = await rowIn(rpc, who, 1);
      return [r.game, r.result, r.delta, r.txp, r.ride];
    };
    expect(await row(DEE)).toEqual(["railcar", "won", -1, 151, { seated: 5, kind: "place", place: 1, jumpMs: 29_000, txp: 151 }]);
    expect(await row(BEN)).toEqual(["railcar", "won", -1, 62, { seated: 5, kind: "place", place: 2, jumpMs: 28_000, txp: 62 }]);
    expect(await row(CY)).toEqual(["railcar", "won", -1, 37, { seated: 5, kind: "place", place: 3, jumpMs: 27_000, txp: 37 }]);
    expect(await row(ANA)).toEqual(["railcar", "lost", -1, 0, { seated: 5, kind: "early", jumpMs: 8_000 }]);
    expect(await row(EVE)).toEqual(["railcar", "lost", -1, 0, { seated: 5, kind: "aboard" }]);
  });

  it("the ride's page replays from the record and agrees with the TXP core recorded", async () => {
    const page = await matchPage(rpc, { opener: OPENER.toBase58(), n: 1n });
    const r = replayRide(rideRecordOf(page!)!);
    expect(r.agrees).toBe(true);
    expect(r.crashMs).toBe(ride(draw, { rules: RULES_CURRENT }).crashMs);
    expect(r.seats.map((s) => s.txp)).toEqual([0n, 62n, 37n, 151n, 0n]);
  });

  it("the win card is the last Player off, with the ride and their TXP, no Gemas; the Lobby's recent wins name them with theirs", async () => {
    const card = await winCard(rpc, { opener: OPENER.toBase58(), n: 1n });
    expect(card).toMatchObject({ game: "railcar", entry: 1, winner: DEE.toBase58(), gemas: 0, txp: 151 });
    expect(rideRecordOf(card!)!.seats).toHaveLength(5);
    const [w] = await recentWins(rpc, { game: "railcar", limit: 5 });
    expect([w.winner, w.payout, w.txp]).toEqual([DEE.toBase58(), 0, 151]);
  });

  it("the pieces land in any order and any number of times: the same rows", async () => {
    const riders = workedRiders();
    const txs = [settle(2, riders, workedRun(draw)), reveal(2, riders, workedRun(draw))];
    await ingest(rpc, txs);
    await ingest(rpc, [...txs, ...txs]);
    for (const who of [ANA, BEN, CY, DEE, EVE]) {
      const [a] = await rowIn(rpc, who, 1);
      const [b] = await rowIn(rpc, who, 2);
      expect([b.result, b.delta, b.txp, b.ride]).toEqual([a.result, a.delta, a.txp, a.ride]);
    }
  });

  it("a win whose ride is not revealed yet names nobody, then everyone once it is", async () => {
    const riders = workedRiders();
    await ingest(rpc, [settle(3, riders, workedRun(draw))]);
    expect(await rowIn(rpc, DEE, 3)).toEqual([]);
    await ingest(rpc, [reveal(3, riders, workedRun(draw))]);
    expect((await rowIn(rpc, DEE, 3)).map((r) => r.txp)).toEqual([151]);
  });

  it("nobody jumped: every entry back, Refunded, no TXP", async () => {
    const riders = [ANA, BEN, CY, DEE, EVE].map((who) => ({ who }) as Rider);
    await ingest(rpc, [reveal(6, riders, refundRun(draw)), settle(6, riders, refundRun(draw))]);
    const [cy] = await rowIn(rpc, CY, 6);
    expect([cy.result, cy.delta, cy.txp, cy.ride]).toEqual(["refunded", 0, 0, { seated: 5, kind: "refund" }]);
  });

  it("a revealed refund words each row: the entry, then that it was refunded", async () => {
    const [r] = await rowIn(rpc, ANA, 6);
    expect([bannerLine(r), amountText(r)]).toEqual(["Entry 1", "Entry refunded"]);
  });

  it("core refunds a car nobody revealed: every Player, whoever they are, sees their entry returned from SeatRefunded alone", async () => {
    const riders = [ANA, BEN, CY, DEE, EVE].map((who) => ({ who }) as Rider);
    const refund = (seat: number): InnerInstruction[] => [cpi(CORE, "SeatRefunded", { car: MATCH(7), seat, player: riders[seat].who, gemas: 1_000_000n })];
    // the page can send a refund page before its start is read: it waits (throws), and lands once the start is in
    await expect(ingest(rpc, [refund(0)])).rejects.toThrow(/no start yet/);
    await ingest(rpc, [settle(7, riders, { draw, kind: 4 }), refund(0), refund(1), refund(2), refund(3), refund(4), refund(4)]);
    for (const who of riders.map((r) => r.who)) {
      const rows = await rowIn(rpc, who, 7);
      expect(rows.map((r) => [r.game, r.role, r.result, r.delta, r.txp, r.ride])).toEqual([["railcar", "player", "refunded", 0, 0, { seated: 5, kind: "refund" }]]);
    }
  });

  it("a RideRevealed that Railcar did not emit names nobody; one Railcar emitted that does not decode stops the cursor", () => {
    const [ix] = reveal(8, workedRiders(), workedRun(draw));
    expect(decodeMatchRecords([{ ...ix, accounts: [key(99).toBase58()] }])).toEqual([]);
    expect(decodeMatchRecords([{ ...ix, programId: key(98).toBase58() }])).toEqual([]);
    const broken = { ...ix, data: Buffer.concat([Buffer.from(ix.data).subarray(0, 16), Buffer.from([1, 2, 3])]) };
    expect(() => decodeMatchRecords([broken])).toThrow(/cursor must wait/);
  });
});
