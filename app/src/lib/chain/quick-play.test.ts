import { describe, expect, it } from "vitest";
import { TxUnconfirmedError } from "../../games/block-puzzle/tx";
import type { GameId } from "@/lib/mock/types";
import { queueLockName, withEntryLocks } from "./entry-lock";
import { QueueUnconfirmedError } from "./queue";
import { quickPlay } from "./quick-play";
import { QuickPlayWorld } from "./quick-play.fixture";

const ALL: GameId[] = ["vanguard", "holdem", "trading-duel", "block-puzzle"];
const ENTRY = 500;

const seats = (w: QuickPlayWorld, p: string) => w.seatsOf(p).length;

describe("quickPlay: join first", () => {
  it("joins an open Match in the second selected Game when the first has none", async () => {
    const w = new QuickPlayWorld();
    const id = w.seed("holdem", ENTRY, "Ana");
    const r = await quickPlay(w.quickGames("Ben", ["vanguard", "holdem"], ENTRY));
    expect(r).toEqual({ id, via: "joined", game: "holdem" });
    expect(w.debits.get("Ben")).toBe(ENTRY);
  });

  it("tries the Game with the most waiting Players first", async () => {
    const w = new QuickPlayWorld();
    w.seed("vanguard", ENTRY, "Ana");
    const oldestBusy = w.seed("holdem", ENTRY, "Cy");
    w.seed("holdem", ENTRY, "Di");
    const r = await quickPlay(w.quickGames("Ben", ["vanguard", "holdem"], ENTRY));
    expect(r).toEqual({ id: oldestBusy, via: "joined", game: "holdem" });
  });

  it("never pairs outside the chosen Games or the chosen entry", async () => {
    const w = new QuickPlayWorld();
    w.seed("block-puzzle", ENTRY, "Ana");
    w.seed("holdem", 1000, "Cy");
    const log: string[] = [];
    const r = await quickPlay(w.quickGames("Ben", ["vanguard", "holdem"], ENTRY, log));
    expect(r.via).toBe("opened");
    expect(w.seatsOf("Ana")[0].joiner).toBeNull();
    expect(w.seatsOf("Cy")[0].joiner).toBeNull();
  });

  it("only reads the unselected Games for a Match the Player is already in, never to join or open there", async () => {
    const w = new QuickPlayWorld();
    w.seed("block-puzzle", ENTRY, "Ana");
    const r = await quickPlay(w.quickGames("Ben", ["holdem"], ENTRY), w.quickGames("Ben", ["block-puzzle", "vanguard"], ENTRY));
    expect(r).toMatchObject({ via: "opened", game: "holdem" });
    expect(w.seatsOf("Ana")[0].joiner).toBeNull();
  });
});

describe("quickPlay: else open one", () => {
  it("opens one Match when the only waiting Match is not in the list yet", async () => {
    const w = new QuickPlayWorld();
    const ana = w.seed("holdem", ENTRY, "Ana");
    w.lagging.add(ana);
    const r = await quickPlay(w.quickGames("Ben", ["vanguard", "holdem"], ENTRY));
    expect(r).toMatchObject({ via: "opened", game: "vanguard" });
    expect(seats(w, "Ben")).toBe(1);
  });

  it("opens in the first selected Game when every Game is equally empty", async () => {
    const w = new QuickPlayWorld();
    const r = await quickPlay(w.quickGames("Ben", ["vanguard", "holdem", "block-puzzle"], ENTRY));
    expect(r).toMatchObject({ via: "opened", game: "vanguard" });
    expect(seats(w, "Ben")).toBe(1);
    expect(w.debits.get("Ben")).toBe(ENTRY);
  });

  it("opens in the busiest Game when its listed Matches turn out to be taken", async () => {
    const w = new QuickPlayWorld();
    const taken = [w.seed("holdem", ENTRY, "Ana"), w.seed("holdem", ENTRY, "Cy")];
    for (const id of taken) w.entries.get(id)!.joiner = "Di";
    const games = w.quickGames("Ben", ["vanguard", "holdem"], ENTRY);
    games[1].deps.listCandidates = async () => taken;
    const r = await quickPlay(games);
    expect(r).toMatchObject({ via: "opened", game: "holdem" });
    expect(w.debits.get("Ben")).toBe(ENTRY);
  });
});

describe("quickPlay: races", () => {
  it("two Players tapping together are paired, each in one Match with one debit", async () => {
    for (const games of [ALL, ["block-puzzle", "holdem"] as GameId[]]) {
      const w = new QuickPlayWorld();
      const [a, b] = await Promise.all([quickPlay(w.quickGames("Ana", games, ENTRY)), quickPlay(w.quickGames("Ben", games, ENTRY))]);
      for (const p of ["Ana", "Ben"]) {
        expect(seats(w, p)).toBe(1);
        expect(w.debits.get(p)).toBe(ENTRY);
      }
      // Both lists were empty and each opened in the same Game: that is what lets the Queue merge fold them together.
      expect([a.game, b.game]).toEqual([games[0], games[0]]);
    }
  });

  it("simultaneous offers: three Players on one open Match, one joins and the others are never seated twice", async () => {
    const w = new QuickPlayWorld();
    w.seed("holdem", ENTRY, "Ana");
    const results = await Promise.all(["Ben", "Cy", "Di"].map((p) => quickPlay(w.quickGames(p, ["vanguard", "holdem"], ENTRY))));
    expect(w.seatsOf("Ana")[0].joiner).not.toBeNull();
    for (const p of ["Ana", "Ben", "Cy", "Di"]) {
      const held = seats(w, p);
      expect(held).toBeLessThanOrEqual(1);
      expect(w.debits.get(p)).toBe(ENTRY * held);
    }
    expect(results.filter((r) => r.via === "joined")).toHaveLength(1);
  });

  it("a second tab of the same Player (same lock) finds the Match the first entered", async () => {
    const w = new QuickPlayWorld();
    const names = ALL.map((g) => queueLockName("Ben", g));
    const tails = new Map<string, Promise<unknown>>();
    const locks = {
      request<T>(name: string, fn: () => Promise<T>): Promise<T> {
        const run = (tails.get(name) ?? Promise.resolve()).then(fn, fn);
        tails.set(name, run.catch(() => undefined));
        return run;
      },
    };
    const tab = () => withEntryLocks(names, () => quickPlay(w.quickGames("Ben", ALL, ENTRY)), locks);
    const [one, two] = await Promise.all([tab(), tab()]);
    expect([one.via, two.via].sort()).toEqual(["existing", "opened"]);
    expect(one.id).toBe(two.id);
    expect(seats(w, "Ben")).toBe(1);
    expect(w.debits.get("Ben")).toBe(ENTRY);
  });

  it("a second tab without the lock still ends in one Match for a Player already seated in another selected Game", async () => {
    const w = new QuickPlayWorld();
    await quickPlay(w.quickGames("Ben", ["holdem"], ENTRY));
    const r = await quickPlay(w.quickGames("Ben", ["vanguard", "holdem"], ENTRY));
    expect(r.via).toBe("existing");
    expect(r.game).toBe("holdem");
    expect(w.debits.get("Ben")).toBe(ENTRY);
  });

  it("two tabs with different Games: a Player already waiting in an unselected Game continues there and is not entered again", async () => {
    const w = new QuickPlayWorld();
    const first = await quickPlay(w.quickGames("Ben", ["vanguard", "holdem"], ENTRY));
    w.seed("block-puzzle", ENTRY, "Ana");
    const r = await quickPlay(w.quickGames("Ben", ["trading-duel", "block-puzzle"], ENTRY), w.quickGames("Ben", ["vanguard", "holdem"], ENTRY));
    expect(r).toEqual({ id: first.id, via: "existing", game: first.game });
    expect(w.seatsOf("Ana")[0].joiner).toBeNull();
    expect(w.debits.get("Ben")).toBe(ENTRY);
  });

  it("reconnect: running it again after the Match opened continues it instead of entering again", async () => {
    const w = new QuickPlayWorld();
    const first = await quickPlay(w.quickGames("Ben", ALL, ENTRY));
    const again = await quickPlay(w.quickGames("Ben", ALL, ENTRY));
    expect(again).toEqual({ id: first.id, via: "existing", game: first.game });
    expect(w.debits.get("Ben")).toBe(ENTRY);
  });

  it("cancel: a refunded waiting Match releases the entry and the Player can enter again once", async () => {
    const w = new QuickPlayWorld();
    const first = await quickPlay(w.quickGames("Ben", ALL, ENTRY));
    w.refund("Ben", first.id);
    expect(w.debits.get("Ben")).toBe(0);
    expect(seats(w, "Ben")).toBe(0);
    const second = await quickPlay(w.quickGames("Ben", ALL, ENTRY));
    expect(second.via).toBe("opened");
    expect(w.debits.get("Ben")).toBe(ENTRY);
  });

  it("cancel racing a join: the join of a Match its opener just refunded fails and the Player moves on without a debit", async () => {
    const w = new QuickPlayWorld();
    const id = w.seed("holdem", ENTRY, "Ana");
    const deps = w.quickGames("Ben", ["holdem", "vanguard"], ENTRY);
    const join = deps[0].deps.join;
    deps[0].deps.join = async (m) => {
      w.refund("Ana", id);
      return join(m);
    };
    const r = await quickPlay(deps);
    expect(r.via).toBe("opened");
    expect(w.debits.get("Ana")).toBe(0);
    expect(w.debits.get("Ben")).toBe(ENTRY);
    expect(seats(w, "Ben")).toBe(1);
  });

  it("an unconfirmed send stops everything: no other Game is entered", async () => {
    const w = new QuickPlayWorld();
    w.seed("holdem", ENTRY, "Ana");
    const deps = w.quickGames("Ben", ["holdem", "vanguard"], ENTRY);
    deps[0].deps.join = async () => {
      throw new TxUnconfirmedError("sig", 1000);
    };
    await expect(quickPlay(deps)).rejects.toBeInstanceOf(QueueUnconfirmedError);
    expect(seats(w, "Ben")).toBe(0);
    expect(w.debits.get("Ben")).toBeUndefined();
  });

  it("needs at least one Game", async () => {
    await expect(quickPlay([])).rejects.toThrow();
  });
});
