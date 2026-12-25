import { describe, expect, it } from "vitest";
import { recordIncluding } from "../friends/record";
import type { HistoryRow } from "./history";
import { finishedRows } from "./my-history";

const row = (id: string, at: number): HistoryRow => ({ id, game: "holdem", entry: 5, role: "player", result: "lost", delta: -5, backing: null, scores: null, opp: null, at, asset: null });

describe("my finished Matches", () => {
  it("keeps Matches whose accounts are closed, adds the newest live ones once, newest first", () => {
    expect(finishedRows([row("a", 1), row("b", 2)], [row("b", 2), row("c", 3)])!.map((r) => r.id)).toEqual(["c", "b", "a"]);
  });

  it("a record counts a Match whose account closed: 1–1, not 1–0", () => {
    const lost = { ...row("6", 6), opp: "B" };
    expect(recordIncluding(finishedRows([lost], [])!, "B", { id: "7", result: "won" })).toMatchObject({ won: 1, lost: 1 });
  });

  it("waits for both reads, and stands on the live list when there is no history", () => {
    expect(finishedRows(undefined, [])).toBeNull();
    expect(finishedRows([], null)).toBeNull();
    expect(finishedRows(null, [row("c", 3)])!.map((r) => r.id)).toEqual(["c"]);
  });
});
