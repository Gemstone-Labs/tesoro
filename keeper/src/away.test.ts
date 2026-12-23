import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair } from "@solana/web3.js";
import { AWAY_BYTES } from "../../app/src/lib/chain/away-plan.ts";
import { protectionsPda } from "../../app/src/lib/chain/core/pdas.ts";
import { awayOpeners } from "./away.ts";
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
