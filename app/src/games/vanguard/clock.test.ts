import { describe, expect, it } from "vitest";
import { STATUS, type Battle } from "./decode";
import { PRACTICE_COUNTDOWN, START_COUNTDOWN, claimDue, getReadyLeft, madeAfter, missedLabel, ringLeft, ringStart, turnBegan, turnKey } from "./clock";
import { OPENING_GRACE_MS } from "./rules";

const T0 = 1_760_000_000_000;
const base = { status: 2, deadline: 0, startedAt: 1_760_000_000, startDeadline: 1_760_000_300, entropyDeadline: 0, turn: 0, turnNo: 3, moves: 3, stepsLeft: 1, twoStepActive: 0, eventSeq: 5, turnSecs: 10, graceSecs: 1, openingGraceSecs: 10 } as unknown as Battle;
/** A Match created before turns went to 10 seconds: it keeps the clock stored in its Battle. */
const fiveSecond = { ...base, turnSecs: 5 } as Battle;

describe("when a client may ask the program to pass a turn", () => {
  it("waits out the 10 second turn, the 1 second grace and a margin, counted from when the turn was first seen", () => {
    expect(claimDue(base, T0, T0 + 10_000)).toBe(false);
    expect(claimDue(base, T0, T0 + 11_000)).toBe(false);
    expect(claimDue(base, T0, T0 + 12_000)).toBe(true);
  });

  it("times a Match by the clock stored in its Battle, so one created with 5 second turns keeps them", () => {
    expect(claimDue(fiveSecond, T0, T0 + 6_000)).toBe(false);
    expect(claimDue(fiveSecond, T0, T0 + 7_000)).toBe(true);
  });

  it("claims the time cap once 15 minutes have passed since the start", () => {
    const startMs = base.startedAt * 1000;
    // the turn was only just seen, so only the cap can be due
    expect(claimDue(base, startMs + 900_000, startMs + 900_500)).toBe(false);
    expect(claimDue(base, startMs + 899_000, startMs + 902_500)).toBe(true);
  });

  it("claims a Match that never started once its start window has passed", () => {
    const setup = { ...base, status: 1 } as Battle;
    expect(claimDue(setup, T0, base.startDeadline * 1000 + 1_000)).toBe(false);
    expect(claimDue(setup, T0, base.startDeadline * 1000 + 3_000)).toBe(true);
  });

  it("claims a stalled entropy window", () => {
    const setup = { ...base, status: 1, entropyDeadline: base.startedAt + 100 } as Battle;
    expect(claimDue(setup, T0, setup.entropyDeadline * 1000 + 3_000)).toBe(true);
  });

  it("never claims on a Match that is over", () => {
    expect(claimDue({ ...base, status: 3 } as Battle, T0, T0 + 999_999_999)).toBe(false);
  });
});

describe("turnKey", () => {
  it("changes when a turn or a step begins and not when only the clock fields change", () => {
    expect(turnKey(base)).toBe(turnKey({ ...base, deadline: 99 } as Battle));
    expect(turnKey(base)).not.toBe(turnKey({ ...base, moves: 4 } as Battle));
    expect(turnKey(base)).not.toBe(turnKey({ ...base, stepsLeft: 2, twoStepActive: 1 } as Battle));
  });
});

describe("the opening turn", () => {
  const opening = { ...base, turnNo: 0, moves: 0 } as Battle;

  it("has the opening grace before its 10 seconds start, in the ring and in the claim", () => {
    expect(ringStart(base, T0)).toBe(T0);
    expect(ringStart(opening, T0)).toBe(T0 + 10_000);
    expect(claimDue(opening, T0, T0 + 12_000)).toBe(false);
    expect(claimDue(opening, T0, T0 + 21_000)).toBe(false);
    expect(claimDue(opening, T0, T0 + 22_000)).toBe(true);
  });
});

describe("the time a Battle proves", () => {
  it("is when its turn began at the earliest, the opening grace counted, or when the Match started", () => {
    const at = 1_900_000_000;
    const turn = { ...base, startedAt: at - 60, deadline: at + base.turnSecs + base.graceSecs } as Battle;
    expect(madeAfter(turn)).toBe(at);
    expect(madeAfter({ ...turn, turnNo: 0, moves: 0, startedAt: at, deadline: turn.deadline + base.openingGraceSecs } as Battle)).toBe(at);
    expect(madeAfter({ ...turn, status: STATUS.created, startedAt: 0 } as Battle)).toBe(0);
  });
});

describe("the turn ring", () => {
  it("is full when the turn is seen and empty after 10 seconds", () => {
    expect(ringLeft(base, T0, T0)).toBe(1);
    expect(ringLeft(base, T0, T0 + 5_000)).toBe(0.5);
    expect(ringLeft(base, T0, T0 + 10_000)).toBe(0);
    expect(ringLeft(base, T0, T0 + 14_000)).toBe(0);
  });

  it("runs 5 seconds on a Match created with 5 second turns", () => {
    expect(ringLeft(fiveSecond, T0, T0 + 2_500)).toBe(0.5);
    expect(ringLeft(fiveSecond, T0, T0 + 5_000)).toBe(0);
  });

  it("stays full through the opening grace, then runs the 10 seconds", () => {
    const opening = { ...base, turnNo: 0, moves: 0 } as Battle;
    expect(ringLeft(opening, T0, T0 + 9_000)).toBe(1);
    expect(ringLeft(opening, T0, T0 + 15_000)).toBe(0.5);
  });
});

describe("missed turns", () => {
  it("says nothing until a clock has run out, then counts to three", () => {
    expect([0, 1, 2].map(missedLabel)).toEqual([null, "Missed 1 of 3", "Missed 2 of 3"]);
    expect(missedLabel(3)).toBe("Missed 3 of 3");
  });
});

describe("the get-ready countdown before the first move", () => {
  it("counts 10 real seconds, ticking only on the last 3, as long as the chain's opening grace", () => {
    expect(START_COUNTDOWN).toEqual({ from: 10, stepMs: 1000, tickAt: 3 });
    expect(START_COUNTDOWN.from * START_COUNTDOWN.stepMs).toBe(OPENING_GRACE_MS);
  });

  it("is 6 seconds in Practice, where no chain is loading", () => {
    expect(PRACTICE_COUNTDOWN).toEqual({ from: 6, stepMs: 1000, tickAt: 3 });
  });

  it("shows on a real Match's opening turn with the seconds left, so a reload picks up where it was", () => {
    const opening = { ...base, turnNo: 0, moves: 0 } as Battle;
    expect(getReadyLeft(opening, T0, T0)).toBe(10);
    expect(getReadyLeft(opening, T0, T0 + 3_200)).toBe(7);
    expect(getReadyLeft(opening, T0, T0 + 9_999)).toBe(1);
  });

  it("is gone once the opening grace is over, on later turns, and before the Match is live", () => {
    const opening = { ...base, turnNo: 0, moves: 0 } as Battle;
    expect(getReadyLeft(opening, T0, T0 + 10_000)).toBeNull();
    expect(getReadyLeft(base, T0, T0)).toBeNull();
    expect(getReadyLeft({ ...opening, status: 1 } as Battle, T0, T0)).toBeNull();
  });
});

describe("when a turn began, on the rollup's clock (ticket 64)", () => {
  // A 10 s turn and 1 s of grace that end at T0 + 11 s.
  const b = { ...base, deadline: T0 / 1000 + 11 } as Battle;
  it("is the moment the page saw it, when it saw it begin", () => expect(turnBegan(b, T0 + 400)).toBe(T0 + 400));
  it("is no later than the deadline allows, for a page that saw it late", () => expect(turnBegan(b, T0 + 7_000)).toBe(T0 + 1_000));
  it("is no earlier than the turn, for a page whose clock was a minute slow until now", () => expect(turnBegan(b, T0 - 60_000)).toBe(T0));
  it("leaves room for the opening grace on the first turn", () => {
    const first = { ...b, turnNo: 0, moves: 0, deadline: T0 / 1000 + 21 } as Battle;
    expect(turnBegan(first, T0 + 15_000)).toBe(T0 + 1_000);
  });
  it("is what the page saw when the Battle names no deadline", () => expect(turnBegan(base, T0 + 7_000)).toBe(T0 + 7_000));
});
