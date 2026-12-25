import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { AWAY_BYTES } from "../../app/src/lib/chain/away-plan.ts";
import { protectionsPda } from "../../app/src/lib/chain/core/pdas.ts";
import { carFieldAt, carLen, seatMarkPda, seatPagePda } from "../../app/src/lib/chain/many-seat.ts";
import { awayOpeners, stepOffAway } from "./away.ts";
import type { Info } from "./reader.ts";

const k = () => Keypair.generate().publicKey;
const NOW = 1_800_000_000;
/** A Protections account with a Break and a Self-Exclusion ending at these times. */
const protections = (breakUntil: number, selfExclusionUntil = 0) => {
  const b = Buffer.alloc(AWAY_BYTES);
  b.writeBigInt64LE(BigInt(breakUntil), AWAY_BYTES - 16);
  b.writeBigInt64LE(BigInt(selfExclusionUntil), AWAY_BYTES - 8);
  return b;
};

describe("the away job", () => {
  it("picks the Open Matches of openers on a Break or Self-Excluded, with one read of their Protections", async () => {
    const [ana, ben, cal, dan] = [k(), k(), k(), k()];
    const accounts = new Map([
      [protectionsPda(ana).toBase58(), protections(NOW + 60)],
      [protectionsPda(ben).toBase58(), protections(NOW - 1)],
      [protectionsPda(cal).toBase58(), protections(0, NOW + 86_400)],
    ]);
    let reads = 0;
    const read = { async many(keys: { toBase58(): string }[]) { reads++; return keys.map((x) => (accounts.has(x.toBase58()) ? ({ data: accounts.get(x.toBase58())! } as Info) : null)); } };
    const open = [ana, ana, ben, cal, dan].map((opener) => ({ address: k(), opener }));
    const away = await awayOpeners(read, open, NOW);
    assert.equal(reads, 1);
    assert.deepEqual([...away].sort(), [open[0], open[1], open[3]].map((m) => m.address.toBase58()).sort(), "both of Ana's, Cal's; not Ben's ended Break, not Dan who set none");
  });
});

/** A car (stage 0 boarding, 1 departed) with one page holding `riders`, the last one's seat empty. */
function boardedCar(stage: number, riders: PublicKey[]): { car: PublicKey; accounts: Map<string, Buffer> } {
  const car = k();
  const head = Buffer.alloc(carLen());
  head[carFieldAt("stage")] = stage;
  head[carFieldAt("pages")] = 1;
  const page = Buffer.alloc(8 + 72 + 80 * 10);
  riders.forEach((r, i) => {
    page[80 + i * 80] = i === riders.length - 1 ? 0 : 1;
    r.toBuffer().copy(page, 80 + i * 80 + 16);
  });
  const mark = Buffer.alloc(106);
  return { car, accounts: new Map([[car.toBase58(), head], [seatPagePda(car, 0).toBase58(), page], ...riders.map((r) => [seatMarkPda(car, r).toBase58(), mark] as const)]) };
}

describe("riders on a Break in a boarding car", () => {
  const [ana, ben, cal, gone] = [k(), k(), k(), k()];
  const sentFor = async (stage: number, send: (seat: number) => void = () => {}) => {
    const { car, accounts } = boardedCar(stage, [ana, ben, cal, gone]);
    for (const [who, until] of [[ana, NOW + 60], [ben, NOW - 1], [cal, NOW + 60], [gone, NOW + 60]] as const) accounts.set(protectionsPda(who).toBase58(), protections(until));
    const read = { many: async (keys: PublicKey[]) => keys.map((x) => (accounts.has(x.toBase58()) ? ({ data: accounts.get(x.toBase58())! } as Info) : null)) };
    const seats: number[] = [];
    const run = stepOffAway(read, k(), car, NOW, async (seat, ix) => {
      assert.ok(ix.keys.some((m) => m.pubkey.equals(protectionsPda(seat.player))), "core reads the rider's Protections");
      send(seat.index);
      seats.push(seat.index);
    });
    return { seats, run };
  };

  it("are stepped off; a rider whose Break ended, and a freed seat, are left alone", async () => {
    const { seats, run } = await sentFor(0);
    await run;
    assert.deepEqual(seats, [0, 2]);
  });

  it("ride on once the car has departed", async () => {
    const { seats, run } = await sentFor(1);
    await run;
    assert.deepEqual(seats, []);
  });

  it("one step-off that fails does not keep the others aboard, and is reported", async () => {
    const { seats, run } = await sentFor(0, (seat) => {
      if (seat === 0) throw new Error("no");
    });
    await assert.rejects(run, /seat 0: no/);
    assert.deepEqual(seats, [2]);
  });
});
