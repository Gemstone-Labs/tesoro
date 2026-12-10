import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import vectors from "../../../../crates/tournament_rules/tests/vectors.json";
import { drawnPoint, drawnPointPreimage, prizePlan, publicWinTxp, railcarTxp, USDO, type PrizeRules } from "./rules";

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));
const sha256 = (data: Uint8Array) => Uint8Array.from(createHash("sha256").update(data).digest());

describe("worked example (spec)", () => {
  it("a public win earns 100 / 500 / 1,000 TXP on the 1 / 5 / 10 Gema ladder", () => {
    expect([1n, 5n, 10n].map(publicWinTxp)).toEqual([100n, 500n, 1_000n]);
  });

  it("Railcar shares 50 TXP per Gema aboard: 10 riders 300 / 125 / 75, 5 riders 151 / 62 / 37", () => {
    expect(railcarTxp(10, 1n, 3)).toEqual([300n, 125n, 75n]);
    expect(railcarTxp(5, 1n, 3)).toEqual([151n, 62n, 37n]);
  });

  it("a Pool of 170,000 USDO pays 42,500, ten of 4,250 and 850 of 100", () => {
    const rules: PrizeRules = { grandBps: 2_500, bigCount: 10, bigBps: 250, smallBps: 5_000, smallPrize: 100n * USDO, maxSmall: 4_096 };
    expect(prizePlan(170_000n * USDO, rules)).toEqual({ grand: 42_500n * USDO, bigEach: 4_250n * USDO, bigCount: 10, smallPrize: 100n * USDO, smallCount: 850, remainder: 0n });
  });
});

describe("Rust parity vectors (crates/tournament_rules)", () => {
  it("has vectors", () => {
    expect(vectors.railcar.length).toBe(500);
    expect(vectors.plans.length).toBe(35);
    expect(vectors.points.length).toBe(40);
  });

  it.each(vectors.wins.map((v) => [v.entryGemas, v] as const))("public win at %i Gemas", (_e, v) => {
    expect(publicWinTxp(BigInt(v.entryGemas))).toBe(BigInt(v.txp));
  });

  it("every Railcar car size and placing matches", () => {
    for (const v of vectors.railcar) {
      expect(railcarTxp(v.seats, BigInt(v.entryGemas), v.placed), `${v.seats} seats, ${v.placed} placed`).toEqual(v.txp.map(BigInt));
    }
  });

  it.each(vectors.plans.map((v, i) => [i, v] as const))("plan %i", (_i, v) => {
    const rules: PrizeRules = { ...v.rules, smallPrize: BigInt(v.rules.smallPrize) };
    const frozen = BigInt(v.frozen);
    if ("error" in v.plan) {
      expect(() => prizePlan(frozen, rules)).toThrow(v.plan.error);
      return;
    }
    expect(prizePlan(frozen, rules)).toEqual({
      grand: BigInt(v.plan.grand), bigEach: BigInt(v.plan.bigEach), bigCount: v.plan.bigCount,
      smallPrize: BigInt(v.plan.smallPrize), smallCount: v.plan.smallCount, remainder: BigInt(v.plan.remainder),
    });
  });

  it.each(vectors.points.map((v, i) => [i, v] as const))("drawn point %i", (_i, v) => {
    const pre = drawnPointPreimage(bytes(v.programId), BigInt(v.tournament), bytes(v.randomness), v.prize, v.attempt);
    expect(Buffer.from(pre).toString("hex")).toBe(v.preimage);
    const point = drawnPoint(sha256(pre), BigInt(v.totalTxp));
    expect(point === null ? null : point.toString()).toBe(v.point);
  });
});
