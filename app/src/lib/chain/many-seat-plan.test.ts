import { Keypair, type PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { matchPda, txpRecordPda, shardPda, shardOf, tournamentPda } from "./core/pdas";
import { carFieldAt, carLen, seatMarkPda, seatPagePda } from "./many-seat";
import { closeIxs, loadCar, refundIxs } from "./many-seat-plan";
import type { Info, Reader } from "./tx-fit";
import { placedRemaining } from "./many-seat";
import { CORE_PROGRAM_ID } from "./core-ix";
import idl from "./idl/tesoro_core.json";

const k = () => Keypair.generate().publicKey;
const DISC = 8;
const caller = k();
const opener = k();
const car = matchPda(opener, 0n);
const [ana, ben, cy] = [k(), k(), k()];

const carBytes = (stage: number, o: { pages: number; seated: number; payer?: PublicKey }) => {
  const d = Buffer.alloc(carLen());
  (o.payer ?? k()).toBuffer().copy(d, DISC + 1 + 2 + 4 + 1);
  opener.toBuffer().copy(d, carFieldAt("opener"));
  d[carFieldAt("stage")] = stage;
  d[carFieldAt("pages")] = o.pages;
  d[carFieldAt("seated")] = o.seated;
  return d;
};
const pageBytes = (index: number, payer: PublicKey, seats: Record<number, { state: number; player: PublicKey }>) => {
  const d = Buffer.alloc(DISC + 72 + 10 * 80);
  car.toBuffer().copy(d, DISC);
  payer.toBuffer().copy(d, DISC + 32);
  d[DISC + 65] = index;
  for (const [i, s] of Object.entries(seats)) {
    const at = DISC + 72 + Number(i) * 80;
    d[at] = s.state;
    s.player.toBuffer().copy(d, at + 16);
  }
  return d;
};
const markBytes = (account: PublicKey, payer: PublicKey) => {
  const d = Buffer.alloc(DISC + 1 + 32 + 32 + 1 + 32);
  car.toBuffer().copy(d, DISC + 1);
  account.toBuffer().copy(d, DISC + 33);
  payer.toBuffer().copy(d, DISC + 66);
  return d;
};
const info = (data: Buffer): Info => ({ data, owner: CORE_PROGRAM_ID, lamports: 1, executable: false }) as Info;
const reader = (held: Map<string, Buffer>): Reader => ({ many: async (keys) => keys.map((x) => (held.has(x.toBase58()) ? info(held.get(x.toBase58())!) : null)) });

const pagePayer = k();
const chain = (stage: number) => {
  const held = new Map<string, Buffer>();
  held.set(car.toBase58(), carBytes(stage, { pages: 2, seated: 3 }));
  held.set(seatPagePda(car, 0).toBase58(), pageBytes(0, pagePayer, { 0: { state: 1, player: ana }, 1: { state: 1, player: ben } }));
  held.set(seatPagePda(car, 1).toBase58(), pageBytes(1, pagePayer, { 0: { state: 1, player: cy } }));
  return held;
};

describe("loading a car", () => {
  it("reads the car with its pages and every seat, or null when the car is gone", async () => {
    const l = await loadCar(reader(chain(1)), car);
    expect(l?.car.stage).toBe("departed");
    expect(l?.pages.map((p) => p.index)).toEqual([0, 1]);
    expect(l?.seats.filter((s) => s.seated).map((s) => s.player.toBase58())).toEqual([ana, ben, cy].map((x) => x.toBase58()));
    expect(await loadCar(reader(new Map()), car)).toBeNull();
  });
});

describe("paying a refunding car back, page by page", () => {
  it("one refund per page that still holds a taken seat; nothing for a car that is not refunding", async () => {
    const l = (await loadCar(reader(chain(2)), car))!;
    expect(refundIxs(caller, l)).toHaveLength(2);
    expect(refundIxs(caller, (await loadCar(reader(chain(1)), car))!)).toEqual([]);
    const held = chain(2);
    held.set(seatPagePda(car, 0).toBase58(), pageBytes(0, pagePayer, {}));
    expect(refundIxs(caller, (await loadCar(reader(held), car))!)).toHaveLength(1);
  });
});

describe("closing what a finished car leaves", () => {
  const names = (ixs: { data: Uint8Array }[]) => {
    const disc = (n: string) => Buffer.from((idl.instructions.find((i) => i.name === n) as { discriminator: number[] }).discriminator).toString("hex");
    const by = new Map(["close_seat_mark", "close_seat_page", "close_many_seat_match"].map((n) => [disc(n), n]));
    return ixs.map((i) => by.get(Buffer.from(i.data.subarray(0, 8)).toString("hex")));
  };

  it("each mark still there, each page, then the car, in the order they can close", async () => {
    const held = chain(3);
    held.set(seatMarkPda(car, ana).toBase58(), markBytes(ana, caller));
    held.set(seatMarkPda(car, cy).toBase58(), markBytes(cy, caller));
    // Ben's mark closed already (he stepped off before departure and the seat was refunded)
    const l = (await loadCar(reader(held), car))!;
    expect(names(await closeIxs(reader(held), caller, l))).toEqual(["close_seat_mark", "close_seat_mark", "close_seat_page", "close_seat_page", "close_many_seat_match"]);
  });

  it("a car that is not Closed keeps its car: only the marks and pages that may close", async () => {
    const held = chain(2);
    const l = (await loadCar(reader(held), car))!;
    expect(names(await closeIxs(reader(held), caller, l))).toEqual(["close_seat_page", "close_seat_page"]);
  });
});

describe("a placed car's finalize accounts", () => {
  it("the Tournament of departure, then the TXP record and shard of each placed Player in the one that is credited", () => {
    const a = k();
    // two Players on one shard share its account, so the keys are drawn on different shards
    let b = k();
    while (shardOf(b) === shardOf(a)) b = k();
    const r = placedRemaining({ tournament: 4n, latest: 4n, players: [a, b], credited: [4n] }).map((m) => m.pubkey.toBase58());
    expect(r).toEqual([tournamentPda(4n), txpRecordPda(4n, a), shardPda(4n, shardOf(a)), txpRecordPda(4n, b), shardPda(4n, shardOf(b))].map((x) => x.toBase58()));
  });

  it("both Tournaments are passed at the grace's edge, and the later one's TXP accounts follow", () => {
    const a = k();
    const r = placedRemaining({ tournament: 4n, latest: 5n, players: [a], credited: [4n, 5n] }).map((m) => m.pubkey.toBase58());
    expect(r.slice(0, 2)).toEqual([tournamentPda(4n), tournamentPda(5n)].map((x) => x.toBase58()));
    expect(r).toContain(txpRecordPda(5n, a).toBase58());
  });

  it("an account named twice is passed once", () => {
    const a = k();
    expect(placedRemaining({ tournament: 4n, latest: 4n, players: [a, a], credited: [4n] })).toHaveLength(3);
  });
});

