import { BN } from "@coral-xyz/anchor";
import { Keypair } from "@solana/web3.js";
import { expect, it } from "vitest";
import { encodeWith } from "../../lib/chain/core/idl-fixture";
import { txpRecordPda } from "../../lib/chain/core/pdas";
import { sealedRecords } from "./view";

it("includes only v2 TXP records in the draw", async () => {
  const account = Keypair.generate().publicKey;
  const current = txpRecordPda(3n, account);
  const data = await encodeWith("TxpRecord", { n: new BN(3), account, sealed: true });
  const gpa = { getProgramAccounts: async () => [account, current].map(pubkey => ({ pubkey, account: { data } })) } as never;
  expect((await sealedRecords(3n, null, gpa)).records.map(r => r.address)).toEqual([current.toBase58()]);
});
