import { describe, expect, it } from "vitest";
import type { PrizeJson } from "./notices";
import type { PastPrize } from "./view";
import { myResult, prizesWon, wholeUsd, winnerLine, winnersOf } from "./winners";

const USDO = 1_000_000n;
const prize = (kind: PastPrize["kind"], index: number, dollars: number, account: string | null, state: PastPrize["state"]): PastPrize => ({
  kind, index, arg: index, number: index, amount: String(BigInt(dollars) * USDO), point: "1", account, state, signature: null,
});
const PRIZES = [
  prize("grand", 0, 42_500, "ana", "to-claim"),
  prize("big", 0, 4_250, "ben", "claimed"),
  prize("big", 1, 4_250, "cai", "rolled-over"),
  prize("small", 0, 25, "ana", "paid"),
  prize("small", 1, 25, "ana", "paid"),
  prize("small", 2, 25, "dee", "paid"),
  prize("small", 3, 25, null, "rolled-over"),
];

describe("winnersOf", () => {
  it("gives every Player one row, largest total first, the viewer on top", () => {
    const rows = winnersOf(PRIZES, "dee");
    expect(rows.map((w) => [w.account, w.total / USDO])).toEqual([["dee", 25n], ["ana", 42_550n], ["ben", 4_250n], [null, 4_275n]]);
  });
  it("puts prizes nobody got in one last row, never under the Player whose TXP was drawn", () => {
    const rows = winnersOf(PRIZES, null);
    expect(rows.at(-1)).toMatchObject({ account: null });
    expect(rows.some((w) => w.account === "cai")).toBe(false);
  });
  it("pays out exactly what was drawn", () => {
    const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
    expect(sum(winnersOf(PRIZES, "ana").map((w) => w.total))).toBe(sum(PRIZES.map((p) => BigInt(p.amount))));
  });
});

describe("winnerLine", () => {
  const line = (account: string | null) => winnerLine(winnersOf(PRIZES, null).find((w) => w.account === account)!.prizes);
  it("names the big prizes, counts the small ones, and says where they stand only when all agree", () => {
    expect(line("ana")).toBe("Grand prize and 2 prizes");
    expect(line("ben")).toBe("Big prize 1 · Claimed");
    expect(line("dee")).toBe("1 prize · Paid");
    expect(line(null)).toBe("Big prize 2 and 1 prize · Rolled into the next Tournament");
  });
});

describe("myResult", () => {
  it("adds up what the viewer won and what still waits for them", () => {
    expect(myResult(PRIZES, "ana")).toEqual({ total: 42_550n * USDO, count: 3, toClaim: 1, waiting: 0 });
  });
  it("is null with nothing won, for a prize that rolled over, and signed out", () => {
    expect(myResult(PRIZES, "eve")).toBeNull();
    expect(myResult(PRIZES, "cai")).toBeNull();
    expect(myResult(PRIZES, null)).toBeNull();
  });
});

describe("prizesWon", () => {
  const p = (n: number, kind: PrizeJson["kind"], num: number, dollars: number | null): PrizeJson => ({ n, kind, prize: num, amount: dollars === null ? null : String(BigInt(dollars) * USDO), signature: "s", blockTime: 1 });
  it("counts paid and claimed prizes of every Tournament, and shows the latest one's, largest first", () => {
    const r = prizesWon([p(6, "small-paid", 3, 25), p(6, "big-won", 2, null), p(6, "big-claimed", 2, 4_250), p(4, "small-paid", 9, 25)]);
    expect(r).toEqual({ total: 4_300n * USDO, latest: { n: 6, amounts: [4_250n * USDO, 25n * USDO] }, unclaimed: 0 });
  });
  it("counts a big prize without its claim apart, never in the total", () => {
    expect(prizesWon([p(6, "big-won", 0, null), p(3, "big-won", 0, null), p(3, "big-claimed", 0, 500)])).toEqual({ total: 500n * USDO, latest: { n: 3, amounts: [500n * USDO] }, unclaimed: 1 });
  });
});

describe("wholeUsd", () => {
  it("drops the cents, never rounding a prize up", () => {
    expect(wholeUsd(156_712_990_000n)).toBe("$156,712");
  });
});
