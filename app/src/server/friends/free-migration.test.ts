import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const sqlOf = (name: string) => readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), "utf8");

async function db() {
  const sql = new PGlite();
  await sql.exec("create role anon; create role authenticated; create role service_role;");
  await sql.exec(sqlOf("0007_friends.sql"));
  await sql.exec(sqlOf("0034_free_burst.sql"));
  await sql.exec("insert into public.friendships (a, b, created_at) values ('A', 'B', now())");
  return sql;
}

const at = (ms: number | null) => (ms === null ? null : new Date(ms));
const open = (sql: PGlite, id: string, opener: string, guest: string, created: number) =>
  sql.query<{ s: string }>("select public.free_burst_open($1, $2, $3, $4, '7', 10) as s", [id, opener, guest, at(created)]).then((r) => r.rows[0].s);
const save = (sql: PGlite, id: string, version: number, accepted: number, guestStarted: number | null = null) =>
  sql
    .query<{ ok: boolean }>("select public.free_burst_save($1, $2, $3, null, $4, false, '[]'::jsonb, '[]'::jsonb) as ok", [id, version, at(accepted), at(guestStarted)])
    .then((r) => r.rows[0].ok);
const paid = (sql: PGlite, match: string, from: string, to: string, created: number) =>
  sql
    .query<{ s: string }>("select public.friends_challenge($1, $2, $3, to_timestamp($4 / 1000.0), 10) as s", [from, to, match, created])
    .then((r) => r.rows[0].s);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("free_burst migration", () => {
  it("opens a Free Challenge only between Friends, once per id, at most 10 a day per opener", async () => {
    const sql = await db();
    expect(await open(sql, id(1), "A", "C", 1)).toBe("not-friends");
    expect(await open(sql, id(1), "A", "B", 1)).toBe("created");
    expect(await open(sql, id(1), "A", "B", 2)).toBe("exists");
    for (let n = 2; n <= 10; n++) expect(await open(sql, id(n), "A", "B", n)).toBe("created");
    expect(await open(sql, id(11), "A", "B", 11)).toBe("too-many");
    expect(await open(sql, id(11), "B", "A", 11)).toBe("created");
  });

  it("counts paid and free Challenges together: 10 a day per opener, retries not counted", async () => {
    const day = 86_400_000;
    const start = 1_000 * day;
    const sql = await db();
    for (let n = 1; n <= 6; n++) expect(await paid(sql, `${n}`, "A", "B", start + n)).toMatch(/^recorded:/);
    for (let n = 1; n <= 4; n++) expect(await open(sql, id(n), "A", "B", start + 10 + n)).toBe("created");
    expect(await paid(sql, "6", "A", "B", start + 20)).toBe("duplicate");
    expect(await open(sql, id(4), "A", "B", start + 20)).toBe("exists");
    expect(await paid(sql, "11", "A", "B", start + 21)).toBe("challenge-cap");
    expect(await open(sql, id(11), "A", "B", start + 21)).toBe("too-many");
    expect(await paid(sql, "1", "A", "B", start + 22)).toBe("duplicate");
    expect(await paid(sql, "12", "B", "A", start + 21)).toMatch(/^recorded:/);
    expect(await paid(sql, "13", "A", "B", start + day + 1)).toMatch(/^recorded:/);
    expect(await open(sql, id(13), "A", "B", start + day + 2)).toBe("created");
  });

  it("saves only over the version it read, and accepts only while the pair are still Friends", async () => {
    const sql = await db();
    await open(sql, id(1), "A", "B", 1);
    await open(sql, id(2), "A", "B", 1);
    expect(await save(sql, id(1), 1, 100)).toBe(true);
    expect(await save(sql, id(1), 1, 200)).toBe(false);
    expect((await sql.query("select version, accepted_at, opener_started_at, guest_started_at from public.free_burst where id = $1", [id(1)])).rows).toEqual([
      { version: 1, accepted_at: at(100), opener_started_at: null, guest_started_at: null },
    ]);
    await sql.exec("delete from public.friendships");
    expect(await save(sql, id(2), 1, 100)).toBe(false);
    expect(await save(sql, id(1), 2, 100, 5_000)).toBe(true);
    expect((await sql.query("select guest_started_at from public.free_burst where id = $1", [id(1)])).rows).toEqual([{ guest_started_at: at(5_000) }]);
  });

  it("clears an opener's Free Challenges older than 7 days when they open another", async () => {
    const day = 86_400_000;
    const sql = await db();
    await open(sql, id(1), "A", "B", 1_000 * day);
    await open(sql, id(2), "B", "A", 1_000 * day);
    await open(sql, id(3), "A", "B", 1_007 * day + 1);
    expect((await sql.query("select id from public.free_burst order by id")).rows).toEqual([{ id: id(2) }, { id: id(3) }]);
  });

  it("stores no entry, amount or Match key, and is closed to the browser roles", async () => {
    const sql = await db();
    const columns = await sql.query<{ column_name: string }>("select column_name from information_schema.columns where table_name = 'free_burst' order by ordinal_position");
    expect(columns.rows.map((c) => c.column_name)).toEqual(["id", "opener", "guest", "created_at", "version", "seed", "accepted_at", "opener_started_at", "guest_started_at", "cancelled", "opener_moves", "guest_moves"]);
    const grants = await sql.query("select grantee from information_schema.role_table_grants where table_name = 'free_burst' and grantee in ('anon', 'authenticated')");
    expect(grants.rows).toEqual([]);
  });
});
