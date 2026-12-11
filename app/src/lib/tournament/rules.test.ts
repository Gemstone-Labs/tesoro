import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import vectors from "../../../../crates/tournament_rules/tests/vectors.json";
import { drawnPoint, drawnPointPreimage, drawWindow, frozenPrizeMoney, prizeNumber, prizePlan, publicWinTxp, railcarTxp, USDO, type Prize, type PrizeRules } from "./rules";

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));
const sha256 = (data: Uint8Array) => Uint8Array.from(createHash("sha256").update(data).digest());

describe("worked example (spec)", () => {
  it("a public win earns 100 / 500 / 1,000 TXP on the 1 / 5 / 10 Gema ladder", () => {
    expect([1n, 5n, 10n].map(publicWinTxp)).toEqual([100n, 500n, 1_000n]);
  });

  it("Railcar shares 50 TXP per Gema aboard: 10 seats 300 / 125 / 75, 5 seats 151 / 62 / 37", () => {
    expect(railcarTxp(10, 1n, 3)).toEqual([300n, 125n, 75n]);
    expect(railcarTxp(5, 1n, 3)).toEqual([151n, 62n, 37n]);
  });

  it("a Pool of 170,000 USDO pays 42,500, ten of 4,250 and 850 of 100", () => {
    const rules: PrizeRules = { grandBps: 2_500, bigCount: 10, bigBps: 250, smallBps: 5_000, smallPrize: 100n * USDO, maxSmall: 4_096 };
    const plan = prizePlan(170_000n * USDO, 10_000_000n, rules);
    expect(plan).toEqual({ grand: 42_500n * USDO, bigEach: 4_250n * USDO, bigCount: 10, smallPrize: 100n * USDO, smallCount: 850, remainder: 0n });
    expect(prizeNumber(plan, { kind: "small", index: 311 })).toBe(322);
  });

  it("past 4,096 small prizes each one grows in whole USDO: 300,001 with a limit of 1,000 pays 150 each", () => {
    const rules: PrizeRules = { grandBps: 2_500, bigCount: 10, bigBps: 250, smallBps: 5_000, smallPrize: 100n * USDO, maxSmall: 1_000 };
    const plan = prizePlan(300_001n * USDO, 10_000_000n, rules);
    expect([plan.smallPrize, plan.smallCount, plan.remainder]).toEqual([150n * USDO, 1_000, 500_000n]);
  });

  it("the Payout cap: 10,000,000 TXP at 0.019 USDO each freezes 190,000 of a 230,000 Pool and Rollover", () => {
    expect(frozenPrizeMoney(200_000n * USDO, 30_000n * USDO, 10_000_000n, 19_000n)).toBe(190_000n * USDO);
  });

  it("rules a u16 / u8 / u32 field could not hold are refused", () => {
    const rules: PrizeRules = { grandBps: 2_500, bigCount: 10, bigBps: 250, smallBps: 5_000, smallPrize: 100n * USDO, maxSmall: 4_096 };
    expect(() => prizePlan(1n, 1n, { ...rules, grandBps: 2_500.5, smallBps: 4_999.5 })).toThrow("Overflow");
    expect(() => prizePlan(1n, 1n, { ...rules, grandBps: -500, smallBps: 8_000 })).toThrow("Overflow");
  });

  it("TXP beyond a u64 is refused, as on chain", () => {
    expect(publicWinTxp(2n ** 64n / 99n)).toBeNull();
    expect(railcarTxp(100, 2n ** 64n / 100n, 3)).toBeNull();
  });
});

describe("Rust parity vectors (crates/tournament_rules)", () => {
  it("has vectors", () => {
    expect(vectors.railcar.length).toBe(500);
    expect(vectors.plans.length).toBe(128);
    expect(vectors.frozen.length).toBe(180);
    expect(new Set(vectors.plans.map((v) => ("error" in v.plan ? v.plan.error : "ok")))).toEqual(
      new Set(["ok", "SharesNot100Percent", "TooManyBigPrizes", "SmallPrizeTooSmall", "TooManySmallPrizes"]),
    );
    expect(vectors.drawnPoints.length).toBe(40);
  });

  it.each(vectors.wins.map((v) => [v.entryGemas, v] as const))("public win at %i Gemas", (_e, v) => {
    expect(publicWinTxp(BigInt(v.entryGemas))).toBe(BigInt(v.txp!));
  });

  it("every Railcar car size and placing matches", () => {
    for (const v of vectors.railcar) {
      expect(railcarTxp(v.seats, BigInt(v.entryGemas), v.placed), `${v.seats} seats, ${v.placed} placed`).toEqual(v.txp.map(BigInt));
    }
  });

  it.each(vectors.plans.map((v, i) => [i, v] as const))("plan %i", (_i, v) => {
    const rules: PrizeRules = { ...v.rules, smallPrize: BigInt(v.rules.smallPrize) };
    const [frozen, totalTxp] = [BigInt(v.frozen), BigInt(v.totalTxp)];
    if ("error" in v.plan) {
      expect(() => prizePlan(frozen, totalTxp, rules)).toThrow(v.plan.error);
      return;
    }
    const plan = prizePlan(frozen, totalTxp, rules);
    expect(plan).toEqual({
      grand: BigInt(v.plan.grand), bigEach: BigInt(v.plan.bigEach), bigCount: v.plan.bigCount,
      smallPrize: BigInt(v.plan.smallPrize), smallCount: v.plan.smallCount, remainder: BigInt(v.plan.remainder),
    });
    for (const probe of v.plan.numbers) expect(prizeNumber(plan, probe as Prize), JSON.stringify(probe)).toBe(probe.number);
  });

  it("the Payout cap freezes the same amount for every Pool, Rollover and TXP total", () => {
    for (const v of vectors.frozen) {
      expect(frozenPrizeMoney(BigInt(v.pool), BigInt(v.rollover), BigInt(v.totalTxp), BigInt(v.maxPayoutPerTxp)), JSON.stringify(v)).toBe(BigInt(v.frozen));
    }
  });

  it.each(vectors.drawnPoints.map((v, i) => [i, v] as const))("drawn point %i", (_i, v) => {
    const pre = drawnPointPreimage(bytes(v.programId), BigInt(v.tournament), bytes(v.randomness), v.prize, v.attempt);
    expect(Buffer.from(pre).toString("hex")).toBe(v.preimage);
    const point = drawnPoint(sha256(pre), BigInt(v.totalTxp));
    expect(point === null ? null : point.toString()).toBe(v.point);
  });

  it.each(vectors.drawWindows.map((v) => [v.elapsed, v.backup, v] as const))("draw window at %s s (backup %s)", (_e, _b, v) => {
    const w = drawWindow(BigInt(v.elapsed), v.backup);
    expect(w && { index: w.index.toString(), provider: w.provider, end: w.end.toString() }).toEqual(v.window);
  });

  it("ORAO's 64-byte answer becomes the draw's randomness by sha256", () => {
    for (const v of vectors.oraoInputs) expect(Buffer.from(sha256(bytes(v.answer))).toString("hex")).toBe(v.randomness);
  });
});
