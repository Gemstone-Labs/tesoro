/**
 * Tournament simulation for setting the Purchase Fee, the Cash-out Fee and the prize shares
 * before mainnet (spec `.scratch/paid-entry/spec.md`, Simulation). One Tournament: honest
 * Players buy Gemas and play public Matches against each other, a bot plays its own two
 * Accounts, the Pool is planned with the real prize rules, and prizes are valued by
 * expectation (each prize lands on a Player in proportion to their TXP).
 *
 * Simplifications, stated so results are read right: Players are paired at random each round
 * at the smaller of their largest affordable entries; skill is a fixed win weight per Player;
 * the big-prize duplicate skip is ignored (it moves at most ten prizes); everyone cashes out
 * every prize.
 */
import { GEMA, prizePlan, publicWinTxp, TXP_PER_GEMA_BURNED, USDO, type PrizePlan, type PrizeRules } from "./rules";

/** The founders' proposed starting prize rules: grand 25%, ten big prizes of 2.5%, 50% in $100 prizes. */
export const STARTING_PRIZE_RULES: PrizeRules = { grandBps: 2_500, bigCount: 10, bigBps: 250, smallBps: 5_000, smallPrize: 100n * USDO, maxSmall: 4_096 };

export type Scenario = {
  seed: number;
  /** Honest Players this Tournament. */
  players: number;
  /** Each Player buys one of these dollar amounts (whole Gemas), picked uniformly. */
  spendDollars: number[];
  purchaseFeeBps: number;
  cashOutFeeBps: number;
  /** Share of bought Gemas played this Tournament; the rest are banked for later. */
  playShare: number;
  /** USDO base units carried in from earlier Tournaments. */
  rollover: bigint;
  rules: PrizeRules;
  /** A bot that plays only its own two Accounts, or null. */
  bot: { dollars: number } | null;
  /**
   * Where this Tournament's prize money comes from. `purchase`: every purchase (after the Purchase Fee) and the
   * whole Rollover. `burn`: only Gemas burned this Tournament (after the Purchase Fee), plus at most
   * `rolloverPerGemaBurned` dollars of Rollover per Gema burned.
   */
  funding: { at: "purchase" } | { at: "burn"; rolloverPerGemaBurned: number };
};

export type SideResult = {
  dollarsSpent: number;
  gemasBurned: number;
  txp: number;
  txpPerGemaBurned: number;
  /** Expected prizes after the Cash-out Fee, in dollars. */
  expectedPrizes: number;
  /** Expected prizes minus dollars spent. */
  net: number;
};

export type TournamentResult = {
  tesoroRevenue: { purchaseFees: number; cashOutFees: number; total: number };
  pool: number;
  totalTxp: number;
  plan: PrizePlan;
  prizeCount: number;
  honest: SideResult & { returnPerDollarPlayed: number };
  bot: SideResult;
  /** An honest Player of average skill who plays the bot's dollars. */
  honestWithBotSpend: { expectedPrizes: number; net: number };
  /** A Player who spends $5 and wins half their Matches (250 TXP). */
  fiveDollarPlayer: { txp: number; chanceOfAnyPrize: number; chanceOfGrandPrize: number };
};

const LADDER = [10, 5, 1] as const;

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const winTxp = (entry: number) => Number(publicWinTxp(BigInt(entry)) ?? 0n);

const bigMin = (a: bigint, b: bigint) => (a < b ? a : b);

const largestEntry = (gemas: number) => LADDER.find((e) => e <= gemas) ?? 0;

/** One week of public Matches: Players paired at random each round, until fewer than two can still afford an entry. */
export function playMatches(players: { left: number; skill: number; burned: number; txp: number }[], random: () => number) {
  let active = players.filter((p) => p.left >= 1);
  while (active.length >= 2) {
    for (let i = active.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [active[i], active[j]] = [active[j], active[i]];
    }
    for (let i = 0; i + 1 < active.length; i += 2) {
      const [a, b] = [active[i], active[i + 1]];
      const entry = Math.min(largestEntry(a.left), largestEntry(b.left));
      a.left -= entry;
      b.left -= entry;
      a.burned += entry;
      b.burned += entry;
      const winner = random() < a.skill / (a.skill + b.skill) ? a : b;
      winner.txp += winTxp(entry);
    }
    active = active.filter((p) => p.left >= 1);
  }
}

/** A bot playing only its own two Accounts with `dollars` of Gemas: every Gema burned, one side wins each Match. */
export function selfPlay(dollars: number): { burned: number; txp: number } {
  const out = { burned: 0, txp: 0 };
  const half = Math.floor(dollars / 2);
  let [winnerLeft, loserLeft] = [half, dollars - half];
  while (Math.min(winnerLeft, loserLeft) >= 1) {
    const entry = Math.min(largestEntry(winnerLeft), largestEntry(loserLeft));
    winnerLeft -= entry;
    loserLeft -= entry;
    out.burned += 2 * entry;
    out.txp += winTxp(entry);
    [winnerLeft, loserLeft] = [loserLeft, winnerLeft];
  }
  return out;
}

/** Chance that at least one of `draws` independent draws lands in `txp` of `totalTxp`. */
export function chanceOfAnyPrize(txp: bigint, totalTxp: bigint, draws: number): number {
  if (totalTxp === 0n) return 0;
  const share = Number(txp) / Number(totalTxp);
  return 1 - (1 - share) ** draws;
}

export function simulateTournament(s: Scenario): TournamentResult {
  const random = rng(s.seed);
  type Player = { spent: number; left: number; skill: number; burned: number; txp: number };
  const honest: Player[] = Array.from({ length: s.players }, () => {
    const spent = s.spendDollars[Math.floor(random() * s.spendDollars.length)];
    return { spent, left: Math.floor(spent * s.playShare), skill: 0.35 + random() * 0.3, burned: 0, txp: 0 };
  });

  playMatches(honest, random);

  const bot = { spent: s.bot?.dollars ?? 0, ...selfPlay(s.bot?.dollars ?? 0) };

  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const honestSpent = sum(honest.map((p) => p.spent));
  const purchases = honestSpent + bot.spent;
  const purchaseFees = (purchases * s.purchaseFeeBps) / 10_000;
  const honestBurned = sum(honest.map((p) => p.burned));
  const burned = BigInt(honestBurned + bot.burned);
  const frozen =
    s.funding.at === "purchase"
      ? BigInt(Math.round((purchases - purchaseFees) * 1e6)) + s.rollover
      : (burned * GEMA * BigInt(10_000 - s.purchaseFeeBps)) / 10_000n +
        bigMin(s.rollover, burned * BigInt(Math.round(s.funding.rolloverPerGemaBurned * 1e6)));
  const honestTxp = sum(honest.map((p) => p.txp));
  const totalTxp = honestTxp + bot.txp;
  const plan = prizePlan(frozen, BigInt(totalTxp), s.rules);
  const paid = totalTxp === 0 ? 0 : Number(frozen - plan.remainder) / Number(USDO);
  const keep = 1 - s.cashOutFeeBps / 10_000;
  const prizesFor = (txp: number) => (totalTxp === 0 ? 0 : (paid * txp) / totalTxp) * keep;
  const side = (spent: number, burned: number, txp: number): SideResult => ({
    dollarsSpent: spent,
    gemasBurned: burned,
    txp,
    txpPerGemaBurned: burned === 0 ? 0 : txp / burned,
    expectedPrizes: prizesFor(txp),
    net: prizesFor(txp) - spent,
  });
  const honestSide = side(honestSpent, honestBurned, honestTxp);
  const prizeCount = (plan.grand > 0n ? 1 : 0) + plan.bigCount + plan.smallCount;
  const fiveTxp = 5 * Number(TXP_PER_GEMA_BURNED);

  return {
    tesoroRevenue: { purchaseFees, cashOutFees: paid * (1 - keep), total: purchaseFees + paid * (1 - keep) },
    pool: Number(frozen) / Number(USDO),
    totalTxp,
    plan,
    prizeCount,
    honest: { ...honestSide, returnPerDollarPlayed: honestBurned === 0 ? 0 : honestSide.expectedPrizes / honestBurned },
    bot: side(bot.spent, bot.burned, bot.txp),
    honestWithBotSpend: { expectedPrizes: prizesFor(bot.spent * Number(TXP_PER_GEMA_BURNED)), net: prizesFor(bot.spent * Number(TXP_PER_GEMA_BURNED)) - bot.spent },
    fiveDollarPlayer: {
      txp: fiveTxp,
      chanceOfAnyPrize: chanceOfAnyPrize(BigInt(fiveTxp), BigInt(totalTxp), prizeCount),
      chanceOfGrandPrize: totalTxp === 0 ? 0 : fiveTxp / totalTxp,
    },
  };
}
