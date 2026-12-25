import { claimKey } from "./claims";
import { usd } from "./words";

/** A prize from `/api/tournament/prizes`. */
export interface PrizeJson {
  n: number;
  kind: "big-won" | "big-claimed" | "small-paid";
  prize: number;
  amount: string | null;
  signature: string;
  blockTime: number | null;
}

/** Prizes older than this are not announced (a first visit after a long time is not a pile of toasts). */
export const NOTICE_MAX_AGE_SECS = 14 * 86_400;
const MAX_TOASTS = 3;

export const noticeKey = (p: PrizeJson) => `${p.n}:${p.kind}:${p.prize}`;

const big = (prize: number) => (prize === 0 ? "the grand prize" : `big prize ${prize}`);

function line(p: PrizeJson): string | null {
  if (p.kind === "small-paid") return `You won ${p.amount ? usd(p.amount) : "a prize"} in Tournament ${p.n}’s draw. It’s in your wallet.`;
  if (p.kind === "big-won") return `You won ${big(p.prize)} of Tournament ${p.n}! Claim it on the Tournament page.`;
  return null;
}

/**
 * The toasts to show for prizes not seen yet, and every key to remember as seen. Claims are the Player's own action: they
 * are remembered, not announced. Several small prizes of one Tournament make one line. A big prize is announced only while it
 * is in `claimable` (`claimKey`s), and stays unseen until then: its line sends the Player to claim it.
 */
export function prizeNotices(prizes: PrizeJson[], seen: ReadonlySet<string>, now: number, claimable: ReadonlySet<string>): { lines: string[]; seen: string[] } {
  const ready = prizes.filter((p) => p.kind !== "big-won" || claimable.has(claimKey(p.n, p.prize)) || seen.has(noticeKey(p)));
  const fresh = ready.filter((p) => !seen.has(noticeKey(p)) && (p.blockTime === null || now - p.blockTime <= NOTICE_MAX_AGE_SECS));
  const lines: string[] = [];
  const small = new Map<number, PrizeJson[]>();
  for (const p of fresh) {
    if (p.kind === "small-paid") small.set(p.n, [...(small.get(p.n) ?? []), p]);
    else {
      const l = line(p);
      if (l) lines.push(l);
    }
  }
  for (const [n, list] of small) {
    if (list.length === 1) lines.push(line(list[0])!);
    else lines.push(`You won ${list.length} prizes (${usd(list.reduce((s, p) => s + BigInt(p.amount ?? 0), 0n))}) in Tournament ${n}’s draw. They’re in your wallet.`);
  }
  return { lines: lines.slice(0, MAX_TOASTS), seen: ready.map(noticeKey) };
}
