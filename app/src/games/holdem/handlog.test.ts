import { describe, expect, it } from "vitest";
import { NO_CARD, NO_WINNER, PHASE } from "./chain";
import { EMPTY_LOG, rowText, stepHandLog, type HandLog, type TableRead } from "./handlog";

// Board: As Kd 7h 2c 9s (cardName order: rank + 13 * suit, suits c d h s).
const BOARD = [12 + 39, 11 + 13, 5 + 26, 0, 7 + 39];
const NO_BOARD = [NO_CARD, NO_CARD, NO_CARD, NO_CARD, NO_CARD];
const noLast: TableRead["lastHand"] = { handNo: 0, result: NO_WINNER, pot: 0n, showdown: false, shown: [[NO_CARD, NO_CARD], [NO_CARD, NO_CARD]], board: NO_BOARD };

/** Hand 1, seat 0 is the dealer (small blind 10, big blind 20), 1,500 Chips each. */
const read = (over: Partial<TableRead>): TableRead => {
  const bets = over.bets ?? [10n, 20n];
  const stacks = over.stacks ?? [1500n - bets[0], 1500n - bets[1]];
  return { handNo: 1, phase: PHASE.preflop, dealer: 0, smallBlind: 10n, bigBlind: 20n, toAct: 0, board: NO_BOARD, lastHand: noLast, pot: bets[0] + bets[1], revealOwed: false, ...over, bets, stacks };
};
/** The next hand has begun after hand 1 ended this way. */
const ended = (lastHand: Partial<TableRead["lastHand"]>): TableRead =>
  read({ handNo: 2, phase: PHASE.shuffle, dealer: 1, bets: [20n, 10n], stacks: [1000n, 1000n], lastHand: { ...noLast, handNo: 1, board: BOARD, ...lastHand } });

const run = (reads: TableRead[], from: HandLog = EMPTY_LOG) => reads.reduce((log, t) => stepHandLog(log, t, 0), from);
const WHO = { you: "You", opponent: "Opponent", board: "Board", both: "Both" };
const view = (log: HandLog) => log.streets.map((s) => [s.name, ...s.rows.map((r) => `${WHO[r.who]}: ${rowText(r)}`)]);

describe("hand log inference", () => {
  it("keeps the Flop and Turn of an all-in runout and logs the call that started it", () => {
    const log = run([
      read({}),
      read({ bets: [1500n, 20n], stacks: [0n, 1480n], toAct: 1 }),
      ended({ result: 1, pot: 3000n, showdown: true }),
    ]);
    expect(view(log)).toEqual([
      ["Pre-flop", "You: Small blind 10", "Opponent: Big blind 20", "You: Raise to 1,500 · all-in", "Opponent: Call 1,480 · all-in"],
      ["Flop", "Board: As Kd 7h"],
      ["Turn", "Board: 2c"],
      ["River", "Board: 9s", "Both: Showdown"],
    ]);
    expect(log.done).toBe(true);
    expect(log.end).toMatchObject({ handNo: 1, result: 1, pot: 3000n, showdown: true });
  });

  it("logs the closing call on the River before the showdown", () => {
    const river = (over: Partial<TableRead>) => read({ phase: PHASE.river, board: BOARD, pot: 400n, bets: [0n, 0n], stacks: [1300n, 1300n], toAct: 1, ...over });
    const start: HandLog = { hand: 1, done: false, streets: [{ name: "River", rows: [{ who: "board", act: "board", cards: [BOARD[4]] }] }], end: null, past: [], prev: river({}) };
    const log = run([river({ bets: [0n, 200n], stacks: [1300n, 1100n], pot: 600n, toAct: 0 }), ended({ result: 0, pot: 800n, showdown: true })], start);
    expect(view(log)).toEqual([["River", "Board: 9s", "Opponent: Bet 200", "You: Call 200", "Both: Showdown"]]);
  });

  it("logs a River checked through", () => {
    const river = read({ phase: PHASE.river, board: BOARD, pot: 400n, bets: [0n, 0n], stacks: [1300n, 1300n], toAct: 1 });
    const start: HandLog = { hand: 1, done: false, streets: [{ name: "River", rows: [] }], end: null, past: [], prev: river };
    expect(view(run([ended({ result: 1, pot: 400n, showdown: true })], start))).toEqual([["River", "Opponent: Check", "You: Check", "Both: Showdown"]]);
  });

  it("adds a street the reads skipped instead of dropping it", () => {
    const flop = read({ phase: PHASE.flop, board: [...BOARD.slice(0, 3), NO_CARD, NO_CARD], pot: 40n, bets: [0n, 0n], stacks: [1480n, 1480n], toAct: 1 });
    const river = read({ phase: PHASE.river, board: BOARD, pot: 40n, bets: [0n, 0n], stacks: [1480n, 1480n], toAct: 1 });
    const start: HandLog = { hand: 1, done: false, streets: [{ name: "Flop", rows: [{ who: "board", act: "board", cards: BOARD.slice(0, 3) }] }], end: null, past: [], prev: flop };
    expect(view(run([river], start))).toEqual([
      ["Flop", "Board: As Kd 7h", "Opponent: Check", "You: Check"],
      ["Turn", "Board: 2c"],
      ["River", "Board: 9s"],
    ]);
  });

  it("logs the big blind's check after a small blind call that closed the street", () => {
    const flop = read({ phase: PHASE.flop, board: [...BOARD.slice(0, 3), NO_CARD, NO_CARD], pot: 40n, bets: [0n, 0n], stacks: [1480n, 1480n], toAct: 1 });
    expect(view(run([read({}), flop]))).toEqual([
      ["Pre-flop", "You: Small blind 10", "Opponent: Big blind 20", "You: Call 10", "Opponent: Check"],
      ["Flop", "Board: As Kd 7h"],
    ]);
  });

  it("logs a bet and a raise seen in one read in order", () => {
    const flop = read({ phase: PHASE.flop, board: [...BOARD.slice(0, 3), NO_CARD, NO_CARD], pot: 40n, bets: [0n, 0n], stacks: [1480n, 1480n], toAct: 1 });
    const start: HandLog = { hand: 1, done: false, streets: [{ name: "Flop", rows: [] }], end: null, past: [], prev: flop };
    const log = run([read({ phase: PHASE.flop, board: flop.board, pot: 640n, bets: [400n, 200n], stacks: [1080n, 1280n], toAct: 1 })], start);
    expect(view(log)).toEqual([["Flop", "Opponent: Bet 200", "You: Raise to 400"]]);
  });

  it("changes nothing when the same read comes twice", () => {
    const reads = [read({}), read({ bets: [60n, 20n], toAct: 1 })];
    const once = run(reads);
    expect(view(run([reads[1]], once))).toEqual(view(once));
  });

  it("logs a fold", () => {
    expect(view(run([read({}), ended({ result: 1, pot: 30n })]))).toEqual([["Pre-flop", "You: Small blind 10", "Opponent: Big blind 20", "You: Fold"]]);
  });

  it("keeps a finished hand, with how it ended, once the next hand begins", () => {
    const next = read({ handNo: 2, dealer: 1, bets: [20n, 10n], lastHand: { ...noLast, handNo: 1, result: 1, pot: 30n, board: NO_BOARD } });
    const log = run([read({}), next]);
    expect(log.hand).toBe(2);
    expect(log.past).toHaveLength(1);
    expect(log.past[0]).toMatchObject({ hand: 1, end: { result: 1, pot: 30n } });
    expect(log.past[0].streets[0].rows.map(rowText)).toEqual(["Small blind 10", "Big blind 20", "Fold"]);
  });

  it("keeps the last 10 finished hands, newest first", () => {
    const reads = Array.from({ length: 13 }, (_, i) => read({ handNo: i + 1, dealer: i % 2, lastHand: i === 0 ? noLast : { ...noLast, handNo: i, result: 0, pot: 30n } }));
    const log = run(reads);
    expect(log.hand).toBe(13);
    expect(log.past.map((h) => h.hand)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  });
});

describe("hand log, a street that closes before its cards are shown", () => {
  const FLOP = [...BOARD.slice(0, 3), NO_CARD, NO_CARD];
  /** The same hand read with and without the read taken while the reveal was owed: the log must not depend on it. */
  const both = (before: TableRead[], closed: TableRead, after: TableRead[], from: HandLog = EMPTY_LOG) => {
    const seen = run([...before, closed, ...after], from);
    const missed = run([...before, ...after], from);
    expect(view(seen)).toEqual(view(missed));
    expect([seen.done, seen.end, seen.hand]).toEqual([missed.done, missed.end, missed.hand]);
    return view(seen);
  };

  it("a big blind's check closing pre-flop", () => {
    const limped = read({ bets: [20n, 20n], toAct: 1 });
    const flop = read({ phase: PHASE.flop, board: FLOP, pot: 40n, bets: [0n, 0n], stacks: [1480n, 1480n], toAct: 1 });
    expect(both([read({}), limped], { ...limped, revealOwed: true }, [flop])).toEqual([
      ["Pre-flop", "You: Small blind 10", "Opponent: Big blind 20", "You: Call 10", "Opponent: Check"],
      ["Flop", "Board: As Kd 7h"],
    ]);
  });

  it("a limp and the check behind it, both between two reads", () => {
    const flop = read({ phase: PHASE.flop, board: FLOP, pot: 40n, bets: [0n, 0n], stacks: [1480n, 1480n], toAct: 1 });
    expect(both([read({})], read({ bets: [20n, 20n], toAct: 1, revealOwed: true }), [flop])).toEqual([
      ["Pre-flop", "You: Small blind 10", "Opponent: Big blind 20", "You: Call 10", "Opponent: Check"],
      ["Flop", "Board: As Kd 7h"],
    ]);
  });

  it("a street checked through, the first check seen and then the closing one", () => {
    const flop = (over: Partial<TableRead>) => read({ phase: PHASE.flop, board: FLOP, pot: 40n, bets: [0n, 0n], stacks: [1480n, 1480n], toAct: 1, ...over });
    const start: HandLog = { hand: 1, done: false, streets: [{ name: "Flop", rows: [{ who: "board", act: "board", cards: BOARD.slice(0, 3) }] }], end: null, past: [], prev: flop({}) };
    const turn = read({ phase: PHASE.turn, board: [...BOARD.slice(0, 4), NO_CARD], pot: 40n, bets: [0n, 0n], stacks: [1480n, 1480n], toAct: 1 });
    expect(both([flop({ toAct: 0 })], flop({ toAct: 0, revealOwed: true }), [turn], start)).toEqual([
      ["Flop", "Board: As Kd 7h", "Opponent: Check", "You: Check"],
      ["Turn", "Board: 2c"],
    ]);
    // and with both checks between two reads
    expect(both([], flop({ toAct: 0, revealOwed: true }), [turn], start)).toEqual([
      ["Flop", "Board: As Kd 7h", "Opponent: Check", "You: Check"],
      ["Turn", "Board: 2c"],
    ]);
  });

  it("a River call, then the showdown its reveal brings", () => {
    const river = (over: Partial<TableRead>) => read({ phase: PHASE.river, board: BOARD, pot: 400n, bets: [0n, 0n], stacks: [1300n, 1300n], toAct: 1, ...over });
    const start: HandLog = { hand: 1, done: false, streets: [{ name: "River", rows: [{ who: "board", act: "board", cards: [BOARD[4]] }] }], end: null, past: [], prev: river({}) };
    const bet = river({ bets: [0n, 200n], stacks: [1300n, 1100n], pot: 600n, toAct: 0 });
    const called = river({ bets: [200n, 200n], stacks: [1100n, 1100n], pot: 800n, toAct: 0, revealOwed: true });
    expect(both([bet], called, [ended({ result: 0, pot: 800n, showdown: true })], start)).toEqual([["River", "Board: 9s", "Opponent: Bet 200", "You: Call 200", "Both: Showdown"]]);
  });

  it("an all-in called for less: no card and no showdown until the reveal", () => {
    const shove = read({ bets: [1500n, 20n], stacks: [0n, 480n], toAct: 1 });
    const called = read({ bets: [1500n, 500n], stacks: [0n, 0n], pot: 2000n, toAct: 1, revealOwed: true });
    const closedOnly = view(run([read({}), shove, called]));
    expect(closedOnly).toEqual([["Pre-flop", "You: Small blind 10", "Opponent: Big blind 20", "You: Raise to 1,500 · all-in", "Opponent: Call 480 · all-in"]]);
    expect(both([read({}), shove], called, [ended({ result: 1, pot: 1000n, showdown: true })])).toEqual([
      ...closedOnly,
      ["Flop", "Board: As Kd 7h"],
      ["Turn", "Board: 2c"],
      ["River", "Board: 9s", "Both: Showdown"],
    ]);
  });

  it("blinds that put a stack all-in: the deal closes the street and the reveal shows the hand down", () => {
    const shuffle = read({ phase: PHASE.shuffle, bets: [10n, 5n], stacks: [1490n, 0n] });
    const dealt = read({ bets: [10n, 5n], stacks: [1490n, 0n], revealOwed: true });
    expect(both([shuffle], dealt, [ended({ result: 0, pot: 10n, showdown: true })])).toEqual([
      ["Pre-flop", "You: Small blind 10", "Opponent: Big blind 5 · all-in"],
      ["Flop", "Board: As Kd 7h"],
      ["Turn", "Board: 2c"],
      ["River", "Board: 9s", "Both: Showdown"],
    ]);
  });

  it("a raise and its call from unequal bets: the same log whichever reads were taken", () => {
    // Blinds 10/20: You face 10. You raise to 200 and the opponent calls 180.
    const raised = read({ bets: [200n, 20n], toAct: 1 });
    const closed = read({ bets: [200n, 200n], toAct: 1, revealOwed: true });
    const flop = read({ phase: PHASE.flop, board: [...BOARD.slice(0, 3), NO_CARD, NO_CARD], pot: 400n, bets: [0n, 0n], stacks: [1300n, 1300n], toAct: 1 });
    const told = [
      ["Pre-flop", "You: Small blind 10", "Opponent: Big blind 20", "You: Raise to 200", "Opponent: Call 180"],
      ["Flop", "Board: As Kd 7h"],
    ];
    expect(view(run([read({}), raised, closed, flop]))).toEqual(told);
    expect(view(run([read({}), closed, flop]))).toEqual(told);
    expect(view(run([read({}), raised, flop]))).toEqual(told);
    // straight to the flop: not "Call 10" and a check
    expect(view(run([read({}), flop]))).toEqual(told);
  });

  it("a limp and a check between two reads stays a call and a check", () => {
    const flop = read({ phase: PHASE.flop, board: [...BOARD.slice(0, 3), NO_CARD, NO_CARD], pot: 40n, bets: [0n, 0n], stacks: [1480n, 1480n], toAct: 1 });
    expect(view(run([read({}), flop]))[0]).toEqual(["Pre-flop", "You: Small blind 10", "Opponent: Big blind 20", "You: Call 10", "Opponent: Check"]);
  });

  it("logs the blind a short stack actually posted", () => {
    // The opponent has 5 Chips and the big blind is 20: 5 go in, all-in.
    const shuffle = read({ phase: PHASE.shuffle, bets: [10n, 5n], stacks: [1490n, 0n] });
    const dealt = read({ bets: [10n, 5n], stacks: [1490n, 0n], revealOwed: true });
    expect(view(run([shuffle, dealt]))).toEqual([["Pre-flop", "You: Small blind 10", "Opponent: Big blind 5 · all-in"]]);
    // a short small blind
    const sb = read({ bets: [4n, 20n], stacks: [0n, 1480n], revealOwed: true });
    expect(view(run([read({ phase: PHASE.shuffle, bets: [4n, 20n], stacks: [0n, 1480n] }), sb]))).toEqual([["Pre-flop", "You: Small blind 4 · all-in", "Opponent: Big blind 20"]]);
  });

  it("changes nothing when the closed read comes twice", () => {
    const limped = read({ bets: [20n, 20n], toAct: 1 });
    const once = run([read({}), limped, { ...limped, revealOwed: true }]);
    expect(view(run([{ ...limped, revealOwed: true }], once))).toEqual(view(once));
  });
});
