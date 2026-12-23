import { BN, BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";
import { buildIsBehind, gameIsListed, listingKeys, readBehind, readListed } from "./listed";
import { CORE_ID } from "./rules";

const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);
const key = () => PublicKey.unique();
const NOW = 1_800_000_000;
const record = async (over: { listed_until?: number; approved_slot?: number } = {}) =>
  Buffer.from(
    await coder.encode("GameRecord", {
      bump: 1, game: key(), settle_authority: key(), studio_bps: 0, studio_recipient: key(), pending_at: new BN(0), pending_by: key(),
      pending_settle_authority: key(), pending_studio_bps: 0, pending_studio_recipient: key(), listed_until: new BN(over.listed_until ?? NOW + 100),
      approved_slot: new BN(over.approved_slot ?? 77), approved_hash: new Array(32).fill(1), listing_epoch: 1,
    }),
  );
/** An upgradeable-loader ProgramData account: tag u32, then the deploy slot u64. */
const programData = (slot: number) => {
  const d = Buffer.alloc(45);
  d.writeUInt32LE(3, 0);
  d.writeBigUInt64LE(BigInt(slot), 4);
  return d;
};

describe("a Game counts as listed for the sponsor", () => {
  it("while the listing runs and the deployed build is the approved one", async () => {
    expect(gameIsListed(await record(), programData(77), NOW)).toBe(true);
  });
  it("not after the listing ends, and not after an upgrade moved the deploy slot", async () => {
    expect(gameIsListed(await record({ listed_until: NOW - 1 }), programData(77), NOW)).toBe(false);
    expect(gameIsListed(await record(), programData(78), NOW)).toBe(false);
  });
  it("not when the program data is too short to hold a slot", async () => {
    expect(gameIsListed(await record(), Buffer.alloc(8), NOW)).toBe(false);
  });
  it("is read through the reader it is given, and only from a record core owns", async () => {
    const game = key();
    const [recordKey, dataKey] = listingKeys(game);
    const asked: string[] = [];
    const chain = (owner: PublicKey) => async (k: PublicKey) => {
      asked.push(k.toBase58());
      if (k.equals(recordKey)) return { owner, data: await record() };
      return k.equals(dataKey) ? { owner: key(), data: programData(77) } : null;
    };
    expect(await readListed(chain(CORE_ID), game, NOW)).toBe(true);
    expect(asked.sort()).toEqual([recordKey.toBase58(), dataKey.toBase58()].sort());
    expect(await readListed(chain(key()), game, NOW)).toBe(false);
    expect(await readListed(async () => null, game, NOW)).toBe(false);
  });
});

describe("a Game's record is behind its program", () => {
  it("when the deploy slot is not the recorded one, listed or not", async () => {
    expect(buildIsBehind(await record(), programData(77))).toBe(false);
    expect(buildIsBehind(await record(), programData(78))).toBe(true);
    expect(buildIsBehind(await record({ listed_until: 0 }), programData(78))).toBe(true);
    expect(buildIsBehind(await record(), Buffer.alloc(8))).toBe(false);
  });
  it("never for a program with no record of core's", async () => {
    const game = key();
    const [recordKey, dataKey] = listingKeys(game);
    const chain = (owner: PublicKey) => async (k: PublicKey) => (k.equals(recordKey) ? { owner, data: await record() } : k.equals(dataKey) ? { owner: key(), data: programData(78) } : null);
    expect(await readBehind(chain(CORE_ID), game)).toBe(true);
    expect(await readBehind(chain(key()), game)).toBe(false);
    expect(await readBehind(async () => null, game)).toBe(false);
  });
});
