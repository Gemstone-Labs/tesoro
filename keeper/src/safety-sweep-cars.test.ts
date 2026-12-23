import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { RAILCAR_PROGRAM_ID } from "../../app/src/games/railcar/chain.ts";
import { CORE_ID, matchPda } from "../../app/src/lib/chain/core/pdas.ts";
import { BOARDING_MARGIN_SECS, carFieldAt, carLen, seatPagePda } from "../../app/src/lib/chain/many-seat.ts";
import { Budget, type Ctx } from "./act.ts";
import { discriminatorOf } from "./lists.ts";
import { loadIdl } from "./runtime.ts";
import { realSweepDeps } from "./safety-sweep-chain.ts";
import { memorySweepStore, safetySweep } from "./safety-sweep.ts";

/**
 * The sweep's production adapters (`realSweepDeps`, the keeper's Railcar half and the app's finisher) against a base layer
 * served over JSON-RPC on localhost, with a rollup that cannot be reached. The server holds accounts as bytes and applies
 * what core would to a car when one of its refund or close instructions arrives; nothing else of core is modelled.
 */

const T0 = 1_800_000_000;
const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
const coreIxs = (loadIdl("tesoro_core").instructions as { name: string; discriminator: number[]; accounts: { name: string }[] }[]).map((i) => ({ ...i, disc: Buffer.from(i.discriminator) }));
const STAGE = { boarding: 0, departed: 1, refunding: 2, closed: 3 } as const;
const PAGE_LEN = 8 + 72 + 80 * 10;

interface Acc {
  data: Buffer;
  owner: PublicKey;
}

function carBytes(n: bigint, o: { stage: keyof typeof STAGE; deadlineAbs: number; departedAt?: number; refundAfter?: number; pages: number; owed?: number }): Buffer {
  const d = Buffer.alloc(carLen());
  discriminatorOf("ManySeatMatch").copy(d);
  key(3).toBuffer().copy(d, carFieldAt("opener"));
  d.writeBigUInt64LE(n, carFieldAt("n"));
  RAILCAR_PROGRAM_ID.toBuffer().copy(d, carFieldAt("game"));
  d.writeBigUInt64LE(50n, carFieldAt("deploy_slot"));
  d.writeBigInt64LE(BigInt(T0 - 90_000), carFieldAt("opened_at"));
  d.writeBigInt64LE(BigInt(o.deadlineAbs), carFieldAt("deadline_abs"));
  d.writeBigInt64LE(BigInt(o.departedAt ?? 0), carFieldAt("departed_at"));
  d.writeBigInt64LE(BigInt(o.refundAfter ?? 0), carFieldAt("refund_after"));
  d[carFieldAt("min_seats")] = 3;
  d[carFieldAt("max_seats")] = 100;
  d[carFieldAt("seated")] = o.pages * 2;
  d[carFieldAt("pages")] = o.pages;
  d[carFieldAt("stage")] = STAGE[o.stage];
  d[carFieldAt("owed")] = o.owed ?? 0;
  return d;
}

/** A seat page with two seated Players. */
function pageBytes(car: PublicKey, index: number): Buffer {
  const d = Buffer.alloc(PAGE_LEN);
  car.toBuffer().copy(d, 8);
  key(40).toBuffer().copy(d, 40);
  d[8 + 65] = index;
  for (const slot of [0, 1]) {
    const at = 8 + 72 + slot * 80;
    d[at] = 1;
    key(100 + index * 10 + slot).toBuffer().copy(d, at + 16);
    key(150 + index * 10 + slot).toBuffer().copy(d, at + 48);
  }
  return d;
}

/** The base layer: accounts by address, every transaction's instruction names, and core's effect on a car. */
function chain() {
  const accounts = new Map<string, Acc>();
  const sent: string[][] = [];
  const methods: string[] = [];
  const view = (a: Acc | undefined, cfg?: { dataSlice?: { offset: number; length: number } }) => {
    if (!a) return null;
    const data = cfg?.dataSlice ? a.data.subarray(cfg.dataSlice.offset, cfg.dataSlice.offset + cfg.dataSlice.length) : a.data;
    return { data: [data.toString("base64"), "base64"], executable: false, lamports: 1_000_000, owner: a.owner.toBase58(), rentEpoch: 0, space: a.data.length };
  };
  const carOf = (k: PublicKey) => accounts.get(k.toBase58())!.data;
  const apply = (name: string, keys: Record<string, PublicKey>, data: Buffer) => {
    if (name === "refund_many_seat_match") {
      const car = carOf(keys.match_state);
      car[carFieldAt("stage")] = STAGE.refunding;
      car[carFieldAt("owed")] = car[carFieldAt("pages")];
    } else if (name === "refund_many_seat_page") {
      const car = carOf(keys.match_state);
      const page = accounts.get(keys.seat_page.toBase58())!.data;
      assert.equal(data[8], page[8 + 65], "the page the instruction names");
      for (let slot = 0; slot < 10; slot++) if (page[8 + 72 + slot * 80] === 1) page[8 + 72 + slot * 80] = 2;
      if (--car[carFieldAt("owed")] === 0) car[carFieldAt("stage")] = STAGE.closed;
    } else if (name === "close_seat_page") accounts.delete(keys.seat_page.toBase58());
    else if (name === "close_many_seat_match") accounts.delete(keys.match_state.toBase58());
    else assert.fail(`the sweep sent ${name}`);
  };
  const slot = 1000;
  const context = { slot };
  const handle = (method: string, params: any[]): unknown => {
    methods.push(method);
    switch (method) {
      case "getAccountInfo":
        return { context, value: view(accounts.get(params[0]), params[1]) };
      case "getMultipleAccounts":
        return { context, value: (params[0] as string[]).map((k) => view(accounts.get(k), params[1])) };
      case "getProgramAccounts": {
        const filters = (params[1]?.filters ?? []) as { memcmp?: { offset: number; bytes: string } }[];
        return [...accounts].flatMap(([pubkey, a]) => {
          if (a.owner.toBase58() !== params[0]) return [];
          const hit = filters.every((f) => !f.memcmp || a.data.subarray(f.memcmp.offset).subarray(0, anchor.utils.bytes.bs58.decode(f.memcmp.bytes).length).equals(anchor.utils.bytes.bs58.decode(f.memcmp.bytes)));
          return hit ? [{ pubkey, account: view(a, params[1]) }] : [];
        });
      }
      case "getLatestBlockhash":
        return { context, value: { blockhash: key(9).toBase58(), lastValidBlockHeight: 2000 } };
      case "getBalance":
        return { context, value: 5_000_000_000 };
      case "getBlockHeight":
        return 1500;
      case "getSignatureStatuses":
        return { context, value: (params[0] as string[]).map(() => ({ slot, confirmations: 1, err: null, confirmationStatus: "confirmed" })) };
      case "sendTransaction": {
        const tx = VersionedTransaction.deserialize(Buffer.from(params[0], "base64"));
        const all = tx.message.staticAccountKeys;
        const names: string[] = [];
        for (const ix of tx.message.compiledInstructions) {
          if (!all[ix.programIdIndex].equals(CORE_ID)) continue;
          const data = Buffer.from(ix.data);
          const def = coreIxs.find((i) => i.disc.equals(data.subarray(0, 8)));
          assert.ok(def, "a core instruction the IDL names");
          names.push(def.name);
          apply(def.name, Object.fromEntries(def.accounts.map((a, i) => [a.name, all[ix.accountKeyIndexes[i]]])), data);
        }
        sent.push(names);
        return anchor.utils.bytes.bs58.encode(tx.signatures[0]);
      }
      default:
        throw new Error(`the fake base layer has no ${method}`);
    }
  };
  return { accounts, sent, methods, handle };
}

describe("the safety sweep on its production adapters: a car's refund with the rollup unreachable", () => {
  let server: Server;
  let url = "";
  let base = chain();
  let rollupAsked = 0;

  before(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const answer = (r: { id: unknown; method: string; params: unknown[] }) => {
          try {
            return { jsonrpc: "2.0", id: r.id, result: base.handle(r.method, r.params ?? []) };
          } catch (e) {
            return { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: String((e as Error).message) } };
          }
        };
        const parsed = JSON.parse(body);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(Array.isArray(parsed) ? parsed.map(answer) : answer(parsed)));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => void server.close());

  /** The keeper's context on that base layer; every way to the rollup fails. */
  const ctxOf = (now: number): Ctx => {
    base = chain();
    rollupAsked = 0;
    const down = async () => {
      rollupAsked++;
      throw new Error("rollup unreachable");
    };
    return {
      settings: { gpaRpc: url, dryRun: false },
      conn: new Connection(url, "confirmed"),
      payer: Keypair.generate(),
      budget: new Budget(1_000_000_000),
      now,
      burst: { teeConnection: down },
      hsigner: {},
    } as unknown as Ctx;
  };
  const put = (k: PublicKey, data: Buffer) => base.accounts.set(k.toBase58(), { data, owner: CORE_ID });
  const sweep = (ctx: Ctx) => safetySweep(realSweepDeps(ctx, {}), memorySweepStore(), { now: ctx.now });
  const refundThenClose = [["refund_many_seat_match"], ["refund_many_seat_page"], ["refund_many_seat_page"], ["close_seat_page", "close_seat_page", "close_many_seat_match"]];

  it("a Departed car at its refund time is refunded, its seats paid back and its accounts closed, on the build it opened under", async () => {
    const ctx = ctxOf(T0);
    const car = matchPda(key(3), 1n);
    put(car, carBytes(1n, { stage: "departed", deadlineAbs: T0 + 3600, departedAt: T0 - 86_400, refundAfter: T0, pages: 2 }));
    for (const p of [0, 1]) put(seatPagePda(car, p), pageBytes(car, p));
    await sweep(ctx);
    assert.deepEqual(base.sent, refundThenClose);
    assert.equal(base.accounts.size, 0);
    assert.ok(rollupAsked > 0, "the Tables' clean-up asked for the rollup, failed, and held nothing back");
  });

  it("a Boarding car whose boarding ended is refunded the same way", async () => {
    const ctx = ctxOf(T0);
    const car = matchPda(key(3), 2n);
    put(car, carBytes(2n, { stage: "boarding", deadlineAbs: T0 + BOARDING_MARGIN_SECS, pages: 2 }));
    for (const p of [0, 1]) put(seatPagePda(car, p), pageBytes(car, p));
    await sweep(ctx);
    assert.deepEqual(base.sent, refundThenClose);
  });

  it("a car core is already refunding has its remaining seats paid back and is closed", async () => {
    const ctx = ctxOf(T0);
    const car = matchPda(key(3), 3n);
    put(car, carBytes(3n, { stage: "refunding", deadlineAbs: T0 + 3600, departedAt: T0 - 86_400, refundAfter: T0 - 900, pages: 2, owed: 2 }));
    for (const p of [0, 1]) put(seatPagePda(car, p), pageBytes(car, p));
    // the sweep leaves a car it first meets to its Players' pages for the grace: it has known this one that long
    const store = memorySweepStore({ seen: { [car.toBase58()]: { since: T0 - 3600 } } });
    await safetySweep(realSweepDeps(ctx, {}), store, { now: T0 });
    assert.deepEqual(base.sent, refundThenClose.slice(1));
    assert.equal(base.accounts.size, 0);
  });

  it("a car one second before its refund time is not refunded", async () => {
    const ctx = ctxOf(T0 - 1);
    const car = matchPda(key(3), 4n);
    put(car, carBytes(4n, { stage: "departed", deadlineAbs: T0 + 3600, departedAt: T0 - 86_400, refundAfter: T0, pages: 1 }));
    put(seatPagePda(car, 0), pageBytes(car, 0));
    await sweep(ctx);
    assert.deepEqual(base.sent, []);
  });
});
