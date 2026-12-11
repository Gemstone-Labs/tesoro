import { describe, expect, it } from "vitest";
import { coreInstructionsOf } from "./core-ix";
import { coreIx, key, matchClosed, rawTx } from "./test-tx";

const opener = key(1);
const matchState = key(2);

describe("core instructions of a transaction", () => {
  it("finds the instruction core ran inside a game's settle, by name, with its accounts by name", () => {
    const settle = coreIx("settle_match", { match_state: matchState });
    const tx = rawTx("finalize", [{ program: key(9), accounts: [], data: Buffer.alloc(8), inner: [settle] }]);
    expect(coreInstructionsOf(tx).map((i) => i.name)).toEqual(["settle_match"]);
    expect(coreInstructionsOf(tx)[0].account("match_state")).toBe(matchState);
  });

  it("finds a top-level core instruction", () => {
    const tx = rawTx("close", [coreIx("close_match", { match_state: matchState })]);
    expect(coreInstructionsOf(tx).map((i) => i.name)).toEqual(["close_match"]);
  });

  it("does not count core's events as instructions", () => {
    const tx = rawTx("closed", [{ program: key(9), accounts: [], data: Buffer.alloc(8), inner: [matchClosed({ opener, n: 1, game: key(3), kind: 0, winner: 0, entry: 1_000_000, a: opener, b: key(4) })] }]);
    expect(coreInstructionsOf(tx)).toEqual([]);
  });

  it("ignores other programs' instructions, even with the same bytes", () => {
    const forged = rawTx("forged", [{ ...coreIx("close_match", { match_state: matchState }), program: key(77) }]);
    expect(coreInstructionsOf(forged)).toEqual([]);
  });
});
