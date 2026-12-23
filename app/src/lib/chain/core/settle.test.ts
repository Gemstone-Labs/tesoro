import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { protectionsPda, shardOf, shardPda, tournamentPda, txpRecordPda } from "./pdas";
import { closeRemaining, type ClosingMatch } from "./settle";

const HOUR = 3_600;
const ana = Keypair.generate().publicKey;
const ben = Keypair.generate().publicKey;
const T7_END = 1_800_000_000;
const t7 = { n: 7n, end: T7_END, sealGraceSecs: HOUR };

const publicMatch = (over: Partial<ClosingMatch> = {}): ClosingMatch => ({
  private: false,
  a: { player: ana, limitFrom: 0n },
  b: { player: ben, limitFrom: 0n },
  paired: t7,
  latest: 7n,
  ...over,
});

const keys = (metas: { pubkey: PublicKey; isWritable: boolean }[]) => metas.map((m) => `${m.pubkey.toBase58()}${m.isWritable ? " w" : ""}`);
const has = (metas: { pubkey: PublicKey; isWritable: boolean }[], k: PublicKey, writable: boolean) => keys(metas).includes(`${k.toBase58()}${writable ? " w" : ""}`);

describe("closeRemaining", () => {
  it("a private Match passes only both Accounts, writable", () => {
    const r = closeRemaining(publicMatch({ private: true }), T7_END - 10);
    expect(keys(r)).toEqual([`${ana.toBase58()} w`, `${ben.toBase58()} w`]);
  });

  it("an unjoined Match passes the opener's Account and Protections: core reads there whether the opener is away", () => {
    expect(keys(closeRemaining(publicMatch({ b: null, paired: null }), T7_END - 10))).toEqual([`${ana.toBase58()} w`, `${protectionsPda(ana).toBase58()} w`]);
  });

  it("a public Match passes the pairing Tournament and both Players' TXP records and shards in it", () => {
    const r = closeRemaining(publicMatch(), T7_END - 10 * 60);
    expect(has(r, tournamentPda(7n), false)).toBe(true);
    for (const p of [ana, ben]) {
      expect(has(r, txpRecordPda(7n, p), true)).toBe(true);
      expect(has(r, shardPda(7n, shardOf(p)), true)).toBe(true);
    }
    expect(r.some((m) => m.pubkey.equals(txpRecordPda(8n, ana)))).toBe(false);
  });

  it("after the pairing Tournament's seal grace, credits the latest one and passes it too", () => {
    const r = closeRemaining(publicMatch({ latest: 8n }), T7_END + 2 * HOUR);
    expect(has(r, tournamentPda(7n), false)).toBe(true);
    expect(has(r, tournamentPda(8n), false)).toBe(true);
    expect(has(r, txpRecordPda(8n, ana), true)).toBe(true);
    expect(r.some((m) => m.pubkey.equals(txpRecordPda(7n, ana)))).toBe(false);
  });

  it("near the end of the seal grace, passes the records of both candidate Tournaments", () => {
    const r = closeRemaining(publicMatch({ latest: 8n }), T7_END + HOUR - 30);
    expect(has(r, txpRecordPda(7n, ben), true)).toBe(true);
    expect(has(r, txpRecordPda(8n, ben), true)).toBe(true);
  });

  it("passes a side's Protections, writable, when its entry counted against an Entry Limit", () => {
    const r = closeRemaining(publicMatch({ private: true, b: { player: ben, limitFrom: 1_700_000_000n } }), T7_END);
    expect(has(r, protectionsPda(ben), true)).toBe(true);
    expect(r.some((m) => m.pubkey.equals(protectionsPda(ana)))).toBe(false);
  });

  it("lists every account once", () => {
    const r = closeRemaining(publicMatch({ latest: 8n }), T7_END + HOUR - 30);
    expect(new Set(keys(r)).size).toBe(r.length);
  });
});
