import { BN, BorshAccountsCoder, type Idl } from "@coral-xyz/anchor";
import { Keypair, type AccountInfo } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { readAccountState, type StateSource } from "./account-state";
import { accountPda } from "./core/pdas";
import coreIdl from "./idl/tesoro_core.json";
import { decodeState, encodeState } from "./snapshot-wire";

const coder = new BorshAccountsCoder(coreIdl as unknown as Idl);
const info = (data: Buffer): AccountInfo<Buffer> => ({ data, owner: Keypair.generate().publicKey, lamports: 1, executable: false });

/** A source whose accounts are the ones the test lists by address, nothing elsewhere. */
const source = (known: Map<string, AccountInfo<Buffer>>, lamports = 2_000_000_000): StateSource => ({
  infos: async (keys) => keys.map((k) => known.get(k.toBase58()) ?? null),
  balance: async () => lamports,
});

describe("the Account read", () => {
  it("a wallet with no Account yet has none, nothing before the Config exists", async () => {
    const wallet = Keypair.generate().publicKey;
    const s = await readAccountState(source(new Map()), wallet, accountPda(wallet));
    expect([s.exists, s.wallet?.account, s.wallet?.config, s.lamports]).toEqual([false, null, null, 2_000_000_000]);
  });

  it("reads the Player's Gemas from the Account, in base units", async () => {
    const wallet = Keypair.generate().publicKey;
    const data = await coder.encode("TesoroAccount", { bump: 1, authority: wallet, gemas: new BN(15_000_000), next_match: new BN(3), open_matches: 1 });
    const known = new Map([[accountPda(wallet).toBase58(), info(data)]]);
    const s = await readAccountState(source(known), wallet, accountPda(wallet));
    expect([s.exists, s.wallet?.account?.gemas]).toEqual([true, 15_000_000n]);
  });

  it("crosses the server route as JSON and comes back with the same bigints and keys", async () => {
    const wallet = Keypair.generate().publicKey;
    const data = await coder.encode("TesoroAccount", { bump: 1, authority: wallet, gemas: new BN(15_000_000), next_match: new BN(3), open_matches: 1 });
    const s = await readAccountState(source(new Map([[accountPda(wallet).toBase58(), info(data)]])), wallet, accountPda(wallet));
    const back = decodeState<typeof s>(JSON.parse(JSON.stringify(encodeState(s))));
    expect(back.wallet?.account?.gemas).toBe(15_000_000n);
    expect(back.accountKey.equals(accountPda(wallet))).toBe(true);
  });
});
