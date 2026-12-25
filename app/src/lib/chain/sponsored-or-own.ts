import "./polyfill";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import { stopForAge } from "./age-client";
import { getChain } from "./client";
import { MIN_SOL_LAMPORTS } from "./config";
import { ensureSol, type GetToken } from "./demo-client";
import { SponsorError, settled, sponsorStatus, sponsoredSend } from "./sponsor-client";

/**
 * Sends one sign-up step (ticket 18c). The relayer pays first, with the step built for it (`payer` is the relayer and
 * `sponsored` says the sponsor account repays it); when it cannot or will not (paused, over a limit, a wallet that cannot
 * take part), the wallet pays its own rent and fee, topping up on the test cluster. Each step travels alone: the relayer
 * only sponsors lone sign-up instructions. The wallet pays only when the relayer's copy was never sent; once it may have been, this
 * waits for its outcome instead (`settled`). `beforeOwn` runs before the wallet is asked to pay, and stops that by throwing.
 */
export async function sendSponsoredOrOwn(
  signer: ChainSigner,
  getToken: GetToken,
  build: (payer: PublicKey, sponsored: boolean) => Promise<TransactionInstruction[]>,
  onFund?: () => void,
  beforeOwn?: () => Promise<void>,
): Promise<string> {
  if (signer.signSerialized) {
    try {
      const { relayer, paused } = await sponsorStatus();
      if (!paused) return await settled(sponsoredSend(signer, getToken, await build(new PublicKey(relayer), true)));
    } catch (e) {
      stopForAge(e);
      if (!(e instanceof SponsorError)) throw e;
    }
  }
  await beforeOwn?.();
  await ensureSol(signer, getToken, MIN_SOL_LAMPORTS, onFund);
  return getChain().sendBase(signer, await build(signer.publicKey, false));
}
