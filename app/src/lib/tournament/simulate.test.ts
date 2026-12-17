import { describe, expect, it } from "vitest";
import { USDO } from "./rules";
import { chanceOfAnyPrize, simulateTournament, STARTING_PRIZE_RULES, type Scenario } from "./simulate";

const base: Scenario = {
  seed: 7,
  players: 2_000,
  spendDollars: [1, 5, 10, 20, 50],
  purchaseFeeBps: 1_500,
  cashOutFeeBps: 500,
  playShare: 1,
  rollover: 0n,
  rules: STARTING_PRIZE_RULES,
  bot: { dollars: 200 },
  funding: { at: "purchase" },
};

it("the starting rules pay small prizes of 25 USDO", () => {
  expect(STARTING_PRIZE_RULES.smallPrize).toBe(25n * USDO);
});

describe("simulateTournament", () => {
  it("a self-playing bot earns exactly the TXP per Gema burned that all honest play earns on average", () => {
    const result = simulateTournament(base);
    expect(result.bot.txpPerGemaBurned).toBe(50);
    expect(result.honest.txpPerGemaBurned).toBe(50);
  });

  it("spec worked example: Ana's two Accounts play each other five times at 10 Gemas, burning 100 Gemas for 5,000 TXP", () => {
    const result = simulateTournament({ ...base, bot: { dollars: 100 } });
    expect(result.bot.gemasBurned).toBe(100);
    expect(result.bot.txp).toBe(5_000);
  });

  it("the bot ends exactly where an honest Player of average skill with the same spend ends", () => {
    const result = simulateTournament(base);
    expect(result.bot.net).toBeCloseTo(result.honestWithBotSpend.net, 6);
  });
});

describe("Pool funding", () => {
  const banked: Scenario = { ...base, spendDollars: [5, 10, 20, 50], playShare: 0.3 };
  const carried: Scenario = { ...base, rollover: 20_000n * USDO };

  it("funded at purchase, banked Gemas or a Rollover let a self-playing bot come out ahead", () => {
    expect(simulateTournament(banked).bot.net).toBeGreaterThan(0);
    expect(simulateTournament(carried).bot.net).toBeGreaterThan(0);
  });

  it("funded by Gemas burned, with Rollover released at $0.15 per Gema burned, self-play never pays", () => {
    const funding = { at: "burn", rolloverPerGemaBurned: 0.15 } as const;
    expect(simulateTournament({ ...banked, funding }).bot.net).toBeLessThan(0);
    expect(simulateTournament({ ...carried, funding }).bot.net).toBeLessThan(0);
  });

  it("funded by Gemas burned, two Players who buy $5 and play 3 Gemas each put $5.10 in the Pool, not $8.50", () => {
    const r = simulateTournament({ ...base, players: 2, spendDollars: [5], playShare: 0.6, bot: null, funding: { at: "burn", rolloverPerGemaBurned: 0 } });
    expect(r.pool).toBe(5.1);
  });
});

describe("honest return per dollar played", () => {
  it("funded by Gemas burned, banking Gemas for later neither raises nor dilutes it", () => {
    const funding = { at: "burn", rolloverPerGemaBurned: 0 } as const;
    const allPlayed = simulateTournament({ ...base, funding }).honest.returnPerDollarPlayed;
    const banked = simulateTournament({ ...base, playShare: 0.3, spendDollars: [10, 20, 50], funding }).honest.returnPerDollarPlayed;
    expect(banked).toBeCloseTo(allPlayed, 2);
  });
});

describe("Rollover released at the Purchase Fee per Gema burned", () => {
  it("keeps self-play losing at every fee level, even with a Rollover far larger than the Tournament's play", () => {
    for (const purchaseFeeBps of [500, 1_000, 1_500, 2_500]) {
      const r = simulateTournament({ ...base, purchaseFeeBps, rollover: 1_000_000n * USDO, funding: { at: "burn", rolloverPerGemaBurned: purchaseFeeBps / 10_000 } });
      expect(r.bot.net, `${purchaseFeeBps / 100}% fee`).toBeLessThan(0);
      expect(r.pool / (r.honest.gemasBurned + r.bot.gemasBurned)).toBeLessThanOrEqual(1);
    }
  });
});

describe("chanceOfAnyPrize", () => {
  // Spec worked example: 500 TXP of 10,000,000, 850 small + 11 big draws.
  // 1 - (1 - 5e-5)^861 = 0.042137535 (Python); the 850 small draws alone give 0.041610553.
  it("matches the worked example's 4.2%", () => {
    expect(chanceOfAnyPrize(500n, 10_000_000n, 861)).toBeCloseTo(0.042137535, 8);
    expect(chanceOfAnyPrize(500n, 10_000_000n, 850)).toBeCloseTo(0.041610553, 8);
    expect(chanceOfAnyPrize(500n, 10_000_000n, 1)).toBeCloseTo(1 / 20_000, 12);
  });
});
