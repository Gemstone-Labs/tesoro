import assert from "node:assert/strict";
import { describe, it } from "node:test";
import anchor, { type Idl } from "@coral-xyz/anchor";

const { BN, BorshCoder } = anchor;
import { PublicKey } from "@solana/web3.js";
import coreIdl from "../../app/src/lib/chain/idl/tesoro_core.json" with { type: "json" };
import railcarIdl from "../../app/src/lib/chain/idl/railcar.json" with { type: "json" };
import type { RawTx } from "../../app/src/server/history/webhook.ts";
import { CORE_EVENT_AUTHORITY, RAILCAR_EVENT_AUTHORITY, railcarHistoryPass, type RideChain } from "./railcar-history.ts";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<any>;
type Sql = { query: (q: string, params?: unknown[]) => Promise<{ rows: any[] }> };
/** The app's throwaway Postgres with the history migrations through 0030. Loaded by a computed path, as history.test.ts does. */
const testDb = async (): Promise<{ rpc: Rpc; sql: Sql }> => {
  const path = "../../app/src/server/history/test-db.ts";
  return (await import(path)).testDb();
};

const CORE = coreIdl.address;
const RAILCAR = railcarIdl.address;
const TAG = Buffer.from("e445a52e51cb9a1d", "hex");
const coders = new Map<string, InstanceType<typeof BorshCoder>>([
  [CORE, new BorshCoder(coreIdl as Idl)],
  [RAILCAR, new BorshCoder(railcarIdl as Idl)],
]);
const idls = new Map<string, Idl>([
  [CORE, coreIdl as Idl],
  [RAILCAR, railcarIdl as Idl],
]);
const key = (seed: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? seed : (seed * 13 + i) % 251)));
const [ANA, BEN, CY, DEE, EVE] = [11, 12, 13, 14, 15].map(key);
const OPENER = ANA;
const T0 = 1_762_000_000;

const wire = (v: unknown): unknown => (typeof v === "bigint" ? new BN(v.toString()) : Array.isArray(v) ? v.map(wire) : v && typeof v === "object" && !(v instanceof PublicKey) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, wire(x)])) : v);
/** A transaction whose inner instructions are the event CPIs `program` emitted for `events`. */
function txOf(program: string, authority: string, events: [string, Record<string, unknown>][], slot: number, signature: string): RawTx {
  const accountKeys = [key(1).toBase58(), authority, program];
  const instructions = events.map(([name, body]) => {
    const disc = Buffer.from((idls.get(program) as any).events.find((e: any) => e.name === name).discriminator);
    const data = Buffer.concat([TAG, disc, coders.get(program)!.types.encode(name, wire(body))]);
    return { programIdIndex: 2, accounts: [1], data: anchor.utils.bytes.bs58.encode(data) };
  });
  return { slot, blockTime: T0 + slot, meta: { err: null, innerInstructions: [{ index: 0, instructions }] }, transaction: { signatures: [signature], message: { accountKeys } } };
}

const draw = Array.from({ length: 32 }, (_, k) => (7 + k * 7) % 256);
const riders = [ANA, BEN, CY, DEE, EVE];
const matchOf = (n: number) => key(100 + n);
const reveal = (n: number, slot: number) =>
  txOf(
    RAILCAR,
    RAILCAR_EVENT_AUTHORITY,
    [
      [
        "RideRevealed",
        {
          opener: OPENER,
          n: BigInt(n),
          car_no: BigInt(n),
          tesoro_match: matchOf(n),
          outcome: 1,
          reason: 1,
          draw,
          brakes: [],
          seats: riders.map((who, i) => ({ seat: i, order: [1, 3, 2, 4, 0][i], jump_ms: [8_000, 28_000, 27_000, 29_000, 0][i], player: who })),
          rules: 2,
        },
      ],
    ],
    slot,
    `reveal-${n}`,
  );
const settle = (n: number, slot: number) =>
  txOf(
    CORE,
    CORE_EVENT_AUTHORITY,
    [
      [
        "ManySeatSettled",
        {
          car: matchOf(n),
          opener: OPENER,
          n: BigInt(n),
          game: new PublicKey(RAILCAR),
          entry: 1_000_000n,
          aboard: 5,
          kind: 7,
          tournament: 3n,
          places: [
            { seat: 3, player: DEE, txp: 151n },
            { seat: 1, player: BEN, txp: 62n },
            { seat: 2, player: CY, txp: 37n },
          ],
          ts: BigInt(T0 + slot),
        },
      ],
    ],
    slot,
    `settle-${n}`,
  );

const ALL = [reveal(1, 10), settle(1, 11), reveal(2, 20), settle(2, 21)];

function chainOf(txs: RawTx[]): RideChain & { fetched: string[] } {
  const bySig = new Map(txs.map((t) => [t.transaction.signatures[0], t]));
  const fetched: string[] = [];
  const listed = (isReveal: boolean, sinceTs: number) => txs.filter((t) => (t.blockTime ?? 0) >= sinceTs && t.transaction.signatures[0].startsWith("reveal") === isReveal).map((t) => t.transaction.signatures[0]);
  return {
    fetched,
    signatures: async (address, sinceTs) => (address === CORE_EVENT_AUTHORITY ? listed(false, sinceTs) : address === RAILCAR_EVENT_AUTHORITY ? listed(true, sinceTs) : []),
    transaction: async (signature) => (fetched.push(signature), bySig.get(signature) ?? null),
  };
}

const rowsOf = async (sql: Sql, n: number) =>
  Object.fromEntries((await sql.query("select account, delta, result from public.match_parties where opener = $1 and n = $2 and role = 'player'", [OPENER.toBase58(), n])).rows.map((r) => [r.account, [Number(r.delta), r.result]]));
const snapshot = async (sql: Sql) => ({
  history: (await sql.query("select * from public.match_history order by opener, n")).rows,
  parties: (await sql.query("select opener, n, account, role, side, result, delta from public.match_parties order by opener, n, side, account, role")).rows,
  events: (await sql.query("select event_id from public.match_events order by event_id")).rows.map((r) => r.event_id),
});

const EXPECTED = { [ANA.toBase58()]: [-1, "lost"], [BEN.toBase58()]: [-1, "won"], [CY.toBase58()]: [-1, "won"], [DEE.toBase58()]: [-1, "won"], [EVE.toBase58()]: [-1, "lost"] };

describe("the Railcar history sidecar", () => {
  it("writes each ride's rows from its reveal and its settle: the entry burned for everyone, a win for the three places", async () => {
    const { rpc, sql } = await testDb();
    const r = await railcarHistoryPass({ chain: chainOf(ALL), rpc, sinceTs: 0, dryRun: false });
    assert.deepEqual(await rowsOf(sql, 1), EXPECTED);
    assert.deepEqual(await rowsOf(sql, 2), EXPECTED);
    assert.deepEqual(r.matches.sort(), [`${OPENER.toBase58()}-1`, `${OPENER.toBase58()}-2`]);
    assert.ok(r.added > 0);
    assert.deepEqual(r.failed, []);
  });

  it("the TXP the places earned are on the stored places", async () => {
    const { rpc, sql } = await testDb();
    await railcarHistoryPass({ chain: chainOf(ALL), rpc, sinceTs: 0, dryRun: false });
    const [row] = (await sql.query("select places from public.match_history where n = 1")).rows;
    assert.deepEqual(row.places.map((p: any) => [p.place, p.txp]), [[1, 151], [2, 62], [3, 37]]);
  });

  it("changes nothing when it runs again, even with a fresh process", async () => {
    const { rpc, sql } = await testDb();
    await railcarHistoryPass({ chain: chainOf(ALL), rpc, sinceTs: 0, dryRun: false });
    const once = await snapshot(sql);
    const again = await railcarHistoryPass({ chain: chainOf(ALL), rpc, sinceTs: 0, dryRun: false });
    assert.equal(again.added, 0);
    assert.deepEqual(await snapshot(sql), once);
  });

  it("does not fetch again what this process already handled", async () => {
    const { rpc } = await testDb();
    const seen = new Set<string>();
    await railcarHistoryPass({ chain: chainOf(ALL), rpc, sinceTs: 0, dryRun: false, seen });
    const chain = chainOf(ALL);
    const r = await railcarHistoryPass({ chain, rpc, sinceTs: 0, dryRun: false, seen });
    assert.deepEqual(chain.fetched, []);
    assert.equal(r.scanned, 0);
  });

  it("never writes a head-to-head Match or webhook_tx", async () => {
    const { rpc, sql } = await testDb();
    const h2h = txOf(CORE, CORE_EVENT_AUTHORITY, [], 30, "h2h-9");
    await railcarHistoryPass({ chain: chainOf([...ALL, h2h]), rpc, sinceTs: 0, dryRun: false });
    assert.deepEqual((await sql.query("select signature from public.webhook_tx")).rows, []);
    assert.deepEqual((await sql.query("select n from public.match_history where n = 9")).rows, []);
  });

  it("only reports what it would write on a dry run", async () => {
    const { sql } = await testDb();
    const lines: string[] = [];
    const r = await railcarHistoryPass({ chain: chainOf(ALL), rpc: null, sinceTs: 0, dryRun: true, log: (l) => lines.push(l) });
    assert.deepEqual(r.matches.sort(), [`${OPENER.toBase58()}-1`, `${OPENER.toBase58()}-2`]);
    assert.equal(r.added, 0);
    assert.equal((await sql.query("select count(*)::int as c from public.match_events")).rows[0].c, 0);
    assert.ok(lines.some((l) => l.startsWith(`would ingest ${OPENER.toBase58()}-1 ride from reveal-1`)), lines.join("\n"));
  });

  it("reads only the window it is given", async () => {
    const { rpc } = await testDb();
    const r = await railcarHistoryPass({ chain: chainOf(ALL), rpc, sinceTs: T0 + 20, dryRun: false });
    assert.deepEqual(r.matches.sort(), [`${OPENER.toBase58()}-2`]);
  });
});
