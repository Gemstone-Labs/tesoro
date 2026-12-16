import { describe, expect, it } from "vitest";
import { match } from "./fixture";
import type { HistoryRow } from "./history";
import { backingLine, gemasRecord, playedRows, playedRowsFromHistory, playerSummary, runningTotal, signed } from "./player-account";
import type { ChainMatch } from "./read";

// $5 public Matches unless a size is given: a public Match burns both entries (the winner earns TXP); a private one moves the
// loser's entry to the winner.
const win = (mins: number, entry = 5) => match("block-puzzle", entry, true, mins, [120, 80]);
const loss = (mins: number, entry = 5) => match("block-puzzle", entry, false, mins, [120, 80]);
const privateWin = (mins: number, entry = 10): ChainMatch => ({ ...win(mins, entry), challenge: true });
const draw = (mins: number): ChainMatch => {
  const m = win(mins);
  return { ...m, status: "refunded", session: { ...m.session!, result: "draw" } };
};
const refund = (mins: number): ChainMatch => ({ ...win(mins), status: "refunded", session: null });
/** Settled on tesoro_core, but its Session did not decode: there is no result to show. */
const unread = (mins: number): ChainMatch => ({ ...win(mins), session: null });

describe("playedRows", () => {
  it("has no Backer result on a Match", () => {
    const [own] = playedRows([win(5)]);
    expect(own).toMatchObject({ result: "won", delta: -5, txp: 500, backerDelta: null });
    expect(backingLine(own)).toBeNull();
  });

  it("leaves out unfinished Matches and unreadable ones", () => {
    const active: ChainMatch = { ...win(6), status: "active" };
    expect(playedRows([active, unread(7)])).toEqual([]);
  });
});

describe("playerSummary", () => {
  it("counts only Matches with a winner, and says how many it left out", () => {
    const s = playerSummary([win(1), win(2), loss(3), draw(4), refund(5), unread(6)]);
    expect(s.record).toEqual({ matches: 3, wins: 2 });
    expect(s.undecided).toBe(2);
    expect(s.notRead).toBe(1);
  });

  it("adds up the Gemas each Match moved: both entries burned in a public Match, the loser's entry won in a private one", () => {
    const s = playerSummary([win(1), privateWin(2), loss(3)]);
    expect(s).toMatchObject({ won: 10, lost: 10, net: 0 });
    expect(s.backings.matches).toBe(0);
  });

  it("splits the record by game and keeps the best Block Burst score", () => {
    const holdem = (won: boolean, mins: number) => match("holdem", 5, won, mins, [0, 0]);
    const s = playerSummary([win(1), loss(2), match("block-puzzle", 10, true, 3, [171, 55]), holdem(true, 4), draw(5)]);
    expect(s.byGame).toEqual([
      { game: "block-puzzle", matches: 3, wins: 2 },
      { game: "holdem", matches: 1, wins: 1 },
    ]);
    // The Player's own score: 120 in the two wins, 80 in the loss, 171 in the best run.
    expect(s.bestScore).toBe(171);
    expect(Math.round((s.latest! - s.first!) / 60_000)).toBe(4);
  });

  it("is all zeros for an Account that has not played", () => {
    const s = playerSummary([]);
    expect(s).toMatchObject({ record: { matches: 0, wins: 0 }, undecided: 0, notRead: 0, net: 0, byGame: [], bestScore: null, first: null, latest: null });
    expect(s.backings.matches).toBe(0);
  });
});

describe("runningTotal", () => {
  it("adds up in the order the Matches were opened, skipping draws and refunds", () => {
    // Opened 40, 30, 20 and 10 minutes ago: a public loss, a draw, a public win, a private $10 win.
    const series = runningTotal(playedRows([privateWin(10), win(20), draw(30), loss(40)]));
    expect(series.map((p) => p.total)).toEqual([-5, -10, 0]);
    expect(series.map((p) => p.row.result)).toEqual(["lost", "won", "won"]);
  });
});

describe("gemasRecord", () => {
  const duelWin = (mins: number) => match("trading-duel", 5, true, mins, [0, 0]);
  const rows = playedRows([privateWin(10), duelWin(20), loss(40), draw(50)]);

  it("adds up every game with the summary's figures", () => {
    const r = gemasRecord(rows, null);
    expect(r).toMatchObject({ won: 10, lost: 10, net: 0, wins: 2, losses: 1 });
    expect(r.series.map((p) => p.total)).toEqual([-5, -10, 0]);
    expect(r.net).toBe(playerSummary([privateWin(10), duelWin(20), loss(40), draw(50)]).net);
    expect(r.games).toEqual(["block-puzzle", "trading-duel"]);
  });

  it("restarts the running total from 0 for one game and keeps every game as a choice", () => {
    const r = gemasRecord(rows, "block-puzzle");
    expect(r.series.map((p) => p.total)).toEqual([-5, 5]);
    expect(r).toMatchObject({ won: 10, lost: 5, net: 5, wins: 1, losses: 1 });
    expect(r.games).toEqual(["block-puzzle", "trading-duel"]);
  });

  it("is empty for a game with only draws and refunds, or none played", () => {
    expect(gemasRecord(playedRows([draw(5)]), null)).toMatchObject({ series: [], net: 0, wins: 0, losses: 0, games: [] });
    expect(gemasRecord(rows, "holdem")).toMatchObject({ series: [], won: 0, lost: 0, net: 0 });
  });
});


describe("signed", () => {
  it("writes the sign in the text", () => {
    expect([signed(540), signed(-1000), signed(0)]).toEqual(["+540", "−1,000", "0"]);
  });
});

describe("Trading Duel in a Player's record", () => {
  const duelWin = (mins: number) => match("trading-duel", 5, true, mins, [0, 0]);
  const duelLoss = (mins: number) => match("trading-duel", 5, false, mins, [0, 0]);
  const duelDraw = (mins: number): ChainMatch => ({ ...duelWin(mins), status: "refunded", winner: null });

  it("counts wins and losses per game and leaves a draw (a refunded Match) undecided", () => {
    const s = playerSummary([duelWin(30), duelLoss(20), duelWin(10), duelDraw(5), win(40)]);
    expect(s.record).toEqual({ matches: 4, wins: 3 });
    expect(s.undecided).toBe(1);
    expect(s.byGame).toEqual([
      { game: "block-puzzle", matches: 1, wins: 1 },
      { game: "trading-duel", matches: 3, wins: 2 },
    ]);
    // Four decided public $5 Matches each burn the entry, won or lost; the draw moves nothing.
    expect(s.net).toBe(-20);
  });

  it("orders Trading Duel rows by their opening time", () => {
    const rows = playedRows([duelWin(30), { ...duelLoss(10), asset: 1 }]);
    expect(rows[0].at).toBeGreaterThan(rows[1].at);
    expect(rows.map((r) => r.asset)).toEqual([1, 0]);
  });
});

describe("playedRowsFromHistory", () => {
  const row = (o: Partial<HistoryRow>): HistoryRow => ({ id: "o-1", game: "railcar", entry: 1, role: "player", result: "refunded", delta: 0, backing: null, scores: null, opp: null, at: 1, asset: null, ride: { seated: 5, kind: "refund" }, ...o });
  it("leaves out a car refunded before its ride was revealed: whoever paid may have backed it, not ridden", () => {
    expect(playedRowsFromHistory([row({ id: "o-1" }), row({ id: "o-2", role: "funder" }), row({ id: "o-3", role: "backer" })]).map((r) => r.id)).toEqual(["o-1"]);
  });
});
