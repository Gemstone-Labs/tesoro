import { CLUSTER } from "../cluster-settings";
import type { TournamentStage } from "../chain/core/tournament-state";
import type { PastPrize } from "./view";
import { USDO } from "./rules";

/** Plain words for the Tournament page, kept apart so tests can read them. */

const grouped = (n: bigint) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Whole dollars when the amount is whole ("$42,500"), else cents ("$1.50"). */
export function usd(base: bigint | string): string {
  const b = BigInt(base);
  const whole = b / USDO;
  const cents = (b % USDO) / 10_000n;
  return cents === 0n && b % USDO === 0n ? `$${grouped(whole)}` : `$${grouped(whole)}.${cents.toString().padStart(2, "0")}`;
}

export const txp = (n: bigint | string | number) => grouped(BigInt(n));

const pad = (n: number) => String(n).padStart(2, "0");
/** "2d 04h 10m" or "04h 10m 09s". */
export function left(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  return d > 0 ? `${d}d ${pad(h)}h ${pad(m)}m` : `${pad(h)}h ${pad(m)}m ${pad(s % 60)}s`;
}

/** What happens next, for the countdown line. */
export function stageLine(stage: TournamentStage, t: { end: number; sealFrom: number; reviewUntil: number; claimUntil: number }, now: number): { label: string; at: number | null } {
  switch (stage) {
    case "running":
      return now < t.end ? { label: "Ends in", at: t.end } : { label: "Ended. The draw follows once every Player's TXP is laid out.", at: null };
    case "sealed":
      return now < t.reviewUntil ? { label: "Draw in", at: t.reviewUntil } : { label: "Drawing now.", at: null };
    case "drawing":
      return { label: "Drawing now.", at: null };
    case "drawn":
      return now < t.claimUntil ? { label: "Big prizes can be claimed for", at: t.claimUntil } : { label: "The claim window has closed.", at: null };
    default:
      return { label: "Finished.", at: null };
  }
}

export const prizeName = (p: Pick<PastPrize, "kind" | "index">) => (p.kind === "grand" ? "Grand prize" : p.kind === "big" ? `Big prize ${p.index + 1}` : `Prize ${p.index + 1}`);

export const STATE_WORDS: Record<PastPrize["state"], string> = {
  paid: "Paid",
  claimed: "Claimed",
  "to-claim": "Waiting for its claim",
  "rolled-over": "Rolled into the next Tournament",
  waiting: "Being paid",
};

const devnet = CLUSTER.id !== "mainnet";
export const txLink = (sig: string) => `https://explorer.solana.com/tx/${sig}${devnet ? "?cluster=devnet" : ""}`;
export const addressLink = (addr: string) => `https://explorer.solana.com/address/${addr}${devnet ? "?cluster=devnet" : ""}`;
export const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;

/** A date and time for people: "Dec 16, 2026, 10:34 PM". */
export const when = (unixSecs: number) => new Date(unixSecs * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
export const day = (unixSecs: number) => new Date(unixSecs * 1000).toLocaleDateString("en-US", { dateStyle: "medium" });
