/**
 * The remaining accounts a Match's closing instruction needs (tesoro_core `settle_match` / `refund_match`, reached by
 * a Game's finalize or refund CPI, which forwards them as they are). The core finds them by address
 * (`programs/tesoro_core/src/instructions/matching.rs`, `apply` and `credit_txp`), so order does not matter and an
 * extra account is harmless; a missing one fails the transaction.
 *
 *  - both Players' Accounts (their Gemas change), writable;
 *  - each side's Protections when its entry counted against an Entry Limit (`limit_from` set), writable;
 *  - for a joined public Match: the Tournament stored at pairing and, after its seal grace, the latest one; and in
 *    the Tournament the win is credited to, both Players' TXP records and shards (the winner's is written or created;
 *    the result is not known when the transaction is built).
 */
import type { AccountMeta, PublicKey } from "@solana/web3.js";
import { protectionsPda, shardOf, shardPda, tournamentPda, txpRecordPda } from "./pdas";
import type { TournamentWindow } from "./tournament";

export interface ClosingParty {
  /** The Player's Account (not the wallet). */
  player: PublicKey;
  /** When the entry started counting against the Entry Limit; zero when no limit was in force. */
  limitFrom: bigint;
}

export interface ClosingMatch {
  private: boolean;
  a: ClosingParty;
  b: ClosingParty | null;
  /** The Tournament stored at pairing; `null` while the Match was never joined. */
  paired: TournamentWindow | null;
  /** `Config.latest_tournament` once any `open_tournament` the transaction prepends has run. */
  latest: bigint;
}

/** Seconds around the end of the seal grace in which the clock the program reads may land on either side. */
export const GRACE_MARGIN_SECS = 120;

export function closeRemaining(m: ClosingMatch, now: number): AccountMeta[] {
  const out: AccountMeta[] = [];
  const add = (pubkey: PublicKey, isWritable: boolean) => {
    if (!out.some((x) => x.pubkey.equals(pubkey))) out.push({ pubkey, isSigner: false, isWritable });
  };
  const sides = m.b ? [m.a, m.b] : [m.a];
  for (const s of sides) add(s.player, true);
  for (const s of sides) if (s.limitFrom !== 0n) add(protectionsPda(s.player), true);
  // An Open Match: core reads the opener's Protections to let anyone refund it while the opener is away.
  if (!m.b) add(protectionsPda(m.a.player), true);
  if (m.private || !m.b || !m.paired) return out;

  const graceEnds = m.paired.end + m.paired.sealGraceSecs;
  const credited: bigint[] = [];
  if (now < graceEnds + GRACE_MARGIN_SECS) credited.push(m.paired.n);
  if (now >= graceEnds - GRACE_MARGIN_SECS && m.latest !== m.paired.n) credited.push(m.latest);
  add(tournamentPda(m.paired.n), false);
  if (m.latest !== m.paired.n) add(tournamentPda(m.latest), false);
  for (const n of credited) {
    for (const s of sides) {
      add(txpRecordPda(n, s.player), true);
      add(shardPda(n, shardOf(s.player)), true);
    }
  }
  return out;
}
