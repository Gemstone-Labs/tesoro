export function feeGemas(entry: bigint, platformBps: number, studioBps: number, leaderboardBps = 0): bigint {
  const pot = entry * 2n;
  return (pot * BigInt(platformBps)) / 10_000n + (pot * BigInt(studioBps)) / 10_000n + (pot * BigInt(leaderboardBps)) / 10_000n;
}

export interface BackedSplit {
  fees: number;
  /** What the loser's entry leaves after Fees: the amount the Offer splits. */
  surplus: number;
  playerShare: number;
  backerEntryBack: number;
  backerSurplus: number;
  /** Gemas the Backer gains (+) or loses (-) against before the Backing. */
  backerNet: number;
  /** Gemas the backed Player gains. Never negative: a backed Player is never debited. */
  playerNet: number;
}

/** The Backing settlement rule (tesoro_core `win_payouts`): Backer's entry back first, then the Offer's split of the surplus. */
export function backedSplit(a: { entry: number; platformBps: number; studioBps: number; leaderboardBps?: number; shareBps: number; won: boolean; /** The Fees the chain took (its settle run), in Gemas: used instead of working them out from the bps. */ feesTaken?: number }): BackedSplit {
  if (!a.won) {
    return { fees: 0, surplus: 0, playerShare: 0, backerEntryBack: 0, backerSurplus: 0, backerNet: -a.entry, playerNet: 0 };
  }
  const fees = a.feesTaken ?? Number(feeGemas(BigInt(a.entry), a.platformBps, a.studioBps, a.leaderboardBps));
  const surplus = a.entry - fees;
  const playerShare = Number((BigInt(surplus) * BigInt(a.shareBps)) / 10_000n);
  const backerSurplus = surplus - playerShare;
  return { fees, surplus, playerShare, backerEntryBack: a.entry, backerSurplus, backerNet: backerSurplus, playerNet: playerShare };
}

type Outcome = { session: { settled: boolean; result: "opener" | "joiner" | "draw" } | null; winner?: "opener" | "joiner" | "draw" | null };
const outcomeOf = (m: Outcome) => (m.session ? (m.session.settled ? m.session.result : null) : (m.winner ?? null));

/**
 * How one seat fared at settlement, from the result alone (never from the Gema change: a backed
 * Player's loss and a 0% share win both move 0 Gemas). Null until there is a result.
 */
export function seatResult(m: Outcome, seat: 0 | 1): "won" | "lost" | "draw" | null {
  const result = outcomeOf(m);
  if (!result) return null;
  if (result === "draw") return "draw";
  return (result === "opener") === (seat === 0) ? "won" : "lost";
}

/** A settled Match's result for the Player's seat, for the result screen: null while the winner is not known yet, never a guess. */
export function settledOutcome(m: Outcome & { seat: 0 | 1 | null }, refunded: boolean): "won" | "lost" | "draw" | "refunded" | null {
  if (refunded) return "refunded";
  return m.seat === null ? null : seatResult(m, m.seat);
}

/**
 * The Player's Gema change from a Match: refunds and draws are 0, a loss is the entry, a public win burns the entry too
 * (the winner earns TXP instead) and a private win (`challenge`) takes the loser's entry. Block Burst settles from its
 * Session; the other Games have none, so their winner comes in as `winner`.
 */
export function matchDelta(m: Outcome & { seat: 0 | 1 | null; entry: number; challenge: boolean; settled?: { delta: number } | null }): number {
  if (m.settled && m.seat !== null) return m.settled.delta;
  const result = m.seat === null ? null : seatResult(m, m.seat);
  if (result === null || result === "draw") return 0;
  return result === "won" && m.challenge ? m.entry : -m.entry;
}

/** The Backer's result of a Match they funded: the split on a win, the entry on a loss, 0 on a draw or refund. */
export function backerDelta(
  m: Outcome & { backerSeat: 0 | 1; entry: number; fees: { platformBps: number; studioBps: number }; shareBps: number; settled?: { delta: number } | null },
): number {
  if (m.settled) return m.settled.delta;
  const result = seatResult(m, m.backerSeat);
  if (result === null || result === "draw") return 0;
  return backedSplit({ entry: m.entry, ...m.fees, shareBps: m.shareBps, won: result === "won" }).backerNet;
}
