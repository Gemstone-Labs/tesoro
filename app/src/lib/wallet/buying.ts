import { MAX_OPENS_PER_TX } from "@/lib/chain/core/ix";
import type { AccountView } from "@/lib/account";
import type { WalletState } from "@/lib/chain/core/state";
import { tournamentsToOpen, type TournamentSettings, type TournamentWindow } from "@/lib/chain/core/tournament";
import { awayNotice, awayView, type AwayData } from "@/lib/chain/protections";
import { PURCHASES_CLOSED } from "@/lib/chain/purchases-closed";

/**
 * Whether a Player can buy Gemas now, and what a purchase does to the Tournament: the one answer the Wallet, the Buy Gemas
 * sheet and the Tournament page give. A purchase opens the Tournaments it needs itself (`buyGemas` prepends
 * `open_tournament`, at most `MAX_OPENS_PER_TX`), with the same `tournamentsToOpen` this answer uses.
 */
export type Buying =
  /** This build has no sign-in (no Privy app and no dev wallet): there is no Wallet to read. */
  | { kind: "unavailable" }
  | { kind: "loading" }
  /** The latest read failed, or came back inconsistent: nothing earlier is shown or offered until a read succeeds. */
  | { kind: "unread"; noWallet?: true }
  /** No Config on this network yet. */
  | { kind: "not-set-up" }
  /** On a Break or Self-Exclusion until `until`: `buy_gemas` refuses (tesoro_core `require_can_play`); Cash out still works. */
  | { kind: "away"; away: "break" | "self-exclusion"; until: number }
  /** Buying is stopped on the app's server (`TESORO_PURCHASES_CLOSED=1`); Cash out still works. */
  | { kind: "paused" }
  /** No Tournament sells now: the purchase opens `opens` in order and buys into the last. `ended` is the latest opened, if any. */
  | { kind: "opens-next"; ended: bigint | null; opens: bigint[] }
  /** More Tournaments are due than one purchase opens: buying waits until they are opened (the keeper does). */
  | { kind: "behind"; missed: number }
  | { kind: "open"; n: bigint; end: number };

/** What was read: the Config's Tournament settings and latest number (null before setup) and the latest Tournament. */
export interface BuyingRead {
  config: (TournamentSettings & { latestTournament: bigint }) | null;
  tournament: TournamentWindow | null;
  /** The Player's Break and Self-Exclusion; absent means neither (no Protections account). */
  away?: AwayData;
}

/** `read` is null before any read succeeded; `failed` says the latest read failed, which outranks any earlier read. */
export function buyingOf(read: BuyingRead | null, { failed, now }: { failed: boolean; now: number }): Buying {
  if (failed) return { kind: "unread" };
  if (!read) return { kind: "loading" };
  if (!read.config) return { kind: "not-set-up" };
  // Config names a latest Tournament the read didn't return (an RPC that lags): a purchase would try to open Tournament 1.
  if (read.config.latestTournament > 0n && !read.tournament) return { kind: "unread" };
  // The program checks these first (`require_can_play`), so a Break outranks anything about the Tournament.
  const away = awayView(read.away ?? null, now);
  if (away.kind && away.until !== null) return { kind: "away", away: away.kind, until: away.until };
  const opens = tournamentsToOpen(read.tournament, read.config, now, "sells");
  const t = read.tournament;
  if (opens.length === 0 && t) return { kind: "open", n: t.n, end: t.end };
  if (opens.length > MAX_OPENS_PER_TX) return { kind: "behind", missed: opens.length };
  return { kind: "opens-next", ended: t?.n ?? null, opens };
}

/** The Wallet's read as `buyingOf` takes it. */
export const walletRead = (w: WalletState | null): BuyingRead | null => (w ? { config: w.config, tournament: w.tournament, away: w.away } : null);

/** The answer for this Player at `now`: `unavailable` without sign-in, else from their Wallet read. */
export function buyingFor(account: Pick<AccountView, "auth" | "wallet" | "readFailed">, now: number): Buying {
  if (account.auth.status === "unconfigured") return { kind: "unavailable" };
  if (account.auth.retryWallet) return { kind: "unread", noWallet: true };

  return buyingOf(walletRead(account.wallet), { failed: account.readFailed, now });
}

/** The answer while the app's server says buying is `paused`. What keeps this Player from buying anyway (no Wallet yet, a Break) stays the answer. */
export const whilePaused = (b: Buying, paused: boolean): Buying => (paused && (canBuy(b) || b.kind === "behind") ? { kind: "paused" } : b);

/** True when the Buy Gemas button can be pressed. */
export const canBuy = (b: Buying) => b.kind === "open" || b.kind === "opens-next";

/** True when the read went through and its balances can be shown and cashed out (buying itself may still be off). */
export const readOk = (b: Buying) => canBuy(b) || b.kind === "behind" || b.kind === "away" || b.kind === "paused";

/** Same answer: what the Player saw still holds (the end of an open Tournament does not count, only what a purchase does). */
export const sameBuying = (a: Buying, b: Buying) => JSON.stringify(a, (_, v) => (typeof v === "bigint" ? v.toString() : v)) === JSON.stringify(b, (_, v) => (typeof v === "bigint" ? v.toString() : v));

/** What a purchase does to the Tournaments, when it does more than buy into the running one; null when it doesn't. */
export function purchaseLine(b: Buying, purchase = "This purchase"): string | null {
  if (b.kind === "behind") return "Gema purchases are paused while we catch up on Tournaments. Try again in a moment.";
  if (b.kind === "paused") return PURCHASES_CLOSED;
  if (b.kind === "away") return `${awayNotice({ kind: b.away, until: b.until, breakUntil: null, selfExclusionUntil: null })}. You can buy Gemas again then. You can still cash out.`;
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

/** What the Wallet, Buy Gemas and Cash out say when creating the Account's wallet failed (Try again creates it again). */
export const WALLET_NOT_CREATED = "Your Account’s wallet couldn’t be set up.";

/** The failed-read line: the wallet that couldn't be created, or the read that failed. */
export const unreadLine = (b: Buying) => (b.kind === "unread" && b.noWallet ? WALLET_NOT_CREATED : UNREAD);

/** What the Buy Gemas sheet says first when buying was stopped between the press and the send. */
export const NOT_SENT = "This purchase wasn’t sent, so nothing was taken.";

/** What the Wallet, Buy Gemas and Cash out say when this build has no sign-in. */
export const UNAVAILABLE = "Sign-in isn’t set up on this site, so your Wallet can’t be shown.";
