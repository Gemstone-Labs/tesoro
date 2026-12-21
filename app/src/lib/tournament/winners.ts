import type { PrizeJson } from "./notices";
import { USDO } from "./rules";
import type { PastPrize } from "./view";
import { STATE_WORDS, prizeName, usd } from "./words";

/** Everything one Player won in a drawn Tournament. `account` is null for the prizes nobody got (they rolled over). */
export interface Winner {
  account: string | null;
  total: bigint;
  prizes: PastPrize[];
}

const sum = (prizes: PastPrize[]) => prizes.reduce((t, p) => t + BigInt(p.amount), 0n);
/** Who gets the prize: the drawn Account, unless the prize rolled over. */
const winnerOf = (p: PastPrize) => (p.state === "rolled-over" ? null : p.account);

/** One row per Player: the viewer first, then the largest total; the prizes nobody got come last. */
export function winnersOf(prizes: PastPrize[], me: string | null): Winner[] {
  const by = new Map<string | null, PastPrize[]>();
  for (const p of prizes) {
    const account = winnerOf(p);
    const list = by.get(account);
    if (list) list.push(p);
    else by.set(account, [p]);
  }
  const rank = (w: Winner) => (w.account === null ? 2 : w.account === me ? 0 : 1);
  return [...by].map(([account, list]) => ({ account, total: sum(list), prizes: list })).sort((a, b) => rank(a) - rank(b) || (a.total === b.total ? 0 : a.total > b.total ? -1 : 1));
}

export const prizeCount = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "prize" : "prizes"}`;

/** "Grand prize and 2 prizes", "Big prize 1 · Claimed": the big prizes by name, the small ones counted, and their state when it is the same for all. */
export function winnerLine(prizes: PastPrize[]): string {
  const small = prizes.filter((p) => p.kind === "small").length;
  const parts = prizes.filter((p) => p.kind !== "small").map((p, i) => (i === 0 ? prizeName(p) : prizeName(p).toLowerCase()));
  if (small > 0) parts.push(prizeCount(small));
  const names = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  const states = new Set(prizes.map((p) => p.state));
  return states.size === 1 ? `${names} · ${STATE_WORDS[prizes[0].state]}` : names;
}

/** What the viewer won in a drawn Tournament, and how many of those prizes wait for their claim or are being paid; null with nothing won. */
export function myResult(prizes: PastPrize[], me: string | null): { total: bigint; count: number; toClaim: number; waiting: number } | null {
  const mine = me ? prizes.filter((p) => winnerOf(p) === me) : [];
  if (mine.length === 0) return null;
  const of = (state: PastPrize["state"]) => mine.filter((p) => p.state === state).length;
  return { total: sum(mine), count: mine.length, toClaim: of("to-claim"), waiting: of("waiting") };
}

/**
 * The prizes a Player has received over every Tournament (`/api/tournament/prizes`), and the latest Tournament's, largest
 * first. A big prize counts once it is claimed: unclaimed, it can still roll over.
 */
export function prizesWon(prizes: PrizeJson[]): { total: bigint; latest: { n: number; amounts: bigint[] } | null; unclaimed: number } {
  const claimed = new Set(prizes.flatMap((p) => (p.kind === "big-claimed" ? [`${p.n}:${p.prize}`] : [])));
  const unclaimed = prizes.filter((p) => p.kind === "big-won" && !claimed.has(`${p.n}:${p.prize}`)).length;
  const got = prizes.flatMap((p) => (p.kind !== "big-won" && p.amount !== null ? [{ n: p.n, amount: BigInt(p.amount) }] : []));
  if (got.length === 0) return { total: 0n, latest: null, unclaimed };
  const n = Math.max(...got.map((p) => p.n));
  const amounts = got.filter((p) => p.n === n).map((p) => p.amount).sort((a, b) => (a === b ? 0 : a > b ? -1 : 1));
  return { total: got.reduce((t, p) => t + p.amount, 0n), latest: { n, amounts }, unclaimed };
}

/** A headline amount without its cents, never rounded up. */
export const wholeUsd = (base: bigint | string) => usd((BigInt(base) / USDO) * USDO);
