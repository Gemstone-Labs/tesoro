import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { holdAdded, releaseClosedHolds, type ClosureReads } from "./closure";
import { completionEffects, completionInput, completionStore, holdSeeds, type HoldSeed } from "./completion";
import { accountData, accountPda, joinMatchIx, key, openMatchIx } from "./fixtures";
import { CORE_ID, type Ix } from "./rules";
import { MemoryUsageStore } from "./store";
import { matchPda } from "@/lib/chain/core/pdas";
import coreIdl from "@/lib/chain/idl/tesoro_core.json";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const payer = Keypair.generate();

/** The opener's Account as core holds it: the number of the next Match it opens is `nextMatch`. */
const accountWith = async (nextMatch: bigint): Promise<{ owner: PublicKey; data: Uint8Array }> => ({ owner: CORE_ID, data: await accountData(0n, key(), nextMatch) });
const present = { owner: CORE_ID, data: new Uint8Array(40) };

/** A chain whose accounts the test sets; each read is one call, like getMultipleAccounts. */
function chainOf(accounts: Map<string, { owner: PublicKey; data: Uint8Array } | null>): ClosureReads & { calls: number } {
  const c = { calls: 0, accountsTogether: async (keys: PublicKey[]) => { c.calls++; return keys.map((k) => accounts.get(k.toBase58()) ?? null); } };
  return c;
}

const txOf = (ix: Ix) => {
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: key().toBase58(), instructions: [new TransactionInstruction({ ...ix, data: Buffer.from(ix.data) })] }).compileToV0Message());
  tx.sign([payer]);
  return tx;
};
async function admit(store: MemoryUsageStore, ix: Ix, seeds: Record<string, HoldSeed>) {
  const input = completionInput(txOf(ix), completionEffects([ix]), 300_000n, seeds);
  await store.prepareCompletion(input);
  await store.finishCompletion(input.signature, true);
}

describe("releasing holds whose address was closed", () => {
  const ana = Keypair.generate().publicKey;
  const anaAccount = accountPda(ana);
  const match = matchPda(anaAccount, 4n);
  const seed: HoldSeed = { kind: "match", account: anaAccount.toBase58(), n: "4" };
  async function held() {
    const store = new MemoryUsageStore();
    await admit(store, openMatchIx(payer.publicKey, ana, key(), { n: 4n }), { [match.toBase58()]: seed });
    return store;
  }

  it("frees the reserve of a Match that is absent while Ana's next_match is past its number, whoever closed it", async () => {
    const store = await held();
    expect(await store.held()).toBe(300_000n);
    const chain = chainOf(new Map([[anaAccount.toBase58(), await accountWith(5n)]]));
    expect(await releaseClosedHolds(store, chain)).toBe(1);
    expect(await store.held()).toBe(0n);
    expect(chain.calls).toBe(1);
  });

  it("keeps it while the Match exists, or its creation has not landed, or the Account cannot be read", async () => {
    const store = await held();
    // Each scenario needs a fresh read even if the preceding one found nothing.
    let time = 0;
    const check = (chain: ClosureReads) => releaseClosedHolds(store, chain, undefined, 50, () => (time += 10_000));
    const a = anaAccount.toBase58();
    expect(await check(chainOf(new Map([[a, await accountWith(5n)], [match.toBase58(), present]])))).toBe(0);
    // next_match still at n: the creating transaction has not landed
    expect(await check(chainOf(new Map([[a, await accountWith(4n)]])))).toBe(0);
    // no Account, or one that is not a Core account: nothing is proved
    expect(await check(chainOf(new Map()))).toBe(0);
    expect(await check(chainOf(new Map([[a, { owner: PublicKey.default, data: (await accountWith(9n)).data }]])))).toBe(0);
    expect(await check(chainOf(new Map([[a, { owner: CORE_ID, data: new Uint8Array(10) }]])))).toBe(0);
    // lamports sent to the empty address do not make it a Core account
    expect(await store.held()).toBe(300_000n);
    expect(await check(chainOf(new Map([[a, await accountWith(5n)], [match.toBase58(), { owner: PublicKey.default, data: new Uint8Array() }]])))).toBe(1);
  });

  it("never deletes a newer hold on a reused address", async () => {
    const store = await held();
    const [old] = await store.closurePage(null);
    await store.release(match.toBase58());
    await admit(store, openMatchIx(payer.publicKey, ana, key(), { n: 4n }), { [match.toBase58()]: { ...seed, n: "9" } });
    expect(await store.releaseClosed({ key: old.key, generation: old.generation })).toBe(false);
    expect(await store.held()).toBe(300_000n);
  });

  /** Ana's Matches 1..count, all still there but `closed`: those are gone and her counter is past them. */
  async function many(count: bigint, closed: bigint[]) {
    const store = new MemoryUsageStore();
    for (let n = 1n; n <= count; n++) await admit(store, openMatchIx(payer.publicKey, ana, key(), { n }), { [matchPda(anaAccount, n).toBase58()]: { ...seed, n: String(n) } });
    const accounts = new Map<string, { owner: PublicKey; data: Uint8Array } | null>([[anaAccount.toBase58(), await accountWith(count + 1n)]]);
    for (let n = 1n; n <= count; n++) if (!closed.includes(n)) accounts.set(matchPda(anaAccount, n).toBase58(), present);
    return { store, accounts };
  }

  it("checks every hold, page by page, however many there are", async () => {
    const { store, accounts } = await many(1_001n, []);
    // The closed one is the Match whose address sorts last, so only the last page can find it.
    const last = Array.from({ length: 1_001 }, (_, i) => matchPda(anaAccount, BigInt(i + 1)).toBase58()).sort().at(-1)!;
    accounts.delete(last);
    const chain = chainOf(accounts);
    expect(await releaseClosedHolds(store, chain)).toBe(1);
    expect(chain.calls).toBe(21);
    expect(await store.held()).toBe(1_000n * 300_000n);
  });

  it("two callers share one complete walk", async () => {
    const { store, accounts } = await many(100n, [100n]);
    const read = new Map<string, number>();
    const counted = (who: string): ClosureReads => ({
      accountsTogether: async (keys) => {
        read.set(who, (read.get(who) ?? 0) + keys.length / 2);
        await new Promise((r) => setTimeout(r, 1));
        return keys.map((k) => accounts.get(k.toBase58()) ?? null);
      },
    });
    const [a, b] = await Promise.all([releaseClosedHolds(store, counted("ana")), releaseClosedHolds(store, counted("ben"))]);
    expect([a, b]).toEqual([1, 1]);
    expect(read.get("ana")).toBe(100);
    expect(read.has("ben")).toBe(false);
    expect(await store.held()).toBe(99n * 300_000n);
  });

  it("cools down only after a complete fruitless walk, measured from completion", async () => {
    const { store, accounts } = await many(3n, []);
    const chain = chainOf(accounts);
    let time = 0;
    const walk = () => releaseClosedHolds(store, chain, undefined, 2, () => time);
    vi.spyOn(chain, "accountsTogether").mockRejectedValueOnce(new Error("offline"));
    await expect(walk()).rejects.toThrow("offline");
    const first = walk();
    time = 5000;
    expect(await first).toBe(0);
    expect(chain.calls).toBe(2);
    time = 14_999;
    expect(await walk()).toBe(0);
    expect(chain.calls).toBe(2);
    time++;
    await walk();
    expect(chain.calls).toBe(4);
  });

  it("does not cool down if a hold arrives while a page is being read", async () => {
    const { store, accounts } = await many(1n, []);
    const chain = chainOf(accounts);
    const first = releaseClosedHolds(store, chain);
    holdAdded(store);
    await first;
    await releaseClosedHolds(store, chain);
    expect(chain.calls).toBe(2);
  });

  it("keeps paging when only the first caller has enough", async () => {
    const { store, accounts } = await many(3n, [1n, 2n, 3n]);
    const chain = chainOf(accounts);
    const walk = (fits: boolean) => releaseClosedHolds(store, chain, async () => fits, 2);
    expect(await Promise.all([walk(true), walk(false)])).toEqual([3, 3]);
    expect(chain.calls).toBe(2);
  });

  it("keeps paging for the others when one caller's balance read fails", async () => {
    const { store, accounts } = await many(3n, [1n, 2n, 3n]);
    const chain = chainOf(accounts);
    const failing = async () => { throw new Error("rpc down"); };
    expect(await Promise.all([releaseClosedHolds(store, chain, failing, 2), releaseClosedHolds(store, chain, async () => true, 2)])).toEqual([3, 3]);
    expect(chain.calls).toBe(2);
  });

  it("stops once the float fits, after a page that released something", async () => {
    const { store, accounts } = await many(120n, Array.from({ length: 120 }, (_, i) => BigInt(i + 1)));
    const chain = chainOf(accounts);
    expect(await releaseClosedHolds(store, chain, async () => true)).toBe(50);
    expect(chain.calls).toBe(1);
    expect(await releaseClosedHolds(store, chain)).toBe(70);
  });
});

describe("the seed of what an instruction creates", () => {
  it("names the Match of open_match from the instruction data: the opener's Account and the number", async () => {
    const ana = Keypair.generate().publicKey;
    const open = openMatchIx(payer.publicKey, ana, key(), { n: 7n });
    const seeds = await holdSeeds([open], async () => null);
    expect(seeds).toEqual({ [matchPda(accountPda(ana), 7n).toBase58()]: { kind: "match", account: accountPda(ana).toBase58(), n: "7" } });
  });

  it("reads the seed of a joined Match from the Match itself", async () => {
    const ana = Keypair.generate().publicKey;
    const opener = accountPda(key());
    const join = joinMatchIx(payer.publicKey, ana, key(), { opener, n: 3n });
    const match = matchPda(opener, 3n).toBase58();
    const seed: HoldSeed = { kind: "match", account: opener.toBase58(), n: "3" };
    expect(await holdSeeds([join], async (m) => (m === match ? seed : null))).toEqual({ [match]: seed });
    expect(await holdSeeds([join], async () => null)).toEqual({});
  });
});

describe("the account slots and argument offsets a seed is read from", () => {
  const ix = (name: string) => (coreIdl.instructions as { name: string; accounts: { name: string }[]; args: { name: string; type: unknown }[] }[]).find((i) => i.name === name)!;
  it("match the deployed IDL", () => {
    expect(ix("open_match").accounts[9].name).toBe("match_state");
    expect(ix("open_match").accounts[7].name).toBe("player_account");
    expect(ix("open_match").args.map((a) => a.name)).toEqual(["game", "entry", "n", "private", "asset", "opponent"]);
    expect(ix("join_match").accounts.map((a) => a.name)).toContain("match_state");
  });
});

describe("the persistent store (migration 0019)", () => {
  let db: PGlite;
  let sql: ReturnType<typeof completionStore>;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec("create role anon; create role authenticated; create role service_role;");
    for (const f of ["0011_sponsor", "0017_sponsor_completion", "0019_sponsor_closure_seeds", "0038_sponsor_closure_page"]) await db.exec(readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), "utf8"));
    sql = completionStore(async (fn, args) => {
      const values = Object.values(args);
      return (await db.query<{ value: unknown }>(`select ${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) as value`, values)).rows[0].value;
    });
  });
  afterAll(async () => { await db?.close(); });

  it("keeps a seed with each reservation it acquires, pages them in key order, and releases by generation", async () => {
    const ana = Keypair.generate().publicKey;
    const [a, b] = [matchPda(accountPda(ana), 0n), matchPda(accountPda(ana), 1n)];
    for (const [address, n] of [[a, "0"], [b, "1"]] as const) {
      const ix = openMatchIx(payer.publicKey, ana, key(), { n: BigInt(n) });
      expect(await sql.prepareCompletion(completionInput(txOf(ix), completionEffects([ix]), 300_000n, { [address.toBase58()]: { kind: "match", account: accountPda(ana).toBase58(), n } }))).toBe(true);
    }
    const [first] = await sql.closurePage(null, 1);
    const [second] = await sql.closurePage(first.key, 1);
    expect(first.key < second.key).toBe(true);
    expect(await sql.closurePage(second.key, 1)).toEqual([]);
    expect(first.seed.kind).toBe("match");
    expect(first.seed.account).toBe(accountPda(ana).toBase58());
    expect(await sql.releaseClosed({ key: first.key, generation: "00000000-0000-4000-8000-000000000000" })).toBe(false);
    expect(await sql.releaseClosed({ key: first.key, generation: first.generation })).toBe(true);
    expect(await sql.releaseClosed({ key: first.key, generation: first.generation })).toBe(false);
    const left = await db.query<{ key: string }>("select key from sponsor_hold where key in ($1,$2)", [a.toBase58(), b.toBase58()]);
    expect(left.rows.map((r) => r.key)).toEqual([second.key]);
  });

  it("pages are for the server role only", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      await expect(db.query("select public.sponsor_closure_page(null, 1)")).rejects.toThrow();
      await db.exec("reset role");
    }
  });

  it("never offers a hold made without a seed, and refuses a half seed", async () => {
    await db.query("insert into sponsor_hold(key,lamports) values ('legacy',300000)");
    expect((await sql.closurePage(null, 50)).map((r) => r.key)).not.toContain("legacy");
    expect(await sql.releaseClosed({ key: "legacy", generation: (await db.query<{ generation: string }>("select generation from sponsor_hold where key='legacy'")).rows[0].generation })).toBe(false);
    await expect(db.query("insert into sponsor_hold(key,lamports,seed_kind) values ('half',1,'match')")).rejects.toThrow();
  });
});
