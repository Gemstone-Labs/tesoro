import { describe, expect, it } from "vitest";
import { NO_CARD, PHASE, call, check, fold, raise, type Action, type Table } from "./chain";
import { diffTable, type TableEvent } from "./events";
import { act, deal, newPractice, type Practice } from "./practice/engine";

const card = (s: string) => "cdhs".indexOf(s[1]) * 13 + "23456789TJQKA".indexOf(s[0]);
const hand = (s: string) => s.split(" ").map(card);
const NOW = 1_800_000_000;

/** Puts chosen cards on top of the deck: seat 0 gets s0, seat 1 gets s1, then the board. */
function rig(p: Practice, s0: string, s1: string, board: string): Practice {
  const top = [...hand(s0), ...hand(s1), ...hand(board)];
  const ordered = [top[0], top[2], top[1], top[3], ...top.slice(4)];
  return { ...p, deck: [...ordered, ...p.deck.filter((c) => !ordered.includes(c))] };
}

const start = (s0 = "As Kd", s1 = "2c 7h", board = "9s 8d 3h Jc 4s") => rig(newPractice(NOW), s0, s1, board);
const step = (p: Practice, seat: number, a: Action) => act(p, seat, a, NOW);
/** Short, readable form of the events a Player would see. */
const view = (events: TableEvent[]) =>
  events.map((e) => {
    switch (e.type) {
      case "action":
        return `${e.seat}:${e.kind}${e.amount ? ` ${e.amount}` : ""}${e.allIn ? " all-in" : ""}`;
      case "street":
        return `${e.street} ${e.cards.length}`;
      case "sweep":
        return `sweep ${e.amount}`;
      case "result":
        return `result ${e.winner} ${e.how} ${e.pot}`;
      case "newHand":
        return `hand ${e.handNo}${e.blindsUp ? " blinds-up" : ""}`;
      default:
        return e.type;
    }
  });
const diff = (a: Practice, b: Practice) => view(diffTable(a.table, b.table));

describe("diffTable, read by read", () => {
  it("tells a whole hand: deal, calls, checks, streets, showdown", () => {
    const p0 = start();
    const p1 = deal(p0, NOW);
    expect(diff(p0, p1)).toEqual(["deal"]);
    const p2 = step(p1, 0, call());
    expect(diff(p1, p2)).toEqual(["0:call 50"]);
    const p3 = step(p2, 1, check());
    expect(diff(p2, p3)).toEqual(["1:check", "sweep 200", "flop 3"]);
    const p4 = step(p3, 1, check());
    expect(diff(p3, p4)).toEqual(["1:check"]);
    const p5 = step(p4, 0, check());
    expect(diff(p4, p5)).toEqual(["0:check", "turn 1"]);
    const p6 = step(p5, 1, raise(200));
    expect(diff(p5, p6)).toEqual(["1:bet 200"]);
    const p7 = step(p6, 0, raise(600));
    expect(diff(p6, p7)).toEqual(["0:raise 600"]);
    const p8 = step(p7, 1, call());
    expect(diff(p7, p8)).toEqual(["1:call 400", "sweep 1200", "river 1"]);
    const p9 = step(p8, 1, check());
    const p10 = step(p9, 0, check());
    // The practice engine starts the next hand at once, so the result and the new hand come in one read.
    expect(diff(p9, p10)).toEqual(["0:check", "result 0 showdown 1400", "hand 2 blinds-up"]);
  });

  it("describes the same hand from the other seat only by the seat index it reports", () => {
    const p1 = deal(start(), NOW);
    const p2 = step(p1, 0, raise(300));
    expect(view(diffTable(p1.table, p2.table))).toEqual(["0:raise 300"]);
  });

  it("reports the opponent folding to a raise as a bet, a fold and a result", () => {
    const p1 = deal(start(), NOW);
    const p2 = step(p1, 0, raise(300));
    const p3 = step(p2, 1, fold());
    expect(diff(p2, p3)).toEqual(["1:fold", "sweep 400", "result 0 fold 400", "hand 2 blinds-up"]);
  });
});

describe("diffTable, merged reads", () => {
  it("never invents a wrong action when a bet and its call come in one read", () => {
    const p2 = step(deal(start(), NOW), 0, call());
    const p3 = step(p2, 1, check());
    const p4 = step(p3, 1, raise(300));
    const p5 = step(p4, 0, call());
    expect(diff(p3, p5)).toEqual(["1:bet 300", "0:call 300", "sweep 600", "turn 1"]);
  });

  it("a raise and its call from unequal bets read the same on every polling schedule", () => {
    // Blinds 50/100: seat 0 faces 50. Between reads it raises to 400 and seat 1 calls.
    const p1 = deal(start(), NOW);
    expect([p1.table.bets, p1.table.toAct]).toEqual([[50n, 100n], 0]);
    const raised = step(p1, 0, raise(400));
    const closedRead: Table = { ...raised.table, bets: [400n, 400n], stacks: [raised.table.stacks[0], raised.table.stacks[1] - 300n], committed: [400n, 400n], pot: 800n, toAct: 1, revealOwed: true, closedSlot: 500 };
    const flop = step(raised, 1, call());
    expect(flop.table.phase).toBe(PHASE.flop);
    const told = ["0:raise 400", "1:call 300", "sweep 800", "flop 3"];
    // every read seen
    expect([...view(diffTable(p1.table, raised.table)), ...view(diffTable(raised.table, closedRead)), ...view(diffTable(closedRead, flop.table))]).toEqual(told);
    // the closed street seen, the raise not
    expect([...view(diffTable(p1.table, closedRead)), ...view(diffTable(closedRead, flop.table))]).toEqual(told);
    // straight to the flop: not a 50 limp and a check
    expect(diff(p1, flop)).toEqual(told);
  });

  it("a plain limp and check between two reads stays a call and a check", () => {
    const p1 = deal(start(), NOW);
    const flop = step(step(p1, 0, call()), 1, check());
    expect(diff(p1, flop)).toEqual(["0:call 50", "1:check", "sweep 200", "flop 3"]);
  });

  it("reads a raise and a fold between two reads as the raise then the fold", () => {
    const p1 = deal(start(), NOW);
    const p3 = step(step(p1, 0, raise(300)), 1, fold());
    expect(diff(p1, p3)).toEqual(["0:raise 300", "1:fold", "sweep 400", "result 0 fold 400", "hand 2 blinds-up"]);
  });

  it("deals the rest of the board when an all-in is called", () => {
    const p1 = deal(start(), NOW);
    const p2 = step(p1, 0, raise(1500));
    expect(diff(p1, p2)).toEqual(["0:raise 1500 all-in"]);
    const p3 = step(p2, 1, call());
    expect(diff(p2, p3)).toEqual(["1:call 1400 all-in", "sweep 3000", "flop 3", "turn 1", "river 1", "result 0 showdown 3000"]);
  });

  it("reports a split pot", () => {
    const p1 = deal(start("2c 3d", "2d 3c", "As Ks Qh Jd Th"), NOW);
    const p2 = step(p1, 0, raise(1500));
    const p3 = step(p2, 1, call());
    expect(diff(p2, p3).at(-2)).toBe("result split showdown 3000");
  });

  it("reports nothing for a repeated read and nothing on a first read", () => {
    const p1 = deal(start(), NOW);
    expect(diffTable(p1.table, p1.table)).toEqual([]);
    expect(diffTable(null, p1.table)).toEqual([]);
  });

  it("flags blinds going up only when the level changed", () => {
    const p1 = deal(start(), NOW);
    const p3 = step(step(p1, 0, raise(300)), 1, fold());
    const events = diffTable(p1.table, p3.table);
    const hand2 = events.find((e) => e.type === "newHand");
    expect(hand2).toMatchObject({ handNo: 2, blindsUp: true, smallBlind: 100n, bigBlind: 200n });
    expect(NO_CARD).toBe(255);
  });
});

describe("diffTable, a street that closes before its cards are shown", () => {
  /**
   * What the chain shows after the seat to act checks or calls and that closes the street: the chips of the call moved and a
   * reveal is owed. The turn, the phase and the board are as before; uncalled chips are still in front of the bettor.
   */
  function closed(p: Practice): Table {
    const t = p.table;
    const seat = t.toAct;
    const top = t.bets[0] > t.bets[1] ? t.bets[0] : t.bets[1];
    const owed = top - t.bets[seat];
    const put = owed < t.stacks[seat] ? owed : t.stacks[seat];
    const add = (pair: [bigint, bigint], n: bigint): [bigint, bigint] => (seat === 0 ? [pair[0] + n, pair[1]] : [pair[0], pair[1] + n]);
    return { ...t, bets: add(t.bets, put), stacks: add(t.stacks, -put), committed: add(t.committed, put), pot: t.pot + put, revealOwed: true, closedSlot: 500 };
  }
  /**
   * The events of the reads `from` → (closed) → `to`, where the seat to act in `last` closes the street: the same whether or
   * not a read caught the table while the reveal was owed. `from` is `last` or an earlier read of the same street.
   */
  function both(from: Practice, last: Practice, a: Action): string[] {
    const c = closed(last);
    const to = step(last, last.table.toAct, a);
    const seen = [...view(diffTable(from.table, c)), ...view(diffTable(c, to.table))];
    expect(seen).toEqual(diff(from, to));
    return seen;
  }

  it("shows the closing decision and no card while the reveal is owed", () => {
    const p2 = step(deal(start(), NOW), 0, call());
    const c = closed(p2);
    expect(view(diffTable(p2.table, c))).toEqual(["1:check"]);
    const p4 = step(step(p2, 1, check()), 1, raise(300));
    expect(view(diffTable(p4.table, closed(p4)))).toEqual(["0:call 300"]);
    // the same closed read again: nothing
    expect(diffTable(c, c)).toEqual([]);
  });

  it("a check that closes pre-flop, then the flop", () => {
    const p2 = step(deal(start(), NOW), 0, call());
    expect(both(p2, p2, check())).toEqual(["1:check", "sweep 200", "flop 3"]);
  });

  it("a limp and the check behind it, both between two reads", () => {
    const p1 = deal(start(), NOW);
    expect(both(p1, step(p1, 0, call()), check())).toEqual(["0:call 50", "1:check", "sweep 200", "flop 3"]);
  });

  it("a street checked through, one check or both between two reads", () => {
    const p3 = step(step(deal(start(), NOW), 0, call()), 1, check());
    const p4 = step(p3, 1, check());
    expect(both(p4, p4, check())).toEqual(["0:check", "turn 1"]);
    expect(both(p3, p4, check())).toEqual(["1:check", "0:check", "turn 1"]);
  });

  it("a call that closes a street, and a bet with its call between two reads", () => {
    const p3 = step(step(deal(start(), NOW), 0, call()), 1, check());
    const p4 = step(p3, 1, raise(300));
    expect(both(p4, p4, call())).toEqual(["0:call 300", "sweep 600", "turn 1"]);
    expect(both(p3, p4, call())).toEqual(["1:bet 300", "0:call 300", "sweep 600", "turn 1"]);
  });

  it("a River checked through, then the showdown", () => {
    let p = step(step(deal(start(), NOW), 0, call()), 1, check());
    for (let street = 0; street < 2; street++) p = step(step(p, 1, check()), 0, check());
    const p9 = step(p, 1, check());
    expect(p9.table.phase).toBe(PHASE.river);
    expect(both(p9, p9, check())).toEqual(["0:check", "result 0 showdown 200", "hand 2 blinds-up"]);
  });

  it("a called all-in: the run-out and the result come with the reveal, never with the call", () => {
    const p2 = step(deal(start(), NOW), 0, raise(1500));
    expect(view(diffTable(p2.table, closed(p2)))).toEqual(["1:call 1400 all-in"]);
    expect(both(p2, p2, call())).toEqual(["1:call 1400 all-in", "sweep 3000", "flop 3", "turn 1", "river 1", "result 0 showdown 3000"]);
  });

  it("an all-in called for less: the uncalled chips go back with the reveal", () => {
    const p1 = deal(start(), NOW);
    const short: Practice = { ...p1, table: { ...p1.table, stacks: [p1.table.stacks[0], 300n] } };
    const p2 = step(short, 0, raise(1500));
    const c = closed(p2);
    expect([c.bets, c.pot]).toEqual([[1500n, 400n], 1900n]);
    expect(both(p2, p2, call())).toEqual(["1:call 300 all-in", "sweep 800", "flop 3", "turn 1", "river 1", "result 0 showdown 800"]);
  });

  it("blinds that put a stack all-in: the deal closes the street, the reveal shows the hand down", () => {
    const p0 = start();
    const t0: Table = { ...p0.table, bets: [50n, 30n], committed: [50n, 30n], stacks: [1450n, 0n], pot: 80n };
    const short: Practice = { ...p0, table: t0 };
    const dealt: Table = { ...t0, phase: PHASE.preflop, revealOwed: true, closedSlot: 500 };
    const shown = deal(short, NOW);
    expect(view(diffTable(t0, dealt))).toEqual(["deal"]);
    const seen = [...view(diffTable(t0, dealt)), ...view(diffTable(dealt, shown.table))];
    expect(seen).toEqual(["deal", "sweep 60", "flop 3", "turn 1", "river 1", "result 0 showdown 60"]);
    expect(view(diffTable(t0, shown.table))).toEqual(seen);
  });
});
