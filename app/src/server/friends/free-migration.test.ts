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

const invite = (sql: PGlite, id: string, opener: string, guest: string, created: number) =>
  sql.query<{ s: string }>("select public.free_burst_invite($1, $2, $3, $4, '7', 10) as s", [id, opener, guest, created]).then((r) => r.rows[0].s);
const save = (sql: PGlite, id: string, version: number, accepted: number, starts = [0, 0]) =>
  sql
    .query<{ ok: boolean }>("select public.free_burst_save($1, $2, $3, $4, false, '[[],[]]'::jsonb) as ok", [id, version, accepted, JSON.stringify(starts)])
    .then((r) => r.rows[0].ok);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("free_burst migration", () => {
  it("opens a Free Challenge only between Friends, once per id, at most 10 a day per opener", async () => {
    const sql = await db();
    expect(await invite(sql, id(1), "A", "C", 1)).toBe("not-friends");
    expect(await invite(sql, id(1), "A", "B", 1)).toBe("created");
    expect(await invite(sql, id(1), "A", "B", 2)).toBe("exists");
    for (let n = 2; n <= 10; n++) expect(await invite(sql, id(n), "A", "B", n)).toBe("created");
    expect(await invite(sql, id(11), "A", "B", 11)).toBe("too-many");
    expect(await invite(sql, id(11), "B", "A", 11)).toBe("created");
  });

  it("saves only over the version it read, and accepts only while the pair are still Friends", async () => {
    const sql = await db();
    await invite(sql, id(1), "A", "B", 1);
    await invite(sql, id(2), "A", "B", 1);
    expect(await save(sql, id(1), 1, 100)).toBe(true);
    expect(await save(sql, id(1), 1, 200)).toBe(false);
    expect((await sql.query("select version, accepted, starts from public.free_burst where id = $1", [id(1)])).rows).toEqual([{ version: 1, accepted: 100, starts: [0, 0] }]);
    await sql.exec("delete from public.friendships");
    expect(await save(sql, id(2), 1, 100)).toBe(false);
    expect(await save(sql, id(1), 2, 100, [0, 5_000])).toBe(true);
    expect((await sql.query("select starts from public.free_burst where id = $1", [id(1)])).rows).toEqual([{ starts: [0, 5_000] }]);
  });

  it("stores no entry, amount or Match key, and is closed to the browser roles", async () => {
    const sql = await db();
    const columns = await sql.query<{ column_name: string }>("select column_name from information_schema.columns where table_name = 'free_burst' order by ordinal_position");
    expect(columns.rows.map((c) => c.column_name)).toEqual(["id", "opener", "guest", "created", "version", "seed", "accepted", "starts", "cancelled", "logs"]);
    const grants = await sql.query("select grantee from information_schema.role_table_grants where table_name = 'free_burst' and grantee in ('anon', 'authenticated')");
    expect(grants.rows).toEqual([]);
  });
});
