import type { PastPrize, PastTournament } from "./view";

export interface OpenClaim {
  t: PastTournament;
  p: PastPrize;
}

export const claimKey = (n: number, prize: number) => `${n}:${prize}`;

/** The big prizes `me` can claim now, the soonest deadline first. The read can be a little old, so the deadline is checked again here. */
export function openClaims(past: PastTournament[], me: string | null, now: number): OpenClaim[] {
  if (!me) return [];
  return past
    .filter((t) => now < t.claimUntil)
    .flatMap((t) => t.prizes.filter((p) => p.account === me && p.state === "to-claim").map((p) => ({ t, p })))
    .sort((a, b) => a.t.claimUntil - b.t.claimUntil);
}
