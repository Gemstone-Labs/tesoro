import { MAX_OPENS_PER_TX } from "@/lib/chain/core/ix";
import type { WalletState } from "@/lib/chain/core/state";
import { tournamentsToOpen, type TournamentSettings, type TournamentWindow } from "@/lib/chain/core/tournament";

/**
 * Whether a Player can buy Gemas now, and what a purchase does to the Tournament: the one answer the Wallet, the Buy Gemas
 * sheet and the Tournament page give. A purchase opens the Tournaments it needs itself (`buyGemas` prepends
 * `open_tournament`, at most `MAX_OPENS_PER_TX`), with the same `tournamentsToOpen` this answer uses.
 */
export type Buying =
  | { kind: "loading" }
  /** The latest read failed: nothing earlier is shown or offered until a read succeeds. */
  | { kind: "unread" }
  /** No Config on this network yet. */
  | { kind: "not-set-up" }
  /** No Tournament sells now: the purchase opens `opens` in order and buys into the last. `ended` is the latest opened, if any. */
  | { kind: "opens-next"; ended: bigint | null; opens: bigint[] }
  /** More Tournaments are due than one purchase opens: buying waits until they are opened (the keeper does). */
  | { kind: "behind"; missed: number }
  | { kind: "open"; n: bigint; end: number };

/** What was read: the Config's Tournament settings (null before setup) and the latest Tournament. */
export interface BuyingRead {
  config: TournamentSettings | null;
  tournament: TournamentWindow | null;
}

/** `read` is null before any read succeeded; `failed` says the latest read failed, which outranks any earlier read. */
export function buyingOf(read: BuyingRead | null, { failed, now }: { failed: boolean; now: number }): Buying {
  if (failed) return { kind: "unread" };
  if (!read) return { kind: "loading" };
  if (!read.config) return { kind: "not-set-up" };
  const opens = tournamentsToOpen(read.tournament, read.config, now, "sells");
  const t = read.tournament;
  if (opens.length === 0 && t) return { kind: "open", n: t.n, end: t.end };
  if (opens.length > MAX_OPENS_PER_TX) return { kind: "behind", missed: opens.length };
  return { kind: "opens-next", ended: t?.n ?? null, opens };
}

/** The Wallet's read as `buyingOf` takes it. */
export const walletRead = (w: WalletState | null): BuyingRead | null => (w ? { config: w.config, tournament: w.tournament } : null);

/** True when the Buy Gemas button can be pressed. */
export const canBuy = (b: Buying) => b.kind === "open" || b.kind === "opens-next";

/** Same answer: what the Player saw still holds (the end of an open Tournament does not count, only what a purchase does). */
export const sameBuying = (a: Buying, b: Buying) => JSON.stringify(a, (_, v) => (typeof v === "bigint" ? v.toString() : v)) === JSON.stringify(b, (_, v) => (typeof v === "bigint" ? v.toString() : v));

/** What a purchase does to the Tournaments, when it does more than buy into the running one; null when it doesn't. */
export function purchaseLine(b: Buying, purchase = "This purchase"): string | null {
  if (b.kind === "behind") return `${b.missed} Tournaments ended with no purchases, more than one purchase can open. Gemas go back on sale once they’re opened: try again in a moment.`;
  if (b.kind !== "opens-next") return null;
  const last = b.opens.at(-1)!;
  if (b.opens.length === 1) return `${purchase} starts a new Tournament.`;
  if (b.opens.length === 2) return `Tournament ${b.opens[0]} ended with no purchases. ${purchase} opens it and starts Tournament ${last}.`;
  return `Tournaments ${b.opens[0]} to ${b.opens.at(-2)} ended with no purchases. ${purchase} opens them and starts Tournament ${last}.`;
}

/** What the Wallet and the Buy Gemas sheet say while the network has no Config. */
export const NOT_SET_UP = "Setup is still in progress. You can’t buy Gemas or cash out yet.";

/** What the Wallet and the Buy Gemas sheet say when the latest read failed. */
export const UNREAD = "Your Wallet couldn’t be loaded.";
