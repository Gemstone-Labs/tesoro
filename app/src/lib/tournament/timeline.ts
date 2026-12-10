/**
 * Several Tournaments in a row, for the question the one-Tournament simulation cannot answer: does a Pool funded at
 * purchase stay farmable once buying and playing settle to the same pace? Players keep what they don't play and play
 * a share of their Gemas every week. A bot reads the public Pool and TXP near the end of each Tournament and plays
 * $X through its own two Accounts only when it expects a profit (it is given the Tournament's final honest totals).
 */
import { GEMA, prizePlan, type PrizeRules } from "./rules";
import { playMatches, rng, selfPlay } from "./simulate";

export type Funding =
  /** Every purchase (after the Purchase Fee) and the whole Rollover; with a cap, a Tournament pays at most `capPerGemaBurned` dollars per Gema played and the rest rolls over. */
  | { at: "purchase"; capPerGemaBurned?: number }
  /** Only Gemas burned (after the Purchase Fee), plus at most `rolloverPerGemaBurned` dollars of Rollover per Gema burned. */
  | { at: "burn"; rolloverPerGemaBurned: number };

export type Timeline = {
  seed: number;
  /** Purchases in each Tournament, in order. */
  tournaments: { buyers: number }[];
  /** Each purchase is one of these dollar amounts, picked uniformly. */
  spendDollars: number[];
  /** Share of the Gemas they hold that Players play each Tournament (at least one Gema). */
  playShare: number;
  purchaseFeeBps: number;
  cashOutFeeBps: number;
  rules: PrizeRules;
  funding: Funding;
  bot: { dollars: number } | null;
};

export type TournamentWeek = {
  tournament: number;
  purchases: number;
  gemasPlayed: number;
  /** What the Pool shows: the prize money this Tournament holds before the draw. */
  pool: number;
  prizesPaid: number;
  rolloverAfter: number;
  /** Expected prizes per dollar of Gemas played, after the Cash-out Fee. */
  returnPerDollarPlayed: number;
  bot: { played: boolean; net: number };
};

export type TimelineResult = {
  tournaments: TournamentWeek[];
  totals: { poolMoneyIn: number; prizesPaid: number; rolloverLeft: number; waitingToBePlayed: number; tesoroRevenue: number; botNet: number };
};

const dollars = (units: bigint) => Number(units) / Number(GEMA);
const units = (d: number) => BigInt(Math.round(d * Number(GEMA)));

export function simulateTimeline(t: Timeline): TimelineResult {
  const random = rng(t.seed);
  const keep = 1 - t.cashOutFeeBps / 10_000;
  const net = (gross: number) => (gross * (10_000 - t.purchaseFeeBps)) / 10_000;
  type Holder = { balance: number; left: number; skill: number; burned: number; txp: number };
  let players: Holder[] = [];
  let rollover = 0n;
  let waiting = 0n; // burn funding only: money for Gemas bought and not played yet
  const totals = { poolMoneyIn: 0, prizesPaid: 0, rolloverLeft: 0, waitingToBePlayed: 0, tesoroRevenue: 0, botNet: 0 };
  const weeks: TournamentWeek[] = [];

  t.tournaments.forEach((week, i) => {
    let purchases = 0;
    for (let b = 0; b < week.buyers; b++) {
      const spent = t.spendDollars[Math.floor(random() * t.spendDollars.length)];
      purchases += spent;
      players.push({ balance: spent, left: 0, skill: 0.35 + random() * 0.3, burned: 0, txp: 0 });
    }
    for (const p of players) {
      p.left = p.balance >= 1 ? Math.max(1, Math.floor(p.balance * t.playShare)) : 0;
      p.burned = 0;
      p.txp = 0;
    }
    playMatches(players, random);
    let honestBurned = 0;
    let honestTxp = 0;
    for (const p of players) {
      p.balance -= p.burned;
      honestBurned += p.burned;
      honestTxp += p.txp;
    }
    players = players.filter((p) => p.balance >= 1);

    const settle = (botDollars: number) => {
      const bot = selfPlay(botDollars);
      const bought = purchases + botDollars;
      const burned = honestBurned + bot.burned;
      const totalTxp = honestTxp + bot.txp;
      const weekNet = units(net(bought));
      let pool: bigint;
      let payable: bigint;
      let rolloverAfter: bigint;
      let waitingAfter = waiting;
      if (t.funding.at === "purchase") {
        pool = weekNet + rollover;
        const cap = t.funding.capPerGemaBurned;
        payable = cap === undefined ? pool : bigMin(pool, units(cap * burned));
        rolloverAfter = pool - payable;
      } else {
        const fromPlay = units(net(burned));
        const released = bigMin(rollover, units(t.funding.rolloverPerGemaBurned * burned));
        waitingAfter = waiting + weekNet - fromPlay;
        pool = fromPlay + released;
        payable = pool;
        rolloverAfter = rollover - released;
      }
      const plan = prizePlan(payable, BigInt(totalTxp), t.rules);
      const paid = payable - plan.remainder;
      rolloverAfter += plan.remainder;
      const prizeFor = (txp: number) => (totalTxp === 0 ? 0 : (dollars(paid) * txp) / totalTxp) * keep;
      return {
        bought, burned, weekNet, pool, paid, rolloverAfter, waitingAfter,
        returnPerDollarPlayed: burned === 0 ? 0 : prizeFor(totalTxp) / burned,
        botNet: botDollars === 0 ? 0 : prizeFor(bot.txp) - botDollars,
      };
    };

    const withBot = t.bot ? settle(t.bot.dollars) : null;
    const played = withBot !== null && withBot.botNet > 0;
    const out = played && withBot ? withBot : settle(0);
    rollover = out.rolloverAfter;
    waiting = out.waitingAfter;
    totals.poolMoneyIn += dollars(out.weekNet);
    totals.prizesPaid += dollars(out.paid);
    totals.tesoroRevenue += out.bought - net(out.bought) + dollars(out.paid) * (1 - keep);
    totals.botNet += out.botNet;
    weeks.push({
      tournament: i + 1,
      purchases: out.bought,
      gemasPlayed: out.burned,
      pool: dollars(out.pool),
      prizesPaid: dollars(out.paid),
      rolloverAfter: dollars(out.rolloverAfter),
      returnPerDollarPlayed: out.returnPerDollarPlayed,
      bot: { played, net: out.botNet },
    });
  });

  totals.rolloverLeft = dollars(rollover);
  totals.waitingToBePlayed = dollars(waiting);
  return { tournaments: weeks, totals };
}

const bigMin = (a: bigint, b: bigint) => (a < b ? a : b);
