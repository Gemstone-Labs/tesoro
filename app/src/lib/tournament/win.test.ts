import { describe, expect, it } from "vitest";
import { PRIVATE_WIN_LINE, winLine, winOf } from "./win";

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
