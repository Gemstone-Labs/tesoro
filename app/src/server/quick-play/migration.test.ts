import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const MIGRATION = new URL("../../../supabase/migrations/0033_quick_play_settings.sql", import.meta.url);

describe("quick_play_settings migration", () => {
  it("keeps one row per Account, replaced on save, and refuses a setting with no Game; no entry is stored", async () => {
    const sql = new PGlite();
    await sql.exec("create role anon; create role authenticated;");
    await sql.exec(readFileSync(MIGRATION, "utf8"));
    const upsert = "insert into public.quick_play_settings (account, games) values ($1, $2) on conflict (account) do update set games = excluded.games";
    await sql.query(upsert, ["A", ["holdem", "vanguard"]]);
    await sql.query(upsert, ["A", ["block-puzzle"]]);
    expect((await sql.query("select account, games from public.quick_play_settings")).rows).toEqual([{ account: "A", games: ["block-puzzle"] }]);
    await expect(sql.query(upsert, ["B", []])).rejects.toThrow();
    const columns = await sql.query("select column_name from information_schema.columns where table_name = 'quick_play_settings' order by ordinal_position");
    expect(columns.rows).toEqual([{ column_name: "account" }, { column_name: "games" }, { column_name: "updated_at" }]);
  });
});
