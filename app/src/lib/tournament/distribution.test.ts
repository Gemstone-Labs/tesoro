import { expect, it } from "vitest";
import { distributionPlan, payWeek, reach } from "./distribution";
import { USDO } from "./rules";

it("trades five automatic prizes above the ID tier for twenty at parity", () => {
  const plan = (size: number) => distributionPlan(1_000n * USDO, 0n, 60_000, size).plan;
  expect(plan(100)).toMatchObject({ grand: 250n * USDO, bigEach: 25n * USDO, smallCount: 5, smallPrize: 100n * USDO });
  expect(plan(25)).toMatchObject({ bigEach: 25n * USDO, smallCount: 20, smallPrize: 25n * USDO });
});

it("pays repeat small hits but carries duplicate big prizes and unfrozen funds forward", () => {
  const week = payWeek(900n * USDO, 200n * USDO, [0, 50_000], 100, 42);
  // 950 frozen. One grand and four small prizes paid. Ten big hits skipped.
  expect(week.winners).toEqual([1, 1, 1, 1, 1]);
  expect(week.skipped).toBe(10);
  expect(week.rollover).toBe(462_500_000n);
});

it("preserves both large-pool examples and grows capped prizes in whole USDO", () => {
  const plan = (pool: number, size: number) => distributionPlan(BigInt(pool) * USDO, 0n, 20_000_000, size).plan;
  expect(plan(170_000, 100)).toMatchObject({ grand: 42_500n * USDO, bigEach: 4_250n * USDO, smallCount: 850 });
  expect(plan(170_000, 25).smallCount).toBe(3_400);
  expect(plan(220_000, 25)).toMatchObject({ smallCount: 4096, smallPrize: 26n * USDO, remainder: 3504n * USDO });
});

it("carries everything when no Player earns TXP", () => {
  expect(payWeek(USDO, USDO, [0], 25, 7)).toMatchObject({ winners: [], skipped: 0, rollover: 2n * USDO });
});

it("counts the same Player once across weeks and includes non-winners in the denominator", () => {
  expect(reach([5, 5, 50], [[0, 0], [0], [], [2]])).toEqual([
    { spend: 5, players: 2, paidPlayers: 1, repeat: 1 },
    { spend: 50, players: 1, paidPlayers: 1, repeat: 0 },
  ]);
});
