// @vitest-environment happy-dom
import { renders, resetRenders } from "@/test-utils/renders";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chainState, freshGame } from "./fixture";
import { botMove } from "./practice/bot";
import { move, seeded, targets, type Result } from "./rules";
import { TurnRing } from "./TurnRing";
import { VanguardTable } from "./VanguardTable";
import { VanguardPractice } from "./practice/VanguardPractice";

const sound = vi.hoisted(() => ({ cues: [] as string[] }));
vi.mock("@/games/fx/sfx", async (orig) => ({ ...(await orig<typeof import("@/games/fx/sfx")>()), sfx: (cue: string) => sound.cues.push(cue) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const FRAME = 16;
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  sound.cues = [];
  resetRenders();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

/** Run the animation frames for `ms`, one commit per frame as in a browser. */
const frames = (ms: number) => {
  for (let t = 0; t < ms; t += FRAME) act(() => vi.advanceTimersByTime(FRAME));
};
/** The active Player's ring: 0 is full, 1 is empty. */
const ring = () => Number(host.querySelector(".vg-plate.active .vg-ring-arc")?.getAttribute("stroke-dashoffset"));

const ok = (r: Result) => {
  if (!r.ok) throw new Error(r.reason);
  return r;
};
/** Both sides have moved once and it is your turn (seat 0, the US): the same Battle as the RingFull story. */
function midMatch() {
  const g0 = freshGame(7, Date.now() - 20_000);
  const mine = g0.pieces.find((p) => p.army === "us" && targets(g0, p).length)!;
  const r1 = ok(move(g0, { id: mine.id, to: targets(g0, mine)[0], at: g0.startedAt + 1000 }));
  const m = botMove(r1.game, seeded(5), "plain")!;
  const r2 = ok(move(r1.game, { id: m.id, to: m.to, at: g0.startedAt + 2000 }));
  return chainState(r2.game, g0, [...r1.events, ...r2.events]);
}
const table = (s: ReturnType<typeof chainState>, seenAt: number) => (
  <VanguardTable battle={s.battle} army={s.armies[0]} seat={0} turnSeenAt={seenAt} onMove={async () => undefined} onPower={async () => undefined} onTwoStep={async () => undefined} />
);

describe("Vanguard turn ring", () => {
  it("uses the new turn clock before the first animation frame", () => {
    let time = 0;
    const clock = () => time;
    const left = vi.fn((t: number) => t / 100);
    const render = (running: boolean) => act(() => root.render(
      <TurnRing active running={running} pinned={false} clock={clock} left={left}>{null}</TurnRing>
    ));
    render(true);
    render(false);
    time = 90;
    left.mockClear();
    render(true);
    expect(left.mock.calls[0]).toEqual([90]);
    expect(host.querySelector(".vg-ava")?.classList.contains("low")).toBe(false);
    expect(Number(host.querySelector(".vg-ring-arc")?.getAttribute("stroke-dashoffset"))).toBeCloseTo(0.1);
  });

  it("in a Match, moves for a second without re-rendering any piece", () => {
    act(() => root.render(table(midMatch(), Date.now())));
    frames(100);
    expect(renders("Marker")).toBeGreaterThan(0); // the counter sees the board's mount
    const before = ring();
    resetRenders();
    frames(1000);
    expect(ring()).toBeGreaterThan(before + 0.05);
    expect(renders("Marker")).toBe(0);
    expect(renders("VanguardBoard")).toBe(0);
  });

  it("in Practice, moves for a second without re-rendering any piece", () => {
    act(() => root.render(<VanguardPractice instant seed={3} />));
    frames(100);
    expect(renders("Marker")).toBeGreaterThan(0);
    const before = ring();
    resetRenders();
    frames(1000);
    expect(ring()).toBeGreaterThan(before + 0.05);
    expect(renders("Marker")).toBe(0);
  });

  it("empties exactly at the deadline and ticks once a second in the last two, on your turn", () => {
    const s = midMatch();
    const seenAt = Date.now();
    const turnMs = s.battle.turnSecs * 1000;
    act(() => root.render(table(s, seenAt)));
    frames(turnMs - 4 * FRAME);
    expect(ring()).toBeLessThan(1);
    frames(4 * FRAME);
    expect(Date.now()).toBeGreaterThanOrEqual(seenAt + turnMs);
    expect(ring()).toBe(1);
    expect(sound.cues.filter((c) => c === "tick")).toHaveLength(2);
  });

  it("stays full through the opening grace", () => {
    const g = freshGame(7, Date.now());
    act(() => root.render(table(chainState(g, g, []), Date.now())));
    frames(3000);
    expect(ring()).toBe(0);
  });
});
