import { describe, expect, it } from "vitest";
import { PHASE, STATUS } from "./chain";
import { RAISE_BY, inPlay, legalMoves, raisePresets, turnOf } from "./rules";

const t = (bets: [bigint, bigint], stacks: [bigint, bigint], lastRaise = 100n) => ({ bets, stacks, lastRaise });

describe("legalMoves (mirrors engine.rs)", () => {
  it("preflop small blind faces the big blind: call 50, min raise to 200 at 50/100 blinds", () => {
    const l = legalMoves(t([50n, 100n], [1450n, 1400n]), 0);
    expect(l.toCall).toBe(50n);
    expect(l.canRaise).toBe(true);
    expect(l.minTo).toBe(200n);
    expect(l.maxTo).toBe(1500n);
    expect(l.isBet).toBe(false);
  });

  it("postflop with nothing bet is a bet, min one big blind", () => {
    const l = legalMoves(t([0n, 0n], [1000n, 1000n], 200n), 1);
    expect(l.toCall).toBe(0n);
    expect(l.isBet).toBe(true);
    expect(l.minTo).toBe(200n);
  });

  it("a short stack can only raise all-in, and a short call is all-in", () => {
    const l = legalMoves(t([0n, 400n], [150n, 500n], 400n), 0);
    expect(l.toCall).toBe(150n);
    expect(l.canRaise).toBe(false);
    expect(l.maxTo).toBe(150n);
    const r = legalMoves(t([0n, 100n], [300n, 500n], 100n), 0);
    expect(r.canRaise).toBe(true);
    expect(r.minTo).toBe(200n);
  });

  it("cannot raise against an all-in opponent", () => {
    const l = legalMoves(t([0n, 800n], [1000n, 0n], 800n), 0);
    expect(l.canRaise).toBe(false);
    expect(l.toCall).toBe(800n);
  });

  it("min raise is capped at the stack when a full raise does not fit", () => {
    const l = legalMoves(t([100n, 300n], [250n, 100n], 200n), 0);
    expect(l.minTo).toBe(350n);
    expect(l.maxTo).toBe(350n);
  });
});

describe("raisePresets (raise by 200 / 400 / 600 / 800)", () => {
  const tos = (p: ReturnType<typeof raisePresets>) => p.map((x) => (x.ok ? x.to : null));

  it("adds each amount on top of the current bet", () => {
    const p = raisePresets(t([50n, 100n], [1450n, 1400n]), 0);
    expect(p.map((x) => x.by)).toEqual(RAISE_BY);
    expect(tos(p)).toEqual([300n, 500n, 700n, 900n]);
  });

  it("is a plain bet of that size when nothing is bet yet", () => {
    expect(tos(raisePresets(t([0n, 0n], [1000n, 1000n], 200n), 1))).toEqual([200n, 400n, 600n, 800n]);
  });

  it("greys out amounts below the minimum raise", () => {
    // 200/400 blinds: a raise must add at least 400.
    expect(tos(raisePresets(t([200n, 400n], [1000n, 1000n], 400n), 0))).toEqual([null, 800n, 1000n, 1200n]);
  });

  it("greys out amounts bigger than the stack (All-in covers those)", () => {
    expect(tos(raisePresets(t([50n, 100n], [550n, 1400n]), 0))).toEqual([300n, 500n, null, null]);
  });

  it("allows an amount that puts the whole stack in", () => {
    expect(tos(raisePresets(t([50n, 100n], [450n, 1400n]), 0))).toEqual([300n, 500n, null, null]);
  });

  it("allows none when raising is not allowed", () => {
    expect(tos(raisePresets(t([0n, 800n], [1000n, 0n], 800n), 0))).toEqual([null, null, null, null]);
  });
});

describe("inPlay", () => {
  it("is true only for a live Match between preflop and river", () => {
    expect(inPlay({ status: STATUS.live, phase: PHASE.flop })).toBe(true);
    expect(inPlay({ status: STATUS.live, phase: PHASE.shuffle })).toBe(false);
    expect(inPlay({ status: STATUS.over, phase: PHASE.none })).toBe(false);
  });
});

describe("turnOf", () => {
  const live = (over: Partial<{ status: number; phase: number; toAct: number; revealOwed: boolean }> = {}) => ({ status: STATUS.live, phase: PHASE.flop, toAct: 1, revealOwed: false, ...over });
  it("is the seat to act while a hand is played", () => {
    expect(turnOf(live())).toBe(1);
    expect(turnOf(live({ toAct: 0 }))).toBe(0);
  });
  it("is nobody while a closed street waits for its reveal, during the shuffle and after the Match", () => {
    expect(turnOf(live({ revealOwed: true }))).toBeNull();
    expect(turnOf(live({ phase: PHASE.shuffle }))).toBeNull();
    expect(turnOf(live({ status: STATUS.over }))).toBeNull();
  });
});
