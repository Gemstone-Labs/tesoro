// Twelve Tournaments in a row (launch week, steady weeks, a promotion in week 10) under each way of funding the Pool.
// Usage (from app/): ../keeper/node_modules/.bin/tsx scripts/tournament-timeline.mts [purchaseFeeBps] [cashOutFeeBps]
import { STARTING_PRIZE_RULES } from "../src/lib/tournament/simulate";
import { simulateTimeline, type Funding } from "../src/lib/tournament/timeline";

const purchaseFeeBps = Number(process.argv[2] ?? 1_500);
const cashOutFeeBps = Number(process.argv[3] ?? 500);
const tournaments = Array.from({ length: 12 }, (_, i) => ({ buyers: i === 0 ? 5_000 : i === 9 ? 6_000 : 1_500 }));
const fundings: [string, Funding][] = [
  ["Funded at purchase (current plan)", { at: "purchase" }],
  ["Funded at purchase, paying at most $1 per Gema played", { at: "purchase", capPerGemaBurned: 1 }],
  ["Funded by Gemas played", { at: "burn", rolloverPerGemaBurned: purchaseFeeBps / 10_000 }],
];

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const botCell = (played: boolean, net: number) => (played ? `plays, ${net >= 0 ? "+" : ""}${usd(net)}` : "stays out");

console.log(
  `Purchase Fee ${purchaseFeeBps / 100}%, Cash-out Fee ${cashOutFeeBps / 100}%. Week 1: 5,000 buy (launch). Week 10: 6,000 buy (promotion). Other weeks: 1,500. ` +
    "Players play 30% of what they hold each week. Bot: $200 through its own two Accounts, only in weeks it expects a profit.\n",
);
for (const [name, funding] of fundings) {
  const r = simulateTimeline({
    seed: 3,
    tournaments,
    spendDollars: [5, 10, 20, 50],
    playShare: 0.3,
    purchaseFeeBps,
    cashOutFeeBps,
    rules: STARTING_PRIZE_RULES,
    funding,
    bot: { dollars: 200 },
  });
  console.log(`### ${name}\n`);
  console.log("| Week | Bought | Played | Pool | Paid out | Rollover after | Return per $1 played | Bot |");
  console.log("|---|---|---|---|---|---|---|---|");
  for (const w of r.tournaments) {
    const cells = [w.tournament, usd(w.purchases), usd(w.gemasPlayed), usd(w.pool), usd(w.prizesPaid), usd(w.rolloverAfter), w.returnPerDollarPlayed.toFixed(2), botCell(w.bot.played, w.bot.net)];
    console.log(`| ${cells.join(" | ")} |`);
  }
  const t = r.totals;
  const waiting = funding.at === "burn" ? ` Waiting for its Gemas to be played: ${usd(t.waitingToBePlayed)}.` : "";
  console.log(`\nBot over 12 weeks: ${usd(t.botNet)}. Tesoro revenue: ${usd(t.tesoroRevenue)}. Paid out: ${usd(t.prizesPaid)}. Still in Rollover: ${usd(t.rolloverLeft)}.${waiting}\n`);
}
