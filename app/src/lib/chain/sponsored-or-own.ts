import "./polyfill";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import { stopForAge } from "./age-client";
import { getChain } from "./client";
import { MIN_SOL_LAMPORTS } from "./config";
import { ensureSol, type GetToken } from "./demo-client";
import { sendAfterLast, type PaidMove, type Sending } from "./last-sent";
import { SponsorError, settled, sponsorStatus, sponsoredSend } from "./sponsor-client";

export interface SponsoredOrOwnOptions {
  onFund?: () => void;
  /** Runs before the wallet is asked to pay, and stops that by throwing. */
  beforeOwn?: () => Promise<void>;
  /** A purchase or cash-out, which the Player could make twice: it waits for this wallet's last one (`sendAfterLast`). */
  paid?: { move: PaidMove; amount: bigint };
}

/**
 * Sends one sign-up step (ticket 18c). The relayer pays first, with the step built for it (`payer` is the relayer and
 * `sponsored` says the sponsor account repays it); when it cannot or will not (paused, over a limit, a wallet that cannot
 * take part), the wallet pays its own rent and fee, topping up on the test cluster. Each step travels alone: the relayer
 * only sponsors lone sign-up instructions. The wallet pays only when the relayer's copy was never sent; once it may have been, this
 * waits for its outcome instead (`settled`).
 */
export async function sendSponsoredOrOwn(signer: ChainSigner, getToken: GetToken, build: (payer: PublicKey, sponsored: boolean) => Promise<TransactionInstruction[]>, opts: SponsoredOrOwnOptions = {}): Promise<string> {
  const send = async (last?: Sending) => {
    if (signer.signSerialized) {
      try {
        const { relayer, paused } = await sponsorStatus();
        if (!paused) return await settled(sponsoredSend(signer, getToken, await build(new PublicKey(relayer), true), { beforeSend: last?.before }));
      } catch (e) {
        if (e instanceof SponsorError) last?.unsent();
        stopForAge(e);
        if (!(e instanceof SponsorError)) throw e;
      }
    }
    await opts.beforeOwn?.();
    await ensureSol(signer, getToken, MIN_SOL_LAMPORTS, opts.onFund);
    return getChain().sendBase(signer, await build(signer.publicKey, false), last && ((sig, lastValid) => last.before({ sig, lastValid })));
  };
  return opts.paid ? sendAfterLast(opts.paid.move, signer.publicKey.toBase58(), opts.paid.amount, send) : send();
}
