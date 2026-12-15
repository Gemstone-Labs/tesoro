import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const MIGRATION = new URL("../../../supabase/migrations/0033_quick_play_settings.sql", import.meta.url);

describe("quick_play_settings migration", () => {
  it("keeps one row per Account, replaced on save, and refuses a setting with no Game", async () => {
    const sql = new PGlite();
    await sql.exec("create role anon; create role authenticated;");
    await sql.exec(readFileSync(MIGRATION, "utf8"));
    const upsert = "insert into public.quick_play_settings (account, games, entry) values ($1, $2, $3) on conflict (account) do update set games = excluded.games, entry = excluded.entry";
    await sql.query(upsert, ["A", ["holdem", "vanguard"], 1]);
    await sql.query(upsert, ["A", ["block-puzzle"], 5]);
    expect((await sql.query("select account, games, entry from public.quick_play_settings")).rows).toEqual([{ account: "A", games: ["block-puzzle"], entry: 5 }]);
    await expect(sql.query(upsert, ["B", [], 1])).rejects.toThrow();
  });
});
