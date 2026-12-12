/**
 * Everything a transaction that closes a Match (a Game's finalize, refund_untabled, tesoro_core `refund_match`) adds
 * around its instruction: the `open_tournament` steps a public settle needs first, and the remaining accounts
 * (`settle.ts`). One read of the Match, Config and the Tournaments involved.
 */
import { ComputeBudgetProgram, type AccountMeta, type Connection, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { checkLegacy, fitsTx } from "../tx-size";
import { tournamentOpens } from "./ix";
import { configPda, tournamentPda } from "./pdas";
import { GRACE_MARGIN_SECS, closeRemaining } from "./settle";
import { decodeConfig, decodeMatch, decodeTournament, type CoreMatch } from "./state";

export interface Closing {
  match: CoreMatch;
  /** `open_tournament` instructions to send before the closing instruction. */
  prefix: TransactionInstruction[];
  remaining: AccountMeta[];
}

/**
 * What closing `match` needs at `now` (unix seconds), with `payer` paying any Tournament it opens. `null` when the
 * Match is gone or already closed. A `refund` credits no TXP (core's `refund_match`), so it passes no Tournament.
 */
export async function closingAccounts(conn: Pick<Connection, "getMultipleAccountsInfo">, match: PublicKey, payer: PublicKey, now = Math.floor(Date.now() / 1000), opts: { refund?: boolean } = {}): Promise<Closing | null> {
  const [m, c] = await conn.getMultipleAccountsInfo([match, configPda()], "confirmed");
  if (!m || !c) return null;
  const decoded = decodeMatch(m.data);
  if (decoded.stage === "closed") return null;
  const config = decodeConfig(c.data);
  const joinedPublic = !opts.refund && !decoded.private && decoded.b !== null && decoded.tournament > 0n;
  if (!joinedPublic) {
    return { match: decoded, prefix: [], remaining: closeRemaining({ private: decoded.private, a: decoded.a, b: decoded.b, paired: null, latest: config.latestTournament }, now) };
  }
  const [paired, latest] = await conn.getMultipleAccountsInfo([tournamentPda(decoded.tournament), tournamentPda(config.latestTournament)], "confirmed");
  if (!paired || !latest) throw new Error("A Tournament of this Match is missing.");
  const pairedWindow = decodeTournament(paired.data);
  // The settle credits the pairing Tournament while it takes TXP; otherwise the latest, opened first if it no longer does.
  // Within GRACE_MARGIN_SECS of the grace's end the transaction may land on either side of it, so the next one opens already
  // (its predecessor has ended long before: the grace is an hour) and both are passed.
  const opens =
    pairedWindow.end + pairedWindow.sealGraceSecs - GRACE_MARGIN_SECS > now
      ? { ixs: [], latest: config.latestTournament }
      : tournamentOpens({ config, tournament: decodeTournament(latest.data) }, "takesTxp", payer, now + GRACE_MARGIN_SECS);
  return {
    match: decoded,
    prefix: opens.ixs,
    remaining: closeRemaining({ private: false, a: decoded.a, b: decoded.b, paired: pairedWindow, latest: opens.latest }, now),
  };
}

/**
 * A wallet or the keeper sends a legacy transaction without the sponsor's lookup table. Keep the opens
 * with finalize when they fit. Otherwise confirm the opens first, retaining both possible TXP destinations
 * on finalize across the grace boundary. A retry reads Config again and skips any opens already confirmed.
 */
export async function sendLegacyFinalize(
  payer: PublicKey,
  ixs: TransactionInstruction[],
  units: number,
  send: (step: string, instructions: TransactionInstruction[]) => Promise<string>,
): Promise<string> {
  const budget = ComputeBudgetProgram.setComputeUnitLimit({ units });
  const together = [budget, ...ixs];
  if (fitsTx(payer, together, { legacy: true })) return send("finalize", together);

  const opens = [budget, ...ixs.slice(0, -1)];
  const finalize = [budget, ixs.at(-1)!];
  checkLegacy(payer, opens);
  checkLegacy(payer, finalize);
  await send("open_tournament", opens);
  return send("finalize", finalize);
}
