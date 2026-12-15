import { QUICK_PLAY_GAMES } from "@/lib/games";
import type { GameId } from "@/lib/mock/types";
import { queueLockName, rememberQueueEntry, withEntryLocks, type Locks } from "./entry-lock";
import { existingEntry, openQueueMatch, tryJoin, type Entered, type QueueDeps } from "./queue";

/** A selected Game with the Queue entry that would run in it. */
export interface QuickPlayGame {
  game: GameId;
  deps: QueueDeps;
}

export interface QuickPlayEntered extends Entered {
  game: GameId;
}

/**
 * Quick play: one tap across several Games at one entry. The Player is entered once, in at most one Match.
 *
 * 1. A Match the Player is already in, in any selected Game or in `elsewhere`, is continued: nothing new is entered.
 * 2. Else the first joinable open Match at this entry is joined, trying the Game with the most of them listed first.
 * 3. Else one Match is opened in the Game with the most waiting Players at any entry (`waiting`, the Lobby's count; ties go to
 *    `games` order) and the Player waits there like a normal Queue entry. At this entry nobody joinable is waiting by then, so
 *    the Game's whole Queue is what tells the busy Games apart.
 *
 * Games outside `games` are never read, so the Player is never paired outside their choice. `games` must be in a fixed order
 * (the Lobby's) so two Players who see the same lists open in the same Game and `mergeQueue` can fold them together.
 * `elsewhere` are the head-to-head Games not selected: only read for a Match the Player is already in, so one Player holds one Match.
 * A send whose fate is unknown throws and stops everything: entering anywhere else could seat the Player twice.
 */
export async function quickPlay(games: QuickPlayGame[], elsewhere: QuickPlayGame[] = []): Promise<QuickPlayEntered> {
  if (games.length === 0) throw new Error("Pick at least one Game.");

  const alreadyIn = async (): Promise<QuickPlayEntered | null> => {
    for (const g of [...games, ...elsewhere]) {
      const e = await existingEntry(g.deps);
      if (e) return { ...e, game: g.game };
    }
    return null;
  };
  const held = await alreadyIn();
  if (held) return held;

  const order = await rank(games, async (g) => (await g.deps.listCandidates()).length);

  for (const g of order) {
    const joined = await tryJoin(g.deps);
    if (joined) return { ...joined, game: g.game };
  }

  const nowIn = await alreadyIn();
  if (nowIn) return nowIn;

  const [busiest] = await rank(games, (g) => g.deps.waiting?.() ?? Promise.resolve(0));
  const opened = await openQueueMatch(busiest.deps);
  return { ...opened, game: busiest.game };
}

/** `games` by `count`, most first; ties and failed reads keep `games` order. */
async function rank(games: QuickPlayGame[], count: (g: QuickPlayGame) => Promise<number>): Promise<QuickPlayGame[]> {
  const n = await Promise.all(games.map((g) => count(g).catch(() => 0)));
  return games.map((g, i) => ({ g, n: n[i], i })).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.g);
}

/**
 * Every head-to-head entry of one Account, Quick play or Play now (`games` of one): holds the entry lock of every head-to-head
 * Game, in the one fixed order, and is not entered when it already has a Match in any of them. So two tabs of one browser,
 * whichever Games each picked, end in one Match with one entry.
 */
export function enterOnce(account: string, games: readonly GameId[], forGame: (game: GameId) => QuickPlayGame, locks?: Locks): Promise<QuickPlayEntered> {
  return withEntryLocks(
    QUICK_PLAY_GAMES.map((g) => queueLockName(account, g)),
    async () => {
      const r = await quickPlay(QUICK_PLAY_GAMES.filter((g) => games.includes(g)).map(forGame), QUICK_PLAY_GAMES.filter((g) => !games.includes(g)).map(forGame));
      rememberQueueEntry(queueLockName(account, r.game), r.id);
      return r;
    },
    locks,
  );
}
