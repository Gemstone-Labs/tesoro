// Offline only. Replay one Match history with paired draw seeds under both plans.
import { distributionPlan, payWeek, reach } from "../src/lib/tournament/distribution";
import { USDO } from "../src/lib/tournament/rules";
import { playMatches, rng } from "../src/lib/tournament/simulate";

const sizes = [100, 25];
const amounts = [5, 10, 20, 50];
const units = (n: bigint) => Number(n) / Number(USDO);
const random = rng(3);
const players: { spend: number; balance: number; skill: number; left: number; burned: number; txp: number }[] = [];
const weeks = Array.from({ length: 13 }, (_, i) => {
  const buyers = i === 0 ? 5000 : i === 9 ? 6000 : 1500;
  let bought = 0;
  const first = players.length;
  for (let j = 0; j < buyers; j++) {
    const spend = amounts[Math.floor(random() * amounts.length)];
    bought += spend;
    players.push({ spend, balance: spend, skill: 0.35 + random() * 0.3, left: 0, burned: 0, txp: 0 });
  }
  const active = players.map((p) => p.balance > 0 ? p.spend : 0);
  for (const p of players) {
    p.left = p.balance ? Math.max(1, Math.floor(p.balance * 0.3)) : 0;
    p.burned = p.txp = 0;
  }
  playMatches(players, random);
  for (const p of players) p.balance -= p.burned;
  const txp = players.map((p) => p.txp);
  return { first, active, bought, txp, pool: BigInt(bought) * USDO * 85n / 100n };
});

const trials = 500;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
function summary(xs: number[]) {
  xs.sort((a, b) => a - b);
  return [mean(xs), xs[Math.floor(xs.length * 0.05)], xs[Math.ceil(xs.length * 0.95) - 1]].map((x) => +x.toFixed(3));
}

for (const size of sizes) {
  for (const [pool, txp] of [[1000, 60_000], [170_000, 10_000_000], [220_000, 12_000_000]]) {
    const { plan } = distributionPlan(BigInt(pool) * USDO, 0n, txp, size);
    console.log({ pool, size, ...plan, inverted: plan.smallPrize > plan.bigEach });
  }
  const runs = Array.from({ length: trials }, (_, trial) => {
    let carry = 0n;
    return weeks.map(({ pool, txp }, i) => {
      const result = payWeek(pool, carry, txp, size, 1 + trial * weeks.length + i);
      const paid = units(pool + carry - result.rollover);
      carry = result.rollover;
      return { ...result, paid };
    });
  });
  for (const start of [0, 4, 9]) {
    const window = weeks.slice(start, start + 4);
    // Each Player buys once. Include old balances and new arrivals exactly once.
    const active = [...window[0].active, ...players.slice(window[0].active.length, window[3].active.length).map((p) => p.spend)];
    // A full four weeks of exposure for buyers entering in the first week.
    const cohort = window[0].active.map((amount, id) => id >= window[0].first ? amount : 0);
    const rows = runs.map((run) => {
      const results = run.slice(start, start + 4);
      const winners = results.map((r) => r.winners);
      const groups = reach(active, winners);
      return {
        groups, cohort: reach(cohort, winners),
        unique: groups.reduce((sum, g) => sum + g.paid, 0),
        repeats: groups.reduce((sum, g) => sum + g.repeat, 0),
        paid: results.reduce((sum, r) => sum + r.paid, 0),
        tx: results.reduce((sum, r) => sum + Math.ceil(r.plan.smallCount / 4), 0),
        skipped: results.reduce((sum, r) => sum + 1 + r.plan.bigCount + r.plan.smallCount - r.winners.length, 0),
        carry: units(results[3].rollover),
      };
    });
    console.log({ size, week: start + 1, bought: window.map((w) => w.bought),
      txp: window.map((w) => w.txp.reduce((a, b) => a + b)),
      opening: start ? mean(runs.map((r) => units(r[start - 1].rollover))) : 0 });
    for (const key of ["unique", "repeats", "paid", "tx", "skipped", "carry"] as const)
      console.log(key, summary(rows.map((r) => r[key])));
    for (const key of ["groups", "cohort"] as const) {
      rows[0][key].forEach(({ spend, players }, i) => {
        const counts = rows.map((r) => r[key][i].paid);
        console.log(key, spend, players, mean(counts), summary(counts.map((x) => 100 * x / players)));
      });
    }
  }
}
