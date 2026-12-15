import { PublicKey } from "@solana/web3.js";
import { TxFailedError } from "../../games/block-puzzle/tx";
import type { GameId } from "@/lib/mock/types";
import type { ChainMatch } from "./read";
import type { QueueDeps } from "./queue";
import type { QuickPlayGame } from "./quick-play";

export const T0 = 1_800_000_000_000;

interface Entry {
  id: string;
  game: GameId;
  entry: number;
  opener: string;
  openedAt: number;
  joiner: string | null;
  /** refunded by the opener: closed to joiners */
  refunded: boolean;
}

/**
 * A devnet stand-in shared by several Players: Matches with one open seat, a list read that can lag on purpose, and a Gemas
 * ledger. A join of a Match someone else took in the meantime fails the way the program does, and every send that lands is a debit.
 */
export class QuickPlayWorld {
  now = T0;
  readonly entries = new Map<string, Entry>();
  /** Gemas debited per Player: +entry per landed open/join, -entry per refund. */
  readonly debits = new Map<string, number>();
  private counter = 0;
  /** Matches the list read does not show yet (it lags the chain). */
  lagging = new Set<string>();

  private debit(player: string, n: number) {
    this.debits.set(player, (this.debits.get(player) ?? 0) + n);
  }

  /** Matches `player` is seated in and still has to play. */
  seatsOf(player: string, game?: GameId): Entry[] {
    return [...this.entries.values()].filter((e) => !e.refunded && (e.opener === player || e.joiner === player) && (!game || e.game === game));
  }

  seed(game: GameId, entry: number, opener: string, openedAt = this.now): string {
    const id = `${opener}-${this.counter++}`;
    this.entries.set(id, { id, game, entry, opener, openedAt, joiner: null, refunded: false });
    this.debit(opener, entry);
    return id;
  }

  refund(player: string, id: string) {
    const e = this.entries.get(id);
    if (!e || e.opener !== player || e.joiner || e.refunded) throw new TxFailedError("refund", "refund refused");
    e.refunded = true;
    this.debit(player, -e.entry);
  }

  private view(e: Entry, me: string): ChainMatch {
    const seat = e.opener === me ? 0 : e.joiner === me ? 1 : null;
    const taken = e.joiner !== null;
    return {
      id: e.id,
      opener: e.opener,
      n: 0n,
      game: e.game,
      running: null,
      openedAt: e.openedAt,
      asset: 0,
      address: PublicKey.default,
      status: e.refunded ? "refunded" : taken ? "active" : "open",
      entry: e.entry,
      seat,
      opponent: null,
      deadline: this.now / 1000 + 3600,
      challenge: false,
      sides: [{ player: e.opener, funder: e.opener, shareBps: 0 }, taken ? { player: e.joiner!, funder: e.joiner!, shareBps: 0 } : null],
      backerSeat: null,
      backing: null,
      fees: { platformBps: 0, studioBps: 0, leaderboardBps: 0 },
      winner: null,
      session: null,
    } as unknown as ChainMatch;
  }

  /** The Queue entry of `player` for one Game at `entry`: reads, joins and opens against this world. */
  deps(player: string, game: GameId, entry: number, log: string[] = []): QueueDeps {
    return {
      game,
      entry,
      now: () => this.now,
      entrant: { player, funder: player },
      listCandidates: async () =>
        [...this.entries.values()]
          .filter((e) => e.game === game && e.entry === entry && !e.joiner && !e.refunded && !this.lagging.has(e.id))
          .sort((a, b) => a.openedAt - b.openedAt || (a.id < b.id ? -1 : 1))
          .map((e) => e.id),
      waiting: async () => [...this.entries.values()].filter((e) => e.game === game && e.opener !== player && !e.joiner && !e.refunded && !this.lagging.has(e.id)).length,
      readMatch: async (id) => {
        const e = this.entries.get(id);
        return e ? this.view(e, player) : null;
      },
      join: async (id) => {
        const e = this.entries.get(id);
        await Promise.resolve();
        if (!e || e.joiner || e.refunded || e.opener === player) throw new TxFailedError("join", "seat taken");
        e.joiner = player;
        this.debit(player, e.entry);
        log.push(`join ${id}`);
      },
      open: async (id) => {
        const key = id;
        this.entries.set(key, { id: key, game, entry, opener: player, openedAt: this.now, joiner: null, refunded: false });
        this.debit(player, entry);
        log.push(`open ${id}`);
      },
      settle: async () => "unknown",
      unfinished: async () => this.seatsOf(player, game).map((e) => this.view(e, player)),
      newId: () => `${player}-${this.counter++}`,
    };
  }

  /** `deps` for several Games in the given order. */
  quickGames(player: string, games: readonly GameId[], entry: number, log: string[] = []): QuickPlayGame[] {
    return games.map((game) => ({ game, deps: this.deps(player, game, entry, log) }));
  }
}
