import { describe, expect, it } from "vitest";
import { covering, lineOf, type SealedRecord } from "./draw-check";
import { PRIVATE_WIN_LINE, winChances, winLine, winOf, winTxp } from "./win";

// The spec's result table: a public $5 win earns 500 TXP; a private win takes both entries.
describe("what a win gives", () => {
  it("public: 100 TXP per Gema of entry", () => {
    expect(winOf(1, false)).toEqual({ kind: "txp", txp: 100 });
    expect(winOf(5, false)).toEqual({ kind: "txp", txp: 500 });
    expect(winOf(10, false)).toEqual({ kind: "txp", txp: 1000 });
    expect(winLine(5, false)).toBe("Win 500 TXP for this Tournament's prize draw");
  });

  it("private: both entries, no TXP", () => {
    expect(winOf(5, true)).toEqual({ kind: "gemas", gemas: 10 });
    expect(winLine(5, true)).toBe("Private: winner takes both entries, no TXP");
    expect(PRIVATE_WIN_LINE).toBe("Private: winner takes both entries, no TXP");
  });
});

describe("what a win is worth in the draw", () => {
  it("says the chances in plain words at every entry", () => {
    expect([1, 5, 10].map(winChances)).toEqual(["a win = 100 chances at every prize", "a win = 500 chances at every prize", "a win = 1,000 chances at every prize"]);
  });

  it("is true of the draw: of all the points a prize can land on, a win covers exactly its TXP", () => {
    let start = 0n;
    const line = lineOf(
      [1, 5, 10].map((entry): SealedRecord => {
        const txp = BigInt(winTxp(entry));
        const r = { address: `r${entry}`, account: `a${entry}`, txp, sealedStart: start, excluded: false };
        start += txp;
        return r;
      }),
    );
    const points = new Map<string, number>();
    for (let p = 0n; p < start; p++) {
      const { account } = covering(line, p)!;
      points.set(account, (points.get(account) ?? 0) + 1);
    }
    expect(Object.fromEntries(points)).toEqual({ a1: 100, a5: 500, a10: 1_000 });
  });
});
