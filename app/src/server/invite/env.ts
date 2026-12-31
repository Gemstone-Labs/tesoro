import "server-only";
import { PublicKey, Transaction } from "@solana/web3.js";
import { createAccountIx } from "@/lib/chain/core/ix";
import { accountPda } from "@/lib/chain/core/pdas";
import { DemoHttpError } from "../request-auth";
import { chain } from "../demo-advance";
import { inviteKeypair } from "./key";
import type { RedeemDeps } from "./redeem";
import { supabaseInviteStore } from "./supabase-store";

/** The production wiring: Supabase stores, the Invite key from INVITE_SECRET_KEY, the cluster's RPC. */
export function redeemDeps(): RedeemDeps {
  const key = () => {
    try {
      return inviteKeypair(process.env.INVITE_SECRET_KEY);
    } catch (e) {
      console.error(`[invite] ${(e as Error).message}`);
      throw new DemoHttpError(503, "not-configured", "Invites are not set up on this server.");
    }
  };
  return {
    invites: supabaseInviteStore,
    accountExists: async (authority) => (await chain().conn.getAccountInfo(accountPda(new PublicKey(authority)))) !== null,
    buildCoSigned: async (authority) => {
      const invite = key();
      const player = new PublicKey(authority);
      const { conn } = chain();
      // The wallet pays its own Account's rent here; core wants the Invite key as the first remaining account while the gate is on.
      const ix = createAccountIx(player, player, false);
      ix.keys.push({ pubkey: invite.publicKey, isSigner: true, isWritable: false });
      const tx = new Transaction().add(ix);
      tx.feePayer = player;
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
      tx.recentBlockhash = blockhash;
      tx.partialSign(invite);
      return { tx: tx.serialize({ requireAllSignatures: false }).toString("base64"), lastValid: lastValidBlockHeight };
    },
  };
}
