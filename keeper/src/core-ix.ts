import { SystemProgram, type Connection, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { coreIx } from "../../app/src/lib/chain/core-ix.ts";
import { closingAccounts } from "../../app/src/lib/chain/core/closing.ts";
import { CORE_ID, receiptPda } from "../../app/src/lib/chain/core/pdas.ts";
import { eventAuthority, gameRecordOf, programDataOf } from "./kit.ts";

/**
 * The tesoro_core instructions the keeper sends, built from the IDL (`coreIx`): a renamed or reordered account fails in the
 * test, not on the chain. The same builders as the app's, so the page and the keeper close a Match the same way.
 */

/**
 * `refund_match` of an Open or Active Match: the Game's authority at any time, anyone once its deadline passed or its Game
 * was upgraded. Gives both entries back in this one instruction; the remaining accounts are what it credits. Null when the
 * Match is gone or already closed.
 */
export async function refundMatchIx(conn: Pick<Connection, "getMultipleAccountsInfo">, o: { caller: PublicKey; payer: PublicKey; matchState: PublicKey }): Promise<TransactionInstruction | null> {
  const closing = await closingAccounts(conn, o.matchState, o.payer, undefined, { refund: true });
  if (!closing) return null;
  const game = closing.match.game;
  return coreIx(
    "refund_match",
    {
      caller: o.caller,
      payer: o.payer,
      game_record: gameRecordOf(game),
      game_program: game,
      program_data: programDataOf(game),
      match_state: o.matchState,
      receipt: receiptPda(o.matchState),
      system_program: SystemProgram.programId,
      event_authority: eventAuthority,
      program: CORE_ID,
    },
    {},
    closing.remaining,
  );
}

/** Anyone: closes a Closed Match's account; its rent goes back to `matchPayer`, the key that paid it. */
export const closeMatchIx = (o: { caller: PublicKey; matchState: PublicKey; matchPayer: PublicKey }): TransactionInstruction =>
  coreIx("close_match", { caller: o.caller, match_state: o.matchState, payer: o.matchPayer });

export const closeReceiptIx = (o: { caller: PublicKey; receipt: PublicKey; payer: PublicKey }): TransactionInstruction => coreIx("close_receipt", { caller: o.caller, receipt: o.receipt, payer: o.payer });

export const closePairIx = (o: { caller: PublicKey; pair: PublicKey; payer: PublicKey }): TransactionInstruction => coreIx("close_pair", { caller: o.caller, pair: o.pair, payer: o.payer });

export const refreshListingIx = (o: { gameRecord: PublicKey; game: PublicKey }): TransactionInstruction =>
  coreIx("refresh_listing", { game_record: o.gameRecord, game_program: o.game, program_data: programDataOf(o.game) });
