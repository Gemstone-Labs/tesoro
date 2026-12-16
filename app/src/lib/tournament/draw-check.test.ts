import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import vectors from "../../../../crates/tournament_rules/tests/vectors.json";
import { recordsDigest, covering, lineIsWhole, lineOf, oraoRandomness, plannedPrizes, pointOf, recomputeDraw, type SealedRecord } from "./draw-check";
import { chances, formatChance, livePrizes } from "./odds";
import { USDO, type PrizePlan, type PrizeRules } from "./rules";

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** The worked example's rules (spec): 25% grand, 10 × 2.5% big, 50% in $100 prizes, Payout cap 0.019 USDO per TXP. */
const RULES: PrizeRules = { grandBps: 2_500, bigCount: 10, bigBps: 250, smallBps: 5_000, smallPrize: 100n * USDO, maxSmall: 4_096 };

describe("the shared draw code against the Rust vectors", () => {
  it("hashes the sealed records in start order, including starts above 2^53", async () => {
    for (const v of vectors.recordsDigest) {
      const rows = v.records.map((r) => ({ account: bs58.encode(bytes(r.account)), sealedStart: BigInt(r.start), txp: BigInt(r.txp) }));
      expect(hex(await recordsDigest(rows.reverse()))).toBe(v.digest);
    }
  });

  // The chain draws every prize once (attempt 0); `rules.test.ts` checks the other attempts' preimages.
  const once = vectors.drawnPoints.filter((v) => v.attempt === 0);
  it("has attempt-0 vectors", () => expect(once.length).toBeGreaterThanOrEqual(10));
  it.each(once.map((v, i) => [i, v] as const))("drawn point %i", async (_i, v) => {
    const point = await pointOf(bytes(v.programId), BigInt(v.tournament), bytes(v.randomness), BigInt(v.totalTxp), v.prize);
    expect(point === null ? null : point.toString()).toBe(v.point);
  });

  it("ORAO's 64 bytes are hashed with sha256 into the draw's randomness", async () => {
    for (const v of vectors.oraoInputs) expect(hex(await oraoRandomness(bytes(v.answer)))).toBe(v.randomness);
  });
});

describe("the worked example (spec)", () => {
  const live = livePrizes({ pool: 170_000n * USDO, rollover: 0n, totalTxp: 10_000_000n, rules: RULES, maxPayoutPerTxp: 19_000n });

  it("freezes the whole 170,000 Pool under the 190,000 cap and plans 42,500 / 10 × 4,250 / 850 × 100", () => {
    expect(live.frozen).toBe(170_000n * USDO);
    expect(live.plan).toMatchObject({ grand: 42_500n * USDO, bigEach: 4_250n * USDO, bigCount: 10, smallPrize: 100n * USDO, smallCount: 850 });
    expect(live.promised).toBe(170_000n * USDO - live.plan.remainder);
    expect(live.promised).toBe((42_500n + 42_500n + 85_000n) * USDO);
  });

  it("gives Ana, with 500 of 10,000,000 TXP, a 1 in 20,000 grand-prize chance and about 4.2% of some prize", () => {
    const c = chances(500n, 10_000_000n, live.plan);
    expect(formatChance(c.grand)).toBe("1 in 20,000");
    expect(c.any).toBeCloseTo(0.0421, 3);
    expect(formatChance(c.any)).toBe("4.2%");
  });

  it("numbers small prize 311 as 322, after the grand and ten big prizes", () => {
    const small = plannedPrizes(live.plan).filter((p) => p.kind === "small");
    expect(small).toHaveLength(850);
    expect(small[311]).toMatchObject({ number: 322, arg: 311, amount: 100n * USDO });
  });

  it("chances are zero without TXP and capped at certainty for the only Player", () => {
    expect(chances(0n, 10n, live.plan)).toEqual({ grand: 0, any: 0 });
    expect(chances(10n, 10n, live.plan)).toEqual({ grand: 1, any: 1 });
  });
});

const rec = (account: string, sealedStart: bigint, txp: bigint, excluded = false): SealedRecord => ({ address: `r-${account}-${sealedStart}`, account, txp, sealedStart, excluded });

describe("which record covers a point", () => {
  const line = lineOf([rec("c", 600n, 400n), rec("a", 0n, 500n), rec("b", 500n, 100n), rec("z", 1_000n, 0n)]);

  it("finds the stretch start ≤ point < start + txp, at both edges", () => {
    expect(covering(line, 0n)?.account).toBe("a");
    expect(covering(line, 499n)?.account).toBe("a");
    expect(covering(line, 500n)?.account).toBe("b");
    expect(covering(line, 599n)?.account).toBe("b");
    expect(covering(line, 999n)?.account).toBe("c");
    expect(covering(line, 1_000n)).toBeNull();
  });

  it("knows a whole line from one with a gap", () => {
    expect(lineIsWhole(line, 1_000n)).toBe(true);
    expect(lineIsWhole([rec("a", 0n, 500n), rec("c", 600n, 400n)], 1_000n)).toBe(false);
  });
});

describe("recomputing a draw", () => {
  // Two Accounts on a line of 1,000 TXP; whatever the randomness, every prize lands on one of them.
  const plan: PrizePlan = { grand: 50n, bigEach: 10n, bigCount: 2, smallPrize: 5n, smallCount: 6, remainder: 0n };
  const d = { programId: new Uint8Array(32).fill(7), n: 3n, randomness: new Uint8Array(32).fill(9), totalTxp: 1_000n, plan };

  it("sends a second big prize to the same Account to the Rollover, but pays it every small prize it lands on", async () => {
    const drawn = await recomputeDraw(d, [rec("ana", 0n, 1_000n)]);
    expect(drawn.map((p) => [p.kind, p.to])).toEqual([
      ["grand", "winner"],
      ["big", "rollover"],
      ["big", "rollover"],
      ...Array.from({ length: 6 }, () => ["small", "winner"]),
    ]);
  });

  it("sends an excluded record's prizes to the Rollover", async () => {
    const drawn = await recomputeDraw(d, [rec("dan", 0n, 1_000n, true)]);
    expect(new Set(drawn.map((p) => p.to))).toEqual(new Set(["rollover"]));
  });

  it("points match the per-prize rule", async () => {
    const drawn = await recomputeDraw(d, [rec("ana", 0n, 600n), rec("ben", 600n, 400n)]);
    for (const p of drawn) {
      expect(p.point).toBe(await pointOf(d.programId, d.n, d.randomness, d.totalTxp, p.number));
      expect(p.record?.account).toBe(p.point < 600n ? "ana" : "ben");
    }
  });
});
