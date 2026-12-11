import { fmtGemas } from "./format";
import { holdings as mockHoldings, matches as mockMatches, positions as mockPositions } from "./mock";
import { useAuth } from "./auth/context";
import { useChainData } from "./chain/ChainDataProvider";
import type { WalletState } from "./chain/core/state";
import type { AccountSnapshot, ChainHolding, ChainMatch } from "./chain/read";
import { accountHistory } from "./chain/history";
import { GEMA } from "./chain/core/money";
import type { EntryError } from "./chain/ledger";
import type { AuthState } from "./auth/types";
import type { Account, GemaHolding, Match, Position } from "./mock";

export interface AccountView {
  account: Account;
  /** Real session: sign-in state, embedded/linked wallets, sign-in gate. */
  auth: AuthState;
  positions: Position[];
  holdings: GemaHolding[];
  matches: Match[];
  /** Totals derived from holdings; never stored separately. */
  gemas: {
    total: number;
    redeemable: number;
    pending: number;
    /** Held back for Offers you posted: still yours, not spendable until the Offer is used or released. */
    reserved: number;
    /** `total - reserved`: what an entry can draw on now. Waiting Gemas are not in it. */
    available: number;
    /** Gemas in overflow records ("waiting for room"): the Player's own, but not spendable until claimed. */
    waiting: number;
    /** `total + waiting`: everything the Player owns, what the top bar shows. */
    owned: number;
    /** Gemas in lines whose Source could not be read: outside every figure above, shown on their own line. */
    unread: number;
  };
  /**
   * True when Positions, Gemas and Matches come from tesoro_core on Solana devnet. False means
   * MOCK data: only when there is no session to read for (signed out, or the app runs without Privy).
   */
  onChain: boolean;
  loading: boolean;
  /** True once `gemas` are real figures (mock data, or the chain snapshot has been read); false while sign-in or the first read is pending. */
  ready: boolean;
  /** Why the last chain read failed, while no snapshot is shown; null otherwise. */
  error: string | null;
  /** This Account's Matches that are not finished yet (Open or Active), newest first. Empty when mock. */
  openMatches: ChainMatch[];
  /** The raw chain snapshot (null while loading or when mock). */
  snapshot: AccountSnapshot | null;
  /** The paid-entry wallet (Gemas, USDO, USDC, TXP, this Tournament, the Config): null while loading, signed out or before the first read. */
  wallet: WalletState | null;
  /** Re-read the Account from chain now. Resolves false when the read failed. */
  refresh: () => Promise<boolean>;
  /**
   * Why an entry of this size cannot be made from the Account's Holdings under tesoro_core's draw
   * rule (not enough free Gemas), or null when it can. Always null when
   * the data is mock.
   */
  entryProblem: (entry: number) => EntryError["code"] | null;
}

/** The totals derived from holdings; waiting Gemas count as owned, never as available. */
export function gemaTotals(t: { total: number; redeemable: number; reserved: number; waiting: number; unread?: number }): AccountView["gemas"] {
  return { total: t.total, redeemable: t.redeemable, pending: t.total - t.redeemable, reserved: t.reserved, available: t.total - t.reserved, waiting: t.waiting, owned: t.total + t.waiting, unread: t.unread ?? 0 };
}

/** Same rule as the program: playable Gemas minus Offer reservations minus what an open Ticket still has to stage. Waiting Gemas are not playable. */
export function entryProblemOf(snap: Pick<AccountSnapshot, "ownTotal" | "wonTotal" | "reservedTotal" | "ticketNeed" | "wallet">, entry: number): EntryError["code"] | null {
  // On the paid-entry core the Gemas are the Account's balance in base units; an entry is whole Gemas.
  if (snap.wallet) return BigInt(entry) * GEMA > (snap.wallet.account?.gemas ?? 0n) ? "insufficient" : null;
  const free = snap.ownTotal + snap.wonTotal - snap.reservedTotal - snap.ticketNeed;
  return BigInt(entry) > free ? "insufficient" : null;
}

/** The Gemas of a wallet as the whole-Gema figures the screens use: all of them are available, none are pending, held back or waiting. */
export function walletGemas(wallet: AccountSnapshot["wallet"]): AccountView["gemas"] {
  const n = Number((wallet?.account?.gemas ?? 0n) / GEMA);
  return { total: n, redeemable: n, pending: 0, reserved: 0, available: n, waiting: 0, owned: n, unread: 0 };
}

export function redeemableOf(h: GemaHolding): number {
  return Math.round(h.gemas * h.accruedShare);
}

export interface PendingSource {
  /** The Source (Advance) id. */
  key: string;
  chain: GemaHolding["source"]["chain"];
  asset: GemaHolding["source"]["asset"];
  positionId: string;
  /** Whose Position, e.g. "Your Lock". */
  owner: string;
  pending: number;
  /** Share of the Source's yield accrued so far (0..1). */
  accruedShare: number;
}

/** Pending Gemas per Source (asset + Position), largest first. Sources with nothing pending are left out. */
export function pendingBySource(holdings: GemaHolding[]): PendingSource[] {
  const bySource = new Map<string, PendingSource>();
  for (const h of holdings) {
    const pending = h.gemas - redeemableOf(h);
    if (pending <= 0) continue;
    const cur = bySource.get(h.source.advanceId);
    if (cur) cur.pending += pending;
    else
      bySource.set(h.source.advanceId, {
        key: h.source.advanceId,
        chain: h.source.chain,
        asset: h.source.asset,
        positionId: h.source.positionId,
        owner: h.source.owner,
        pending,
        accruedShare: h.accruedShare,
      });
  }
  return [...bySource.values()].sort((a, b) => b.pending - a.pending);
}

const short = (k: string) => `${k.slice(0, 4)}…${k.slice(-4)}`;

/** Where a holding's Gemas came from, as the Vault lists it. */
export const holdingOrigin = (h: Pick<ChainHolding, "isOwn" | "sourceOwner" | "prize">): string =>
  h.prize ? `Season ${h.prize.season} prize` : h.isOwn ? "Your Lock" : `${short(h.sourceOwner)}'s Lock`;

const playable = (lines: { amount: bigint; classId: number }[]) => lines.filter((h) => h.amount > 0n && h.classId >= 3).reduce((t, h) => t + Number(h.amount), 0);

/** Playable Gemas the read could value: every General or Extension line of the holdings. */
export const heldGemas = (s: Pick<AccountSnapshot, "holdings">): number => playable(s.holdings);

/** Playable Gemas in lines whose Source could not be read: still the Player's, shown on their own, never as pending or redeemable. */
export const unreadGemas = (s: Pick<AccountSnapshot, "unread">): number => playable(s.unread ?? []);

/** The Vault's line for Gemas the read could not value. */
export const unreadNote = (n: number): string => `${fmtGemas(n)} ${n === 1 ? "Gema" : "Gemas"} couldn't be read right now. Try again later.`;

export function fromSnapshot(s: AccountSnapshot) {
  const holdings: GemaHolding[] = s.holdings
    // fee-class lines (an outside Studio's fee) are not Gemas the Player can enter with
    .filter((h) => h.amount > 0n && h.classId >= 3)
    .map((h) => ({
      source: {
        positionId: h.position.toBase58(),
        chain: h.asset,
        asset: h.asset,
        owner: holdingOrigin(h),
        advanceId: h.source.toBase58(),
      },
      gemas: Number(h.amount),
      accruedShare: Number(h.redeemable) / Number(h.amount),
      own: h.isOwn,
    }));
  const positions: Position[] = s.positions.map((p) => ({
    id: p.address.toBase58(),
    chain: p.asset,
    asset: p.asset,
    principal: p.principal,
    apy: p.apy,
    debt: p.debt,
    advance: p.advance && {
      id: p.advance.source.toBase58(),
      positionId: p.address.toBase58(),
      horizonMonths: p.advance.horizonMonths,
      gemasIssued: p.advance.gemasIssued,
      projectedYield: (p.principal * p.apy * p.advance.horizonMonths) / 12,
      issuedAt: "",
      // No accrual clock is on chain yet; the Wallet shows "estimated once yield accrues".
      unlockEstimate: "",
    },
  }));
  const byId = new Map([...s.matches, ...s.funded].map((m) => [m.id.toString(), m]));
  // Read from the head-to-head Matches on chain: never a Railcar ride.
  const matches: Match[] = accountHistory(s.matches, s.funded).flatMap((r) => (r.game === "railcar" ? [] : [{ ...r, game: r.game }])).map((r) => {
    const m = byId.get(r.id);
    const seed = m?.session && r.role === "player" ? m.session.seed.toString(16).padStart(16, "0") : null;
    return {
      id: r.id,
      game: r.game,
      entry: r.entry as Match["entry"],
      opponent: r.role === "backer" && r.backing ? `${short(r.backing.other)} (you backed)` : r.opp ? short(r.opp) : "no opponent",
      result: r.result,
      gemasDelta: r.delta,
      seed: seed ? `0x${seed.slice(0, 4)}…${seed.slice(-4)}` : "—",
      playedAt: new Date(r.at).toISOString(),
      backed: r.backing !== null,
    } satisfies Match;
  });
  const openMatches = s.matches.filter((m) => m.status === "open" || m.status === "active");
  return { holdings, positions, matches, openMatches, total: heldGemas(s), unread: unreadGemas(s) };
}

/**
 * The single seam for Account data. Identity comes from the Privy session (or the dev wallet).
 * When signed in, Positions, Gemas and Matches are read from tesoro_core on devnet. Mock data is
 * used only where there is no session to read for.
 */
export function useAccount(): AccountView {
  const auth = useAuth();
  const chain = useChainData();
  const onChain = auth.status === "signed-in";
  // Mock data only where there is no session to read for: never while Privy is still deciding.
  const mock = auth.status === "signed-out" || auth.status === "unconfigured";

  const real = chain.snapshot ? fromSnapshot(chain.snapshot) : null;
  const holdings = mock ? mockHoldings : (real?.holdings ?? []);
  const total = mock ? holdings.reduce((s, h) => s + h.gemas, 0) : (real?.total ?? 0);
  const redeemable = holdings.reduce((s, h) => s + redeemableOf(h), 0);
  const account: Account = {
    id: auth.email ?? "guest",
    displayName: auth.email?.split("@")[0] ?? "Guest",
    addresses: auth.addresses,
  };
  return {
    account,
    auth,
    positions: mock ? mockPositions : (real?.positions ?? []),
    holdings,
    matches: mock ? mockMatches : (real?.matches ?? []),
    gemas: onChain ? walletGemas(chain.snapshot?.wallet) : gemaTotals({ total, redeemable, reserved: 0, waiting: 0 }),
    onChain,
    loading: auth.status === "loading" || (onChain && (chain.loading || !auth.addresses.solana)),
    ready: mock || (onChain && chain.snapshot !== null),
    error: onChain && !chain.snapshot ? chain.error : null,
    openMatches: real?.openMatches ?? [],
    snapshot: chain.snapshot,
    wallet: onChain ? (chain.snapshot?.wallet ?? null) : null,
    refresh: chain.refresh,
    entryProblem: (entry) => {
      const snap = chain.snapshot;
      if (!onChain || !snap) return null;
      return entryProblemOf(snap, entry);
    },
  };
}
