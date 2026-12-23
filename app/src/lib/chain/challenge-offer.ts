import type { GameId } from "@/lib/mock/types";
import type { ChainMatch } from "./read";
import { enterable } from "./queue";

/** Why a Challenge link cannot be joined, in the words its page shows. */
export const CHALLENGE_TEXT = {
  missing: "This Challenge does not exist.",
  own: "This is your own Challenge. Send the link to your opponent.",
  taken: "Someone already joined this Challenge.",
  "not-invited": "This Challenge was sent to another Player. Only they can accept it.",
  ended: "This Challenge has ended.",
  "not-challenge": "This link is not a Challenge.",
  asset: "Trading Duel plays SOL only now, so this Challenge can't be accepted.",
};
export type ChallengeProblem = keyof typeof CHALLENGE_TEXT;

/** What a Challenge link offers the Player who opens it, before any Gemas are spent. */
export type ChallengeOffer =
  | { kind: "offer"; game: GameId; entry: number; opener: string }
  /** The Player is already in this Match: nothing to accept, go on to it. */
  | { kind: "yours"; game: GameId }
  | { kind: "gone"; problem: ChallengeProblem; text: string };

const gone = (problem: ChallengeProblem): ChallengeOffer => ({ kind: "gone", problem, text: CHALLENGE_TEXT[problem] });

/** `m`: the Match read with the viewer's Account as `me`, so `seat` says whether they are already in it. */
export function challengeOffer(m: ChainMatch | null): ChallengeOffer {
  if (!m) return gone("missing");
  if (!m.challenge) return gone("not-challenge");
  if (m.seat !== null) return { kind: "yours", game: m.game };
  if (m.status === "active") return gone("taken");
  if (m.status !== "open") return gone("ended");
  if (m.notInvited) return gone("not-invited");
  if (!enterable(m.game, m.asset)) return gone("asset");
  return { kind: "offer", game: m.game, entry: m.entry, opener: m.opener };
}
