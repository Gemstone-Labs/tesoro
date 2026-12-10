import { describe, expect, it } from "vitest";
import { STARTING_PRIZE_RULES } from "./simulate";
import { simulateTimeline, type Timeline } from "./timeline";

// Launch week: 5,000 Players buy. Then 1,500 purchases a week. Players play 30% of what they hold each week.
const launchThenSteady = (weeks: number) => [{ buyers: 5_000 }, ...Array.from({ length: weeks - 1 }, () => ({ buyers: 1_500 }))];

const base: Timeline = {
  seed: 3,
  tournaments: launchThenSteady(12),
  spendDollars: [5, 10, 20, 50],
  playShare: 0.3,
  purchaseFeeBps: 1_500,
  cashOutFeeBps: 500,
  rules: STARTING_PRIZE_RULES,
  funding: { at: "purchase" },
  bot: { dollars: 200 },
};

describe("simulateTimeline, Pool funded at purchase", () => {
  it("in launch week, while buying runs ahead of playing, a bot watching the Pool plays and profits", () => {
    const [launch] = simulateTimeline(base).tournaments;
    expect(launch.bot.played).toBe(true);
    expect(launch.bot.net).toBeGreaterThan(0);
  });

  it("once buying and playing settle to the same pace, the bot finds nothing worth playing", () => {
    const later = simulateTimeline(base).tournaments.slice(8);
    expect(later.every((t) => !t.bot.played)).toBe(true);
  });

  it("a promotion that doubles purchases for one week brings the bot back", () => {
    const tournaments = launchThenSteady(12).map((t, i) => (i === 9 ? { buyers: 6_000 } : t));
    const promo = simulateTimeline({ ...base, tournaments }).tournaments[9];
    expect(promo.bot.played).toBe(true);
    expect(promo.bot.net).toBeGreaterThan(0);
  });
});

describe("simulateTimeline, Pool funded at purchase, paying at most $1 per Gema played", () => {
  const capped: Timeline = { ...base, funding: { at: "purchase", capPerGemaBurned: 1 } };

  it("the bot never profits, launch week included", () => {
    const result = simulateTimeline(capped);
    expect(result.tournaments.every((t) => t.bot.net <= 0)).toBe(true);
  });

  it("no prize money is lost: everything not paid out is still in the Rollover at the end", () => {
    const result = simulateTimeline(capped);
    expect(result.totals.prizesPaid + result.totals.rolloverLeft).toBeCloseTo(result.totals.poolMoneyIn, 6);
  });

  it("each Tournament shows the full Pool the moment people buy, as with uncapped purchase funding", () => {
    const uncapped = simulateTimeline({ ...base, bot: null }).tournaments[0];
    const cappedLaunch = simulateTimeline({ ...capped, bot: null }).tournaments[0];
    expect(cappedLaunch.pool).toBe(uncapped.pool);
  });
});
