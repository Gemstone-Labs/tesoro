import { Keypair, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { MAX_MANY_SEAT_BATCH } from "../../lib/chain/many-seat";
import { packIxs } from "./finish";

const ixs = (n: number): TransactionInstruction[] => Array.from({ length: n }, () => SystemProgram.transfer({ fromPubkey: Keypair.generate().publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }));

describe("a page's close and refund batches", () => {
  it("are cut at the sponsor's instruction limit even when more would fit by bytes", () => {
    const groups = packIxs(ixs(30), () => true);
    expect(groups.map((g) => g.length)).toEqual([MAX_MANY_SEAT_BATCH, MAX_MANY_SEAT_BATCH, 30 - 2 * MAX_MANY_SEAT_BATCH]);
  });

  it("are still cut by size first", () => {
    expect(packIxs(ixs(5), (g) => g.length <= 2).map((g) => g.length)).toEqual([2, 2, 1]);
  });
});
