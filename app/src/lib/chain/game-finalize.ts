import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import type { ChainSigner } from "@/games/block-puzzle/chain";
import type { GetToken } from "./demo-client";
import { isCancelling, untabledRefundDue } from "./match-status";
import { SponsorError, sponsorStatus, sponsoredSend } from "./sponsor-client";

/**
 * Refusals after which the Player's wallet takes over: the sponsor will not pay for this Player or Game right now, but the
 * step is permissionless and valid, so whoever has SOL can still send it. A delisted or upgraded Game ("unknown-program")
 * must not strand a Match whose Players hold SOL. Not here: "would-fail" and "costs-too-much" (the wallet would pay for a
 * step that fails or is not the one we expect) and "chain" (the Match moved on).
 */
const WALLET_TAKES_OVER = new Set(["unknown-program", "not-your-match", "match-limit", "no-account", "too-many-failures", "account-limit"]);

/**
 * Sends one of a Game's permissionless base-layer steps (`finalize`, `refund_untabled`, `close_assignment`) with the relayer
 * as caller, so the Player's wallet pays nothing. `ixFor(caller)` builds the instruction (null when there is nothing to do:
 * resolves ""); `pay()` is the old path, used only when the server cannot pay or the wallet cannot sign a sponsored transaction.
 * They get the Player's Gemas out of a Match, so the server pays for them while free transactions are paused, and is asked. A refusal or a chain failure is thrown (the Match moved on), never retried from the wallet.
 * A seat key asks the relayer (it holds no SOL); `pay` then uses `signer.fallbackPayer`, the wallet.
 */
export async function stepFree(
  signer: ChainSigner,
  getToken: GetToken,
  ixFor: (caller: PublicKey) => Promise<TransactionInstruction | TransactionInstruction[] | null>,
  pay: () => Promise<string>,
): Promise<string> {
  if (signer.signSerialized) {
    try {
      const ix = await ixFor(new PublicKey((await sponsorStatus()).relayer));
      return ix ? await sponsoredSend(signer, getToken, Array.isArray(ix) ? ix : [ix], { leaveUnclear: true }) : "";
    } catch (e) {
      if (!(e instanceof SponsorError && (e.selfPay || WALLET_TAKES_OVER.has(e.code)))) throw e;
    }
  }
  return pay();
}

interface FinalizingGame<A, P> {
  /** One instruction, or several sent together (Block Burst prepends `open_tournament` when a public settle needs it). */
  finalizeIx(caller: PublicKey, a: A): Promise<TransactionInstruction | TransactionInstruction[] | null>;
  finalize(payer: P, a: A): Promise<string>;
}

/** Settles a Match from its committed table. Resolves with "" when the Match is already settled. */
export const finalizeFree = <A, P>(game: FinalizingGame<A, P>, signer: ChainSigner, getToken: GetToken, a: A) =>
  stepFree(signer, getToken, (caller) => game.finalizeIx(caller, a), () => game.finalize((signer.fallbackPayer ?? signer) as unknown as P, a));

/** Refunds a joined Match that no table was ever assigned to (the Game's `refund_untabled`). */
export const refundUntabledFree = <P>(
  game: { refundUntabledIx(caller: PublicKey, match: PublicKey): Promise<TransactionInstruction>; refundUntabled(payer: P, match: PublicKey): Promise<string> },
  signer: ChainSigner,
  getToken: GetToken,
  match: PublicKey,
) => stepFree(signer, getToken, (caller) => game.refundUntabledIx(caller, match), () => game.refundUntabled((signer.fallbackPayer ?? signer) as unknown as P, match));

/** Least time between two tries of `refund_untabled` from one page. */
export const UNTABLED_GAP_MS = 8_000;

/** Failed tries in a row of `refund_untabled` from one page before the error is shown. */
export const UNTABLED_FAILS_BEFORE_ERROR = 3;

/**
 * Ticket 58: a joined Match still without a table `TABLE_WAIT_SECS` after the join is refunded by its Game, and any
 * participant's page sends it (`send`, which also runs the chunks). Resolves true when it tried this call. A lost race (the
 * other page or the sweep refunded first, or a table came) fails once and the next read no longer asks for the refund, so
 * an error is thrown only after `UNTABLED_FAILS_BEFORE_ERROR` failures in a row; the decoded error name cannot be relied
 * on (a Game's IDL may lag its program). `last` holds the time of the last try and the failures in a row, per page.
 */
export async function refundWhenUntabled(
  m: { status: "open" | "active" | "settled" | "refunded"; sides: readonly unknown[]; deadline: number },
  nowMs: number,
  last: { current: number; fails?: number },
  send: () => Promise<unknown>,
): Promise<boolean> {
  if (m.status !== "active" || isCancelling(m) || !untabledRefundDue(m.deadline, nowMs / 1000) || nowMs - last.current < UNTABLED_GAP_MS) return false;
  last.current = nowMs;
  try {
    await send();
    last.fails = 0;
  } catch (e) {
    last.fails = (last.fails ?? 0) + 1;
    if (last.fails >= UNTABLED_FAILS_BEFORE_ERROR) throw e;
  }
  return true;
}

/** Closes a finished Match's Assignment (the Game's `close_assignment`); its rent goes back to the operator, not the caller. */
export const closeAssignmentFree = <A, P>(
  game: { closeAssignmentIx(caller: PublicKey, a: A): Promise<TransactionInstruction>; closeAssignment(payer: P, a: A): Promise<string> },
  signer: ChainSigner,
  getToken: GetToken,
  a: A,
) => stepFree(signer, getToken, (caller) => game.closeAssignmentIx(caller, a), () => game.closeAssignment((signer.fallbackPayer ?? signer) as unknown as P, a));
