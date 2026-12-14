import { describe, expect, it } from "vitest";
import { buildReveal, myAwards } from "./reveal";
import type { PastPrize } from "./view";

const USDO = 1_000_000n;
const prize = (p: Partial<PastPrize> & Pick<PastPrize, "kind" | "index" | "number">): PastPrize => ({ arg: p.index, amount: String(100n * USDO), point: "1", account: "Other", state: "paid", signature: null, ...p });

// A recorded draw: grand to Ana (unclaimed), two big prizes (one rolled over), four small prizes.
const draw = {
  prizes: [
    prize({ kind: "small", index: 0, number: 3, account: "Ben", state: "paid" }),
    prize({ kind: "big", index: 1, number: 2, amount: String(4_250n * USDO), account: "Cy", state: "rolled-over" }),
    prize({ kind: "grand", index: 0, number: 0, amount: String(42_500n * USDO), account: "Ana", state: "to-claim" }),
    prize({ kind: "big", index: 0, number: 1, amount: String(4_250n * USDO), account: "Dee", state: "claimed" }),
    prize({ kind: "small", index: 1, number: 4, account: "Ana", state: "waiting" }),
    prize({ kind: "small", index: 2, number: 5, account: null, point: null, state: "rolled-over" }),
    prize({ kind: "small", index: 3, number: 6, account: "Ben", state: "paid" }),
  ],
};

describe("buildReveal", () => {
  it("plays the grand prize first, then big prizes in order, then the small prizes as one count", () => {
    const steps = buildReveal(draw, null);
    expect(steps.map((s) => s.id)).toEqual(["grand", "big", "small"]);
    const big = steps[1];
    expect(big.id === "big" && big.awards.map((a) => a.name)).toEqual(["Big prize 1", "Big prize 2"]);
  });

  it("tells drawn, paid, pending and rolled-over awards apart", () => {
    const [grand, big, small] = buildReveal(draw, null);
    expect(grand.id === "grand" && grand.awards[0].status).toBe("pending");
    expect(big.id === "big" && big.awards.map((a) => a.status)).toEqual(["paid", "rolled-over"]);
    expect(small).toMatchObject({ count: 4, paid: 2, pending: 1, rolledOver: 1 });
  });

  it("counts the viewer's prizes, small ones too, for the You won moment", () => {
    const steps = buildReveal(draw, "Ana");
    expect(myAwards(steps)).toEqual({ count: 2, total: 42_500n * USDO + 100n * USDO });
    expect(myAwards(buildReveal(draw, null))).toEqual({ count: 0, total: 0n });
  });

  it("is the same for every viewer apart from what is theirs", () => {
    const strip = (me: string | null) => JSON.stringify(buildReveal(draw, me), (k, v) => (k === "mine" ? undefined : v));
    expect(strip("Ana")).toBe(strip("Zed"));
  });

  it("yields identical steps on every reload and from every client, whatever order the prizes arrive in", () => {
    const first = JSON.stringify(buildReveal(draw, "Ana"), (_, v) => (typeof v === "bigint" ? String(v) : v));
    for (const prizes of [[...draw.prizes].reverse(), [...draw.prizes].sort((a, b) => a.number - b.number)]) {
      expect(JSON.stringify(buildReveal({ prizes }, "Ana"))).toBe(first);
    }
  });
});
