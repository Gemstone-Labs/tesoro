import { USDO } from "./rules";
import type { CurrentTournament } from "./view";

/**
 * The money a draw takes prizes from (the Pool and the Rollover, USDO base units) while the planned prizes are under $1 and
 * would read "$0". Every Tournament starts so: the Payout cap allows a fixed amount per TXP, and nobody has any yet. Null
 * once the prizes show, or with nothing waiting.
 */
export function waitingInPool(c: Pick<CurrentTournament, "pool" | "rollover" | "promised">): bigint | null {
  const amount = BigInt(c.pool) + BigInt(c.rollover);
  return amount > 0n && BigInt(c.promised) < USDO ? amount : null;
}

/** Whether a public win still adds TXP to this Tournament. */
export const winsCount = (c: Pick<CurrentTournament, "stage" | "end">, now: number) => c.stage === "running" && now < c.end;

/** What has to happen for the waiting money to be paid out. */
export function waitingLine(c: Pick<CurrentTournament, "stage" | "end" | "totalTxp">, now: number): string {
  const noTxp = BigInt(c.totalTxp) === 0n;
  if (winsCount(c, now)) return noTxp ? "The first public win starts this Tournament’s prizes." : "Prizes grow with every public win.";
  return noTxp ? "With no TXP, it all rolls into the next Tournament." : "What the prizes don’t take rolls into the next Tournament.";
}
