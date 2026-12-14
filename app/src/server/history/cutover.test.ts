import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

const db = new PGlite();
const dir = new URL("../../../supabase/migrations/", import.meta.url);
async function migrate(...versions: number[]) {
  for (const file of readdirSync(dir).sort()) {
    if (versions.includes(Number(file.slice(0, 4)))) await db.exec("begin;\n" + readFileSync(new URL(file, dir), "utf8") + "\ncommit;");
  }
}
const ingest = (n: number, type: string, data: object) =>
  db.query("select ingest_match_event($1::jsonb)", [JSON.stringify({ opener: "Ana", n, type, event_id: `Ana-${n}:${type}`, ...data })]);
const parties = async (n: number) => (await db.query("select xmin::text, * from match_parties where n=$1 order by role", [n])).rows;
const start = { game: "railcar", many_seat: true, kind: 0, entry: 100, places: [{ place: 1, seat: 0, player: "Ana", won: 80 }] };
const ride = { ride: { seats: [{ seat: 0, player: "Ana", funder: "Ben", shareBps: 2500, order: 1, jumpMs: 1200 }] } };
const settled = { kind: 0, chunks: 1, ts: 2 };
const chunk = { chunk_no: 1, seat_lines: [{ seat: 0, recipient: "Ben", purpose: 3 }] };
const refundStart = { ...start, kind: 4, places: [] };
const refundSettled = { ...settled, kind: 4 };
const revealedRefund = [
  { role: "backer", account: "Ben", backing_other: "Ana", share_bps: 2500, result: "refunded", delta: 0 },
  { role: "player", account: "Ana", backing_other: "Ben", share_bps: 2500, result: "refunded", delta: 0 },
];
async function unrevealedRefund(n: number) {
  await ingest(n, "start", refundStart);
  await ingest(n, "chunk", chunk);
  await ingest(n, "settled", refundSettled);
}
async function legacyWin(n: number) {
  await ingest(n, "start", { game: "holdem", kind: 0, entry: 100, fees: [4, 6, 2], parties: [{ account: "Ana", side: 0, role: "player", result: "won", delta: 88 }] });
  await ingest(n, "won", { winner: "Ana", points: 1, season: 1 });
  await ingest(n, "settled", settled);
}
const wins = async (n: number) => (await db.query(`select win_card('Ana',$1) as card, mh_row(m,p) as row,
  (select w from jsonb_array_elements(recent_wins(null,null,20)) w where w->>'id'=m.match_key) as ticker
  from match_history m join match_parties p using(opener,n) where n=$1 and p.role='player'`, [n])).rows[0];

let before: Awaited<ReturnType<typeof parties>>;
let intermediate: Awaited<ReturnType<typeof wins>>;
beforeAll(async () => {
  await db.exec("create role anon; create role authenticated; create role service_role bypassrls;");
  await migrate(10, 11, 13, 15, 17, 19, 27, 28);
  await ingest(1, "start", start);
  await ingest(1, "ride", ride);
  await ingest(1, "won", { winner: "Ana", points: 1 });
  await ingest(1, "settled", settled);
  before = await parties(1);
  await legacyWin(2);
  await unrevealedRefund(7);
  await migrate(29);
  intermediate = await wins(2);
  await legacyWin(3);
  await migrate(30, 31, 32);
}, 60000);
afterAll(async () => { await db.close(); });

it("keeps backed parties untouched on a late chunk alongside a paid ride", async () => {
  expect(before).toMatchObject([{ role: "backer", delta: 60 }, { role: "player", delta: 20 }]);
  await ingest(4, "ride", { ride: { seats: [{ seat: 0, player: "Ana", order: 1 }] } });
  await ingest(4, "start", { ...start, car: "paid", entry: 1, places: [{ seat: 0, player: "Ana", place: 1, txp: 50 }] });
  await ingest(4, "settled", settled);
  expect(await parties(4)).toMatchObject([{ delta: -1, ride: { txp: 50 } }]);
  await ingest(1, "chunk", chunk);
  expect(await parties(1)).toEqual(before);
  expect(await wins(1)).toMatchObject({ card: { gemas: 20, txp: 0 }, ticker: { payout: 180, txp: 0 } });
});

it.each([
  { n: 5, timing: "after cutover" },
  { n: 7, timing: "across 0030" },
])("completes a legacy refund on a delayed reveal $timing", async ({ n, timing }) => {
  if (timing === "after cutover") await unrevealedRefund(n);
  expect(await parties(n)).toMatchObject([{ role: "funder", account: "Ben", delta: 0 }]);
  await ingest(n, "ride", ride);
  expect(await parties(n)).toMatchObject(revealedRefund);
});

it("keeps revealed legacy refund parties untouched when the chunk arrives last", async () => {
  await ingest(8, "start", refundStart);
  await ingest(8, "ride", ride);
  const complete = await parties(8);
  expect(complete).toMatchObject(revealedRefund);
  await ingest(8, "settled", refundSettled);
  await ingest(8, "chunk", chunk);
  expect(await parties(8)).toEqual(complete);
});

it("keeps legacy payouts and Season Points distinct from TXP across 0029 and 0030", async () => {
  await legacyWin(6);
  for (const win of [intermediate, await wins(2), await wins(3), await wins(6)]) {
    expect(win).toMatchObject({ card: { gemas: 88, txp: 0 }, row: { txp: 0 }, ticker: { payout: 188, txp: 0 } });
  }
});
