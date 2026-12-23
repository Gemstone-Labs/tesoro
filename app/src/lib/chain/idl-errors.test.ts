import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The deployed sbpf-v3 build (05cbf013), except Trading Duel from product backlog 11 and Hold'em with the
// reveal step's three errors (6046 to 6048, appended).
// All six builds number their errors consecutively from 6000.
// tesoro_core is the build awaiting release, not the deployed one: it appends 6074 to 6077 (BuildNotRecorded,
// NotYourChallenge, OpenerAway, OpponentNeedsPrivate) after the deployed 6073.
const lastCode = {
  block_puzzle: 6050,
  holdem: 6049,
  railcar: 6027,
  tesoro_core: 6077,
  trading_duel: 6036,
  vanguard: 6049,
};
const dir = new URL("./idl/", import.meta.url);

describe("deployed IDL errors", () => {
  it("covers every app IDL", () => {
    expect(readdirSync(dir).filter(f => f.endsWith(".json")).sort()).toEqual(Object.keys(lastCode).map(n => n + ".json"));
  });
  for (const [program, last] of Object.entries(lastCode)) {
    it(program, () => {
      const idl = JSON.parse(readFileSync(new URL(program + ".json", dir), "utf8"));
      expect(idl.errors.map((e: { code: number }) => e.code)).toEqual(
        Array.from({ length: last - 6000 + 1 }, (_, i) => 6000 + i),
      );
    });
  }
});
