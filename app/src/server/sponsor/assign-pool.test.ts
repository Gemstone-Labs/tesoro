import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import type { GameId } from "@/lib/mock/types";
import { Assigner, MemoryLeaseStore, MemoryTablePool, START_WINDOW_MS, holderFor } from "./assign";
import type { TablePick } from "./assign-ix";

const k = () => Keypair.generate().publicKey;
const GAMES: GameId[] = ["block-puzzle", "holdem", "trading-duel", "vanguard"];

function rig(tables: number, epoch = 4n) {
  let now = 1_000_000;
  const pool = new MemoryTablePool(() => now);
  for (const g of GAMES) pool.publish(g, Array.from({ length: tables }, (_, i) => ({ generation: 1, index: i, epoch })));
  const assigner = new Assigner({ operator: Keypair.generate(), leases: new MemoryLeaseStore(), tables: (g) => pool.tables(g), claim: (g, pick, key) => pool.claim(g, pick, key), now: () => now });
  /** One join: build the assignment, then send it. */
  const join = async (game: GameId, n: number) => {
    const a = await assigner.assign(game, k(), k(), k(), `h${n}`, `opener-${game}-${n}`);
    if (a) await assigner.confirm(a);
    return a;
  };
  return { pool, assigner, join, advance: (ms: number) => (now += ms) };
}

describe("the table pool kept by the server", () => {
  it("ten joins in a row each get a table, in all four Games, with no keeper pass", async () => {
    const { join } = rig(10);
    for (const game of GAMES) {
      const keys = new Set<string>();
      for (let n = 0; n < 10; n++) keys.add((await join(game, n))!.leaseKey);
      expect(keys.size).toBe(10);
      expect(await join(game, 10)).toBeNull();
    }
  });

  it("holds a table for its Match well past the lease, and gives it back one epoch on when the Match settles", async () => {
    const { join, pool, advance } = rig(1);
    const first = (await join("holdem", 1))!;
    advance(3_600_000);
    expect(await join("holdem", 2)).toBeNull();
    await pool.free("opener-holdem-1", true);
    const again = (await join("holdem", 3))!;
    expect(first.leaseKey).toBe("holdem/1/0/4");
    expect(again.leaseKey).toBe("holdem/1/0/5");
  });

  it("a join that is never sent holds no table once its build lease expires", async () => {
    const { assigner, advance } = rig(1);
    await assigner.assign("holdem", k(), k(), k(), "p1", "m1");
    advance(91_000);
    expect(await assigner.assign("holdem", k(), k(), k(), "p2", "m2")).not.toBeNull();
  });

  it("a table of unknown epoch is not offered until the rollup is read", async () => {
    const { join, pool } = rig(1);
    await join("holdem", 1);
    await pool.free("opener-holdem-1", false);
    expect(await join("holdem", 2)).toBeNull();
    pool.publish("holdem", [{ generation: 1, index: 0, epoch: 9n }]);
    expect((await join("holdem", 3))?.leaseKey).toBe("holdem/1/0/9");
  });

  it("repairs drift: a table claimed long ago that the rollup shows free is offered again", async () => {
    const { join, pool, advance } = rig(1);
    await join("holdem", 1);
    advance(10 * 60_000);
    pool.publish("holdem", [{ generation: 1, index: 0, epoch: 4n }]);
    expect(await join("holdem", 2)).not.toBeNull();
  });
});

describe("a pool the keeper could not repair for hours", () => {
  it("passes over a table that was taken since, and gives the next one", async () => {
    const { join, assigner, advance } = rig(3);
    advance(5 * 3_600_000);
    expect((await join("holdem", 1))!.leaseKey).toBe("holdem/1/0/4");
    // Built and not sent yet: held by its lease alone.
    expect((await assigner.assign("holdem", k(), k(), k(), "h2", "m2"))!.leaseKey).toBe("holdem/1/1/4");
    expect((await join("holdem", 3))!.leaseKey).toBe("holdem/1/2/4");
  });

  it("holds the table of a sent join when the first try to claim it got no answer", async () => {
    const pool = new MemoryTablePool(() => now);
    let now = 1_000_000;
    let tries = 0;
    pool.publish("holdem", [{ generation: 1, index: 0, epoch: 4n }, { generation: 1, index: 1, epoch: 4n }]);
    const claim = async (...a: Parameters<MemoryTablePool["claim"]>) => {
      if (++tries === 1) throw new TypeError("fetch failed");
      return pool.claim(...a);
    };
    const assigner = new Assigner({ operator: Keypair.generate(), leases: new MemoryLeaseStore(), tables: (g) => pool.tables(g), claim, now: () => now });
    await assigner.confirm((await assigner.assign("holdem", k(), k(), k(), "h1", "m1"))!);
    // Past the lease, with the Match still on its table.
    now += 30 * 60_000;
    expect((await assigner.assign("holdem", k(), k(), k(), "h2", "m2"))!.leaseKey).toBe("holdem/1/1/4");
  });
});

describe("a join that landed and that nobody recorded", () => {
  /** One join sent on table 0, its claim lost, its hold run out. `chain`: what the Match's Assignment says now. */
  async function lost(chain: () => Promise<TablePick | null>, tables = 2) {
    let now = 1_000_000;
    const pool = new MemoryTablePool(() => now);
    pool.publish("holdem", Array.from({ length: tables }, (_, index) => ({ generation: 1, index, epoch: 4n })));
    const asked: string[] = [];
    const assigner = new Assigner({
      operator: Keypair.generate(), leases: new MemoryLeaseStore(), tables: (g) => pool.tables(g), claim: (...a) => pool.claim(...a), now: () => now,
      assigned: async (_g, matchKey) => (asked.push(matchKey), chain()),
    });
    const next = (id: string) => assigner.assign("holdem", k(), k(), k(), holderFor(id, `match-${id}`), `match-${id}`);
    expect(await assigner.hold((await next("1"))!)).toBe(true);
    now += START_WINDOW_MS + 1;
    return { pool, next, asked };
  }

  it("keeps its table: the next join gets another one, and the table is recorded then", async () => {
    const { pool, next, asked } = await lost(async () => ({ generation: 1, index: 0, epoch: 4n }));
    expect((await next("2"))!.leaseKey).toBe("holdem/1/1/4");
    expect(asked).toEqual(["match-1"]);
    expect((await pool.tables("holdem")).map((t) => t.index)).toEqual([1]);
  });
  it("keeps its table while the chain cannot be read", async () => {
    const { next } = await lost(async () => Promise.reject(new TypeError("fetch failed")));
    expect((await next("2"))!.leaseKey).toBe("holdem/1/1/4");
  });
  it.each([["the join never landed", null], ["its Match got another table", { generation: 1, index: 1, epoch: 4n }]])("%s: the table is given again", async (_what, table) => {
    const { next } = await lost(async () => table);
    expect((await next("2"))!.leaseKey).toBe("holdem/1/0/4");
  });
});

describe("the hold taken just before a join is sent", () => {
  it("is refused once the table is another join's, and takes nothing from that one", async () => {
    const { assigner, advance } = rig(1);
    const first = (await assigner.assign("holdem", k(), k(), k(), "h1", "m1"))!;
    await assigner.release(first);
    const second = (await assigner.assign("holdem", k(), k(), k(), "h2", "m2"))!;
    expect(await assigner.hold(first)).toBe(false);
    expect(await assigner.hold(second)).toBe(true);
    advance(5 * 60_000);
    expect(await assigner.assign("holdem", k(), k(), k(), "h3", "m3")).toBeNull();
  });
});

describe("a Game's retired table generation", () => {
  it("is never assigned: a stale row makes the join go without a table", async () => {
    const pool = new MemoryTablePool();
    pool.publish("holdem", [{ generation: 1, index: 0, epoch: 0n }, { generation: 2, index: 0, epoch: 3n }]);
    const generation = async () => 2;
    const assigner = new Assigner({ operator: Keypair.generate(), leases: new MemoryLeaseStore(), tables: (g) => pool.tables(g), generation, now: () => 0 });
    expect((await assigner.assign("holdem", k(), k(), k(), "h1"))!.leaseKey).toBe("holdem/2/0/3");
    expect(await assigner.assign("holdem", k(), k(), k(), "h2")).toBeNull();
  });

  it("makes the join go without a table when the generation cannot be read", async () => {
    const pool = new MemoryTablePool();
    pool.publish("holdem", [{ generation: 2, index: 0, epoch: 3n }]);
    const generation = async () => {
      throw new Error("rpc down");
    };
    const assigner = new Assigner({ operator: Keypair.generate(), leases: new MemoryLeaseStore(), tables: (g) => pool.tables(g), generation, now: () => 0 });
    expect(await assigner.assign("holdem", k(), k(), k(), "h1")).toBeNull();
  });
});
