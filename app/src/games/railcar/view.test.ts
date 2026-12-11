import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import type { CarView, SeatView } from "../../lib/chain/many-seat";
import type { RideSeatView, TableView } from "./chain";
import { NO_TELLS } from "./tell-state";
import { DELAYED_AFTER_SECS, NO_CAR, railcarView } from "./view";

const key = () => Keypair.generate().publicKey;
const [ana, ben, cy, dee, eve] = [key(), key(), key(), key(), key()];
const players = [ana, ben, cy, dee, eve];
const T0 = 1_762_300_000;

const coreCar = (o: Partial<CarView> = {}): CarView =>
  ({ address: key(), payer: key(), opener: ana, n: 0n, game: key(), settleAuthority: key(), entry: 1_000_000n, openedAt: T0, deadlineAbs: T0 + 7 * 86_400, minSince: 0, firstMinAt: 0, departedAt: 0, refundAfter: 0, tournament: 1n, minSeats: 5, maxSeats: 100, seated: 5, aboard: 0, pages: 1, stage: "boarding", end: "none", owed: 0, ...o }) as CarView;
const seat = (i: number): SeatView => ({ index: i, state: "seated", seated: true, player: players[i], signer: players[i], limitFrom: 0 });
const seats = players.map((_, i) => seat(i));

const rideSeat = (i: number, order: number, jumpMs: number, refund = 0n): RideSeatView => ({ tableSeat: i, seat: i, order, jumpMs, refund, account: players[i], signer: PublicKey.default, brakeMs: null });
const table = (o: Partial<TableView> = {}): TableView => ({
  index: 0,
  phase: "riding",
  outcome: "none",
  reason: "none",
  tells: NO_TELLS,
  seated: 5,
  aboard: 5,
  jumps: 0,
  places: [255, 255, 255],
  rules: 3,
  carNo: 3n,
  nextCar: 5n,
  car: key(),
  tesoroMatch: key(),
  entry: 1_000_000n,
  startedSlot: 0n,
  rideSlot: 0n,
  rideTs: T0 + 40,
  overMs: 0,
  overAt: 0,
  dirty: false,
  commitAt: 0,
  brakesBound: 5,
  deadlineAbs: 0,
  paceSlot: 0n,
  paceTs: 0,
  revealed: false,
  revealDraw: new Uint8Array(32),
  seats: players.map((_, i) => rideSeat(i, 0, 0)),
  ...o,
});

describe("one screen from boarding to the result", () => {
  it("boarding below 5: waiting, how many are aboard, my seat", () => {
    const v = railcarView({ me: ben.toBase58(), core: coreCar({ seated: 3 }), seats: seats.slice(0, 3), table: null, nowMs: (T0 + 5) * 1000 });
    expect(v.phase).toBe("boarding");
    if (v.phase !== "boarding") return;
    expect(v.seated).toBe(3);
    expect(v.leavesInSec).toBeNull();
    expect(v.mySeat).toBe(2);
    expect(v.riders.find((r) => r.me)?.account).toBe(ben.toBase58());
    // The three places of a five-seat car at the 1 Gema entry: 250 TXP split 60 / 25 / 15.
    expect(v.txp).toEqual([151n, 62n, 37n]);
  });

  it("boarding from the 5th: the countdown to the fixed departure time", () => {
    const v = railcarView({ me: ana.toBase58(), core: coreCar({ seated: 5, firstMinAt: T0 + 10 }), seats, table: null, nowMs: (T0 + 19) * 1000 + 400 });
    expect(v.phase === "boarding" && v.leavesInSec).toBe(21);
  });

  it("the car left: the same screen rides, the clock at 0:00 until the draw arrives", () => {
    const v = railcarView({ me: ana.toBase58(), core: coreCar({ stage: "departed" }), seats, table: null, nowMs: (T0 + 41) * 1000 });
    expect(v.phase).toBe("ride");
    if (v.phase !== "ride") return;
    expect(v.clockMs).toBe(0);
    // The TXP the places share is fixed when the car leaves (50 per Gema aboard); nothing is on the pile yet.
    expect([v.txp, v.pile]).toEqual([[151n, 62n, 37n], 0]);
    expect(v.aboard).toHaveLength(5);
  });

  it("a car that left 2 minutes ago with no ride yet is Delayed: entries refund from the chain's refund time", () => {
    const core = coreCar({ stage: "departed", departedAt: T0, refundAfter: T0 + 86_400 });
    const at = (secs: number, t: TableView | null = null) => railcarView({ me: ana.toBase58(), core, seats, table: t, nowMs: (T0 + secs) * 1000 });
    const delayed = (v: ReturnType<typeof railcarView>) => (v.phase === "ride" ? v.delayed : "not a ride");
    expect(delayed(at(DELAYED_AFTER_SECS - 1))).toBeNull();
    expect(delayed(at(DELAYED_AFTER_SECS))).toEqual({ refundAt: T0 + 86_400, refundOpen: false });
    expect(delayed(at(DELAYED_AFTER_SECS, table({ phase: "drawing", rideTs: 0 })))).toEqual({ refundAt: T0 + 86_400, refundOpen: false });
    expect(delayed(at(86_400))).toEqual({ refundAt: T0 + 86_400, refundOpen: true });
    expect(delayed(at(DELAYED_AFTER_SECS + 5, table({ rideTs: T0 + 125 })))).toBeNull();
  });

  it("a departed car without its departure time (older records) is never called Delayed", () => {
    const v = railcarView({ me: null, core: coreCar({ stage: "departed" }), seats, table: null, nowMs: (T0 + 86_400) * 1000 });
    expect(v.phase === "ride" && v.delayed).toBeNull();
  });

  it("riding: the clock since the ride started, Tells, who is still aboard, and my place so far after my Jump", () => {
    const t = table({ tells: { screws: 2, panel: false, sparks: true }, aboard: 4, jumps: 1, seats: players.map((_, i) => (i === 0 ? rideSeat(0, 1, 8_000) : rideSeat(i, 0, 0))) });
    const v = railcarView({ me: ana.toBase58(), core: coreCar({ stage: "departed" }), seats, table: t, nowMs: (T0 + 40) * 1000 + 22_000 });
    expect(v.phase).toBe("ride");
    if (v.phase !== "ride") return;
    expect(v.clockMs).toBe(22_000);
    expect(v.tells).toEqual({ screws: 2, panel: false, sparks: true });
    expect(v.aboard.map((r) => r.account)).toEqual([ben, cy, dee, eve].map((k) => k.toBase58()));
    expect(v.me).toEqual({ aboard: false, jumpMs: 8_000, after: 0 });
    // Ana's entry is on the pile; the TXP stays what it was when the car left.
    expect([v.txp, v.pile]).toEqual([[151n, 62n, 37n], 1]);
  });

  it("after a Jump: how many Jumped after me so far (three or more and I am out of the paid places), never a refund", () => {
    const order = [1, 2, 3, 4, 0];
    const t = table({ seats: players.map((_, i) => rideSeat(i, order[i], order[i] ? 20_000 + order[i] * 1_000 : 0)), aboard: 1, jumps: 4 });
    const at = { core: coreCar({ stage: "departed" }), seats, table: t, nowMs: (T0 + 40) * 1000 + 30_000 };
    const me = (k: PublicKey, myBrakeMs?: number) => {
      const v = railcarView({ ...at, me: k.toBase58(), myBrakeMs });
      return v.phase === "ride" ? v.me : null;
    };
    expect(me(ana, 15_000)).toEqual({ aboard: false, jumpMs: 21_000, after: 3 });
    expect(me(ben)).toEqual({ aboard: false, jumpMs: 22_000, after: 2 });
    expect(me(dee)).toEqual({ aboard: false, jumpMs: 24_000, after: 0 });
    expect(me(eve)).toEqual({ aboard: true });
    const v = railcarView({ ...at, me: eve.toBase58() });
    expect(v.phase === "ride" && [v.txp, v.pile]).toEqual([[151n, 62n, 37n], 4]);
  });

  it("another Player's Brake changes nothing on my screen: the public Table is all it reads", () => {
    const t = table({});
    const at = { core: coreCar({ stage: "departed" }), seats, table: t, nowMs: (T0 + 40) * 1000 + 30_000 };
    const ben = railcarView({ ...at, me: players[1].toBase58() });
    // Ana's Brake lives in her Brake seat and the private Vault: Ben's page gets the same facts, so the same screen
    expect(railcarView({ ...at, me: players[1].toBase58() })).toEqual(ben);
    expect(railcarView({ ...at, me: ana.toBase58(), myBrakeMs: 29_000 })).toEqual(railcarView({ ...at, me: ana.toBase58() }));
  });

  it("the result: places last off first, the early jumper, the Player aboard at Impact, their TXP, the wall", () => {
    const t = table({
      phase: "over",
      outcome: "placed",
      reason: "played",
      aboard: 1,
      jumps: 4,
      places: [3, 1, 2],
      overMs: 30_000,
      seats: [rideSeat(0, 1, 8_000), rideSeat(1, 3, 28_000), rideSeat(2, 2, 27_000), rideSeat(3, 4, 29_000), rideSeat(4, 0, 0)],
    });
    const v = railcarView({ me: dee.toBase58(), core: coreCar({ stage: "departed" }), seats, table: t, nowMs: (T0 + 200) * 1000 });
    expect(v.phase).toBe("result");
    if (v.phase !== "result") return;
    expect(v.rows.map((r) => [r.account, r.kind, r.txp])).toEqual([
      [dee.toBase58(), "place", 151n],
      [ben.toBase58(), "place", 62n],
      [cy.toBase58(), "place", 37n],
      [ana.toBase58(), "early", 0n],
      [eve.toBase58(), "aboard", 0n],
    ]);
    expect(v.wallMs).toBe(30_000);
    expect(v.seated).toBe(5);
    expect(v.mine).toEqual({ headline: "Last off", txp: 151n });
    expect(v.jumps.map((j) => j.ms)).toEqual([8_000, 27_000, 28_000, 29_000]);
  });

  it("nobody jumped: every entry back, no TXP", () => {
    const t = table({ phase: "over", outcome: "refund", reason: "nobody-jumped", overMs: 31_000 });
    const v = railcarView({ me: eve.toBase58(), core: coreCar({ stage: "departed" }), seats, table: t, nowMs: (T0 + 200) * 1000 });
    expect(v.phase === "result" && v.rows.every((r) => r.kind === "refund" && r.txp === 0n)).toBe(true);
    expect(v.phase === "result" && v.mine?.headline).toBe("Nobody jumped");
  });
});

describe("before any car is read", () => {
  it("the first rider's Board button names the one entry, 1 Gema, and the TXP of a five-seat car", () => {
    expect(NO_CAR).toMatchObject({ phase: "boarding", seated: 0, entry: 1n, txp: [151n, 62n, 37n] });
  });
});
