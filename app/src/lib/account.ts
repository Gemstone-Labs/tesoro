import { matches as mockMatches } from "./mock";
import { useAuth } from "./auth/context";
import { useChainData } from "./chain/ChainDataProvider";
import type { WalletState } from "./chain/core/state";
import type { AccountSnapshot, ChainMatch } from "./chain/read";
import { accountHistory } from "./chain/history";
import { GEMA } from "./chain/core/money";
import type { AuthState } from "./auth/types";
import type { Account, Match } from "./mock";

export interface AccountView {
  account: Account;
  /** Real session: sign-in state, embedded/linked wallets, sign-in gate. */
  auth: AuthState;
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
  /** The latest chain read failed, even if an earlier snapshot is still held: money screens must not offer that snapshot. */
  readFailed: boolean;
  /** This Account's Matches that are not finished yet (Open or Active), newest first. Empty when mock. */
  openMatches: ChainMatch[];
  /** The raw chain snapshot (null while loading or when mock). */
  snapshot: AccountSnapshot | null;
  /** The paid-entry wallet (Gemas, USDO, USDC, TXP, this Tournament, the Config): null while loading, signed out or after a failed read. */
  wallet: WalletState | null;
  /** Re-read the Account from chain now. Resolves false when the read failed. */
  refresh: () => Promise<boolean>;
  /**
   * Why an entry of this size cannot be made from the Account's Holdings under tesoro_core's draw
   * rule (not enough free Gemas), or null when it can. Always null when
   * the data is mock.
   */
  entryProblem: (entry: number) => "insufficient" | null;
}

export function entryProblemOf(snap: Pick<AccountSnapshot, "wallet">, entry: number): "insufficient" | null {
  return BigInt(entry) * GEMA > (snap.wallet?.account?.gemas ?? 0n) ? "insufficient" : null;
}

/** The Gemas of a wallet as the whole-Gema figures the screens use: all of them are available, none are pending, held back or waiting. */
export function walletGemas(wallet: AccountSnapshot["wallet"]): AccountView["gemas"] {
  const n = Number((wallet?.account?.gemas ?? 0n) / GEMA);
  return { total: n, redeemable: n, pending: 0, reserved: 0, available: n, waiting: 0, owned: n, unread: 0 };
}

const short = (k: string) => `${k.slice(0, 4)}…${k.slice(-4)}`;
export function fromSnapshot(s: AccountSnapshot) {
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
  return { matches, openMatches };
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
  // Signed in, but creating the Account's wallet failed: there is nothing to read until a retry works.
  const noWallet = onChain && !auth.addresses.solana && Boolean(auth.retryWallet);

  const real = chain.snapshot ? fromSnapshot(chain.snapshot) : null;
  const account: Account = {
    id: auth.email ?? "guest",
    displayName: auth.email?.split("@")[0] ?? "Guest",
    addresses: auth.addresses,
  };
  return {
    account,
    auth,
    matches: mock ? mockMatches : (real?.matches ?? []),
    gemas: walletGemas(chain.snapshot?.wallet),
    onChain,
    loading: auth.status === "loading" || (onChain && !noWallet && (chain.loading || !auth.addresses.solana)),
    ready: mock || (onChain && chain.snapshot !== null),
    error: onChain && !chain.snapshot ? chain.error : null,
    readFailed: onChain && (chain.error !== null || noWallet),
    openMatches: real?.openMatches ?? [],
    snapshot: chain.snapshot,
    wallet: onChain && chain.error === null ? (chain.snapshot?.wallet ?? null) : null,
    refresh: noWallet
      ? async () => {
          auth.retryWallet?.();
          return false;
        }
      : chain.refresh,
    entryProblem: (entry) => {
      const snap = chain.snapshot;
      if (!onChain || !snap) return null;
      return entryProblemOf(snap, entry);
    },
  };
}
