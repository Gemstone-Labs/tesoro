// Runs the paid-entry Tournament simulation over a few scenarios and prints a table.
// Usage (from app/): ../keeper/node_modules/.bin/tsx scripts/tournament-sim.mts [purchaseFeeBps] [cashOutFeeBps]
import { USDO, type PrizeRules } from "../src/lib/tournament/rules";
import { simulateTournament, type Scenario } from "../src/lib/tournament/simulate";

const purchaseFeeBps = Number(process.argv[2] ?? 1_500);
const cashOutFeeBps = Number(process.argv[3] ?? 500);
const rules: PrizeRules = { grandBps: 2_500, bigCount: 10, bigBps: 250, smallBps: 5_000, smallPrize: 100n * USDO, maxSmall: 4_096 };
const common = { seed: 11, purchaseFeeBps, cashOutFeeBps, rules, bot: { dollars: 200 }, funding: { at: "purchase" } as Scenario["funding"] };
const fundings: [string, Scenario["funding"]][] = [
  ["at purchase", { at: "purchase" }],
  ["by Gemas burned, Rollover up to the fee per Gema", { at: "burn", rolloverPerGemaBurned: purchaseFeeBps / 10_000 }],
];

const scenarios: [string, Scenario][] = [
  ["Busy: 50,000 Players, $1-$10, all played", { ...common, players: 50_000, spendDollars: [1, 2, 4, 5, 10], playShare: 1, rollover: 0n }],
  ["Quiet: 2,000 Players, $1-$10, all played", { ...common, players: 2_000, spendDollars: [1, 2, 4, 5, 10], playShare: 1, rollover: 0n }],
  ["Banked: 5,000 Players buy $5-$50, play 30% now", { ...common, players: 5_000, spendDollars: [5, 10, 20, 50], playShare: 0.3, rollover: 0n }],
  ["Quiet + rollover: 2,000 Players and $20,000 carried in", { ...common, players: 2_000, spendDollars: [1, 2, 4, 5, 10], playShare: 1, rollover: 20_000n * USDO }],
];

const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const pct = (n: number) => `${(n * 100).toFixed(2)}%`;
console.log(`Purchase Fee ${purchaseFeeBps / 100}%, Cash-out Fee ${cashOutFeeBps / 100}%, prize rules 25% / 10 x 2.5% / 50% in $100 prizes\n`);
console.log("| Scenario | Pool funded | Pool | Tesoro revenue | Return per $1 played | Bot $200 self-play net | $5 Player: any prize | $5 Player: grand |");
console.log("|---|---|---|---|---|---|---|---|");
for (const [name, scenario] of scenarios) for (const [fundingName, funding] of fundings) {
  const r = simulateTournament({ ...scenario, funding });
  console.log(`| ${name} | ${fundingName} | ${usd(r.pool)} | ${usd(r.tesoroRevenue.total)} | ${r.honest.returnPerDollarPlayed.toFixed(2)} | ${usd(r.bot.net)} | ${pct(r.fiveDollarPlayer.chanceOfAnyPrize)} | 1 in ${Math.round(1 / r.fiveDollarPlayer.chanceOfGrandPrize).toLocaleString("en-US")} |`);
}
