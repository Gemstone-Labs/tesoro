import "./polyfill";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import { TxExpiredError } from "@/games/block-puzzle/tx";
import { stopForAge } from "./age-client";
import { RETRY } from "../errors";
import { getChain } from "./client";
import { EXIT_SOL_LAMPORTS, MIN_SOL_LAMPORTS } from "./config";
import { ensureSol, type GetToken } from "./demo-client";
import { stopForPurchases } from "./purchases";
import { sendAfterLast, type Paid, type Sending } from "./last-sent";
import { SponsorError, sponsorStatus, sponsoredSend } from "./sponsor-client";

export interface SponsoredOrOwnOptions {
  onFund?: () => void;
  /** Runs before the wallet is asked to pay, and stops that by throwing. */
  beforeOwn?: () => Promise<void>;
  /** Runs once the wallet has signed what it pays for, just before it goes out, and stops that by throwing. */
  beforeOwnSend?: () => Promise<void>;
  /** A purchase or cash-out, which the Player could make twice: it waits for this wallet's last one (`sendAfterLast`). */
  paid?: Paid;
  /** The relayer's copy of this very step expired already: it is not asked again. */
  walletPays?: boolean;
  /**
   * This step gets the Player's money out (a cash-out, a cancelled Match). A pause never stops those: the server still pays for
   * them, so it is asked, and a Player without SOL is not stuck.
   */
  exit?: boolean;
}

/** The relayer's key for an exit, whether or not it is paused; null when the server cannot be reached. */
export const exitRelayer = (): Promise<PublicKey | null> => sponsorStatus().then((s) => new PublicKey(s.relayer)).catch(() => null);

/**
 * Asks the relayer to pay for an exit, and once more when its build ran out while the Player approved it (a build lasts 75 s, and
 * the server says it was not sent). `unsent` hears of the first one.
 */
export async function sponsoredExit(send: () => Promise<string>, unsent?: () => void): Promise<string> {
  try {
    return await send();
  } catch (e) {
    if (!(e instanceof SponsorError && e.code === "expired")) throw e;
    unsent?.();
    return send();
  }
}

/**
 * The SOL a wallet needs to pay for its own way out. Without it the Player reads why the relayer did not pay (`refused`), or to try
 * again: what the top-up says is about the test network.
 */
export async function ensureExitSol(signer: ChainSigner, getToken: GetToken, refused?: unknown, onFund?: () => void): Promise<void> {
  try {
    await ensureSol(signer, getToken, EXIT_SOL_LAMPORTS, onFund);
  } catch (cause) {
    throw refused instanceof SponsorError ? refused : new Error(RETRY, { cause });
  }
}

/**
 * Sends one sign-up step (ticket 18c). The relayer pays first, with the step built for it (`payer` is the relayer and
 * `sponsored` says the sponsor account repays it); when it cannot or will not (paused and not an `exit`, over a limit, a wallet that cannot
 * take part), the wallet pays its own rent and fee, topping up on the test cluster. Each step travels alone: the relayer
 * only sponsors lone sign-up instructions. The wallet pays only when the relayer's copy was never sent or can no longer land;
 * once it may have been sent, its outcome is waited for (`sponsoredSend`). A purchase that expired is not made again on the
 * Player's behalf: the wallet pays when they press Buy again.
 */
export async function sendSponsoredOrOwn(signer: ChainSigner, getToken: GetToken, build: (payer: PublicKey, sponsored: boolean) => Promise<TransactionInstruction[]>, opts: SponsoredOrOwnOptions = {}): Promise<string> {
  const send = async (last?: Sending) => {
    let refused: unknown;
    if (signer.signSerialized && !opts.walletPays && !last?.walletPays) {
      try {
        const { relayer, paused } = await sponsorStatus();
        const free = async () => sponsoredSend(signer, getToken, await build(new PublicKey(relayer), true), { beforeSend: last?.before });
        if (opts.exit) return await sponsoredExit(free, last?.unsent);
        if (!paused) return await free();
      } catch (e) {
        const over = e instanceof SponsorError || (e instanceof TxExpiredError && opts.paid?.move !== "purchase");
        if (over) last?.unsent();
        stopForAge(e);
        stopForPurchases(e);
        if (!over) throw e;
        refused = e;
      }
    }
    await opts.beforeOwn?.();
    await (opts.exit ? ensureExitSol(signer, getToken, refused, opts.onFund) : ensureSol(signer, getToken, MIN_SOL_LAMPORTS, opts.onFund));
    return getChain().sendBase(signer, await build(signer.publicKey, false), async (sig, lastValid) => {
      await opts.beforeOwnSend?.();
      await last?.before({ sig, lastValid });
    });
  };
  return opts.paid ? sendAfterLast(opts.paid, signer.publicKey.toBase58(), send) : send();
}
