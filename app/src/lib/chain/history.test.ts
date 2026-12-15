import { describe, expect, it } from "vitest";
import { match } from "./fixture";
import { PLAYED, accountHistory, amountText, backingText, historyPage, historyRow, resultFilter, resultParam, toggleResult } from "./history";

describe("historyRow (paid entry)", () => {
  it("a public loss costs the entry", () => {
    const r = historyRow(match("block-puzzle", 5, false, 5, [120, 80]))!;
    expect(r).toMatchObject({ result: "lost", delta: -5, txp: 0 });
    expect(amountText(r)).toBe("−5 Gemas");
    expect(backingText(r)).toBeNull();
  });

  it("a public win burns the entry too and shows the TXP it earned", () => {
    const r = historyRow(match("block-puzzle", 5, true, 5, [120, 80]))!;
    expect(r).toMatchObject({ result: "won", delta: -5, txp: 500 });
    expect(amountText(r)).toBe("+500 TXP");
  });

  it("a private win takes the opponent's entry, and no TXP", () => {
    const r = historyRow({ ...match("block-puzzle", 10, true, 5, [120, 80]), challenge: true })!;
    expect(r).toMatchObject({ result: "won", delta: 10, txp: 0 });
    expect(amountText(r)).toBe("+10 Gemas");
  });

  it("orients scores to this side and skips unfinished Matches", () => {
    const m = match("block-puzzle", 5, false, 5, [120, 80]);
    expect(historyRow({ ...m, seat: 1 })?.scores).toEqual([120, 80]);
    expect(historyRow({ ...m, status: "active" })).toBeNull();
  });

  it("draws and refunds move nothing", () => {
    const m = match("block-puzzle", 5, true, 5, [90, 90]);
    const draw = historyRow({ ...m, status: "refunded", session: { ...m.session!, result: "draw" } })!;
    expect(draw).toMatchObject({ result: "draw", delta: 0 });
    const refund = historyRow({ ...m, status: "refunded", session: null })!;
    expect(amountText(refund)).toBe("Entry refunded");
  });
});

describe("accountHistory and paging", () => {
  it("merges played and funded Matches, newest first, across both games", () => {
    const rows = accountHistory([match("holdem", 500, true, 30, [0, 0]), match("block-puzzle", 1000, true, 2, [9, 1])]);
    expect(rows.map((r) => r.game)).toEqual(["block-puzzle", "holdem"]);
  });

  it("pages 10 at a time and clamps the page", () => {
    const rows = Array.from({ length: 45 }, (_, i) => i);
    expect(historyPage(rows, 1)).toMatchObject({ page: 1, pages: 5 });
    expect(historyPage(rows, 5).rows).toEqual([40, 41, 42, 43, 44]);
    expect(historyPage(rows, 9).page).toBe(5);
    expect(historyPage(rows, Number.NaN).page).toBe(1);
    expect(historyPage([], 1)).toEqual({ rows: [], page: 1, pages: 1 });
  });
});

describe("Trading Duel history", () => {
  it("reads the asset and the opening time: a Match played on ETH before SOL only still shows as ETH", () => {
    const m = { ...match("trading-duel", 500, true, 7, [0, 0]), asset: 1 };
    const r = historyRow(m)!;
    expect(r).toMatchObject({ game: "trading-duel", result: "won", asset: 1 });
    expect(Math.abs(Date.now() - r.at - 7 * 60_000)).toBeLessThan(5_000);
  });

  it("the game filter accepts Trading Duel", async () => {
    const { gameFilter } = await import("../../components/match/MatchHistory");
    expect(gameFilter("trading-duel")).toBe("trading-duel");
    expect(gameFilter("nonsense")).toBeNull();
  });

});

describe("Match history result filter", () => {
  it("hides refunded Matches unless the ?result= value asks for them", () => {
    expect(resultFilter(null)).toEqual(["won", "lost", "draw", "no-show"]);
    expect(resultFilter("refunded,won")).toEqual(["won", "refunded"]);
    expect(resultFilter("none")).toEqual([]);
    expect(resultFilter("nonsense")).toEqual(PLAYED);
  });

  it("writes the default as no ?result= value and keeps a stable order", () => {
    expect(resultParam(["draw", "won", "lost", "no-show"])).toBeNull();
    expect(resultParam(["refunded", "won", "lost", "draw", "no-show"])).toBe("won,lost,draw,no-show,refunded");
    expect(resultParam([])).toBe("none");
    expect(resultFilter(resultParam(["lost"]))).toEqual(["lost"]);
  });

  it("toggles one result in or out", () => {
    expect(toggleResult(PLAYED, "refunded")).toEqual(["won", "lost", "draw", "no-show", "refunded"]);
    expect(toggleResult(PLAYED, "won")).toEqual(["lost", "draw", "no-show"]);
  });
});
