import { livePrizes } from "./odds";
import { USDO } from "./rules";
import { rng, STARTING_PRIZE_RULES } from "./simulate";

export function distributionPlan(pool: bigint, rollover: bigint, txp: number, size: number) {
  return livePrizes({
    pool, rollover, totalTxp: BigInt(txp), maxPayoutPerTxp: 19_000n,
    rules: { ...STARTING_PRIZE_RULES, smallPrize: BigInt(size) * USDO },
  });
}

// Sample the sealed TXP intervals. Resetting the seed each week pairs the two
// plans even when one consumes more points for its automatic prizes.
export function payWeek(pool: bigint, carry: bigint, txp: number[], size: number, seed: number) {
  const random = rng(seed);
  let total = 0;
  const ends = txp.map((weight) => (total += weight));
  const { plan, frozen } = distributionPlan(pool, carry, total, size);
  const winners: number[] = [];
  const checked = new Set<number>();
  let skipped = 0;
  let rollover = pool + carry;
  for (let i = 0; i <= plan.bigCount + plan.smallCount; i++) {
    const automatic = i > plan.bigCount;
    const amount = automatic ? plan.smallPrize : i === 0 ? plan.grand : plan.bigEach;
    if (!amount) continue;
    const point = random() * total;
    let lo = 0, hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ends[mid] <= point) lo = mid + 1;
      else hi = mid;
    }
    if (!automatic) {
      if (checked.has(lo)) {
        skipped++;
        continue;
      }
      checked.add(lo);
    }
    winners.push(lo);
    rollover -= amount;
  }
  return { winners, skipped, rollover, frozen, plan };
}

// Player indices stay fixed across weeks. Zero spend marks Players outside the cohort.
export function reach(spend: number[], winners: number[][]) {
  const hits = new Uint32Array(spend.length);
  for (const week of winners) for (const id of week) hits[id]++;
  const groups = new Map<number, { spend: number; players: number; paidPlayers: number; repeat: number }>();
  spend.forEach((amount, id) => {
    if (!amount) return;
    const group = groups.get(amount) ?? { spend: amount, players: 0, paidPlayers: 0, repeat: 0 };
    group.players++;
    if (hits[id]) group.paidPlayers++;
    if (hits[id] > 1) group.repeat++;
    groups.set(amount, group);
  });
  return [...groups.values()].sort((a, b) => a.spend - b.spend);
}
