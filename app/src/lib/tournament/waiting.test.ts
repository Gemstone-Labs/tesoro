import { describe, expect, it } from "vitest";
import { livePrizes } from "./odds";
import { publicWinTxp, USDO } from "./rules";
import { STARTING_PRIZE_RULES } from "./simulate";
import { waitingInPool, waitingLine } from "./waiting";

const FIRST_WIN = "The first public win starts this Tournament’s prizes.";
/** The Tournament as the API plans it at the launch Payout cap, with `totalTxp` won so far. */
const at = (totalTxp: bigint, stage: "running" | "sealed" = "running", [pool, rollover] = [400n * USDO, 74_812_500n]) => {
  const { promised } = livePrizes({ pool, rollover, totalTxp, rules: STARTING_PRIZE_RULES, maxPayoutPerTxp: 19_000n });
  return { stage, end: 1_000, totalTxp: String(totalTxp), pool: String(pool), rollover: String(rollover), promised: String(promised) };
};
const smallestWin = publicWinTxp(1n)!;

describe("money waiting while the planned prizes read $0", () => {
  it("before any TXP: the Pool and the Rollover together, started by the first public win", () => {
    expect(waitingInPool(at(0n))).toBe(474_812_500n);
    expect(waitingLine(at(0n), 500)).toBe(FIRST_WIN);
  });

  it("that claim holds: no TXP plans no prizes, and the smallest public win ($1) plans some", () => {
    expect(BigInt(at(0n).promised)).toBe(0n);
    expect(BigInt(at(smallestWin).promised)).toBeGreaterThan(0n);
  });

  it("after a first $1 win the prizes are still cents: no $0, and no promise of a first win", () => {
    const c = at(smallestWin);
    expect(waitingInPool(c)).toBe(474_812_500n);
    expect(waitingLine(c, 500)).toBe("Prizes grow with every public win.");
  });

  it("gives way to the prizes once they reach a dollar", () => {
    expect(waitingInPool(at(1_000n))).toBeNull();
  });

  it("is null with nothing waiting", () => {
    expect(waitingInPool(at(0n, "running", [0n, 0n]))).toBeNull();
  });

  it("promises no prizes once the Tournament has ended", () => {
    for (const line of [waitingLine(at(0n), 1_000), waitingLine(at(0n, "sealed"), 500)]) expect(line).toBe("With no TXP, it all rolls into the next Tournament.");
    expect(waitingLine(at(smallestWin, "sealed"), 500)).toBe("What the prizes don’t take rolls into the next Tournament.");
  });
});
