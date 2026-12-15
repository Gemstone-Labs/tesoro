import type { WalletState } from "@/lib/chain/core/state";

/**
 * Whether a Player can buy Gemas now, and what a purchase does to the Tournament: the one answer the Wallet, the Buy Gemas
 * sheet and the Tournament page give. A purchase opens the next Tournament itself when none sells (`buyGemas` prepends
 * `open_tournament`), but nothing can be bought before the network's Config exists.
 */
export type Buying =
  | { kind: "loading" }
  /** The latest read failed: nothing earlier is shown or offered until a read succeeds. */
  | { kind: "unread" }
  /** No Config on this network yet. */
  | { kind: "not-set-up" }
  /** Set up, but no Tournament sells now: the next purchase starts one. `ended` is the latest Tournament, if any. */
  | { kind: "opens-next"; ended: bigint | null }
  | { kind: "open"; n: bigint; end: number };

/** What was read: whether Config exists, and the latest Tournament's number and end (unix seconds). */
export interface BuyingRead {
  setUp: boolean;
  tournament: { n: bigint; end: number } | null;
}

/** `read` is null before any read succeeded; `failed` says the latest read failed, which outranks any earlier read. */
export function buyingOf(read: BuyingRead | null, { failed, now }: { failed: boolean; now: number }): Buying {
  if (failed) return { kind: "unread" };
  if (!read) return { kind: "loading" };
  if (!read.setUp) return { kind: "not-set-up" };
  const t = read.tournament;
  if (t && now < t.end) return { kind: "open", n: t.n, end: t.end };
  return { kind: "opens-next", ended: t?.n ?? null };
}

/** The Wallet's read as `buyingOf` takes it. */
export const walletRead = (w: WalletState | null): BuyingRead | null => (w ? { setUp: w.config !== null, tournament: w.tournament } : null);

/** True when the Buy Gemas button can be pressed. */
export const canBuy = (b: Buying) => b.kind === "open" || b.kind === "opens-next";

/** What the Wallet and the Buy Gemas sheet say while the network has no Config. */
export const NOT_SET_UP = "Setup is still in progress. You can’t buy Gemas or cash out yet.";

/** What the Wallet and the Buy Gemas sheet say when the latest read failed. */
export const UNREAD = "Your Wallet couldn’t be loaded.";
